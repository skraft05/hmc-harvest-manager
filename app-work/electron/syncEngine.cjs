/**
 * Local-first background company sync engine for Electron main process.
 *
 * Bridges renderer stores (`hmc-cass-v1`, `hmc-harvest-manager-v1`) into
 * `<userData>/company.db` (SQLite), pushes outbox batches to `/api/sync/push`,
 * pulls deltas from `/api/sync/pull`, and supports backup-first Seed / Join
 * workspace migration across 2–4 company stations.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const demoLicense = require('./demoLicense.cjs')
const syncStoreMod = require('./syncStore.cjs')
const decompose = require('./syncDecompose.cjs')

const DEFAULT_POLL_INTERVAL_MS = 8000
const MAX_BACKOFF_MS = 60000
const PUSH_BATCH_SIZE = 100
const PULL_PAGE_SIZE = 200
const LOCAL_DEBOUNCE_MS = 1200
const REQUEST_TIMEOUT_MS = 15000

function safeTimestampForFile(now = new Date()) {
  return now.toISOString().replace(/[:.]/g, '-')
}

function writeLocalBackup(userDataDir, label, stores) {
  const dir = path.join(userDataDir, 'sync-backups')
  fs.mkdirSync(dir, { recursive: true })
  const filename = `${label}-${safeTimestampForFile()}.json`
  const filePath = path.join(dir, filename)
  const payload = {
    format: 'simple-harvest-sync-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    stores: stores && typeof stores === 'object' ? stores : {},
  }
  const tmp = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`)
  fs.renameSync(tmp, filePath)
  return filePath
}

function createSyncEngine({
  userDataDir,
  fetchImpl,
  apiBaseUrl,
  publicKey,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  getCredentials,
  onRemoteChange,
} = {}) {
  const resolveDir = typeof userDataDir === 'function' ? userDataDir : () => userDataDir
  const doFetch = fetchImpl || globalThis.fetch

  let store = null
  let running = false
  let syncing = false
  let pausedReason = null
  let consecutiveErrors = 0
  let pollTimer = null
  let debounceTimer = null

  function ensureStore() {
    if (!store) {
      store = syncStoreMod.openSyncStore(resolveDir())
    }
    return store
  }

  function readCreds() {
    if (typeof getCredentials === 'function') return getCredentials()
    return demoLicense.readSyncCredentials(resolveDir(), { apiBaseUrl, publicKey })
  }

  async function apiJson(method, pathname, { seatToken, apiBase, body } = {}) {
    if (typeof doFetch !== 'function') {
      throw new Error('Fetch is not available in this runtime.')
    }
    const url = `${apiBase}${pathname}`
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null
    try {
      const headers = {
        Authorization: `Bearer ${seatToken}`,
        Accept: 'application/json',
      }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      const res = await doFetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller ? controller.signal : undefined,
      })
      const text = await res.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = null
      }
      return { ok: res.ok, status: res.status, data }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function currentStoreMap(s, storeKey) {
    const map = new Map()
    for (const ent of s.getAllEntities({ includeDeleted: false })) {
      if (decompose.isEntityInStoreScope(storeKey, ent.collection, ent.entityId)) {
        map.set(decompose.entityMapKey(ent.collection, ent.entityId), {
          collection: ent.collection,
          entityId: ent.entityId,
          payload: ent.payload,
        })
      }
    }
    return map
  }

  function ingestLocalSnapshot(storeKey, snapshot, options = {}) {
    if (storeKey !== decompose.CASS_STORE_KEY && storeKey !== decompose.HMC_STORE_KEY) {
      return { ok: false, error: 'Unsupported store key.' }
    }
    const s = ensureStore()
    const nextMap = storeKey === decompose.CASS_STORE_KEY
      ? decompose.decomposeCassState(snapshot)
      : decompose.decomposeHmcState(snapshot)
    const prevMap = currentStoreMap(s, storeKey)
    const { upserts, deletes } = decompose.diffEntityMaps(prevMap, nextMap)

    const items = []
    for (const u of upserts) {
      items.push({ collection: u.collection, entityId: u.entityId, payload: u.payload, deleted: false })
    }
    for (const d of deletes) {
      items.push({ collection: d.collection, entityId: d.entityId, payload: {}, deleted: true })
    }

    const creds = readCreds()
    const seatId = creds && creds.ok ? creds.seatId || null : null
    if (items.length > 0) {
      s.putEntitiesBatch(items, { seatId, queueOutbox: options.queueOutbox !== false })
    }

    if (items.length > 0 && running && !pausedReason && options.triggerSync !== false) {
      scheduleDebouncedSync()
    }

    return {
      ok: true,
      upserts: upserts.length,
      deletes: deletes.length,
      queued: items.length,
    }
  }

  function pullLocalSnapshot(storeKey, localState = {}) {
    const s = ensureStore()
    const entities = s.getAllEntities({ includeDeleted: false })
    if (storeKey === decompose.CASS_STORE_KEY) {
      return decompose.rehydrateCassState(entities, localState)
    }
    if (storeKey === decompose.HMC_STORE_KEY) {
      return decompose.rehydrateHmcState(entities, localState)
    }
    return localState
  }

  async function fetchRemoteStatus() {
    const creds = readCreds()
    if (!creds || !creds.ok) {
      return { ok: false, reason: creds ? creds.reason : 'no_credentials' }
    }
    const reply = await apiJson('GET', '/api/sync/status', {
      seatToken: creds.seatToken,
      apiBase: creds.apiBaseUrl,
    })
    if (!reply.ok || !reply.data) {
      return { ok: false, status: reply.status, error: reply.data?.error || 'Could not reach sync server.' }
    }
    return { ok: true, remote: reply.data }
  }

  async function syncNow() {
    if (syncing) return { ok: true, skipped: 'in_progress' }
    const creds = readCreds()
    if (!creds || !creds.ok) {
      return { ok: false, skipped: creds ? creds.reason : 'no_credentials' }
    }
    const s = ensureStore()
    if (creds.companyId) {
      s.setMeta('company_id', creds.companyId)
    }
    if (!s.getMeta('station_code')) {
      s.setMeta('station_code', decompose.stationCodeFromSeatId(creds.seatId || creds.machineCode || creds.seatToken))
    }

    syncing = true
    let pushedCount = 0
    let pulledCount = 0
    let conflictCount = 0
    const changedCollections = new Set()

    try {
      // 1. Push pending outbox batches
      while (true) {
        const batch = s.listOutbox(PUSH_BATCH_SIZE)
        if (batch.length === 0) break

        const pushReply = await apiJson('POST', '/api/sync/push', {
          seatToken: creds.seatToken,
          apiBase: creds.apiBaseUrl,
          body: {
            ops: batch.map((op) => ({
              opId: op.opId,
              collection: op.collection,
              entityId: op.entityId,
              payload: op.payload,
              deleted: op.deleted,
              baseVersion: op.baseVersion,
              conflictPolicy: op.conflictPolicy,
            })),
          },
        })

        if (pushReply.status === 401 || pushReply.status === 403) {
          pausedReason = pushReply.data?.revoked ? 'seat_revoked' : 'auth_rejected'
          s.setMeta('last_error', pushReply.data?.error || 'Sync authorization rejected.')
          return { ok: false, paused: true, reason: pausedReason, status: pushReply.status }
        }
        if (!pushReply.ok || !pushReply.data) {
          const msg = pushReply.data?.error || `Sync push failed (${pushReply.status})`
          s.recordOutboxError(batch.map((b) => b.opId), msg)
          throw new Error(msg)
        }

        const results = Array.isArray(pushReply.data.results) ? pushReply.data.results : []
        s.ackOutboxOps(results)
        pushedCount += Number(pushReply.data.appliedCount) || 0

        const conflicts = results.filter((r) => r.status === 'conflict')
        if (conflicts.length > 0) {
          conflictCount += conflicts.length
          s.setMeta('last_conflicts', JSON.stringify(conflicts))
          // Remove conflicted ops from outbox only after recording them so they don't block newer ops
          s.ackOutboxOps(conflicts.map((c) => ({ ...c, status: 'duplicate' })))
        }
        if (pushReply.data.lastSeq != null) {
          s.setMeta('server_last_seq', String(pushReply.data.lastSeq))
        }
        if (pushReply.data.workspaceVersion != null) {
          s.setMeta('workspace_version', String(pushReply.data.workspaceVersion))
        }
        if (batch.length < PUSH_BATCH_SIZE) break
      }

      // 2. Pull remote deltas until caught up
      while (true) {
        const sinceSeq = Math.max(0, Number(s.getMeta('last_pulled_seq') || 0))
        const pullReply = await apiJson('GET', `/api/sync/pull?since_seq=${sinceSeq}&limit=${PULL_PAGE_SIZE}`, {
          seatToken: creds.seatToken,
          apiBase: creds.apiBaseUrl,
        })

        if (pullReply.status === 401 || pullReply.status === 403) {
          pausedReason = pullReply.data?.revoked ? 'seat_revoked' : 'auth_rejected'
          s.setMeta('last_error', pullReply.data?.error || 'Sync authorization rejected.')
          return { ok: false, paused: true, reason: pausedReason, status: pullReply.status }
        }
        if (!pullReply.ok || !pullReply.data) {
          throw new Error(pullReply.data?.error || `Sync pull failed (${pullReply.status})`)
        }

        const entities = Array.isArray(pullReply.data.entities) ? pullReply.data.entities : []
        const applied = s.applyRemoteEntities(entities, {
          nextSeq: pullReply.data.nextSeq,
          lastSeq: pullReply.data.lastSeq,
          workspaceVersion: pullReply.data.workspaceVersion,
        })
        pulledCount += applied.appliedCount
        for (const col of applied.changedCollections) changedCollections.add(col)

        if (!pullReply.data.hasMore) break
      }

      const now = new Date().toISOString()
      s.setMeta('last_sync_at', now)
      s.deleteMeta('last_error')
      consecutiveErrors = 0
      pausedReason = null

      if (pulledCount > 0 && typeof onRemoteChange === 'function') {
        try {
          onRemoteChange({
            pulledCount,
            changedCollections: [...changedCollections],
            lastPulledSeq: Number(s.getMeta('last_pulled_seq') || 0),
          })
        } catch {
          // ignore listener errors
        }
      }

      return {
        ok: true,
        pushedCount,
        pulledCount,
        conflictCount,
        changedCollections: [...changedCollections],
        stats: s.getStats(),
      }
    } catch (error) {
      consecutiveErrors += 1
      const message = error instanceof Error ? error.message : String(error)
      s.setMeta('last_error', message)
      return { ok: false, error: message, stats: s.getStats() }
    } finally {
      syncing = false
    }
  }

  /**
   * First station: saves a local JSON backup first, decomposes local stores into
   * SQLite entities, queues them, and pushes them as the company baseline.
   */
  async function seedWorkspace({ stores = {} } = {}) {
    const dir = resolveDir()
    const backupPath = writeLocalBackup(dir, 'pre-seed', stores)
    const s = ensureStore()
    if (s.getMeta('sends_scheduled_emails') == null) {
      s.setMeta('sends_scheduled_emails', 'true')
    }
    let queued = 0
    if (stores[decompose.CASS_STORE_KEY]) {
      const r = ingestLocalSnapshot(decompose.CASS_STORE_KEY, stores[decompose.CASS_STORE_KEY], { triggerSync: false })
      if (r.ok) queued += r.queued
    }
    if (stores[decompose.HMC_STORE_KEY]) {
      const r = ingestLocalSnapshot(decompose.HMC_STORE_KEY, stores[decompose.HMC_STORE_KEY], { triggerSync: false })
      if (r.ok) queued += r.queued
    }
    const syncResult = await syncNow()
    return {
      ok: Boolean(syncResult && syncResult.ok),
      backupPath,
      queued,
      syncResult,
    }
  }

  /**
   * Joining station (Stations 2–4):
   * Always writes a local backup first.
   * - `mode === 'replace'`: clears local SQLite entities, pulls full company baseline from server.
   * - `mode === 'merge'`: pulls full company baseline, then pushes local entities not yet on server.
   */
  async function joinWorkspace({ mode = 'replace', stores = {} } = {}) {
    const joinMode = mode === 'merge' ? 'merge' : 'replace'
    const dir = resolveDir()
    const backupPath = writeLocalBackup(dir, `pre-join-${joinMode}`, stores)
    const s = ensureStore()
    // Joined computers default to NOT sending scheduled grower emails so only one station sends them.
    s.setMeta('sends_scheduled_emails', 'false')

    s.clearAllEntitiesAndOutbox()
    const pullResult = await syncNow()
    if (!pullResult.ok) {
      return { ok: false, mode: joinMode, backupPath, error: pullResult.error || 'Could not pull company workspace.' }
    }

    if (joinMode === 'merge') {
      // Queue local entities that don't exist in the pulled server baseline
      const existingKeys = new Set(
        s.getAllEntities({ includeDeleted: false }).map((e) => decompose.entityMapKey(e.collection, e.entityId)),
      )
      const toMerge = []
      if (stores[decompose.CASS_STORE_KEY]) {
        for (const [k, ent] of decompose.decomposeCassState(stores[decompose.CASS_STORE_KEY]).entries()) {
          if (!existingKeys.has(k)) toMerge.push({ ...ent, deleted: false })
        }
      }
      if (stores[decompose.HMC_STORE_KEY]) {
        for (const [k, ent] of decompose.decomposeHmcState(stores[decompose.HMC_STORE_KEY]).entries()) {
          if (!existingKeys.has(k)) toMerge.push({ ...ent, deleted: false })
        }
      }
      if (toMerge.length > 0) {
        const creds = readCreds()
        s.putEntitiesBatch(toMerge, { seatId: creds && creds.ok ? creds.seatId || null : null, queueOutbox: true })
        await syncNow()
      }
    }

    const entities = s.getAllEntities({ includeDeleted: false })
    const rehydratedStores = {
      [decompose.CASS_STORE_KEY]: decompose.rehydrateCassState(entities, stores[decompose.CASS_STORE_KEY] || {}),
      [decompose.HMC_STORE_KEY]: decompose.rehydrateHmcState(entities, stores[decompose.HMC_STORE_KEY] || {}),
    }

    return {
      ok: true,
      mode: joinMode,
      backupPath,
      rehydratedStores,
      stats: s.getStats(),
    }
  }

  function nextDelayMs() {
    if (consecutiveErrors <= 0) return pollIntervalMs
    const exp = Math.min(consecutiveErrors, 4)
    return Math.min(MAX_BACKOFF_MS, pollIntervalMs * Math.pow(2, exp))
  }

  function scheduleNextPoll() {
    if (!running || pausedReason) return
    clearTimeout(pollTimer)
    pollTimer = setTimeout(async () => {
      if (!running || pausedReason) return
      await syncNow()
      scheduleNextPoll()
    }, nextDelayMs())
    if (typeof pollTimer.unref === 'function') pollTimer.unref()
  }

  function scheduleDebouncedSync() {
    if (!running || pausedReason) return
    clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      syncNow().catch(() => {})
    }, LOCAL_DEBOUNCE_MS)
    if (typeof debounceTimer.unref === 'function') debounceTimer.unref()
  }

  function start() {
    if (running) return
    running = true
    pausedReason = null
    scheduleNextPoll()
  }

  function stop() {
    running = false
    clearTimeout(pollTimer)
    clearTimeout(debounceTimer)
    pollTimer = null
    debounceTimer = null
  }

  function getEmailSenderEnabled() {
    const val = ensureStore().getMeta('sends_scheduled_emails')
    // Default true for standalone / primary stations; explicitly set to 'false' on joined computers.
    return val !== 'false'
  }

  function setEmailSenderEnabled(enabled) {
    const flag = Boolean(enabled)
    ensureStore().setMeta('sends_scheduled_emails', flag ? 'true' : 'false')
    return { ok: true, sendsScheduledEmails: flag }
  }

  function getStatus() {
    const creds = readCreds()
    const s = ensureStore()
    const stats = s.getStats()
    let lastConflicts = []
    try {
      const raw = s.getMeta('last_conflicts')
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) lastConflicts = parsed
      }
    } catch {
      lastConflicts = []
    }
    return {
      enabled: Boolean(creds && creds.ok),
      running,
      syncing,
      pausedReason,
      sendsScheduledEmails: getEmailSenderEnabled(),
      lastConflicts,
      ...stats,
    }
  }

  function close() {
    stop()
    if (store) {
      store.close()
      store = null
    }
  }

  return {
    ensureStore,
    ingestLocalSnapshot,
    pullLocalSnapshot,
    fetchRemoteStatus,
    syncNow,
    seedWorkspace,
    joinWorkspace,
    getEmailSenderEnabled,
    setEmailSenderEnabled,
    getStatus,
    start,
    stop,
    close,
  }
}

function register({ ipcMain, userDataDir, getWindows, fetchImpl, apiBaseUrl, publicKey, onDisableEmailSender }) {
  const engine = createSyncEngine({
    userDataDir,
    fetchImpl,
    apiBaseUrl,
    publicKey,
    onRemoteChange(info) {
      const windows = typeof getWindows === 'function' ? getWindows() : []
      for (const win of windows) {
        try {
          if (win && !win.isDestroyed() && win.webContents) {
            win.webContents.send('hmc:sync-updated', info)
          }
        } catch {
          // ignore closed window
        }
      }
    },
  })

  ipcMain.handle('hmc:sync-status', () => engine.getStatus())
  ipcMain.handle('hmc:sync-remote-status', () => engine.fetchRemoteStatus())
  ipcMain.handle('hmc:sync-now', () => engine.syncNow())
  ipcMain.handle('hmc:sync-local-snapshot', (_event, storeKey, snapshot) =>
    engine.ingestLocalSnapshot(storeKey, snapshot))
  ipcMain.handle('hmc:sync-pull-snapshot', (_event, storeKey, localState) =>
    engine.pullLocalSnapshot(storeKey, localState))
  ipcMain.handle('hmc:sync-seed-workspace', (_event, payload) =>
    engine.seedWorkspace(payload || {}))
  ipcMain.handle('hmc:sync-join-workspace', (_event, payload) =>
    engine.joinWorkspace(payload || {}))
  ipcMain.handle('hmc:sync-set-email-sender', async (_event, enabled) => {
    const result = engine.setEmailSenderEnabled(enabled)
    if (!result.sendsScheduledEmails && typeof onDisableEmailSender === 'function') {
      try {
        await onDisableEmailSender()
      } catch {
        // ignore OS schedule cleanup errors
      }
    }
    return result
  })

  engine.start()
  return engine
}

module.exports = {
  DEFAULT_POLL_INTERVAL_MS,
  PUSH_BATCH_SIZE,
  PULL_PAGE_SIZE,
  createSyncEngine,
  register,
}
