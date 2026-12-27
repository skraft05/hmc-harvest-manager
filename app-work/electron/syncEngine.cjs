/**
 * Shares the company's records between its computers, one record at a time.
 * It works the same for any number of computers.
 *
 * What the app window saves is compared with what that window last had
 * (`shown`), so only a change a person made here is sent. A record is sent with
 * the version it was based on, and the server refuses it when another computer
 * changed that record first. The two are then merged field by field, and a field
 * both changed is reported (syncMerge.cjs).
 *
 * A computer first downloads everything. Until that is done nothing is sent, and
 * its own records are backed up before the two are put together.
 *
 * Versions up to 1.20.92 could send blank settings and deletes nobody made.
 * Records sent from here carry `_sync`, a hash of the record. A record without a
 * matching one came from such a version, and can't blank or delete anything.
 */
'use strict'

const crypto = require('crypto')
const demoLicense = require('./demoLicense.cjs')
const syncStoreMod = require('./syncStore.cjs')
const decompose = require('./syncDecompose.cjs')
const { createRecordVault } = require('./recordVault.cjs')
const { countCore, totalCore } = require('./recordCounts.cjs')
const { canon, same, putAt } = require('./syncMerge.cjs')
const { mergeRecord } = require('./syncPayments.cjs')

const DEFAULT_POLL_INTERVAL_MS = 8000
const MAX_BACKOFF_MS = 60000
const PUSH_BATCH_SIZE = 100
/** The server takes 512 KB a request. */
const PUSH_BATCH_BYTES = 400 * 1024
const MAX_RECORD_BYTES = 480 * 1024
const PULL_PAGE_SIZE = 200
const MAX_ROUNDS = 200
const LOCAL_DEBOUNCE_MS = 1200
const REQUEST_TIMEOUT_MS = 15000

const { CASS_STORE_KEY, HMC_STORE_KEY, entityMapKey } = decompose
const STORE_KEYS = [HMC_STORE_KEY, CASS_STORE_KEY]
const CORE = new Set(['growers', 'hmc_contracts', 'hmc_loads', 'cass_contracts', 'cass_loads', 'cass_held_loads', 'fields', 'cass_sales'])

const MARK = '2:'
const markOf = (payload) => MARK + crypto.createHash('sha256').update(canon(payload)).digest('hex').slice(0, 24)
const DELETED = { _sync: `${MARK}deleted` }

/** A record as it came from the server, and whether a version that shares safely sent it. */
function received(entity) {
  const { _sync: mark, ...payload } = decompose.isPlainObject(entity.payload) ? entity.payload : {}
  const deleted = Boolean(entity.deletedAt)
  return { payload: deleted ? {} : payload, deleted, trusted: mark === (deleted ? DELETED._sync : markOf(payload)) }
}

/** What a person would call this record. */
function titleOf(collection, entityId, payload) {
  const p = payload || {}
  if (p.ticketNumber) return `Load ${p.ticketNumber}`
  if (entityId.startsWith('pay:') && p.key) return `Payment ${p.record?.docNumber || p.record?.number || p.key}`
  const name = p.name || p.grower || p.growerName || p.contractNumber || p.saleNumber || p.quoteNumber || p.buyer || p.customer
  if (name && typeof name === 'string') return name
  return collection === 'company_settings' ? entityId : ''
}

function createSyncEngine({
  userDataDir,
  fetchImpl,
  apiBaseUrl,
  publicKey,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  getCredentials,
  onRemoteChange,
  vault,
} = {}) {
  const resolveDir = typeof userDataDir === 'function' ? userDataDir : () => userDataDir
  const doFetch = fetchImpl || globalThis.fetch
  const backups = vault || createRecordVault({ userDataDir: resolveDir })

  let store = null
  let running = false
  let syncing = false
  let syncAgain = false
  let pausedReason = null
  let consecutiveErrors = 0
  let pollTimer = null
  let debounceTimer = null
  let tokenSeq = 0
  const tokens = new Map()

  function ensureStore() {
    if (!store) store = syncStoreMod.openSyncStore(resolveDir())
    return store
  }

  function readCreds() {
    if (typeof getCredentials === 'function') return getCredentials()
    return demoLicense.readSyncCredentials(resolveDir(), { apiBaseUrl, publicKey })
  }

  async function apiJson(method, pathname, { creds, body } = {}) {
    if (typeof doFetch !== 'function') throw new Error('Fetch is not available in this runtime.')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const headers = { Authorization: `Bearer ${creds.seatToken}`, Accept: 'application/json' }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      const res = await doFetch(`${creds.apiBaseUrl}${pathname}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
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
      clearTimeout(timer)
    }
  }

  // --- Records ---------------------------------------------------------------

  const joined = (s, storeKey) => s.getMeta(`joined:${storeKey}`) === '1'
  function decomposeStore(storeKey, state) {
    const map = storeKey === CASS_STORE_KEY ? decompose.decomposeCassState(state) : decompose.decomposeHmcState(state)
    for (const item of map.values()) {
      if (!('_sync' in item.payload)) continue
      // An older version saved the mark along with the record it received.
      item.payload = { ...item.payload }
      delete item.payload._sync
    }
    return map
  }
  /** Settings are never deleted, only changed. A payment mark is a record like a load. */
  const isSettings = (item) => item.collection === 'company_settings' && !/^pay:(?!settings)/.test(item.entityId)
  const inScope = (storeKey, item) => decompose.isEntityInStoreScope(storeKey, item.collection, item.entityId)

  function report(s, collection, entityId, payload, detail) {
    s.addConflict(collection, entityId, { title: titleOf(collection, entityId, payload), ...detail })
  }

  function reportFields(s, record, conflicts) {
    for (const { path, mine, theirs } of conflicts) {
      report(s, record.collection, record.entityId, record.payload, { kind: 'field', path, mine: mine ?? null, theirs: theirs ?? null })
    }
  }

  /** Keep a change made on this computer and queue it for the others. */
  function putMine(s, record, payload, deleted = false) {
    s.putRecord({ ...record, payload, deleted })
    s.queue(record.collection, record.entityId, payload, deleted)
  }

  const rowIds = (s) => JSON.parse(s.getMeta('row_ids') || '{}')

  /** The load, on the id its field has on every computer. */
  function onSharedField(s, collection, payload) {
    const id = collection === 'hmc_loads' && payload.fieldId ? rowIds(s)[payload.fieldId] : undefined
    return id ? { ...payload, fieldId: id } : payload
  }

  /** A contract's field had another id here. The loads from that field follow it. */
  function moveLoads(s, collection, sameRows) {
    if (collection !== 'hmc_contracts' || !sameRows.length) return
    s.setMeta('row_ids', JSON.stringify({ ...rowIds(s), ...Object.fromEntries(sameRows) }))
    for (const record of s.listRecords()) {
      const payload = onSharedField(s, record.collection, record.payload)
      if (payload !== record.payload) putMine(s, { ...record, rev: record.rev + 1 }, payload)
    }
  }

  const isOtherTruck = (collection, base, mine, theirs) =>
    collection === 'cass_loads' && base === undefined && !decompose.sameWeighing(mine, theirs)

  const metaIdOf = (crop) => `cass:harvest_meta:${decompose.safeId(crop, 'crop')}`
  const loadIdOf = (crop, ticket) => `${decompose.safeId(crop, 'crop')}:${decompose.safeId(ticket, 'ld')}`
  const freeTicket = (s, load) => decompose.secondTicket(load.ticketNumber, (name) => Boolean(s.getRecord('cass_loads', loadIdOf(load._commodity, name))))
  const isNoteFor = (item, load) => ['cass_lab_samples', 'cass_inhouse_readings'].includes(item.collection)
    && item.payload._commodity === load._commodity && String(item.payload.ticketNumber ?? '').trim() === String(load.ticketNumber).trim()

  /** What was noted for a ticket, under its new name. The old name goes back to what is shared for it. */
  function moveNotes(notes, old, ticket, shared) {
    const next = { ...notes }
    for (const part of ['assign', 'holds', 'excluded', 'moistureChoice']) {
      if (next[part]?.[old] === undefined) continue
      next[part] = { ...next[part], [ticket]: next[part][old] }
      if (shared?.[part]?.[old] === undefined) delete next[part][old]
      else next[part][old] = shared[part][old]
    }
    return next
  }

  /**
   * Two computers brought in different silage loads under one ticket number. The
   * load that was not shared yet gets its own ticket, and what this computer
   * noted for it moves along.
   */
  function putUnderNewTicket(s, load) {
    const old = String(load.ticketNumber).trim()
    const ticket = freeTicket(s, load)
    const entityId = loadIdOf(load._commodity, ticket)
    putMine(s, { collection: 'cass_loads', entityId, rev: 1, serverVersion: 0 }, { ...load, ticketNumber: ticket })
    const meta = s.getRecord('company_settings', metaIdOf(load._commodity))
    if (meta && !meta.deleted) {
      const notes = moveNotes(meta.payload, old, ticket, meta.serverPayload)
      if (!same(notes, meta.payload)) putMine(s, { ...meta, rev: meta.rev + 1 }, notes)
    }
    for (const item of s.listRecords()) {
      if (!item.serverVersion && isNoteFor(item, load)) putMine(s, { ...item, rev: item.rev + 1 }, { ...item.payload, ticketNumber: ticket })
    }
    report(s, 'cass_loads', entityId, load, { kind: 'renamed', ticket: old, newTicket: ticket })
  }

  /** The same for loads the window just brought in: `items` with those loads and their notes under new tickets. */
  function separateTrucks(s, items, shown) {
    const out = new Map(items)
    for (const [key, item] of items) {
      if (item.collection !== 'cass_loads' || shown.has(key)) continue
      const record = s.getRecord(item.collection, item.entityId)
      if (!record || record.deleted || !isOtherTruck(item.collection, undefined, item.payload, record.payload)) continue
      const load = item.payload
      const old = String(load.ticketNumber).trim()
      const ticket = freeTicket(s, load)
      const entityId = loadIdOf(load._commodity, ticket)
      out.delete(key)
      putMine(s, { collection: item.collection, entityId, rev: 1, serverVersion: 0 }, { ...load, ticketNumber: ticket })
      report(s, item.collection, entityId, load, { kind: 'renamed', ticket: old, newTicket: ticket })
      const metaKey = entityMapKey('company_settings', metaIdOf(load._commodity))
      const meta = out.get(metaKey)
      if (meta) out.set(metaKey, { ...meta, payload: moveNotes(meta.payload, old, ticket, shown.get(metaKey)?.payload) })
      for (const [noteKey, note] of out) {
        if (isNoteFor(note, load) && !shown.has(noteKey) && !s.getRecord(note.collection, note.entityId)) {
          out.set(noteKey, { ...note, payload: { ...note.payload, ticketNumber: ticket } })
        }
      }
    }
    return out
  }

  /** A record this computer has and the working copy may have too. `base` is what both started from. */
  function takeMine(s, { collection, entityId, payload }, base) {
    const item = { collection, entityId, payload: onSharedField(s, collection, payload) }
    const record = s.getRecord(item.collection, item.entityId)
    if (!record) {
      putMine(s, { ...item, deleted: false, rev: 0, serverVersion: 0, serverPayload: base }, item.payload)
      return
    }
    if (record.deleted) {
      putMine(s, { ...record, serverPayload: undefined }, item.payload)
      if (base !== undefined) report(s, item.collection, item.entityId, item.payload, { kind: 'kept' })
      return
    }
    if (same(record.payload, item.payload)) return
    const { value, conflicts, sameRows } = mergeRecord(base, item.payload, record.payload, { recordId: item.entityId })
    if (!same(value, record.payload)) putMine(s, record, value)
    moveLoads(s, item.collection, sameRows)
    reportFields(s, record, conflicts)
  }

  /** Take in one record from the server. Returns whether this computer's copy changed. */
  function takeTheirs(s, entity) {
    const { collection, entityId } = entity
    const version = Number(entity.version) || 0
    const record = s.getRecord(collection, entityId)
    if (record && version <= record.serverVersion) return false
    const { payload, deleted, trusted } = received(entity)
    if (entityId === decompose.LEGACY_PAYMENTS_ID) {
      s.putRecord({ collection, entityId, payload, deleted, serverVersion: version })
      return false
    }
    const server = { collection, entityId, serverVersion: version, serverPayload: deleted ? undefined : payload }
    if (!record) {
      s.putRecord({ ...server, payload: deleted ? { trusted } : payload, deleted, rev: 1 })
      return !deleted
    }

    const ops = s.opsFor(collection, entityId)
    if (ops.length && ops[0].sent && ops[0].deleted === deleted && (deleted || same(ops[0].payload, payload))) {
      // Our own change: the server had it, only its answer never arrived.
      s.dropOp(ops[0].opId)
      s.putRecord({ ...record, ...server })
      return false
    }
    const rev = record.rev + 1

    if (deleted) {
      if (!record.deleted && (ops.length || !trusted)) {
        s.dropOps(collection, entityId)
        putMine(s, { ...record, ...server }, record.payload)
        report(s, collection, entityId, record.payload, { kind: trusted ? 'kept' : 'kept_old' })
        return false
      }
      s.dropOps(collection, entityId)
      s.putRecord({ ...record, ...server, payload: { trusted }, deleted: true, rev })
      return !record.deleted
    }

    if (record.deleted) {
      if (ops.length && record.serverPayload !== undefined && same(record.serverPayload, payload)) {
        s.putRecord({ ...record, ...server })
        return false
      }
      s.dropOps(collection, entityId)
      s.putRecord({ ...record, ...server, payload, deleted: false, rev })
      if (ops.length) report(s, collection, entityId, payload, { kind: 'kept' })
      return true
    }

    if (!ops.length) {
      const value = trusted ? payload : mergeRecord(undefined, record.payload, payload, { recordId: entityId, keepReal: true }).value
      const changed = !same(value, record.payload)
      const next = { ...record, ...server, payload: value, rev: changed ? rev : record.rev }
      if (same(value, payload)) s.putRecord(next)
      else putMine(s, next, value)
      return changed
    }

    s.dropOps(collection, entityId)
    if (isOtherTruck(collection, record.serverPayload, record.payload, payload)) {
      s.putRecord({ ...record, ...server, payload, rev })
      putUnderNewTicket(s, record.payload)
      return true
    }
    const { value, conflicts, sameRows } = mergeRecord(record.serverPayload, record.payload, payload, { recordId: entityId, keepReal: !trusted })
    const changed = !same(value, record.payload)
    const next = { ...record, ...server, payload: value, rev: changed ? rev : record.rev }
    if (same(value, payload)) s.putRecord(next)
    else putMine(s, next, value)
    moveLoads(s, collection, sameRows)
    reportFields(s, next, conflicts)
    return changed
  }

  /** Give the payment marks an older version shared as one record a record each. */
  function splitLegacyPayments(s) {
    const legacy = s.getRecord('company_settings', decompose.LEGACY_PAYMENTS_ID)
    if (!legacy || legacy.deleted || s.getMeta('payments_split') === String(legacy.serverVersion)) return false
    let added = false
    for (const item of decompose.splitLegacyPayments(legacy.payload)) {
      if (s.getRecord(item.collection, item.entityId)) continue
      putMine(s, { ...item, deleted: false, rev: 1, serverVersion: 0 }, item.payload)
      added = true
    }
    s.setMeta('payments_split', legacy.serverVersion)
    return added
  }

  /** Two computers each saved a high-moisture load under one ticket number. Both stay; a person has to look. */
  function reportRepeatedTickets(s, entities) {
    const added = entities.filter((entity) => entity.collection === 'hmc_loads' && Number(entity.version) === 1 && !entity.deletedAt)
    if (!added.length) return
    const byTicket = new Map()
    for (const { collection, entityId, payload } of s.listRecords()) {
      const ticket = String(payload.ticketNumber ?? '').trim()
      if (collection === 'hmc_loads' && ticket) byTicket.set(ticket, [...(byTicket.get(ticket) || []), entityId])
    }
    for (const entity of added) {
      const ticket = String(entity.payload?.ticketNumber ?? '').trim()
      if ((byTicket.get(ticket) || []).length > 1) report(s, 'hmc_loads', `ticket:${ticket}`, entity.payload, { kind: 'same_ticket', ticket })
    }
  }

  // --- The app window ----------------------------------------------------------

  /** Remember what the window has now. A record that still differs keeps the revision it was based on. */
  function setShown(s, storeKey, map, before, revOf) {
    for (const [key, item] of map) {
      const known = before.get(key)
      const rev = revOf(key, item, known)
      if (!known || known.rev !== rev || !same(known.payload, item.payload)) s.putShown(storeKey, { ...item, rev })
    }
    for (const [key, item] of before) if (!map.has(key)) s.dropShown(storeKey, item.collection, item.entityId)
  }

  const revFromCopy = (s) => (_key, item, known) => {
    const record = s.getRecord(item.collection, item.entityId)
    if (!record) return 0
    if (!record.deleted && same(record.payload, item.payload)) return record.rev
    return known ? known.rev : record.rev - 1
  }

  /**
   * A save the window made. Records it never had (still on their way) are left alone.
   * @returns {{ ok: boolean, held?: boolean, changed?: number, reason?: string }}
   */
  function ingestLocalSnapshot(storeKey, snapshot, { allowBlank = false, triggerSync = true } = {}) {
    if (!STORE_KEYS.includes(storeKey) || !decompose.isPlainObject(snapshot)) return { ok: false, reason: 'unsupported' }
    const s = ensureStore()
    if (!joined(s, storeKey)) return { ok: true, held: true, changed: 0 }

    const shown = s.getShown(storeKey)
    const hadCore = [...shown.values()].filter((item) => CORE.has(item.collection)).length
    if (!allowBlank && hadCore > 1 && totalCore(countCore(storeKey, snapshot)) === 0) return { ok: false, reason: 'blank' }

    const now = decomposeStore(storeKey, snapshot)
    let changed = 0
    s.inTx(() => {
      for (const [key, item] of separateTrucks(s, now, shown)) {
        const was = shown.get(key)
        if (was && same(was.payload, item.payload)) continue
        takeMine(s, item, was?.payload)
        changed += 1
      }
      for (const [key, was] of shown) {
        if (now.has(key)) continue
        if (isSettings(was)) continue
        const record = s.getRecord(was.collection, was.entityId)
        if (!record || record.deleted) continue
        if (record.rev > was.rev) {
          report(s, was.collection, was.entityId, record.payload, { kind: 'kept' })
          continue
        }
        putMine(s, record, {}, true)
        changed += 1
      }
      setShown(s, storeKey, now, shown, revFromCopy(s))
    })
    if (changed && triggerSync) scheduleDebouncedSync()
    return { ok: true, changed }
  }

  /**
   * Put this computer's records and the downloaded ones together, once. A blank
   * computer, and settings nobody changed here, take what the company has.
   */
  function join(s, storeKey, snapshot, blankDefaults) {
    const mine = decomposeStore(storeKey, snapshot)
    const defaults = blankDefaults ? decomposeStore(storeKey, blankDefaults) : new Map()
    const localBlank = totalCore(countCore(storeKey, snapshot)) === 0
    const quiet = s.getMeta(`quiet:${storeKey}`) === '1'
    if (!localBlank) backups.backupBefore('first-sync', { [storeKey]: snapshot })
    s.inTx(() => {
      const shared = s.listRecords().some((record) => CORE.has(record.collection))
      if (localBlank && shared && s.getMeta('sends_scheduled_emails') == null) s.setMeta('sends_scheduled_emails', 'false')
      const items = localBlank || quiet ? mine : separateTrucks(s, mine, new Map())
      for (const [key, item] of items) {
        const usual = defaults.get(key)?.payload
        const record = s.getRecord(item.collection, item.entityId)
        if (usual !== undefined && same(usual, item.payload)) continue
        if (record && !record.deleted && (localBlank || quiet)) continue
        if (record?.deleted && record.payload.trusted) continue
        takeMine(s, item, record?.deleted ? undefined : usual)
      }
      setShown(s, storeKey, mine, s.getShown(storeKey), revFromCopy(s))
      s.setMeta(`joined:${storeKey}`, '1')
      s.deleteMeta(`quiet:${storeKey}`)
    })
    scheduleDebouncedSync()
  }

  /**
   * The window asks what it should show. `snapshot` is what it has now.
   * @returns {{ pending: true, reason?: string } | { unchanged: true } | { merged: object, token: number }}
   */
  function pullLocalSnapshot(storeKey, snapshot, blankDefaults) {
    if (!STORE_KEYS.includes(storeKey) || !decompose.isPlainObject(snapshot)) return { pending: true, reason: 'unsupported' }
    const s = ensureStore()
    if (!joined(s, storeKey)) {
      if (s.getMeta('download_complete') !== '1' || pausedReason) return { pending: true, reason: 'download' }
      try {
        join(s, storeKey, snapshot, blankDefaults)
      } catch (error) {
        s.setMeta('last_error', `The backup before sharing could not be saved: ${error.message}`)
        return { pending: true, reason: 'backup' }
      }
    } else {
      const saved = ingestLocalSnapshot(storeKey, snapshot)
      if (!saved.ok) return { pending: true, reason: saved.reason }
    }

    const mine = decomposeStore(storeKey, snapshot)
    const records = new Map(s.listRecords().filter((record) => inScope(storeKey, record)).map((record) => [entityMapKey(record.collection, record.entityId), record]))
    const list = []
    for (const [key, item] of mine) {
      if (records.has(key)) list.push(records.get(key))
      else if (isSettings(item)) list.push(item)
    }
    for (const [key, record] of records) if (!mine.has(key)) list.push(record)
    if (list.length === mine.size && list.every((item) => same(mine.get(entityMapKey(item.collection, item.entityId))?.payload, item.payload))) {
      return { unchanged: true }
    }

    tokenSeq += 1
    tokens.set(storeKey, { token: tokenSeq, revs: new Map([...records].map(([key, record]) => [key, record.rev])) })
    const merged = storeKey === CASS_STORE_KEY ? decompose.rehydrateCassState(list, snapshot) : decompose.rehydrateHmcState(list, snapshot)
    return { merged, token: tokenSeq }
  }

  /** The window now shows `snapshot`, which it made from the records `token` stands for. */
  function shownInWindow(storeKey, token, snapshot) {
    const given = tokens.get(storeKey)
    if (!given || given.token !== token || !decompose.isPlainObject(snapshot)) return { ok: false }
    tokens.delete(storeKey)
    const s = ensureStore()
    s.inTx(() => setShown(s, storeKey, decomposeStore(storeKey, snapshot), s.getShown(storeKey), (key) => given.revs.get(key) || 0))
    return { ok: true }
  }

  /**
   * The saved records were replaced by a backup or an import. Download again, then
   * add what is only here. A shared record is newer than a backup, so it stands.
   */
  function forgetJoin(storeKeys = STORE_KEYS) {
    const s = ensureStore()
    s.inTx(() => {
      s.deleteMeta('download_complete')
      for (const key of storeKeys) {
        if (!STORE_KEYS.includes(key)) continue
        if (joined(s, key)) s.setMeta(`quiet:${key}`, '1')
        s.deleteMeta(`joined:${key}`)
        s.clearShown(key)
        tokens.delete(key)
      }
    })
    scheduleDebouncedSync()
  }

  /** `mine` puts this computer's value back for everyone. Anything else keeps the shared one. */
  function resolveConflict(id, choice) {
    const s = ensureStore()
    const conflict = s.getConflict(id)
    if (!conflict) return { ok: true }
    s.inTx(() => {
      if (choice === 'mine' && conflict.kind === 'field') {
        const record = s.getRecord(conflict.collection, conflict.entityId)
        if (record && !record.deleted) putMine(s, { ...record, rev: record.rev + 1 }, putAt(record.payload, conflict.path, conflict.mine))
      }
      s.dropConflict(id)
    })
    notify({ changed: true })
    scheduleDebouncedSync()
    return { ok: true }
  }

  // --- The server --------------------------------------------------------------

  function notify(info) {
    if (typeof onRemoteChange !== 'function') return
    try {
      onRemoteChange(info)
    } catch {
      // a closed window
    }
  }

  class Refused extends Error {
    constructor(reply) {
      super(reply.data?.error || 'Sync authorization rejected.')
      this.reason = reply.data?.revoked ? 'seat_revoked' : 'auth_rejected'
      this.status = reply.status
    }
  }

  async function pullAll(s, creds) {
    let pulled = 0
    let changed = false
    for (;;) {
      const since = Number(s.getMeta('last_pulled_seq') || 0)
      const reply = await apiJson('GET', `/api/sync/pull?since_seq=${since}&limit=${PULL_PAGE_SIZE}`, { creds })
      if (reply.status === 401 || reply.status === 403) throw new Refused(reply)
      if (!reply.ok || !Array.isArray(reply.data?.entities)) throw new Error(reply.data?.error || `Sync pull failed (${reply.status})`)
      const entities = [...reply.data.entities].sort((a, b) => Number(b.collection === 'cass_loads') - Number(a.collection === 'cass_loads'))
      s.inTx(() => {
        for (const entity of entities) if (takeTheirs(s, entity)) changed = true
        s.setMeta('last_pulled_seq', Math.max(since, Number(reply.data.nextSeq) || 0))
        reportRepeatedTickets(s, entities)
      })
      pulled += entities.length
      if (!reply.data.hasMore || !entities.length) break
    }
    s.inTx(() => {
      s.setMeta('download_complete', '1')
      if (splitLegacyPayments(s)) changed = true
    })
    return { pulled, changed }
  }

  /** Send one round of waiting changes. `pullFirst` says the server knows more than this computer does. */
  async function pushRound(s, creds, limit) {
    const batch = []
    let bytes = 0
    for (const op of s.nextOps(limit)) {
      if (op.bytes > MAX_RECORD_BYTES) {
        s.failOps([op.opId], 'This record is too large to share.')
        continue
      }
      if (batch.length && bytes + op.bytes > PUSH_BATCH_BYTES) break
      batch.push(op)
      bytes += op.bytes + 300
    }
    if (!batch.length) return { sent: 0, applied: 0, more: s.nextOps(1).length > 0 }

    s.markSent(batch.map((op) => op.opId))
    const reply = await apiJson('POST', '/api/sync/push', {
      creds,
      body: {
        ops: batch.map((op) => ({
          opId: op.opId,
          collection: op.collection,
          entityId: op.entityId,
          payload: op.deleted ? DELETED : { ...op.payload, _sync: markOf(op.payload) },
          deleted: op.deleted,
          baseVersion: s.getRecord(op.collection, op.entityId)?.serverVersion || 0,
          conflictPolicy: 'reject',
        })),
      },
    })
    if (reply.status === 401 || reply.status === 403) throw new Refused(reply)
    if (reply.status === 400 || reply.status === 413) {
      if (batch.length > 1) return { sent: batch.length, applied: 0, more: true, single: true }
      s.failOps([batch[0].opId], reply.data?.error || 'The server did not take this record.')
      return { sent: 1, applied: 0, more: true, single: true }
    }
    if (!reply.ok || !Array.isArray(reply.data?.results)) throw new Error(reply.data?.error || `Sync push failed (${reply.status})`)

    let applied = 0
    let conflicts = 0
    let pullFirst = false
    let changed = false
    const sentOps = new Map(batch.map((op) => [op.opId, op]))
    s.inTx(() => {
      for (const result of reply.data.results) {
        const op = sentOps.get(result.opId)
        if (!op) continue
        const record = s.getRecord(op.collection, op.entityId)
        const server = { serverPayload: op.deleted ? undefined : op.payload }
        if (result.status === 'applied') {
          s.dropOp(op.opId)
          s.putRecord({ ...record, ...server, serverVersion: Number(result.version) || record.serverVersion })
          applied += 1
        } else if (result.status === 'duplicate') {
          s.dropOp(op.opId)
          s.putRecord({ ...record, ...server })
          pullFirst = true
        } else if (result.status === 'conflict') {
          conflicts += 1
          const before = record.serverVersion
          if (takeTheirs(s, {
            collection: op.collection,
            entityId: op.entityId,
            version: result.serverVersion,
            payload: result.serverPayload,
            deletedAt: result.serverDeletedAt,
          })) changed = true
          if (s.getRecord(op.collection, op.entityId).serverVersion === before) pullFirst = true
        }
      }
    })
    return { sent: batch.length, applied, conflicts, changed, pullFirst, more: true }
  }

  async function syncNow() {
    if (syncing) {
      syncAgain = true
      return { ok: true, skipped: 'in_progress' }
    }
    const creds = readCreds()
    if (!creds || !creds.ok) return { ok: false, skipped: creds ? creds.reason : 'no_credentials' }
    const s = ensureStore()

    const company = s.getMeta('company_id')
    if (creds.companyId && company && company !== creds.companyId) {
      const hasRecords = STORE_KEYS.some((key) => [...s.getShown(key).values()].some((item) => CORE.has(item.collection)))
      if (hasRecords) {
        pausedReason = 'other_company'
        notify({ changed: false })
        return { ok: false, paused: true, reason: pausedReason }
      }
      s.reset()
    }
    if (creds.companyId) s.setMeta('company_id', creds.companyId)
    if (!s.getMeta('station_code')) {
      s.setMeta('station_code', decompose.stationCodeFromSeatId(creds.seatId || creds.machineCode || creds.seatToken))
    }

    syncing = true
    syncAgain = false
    let pushedCount = 0
    let pulledCount = 0
    let conflictCount = 0
    let changed = false
    const reported = () => s.listConflicts().map((item) => item.id).join()
    const situation = () => [reported(), pausedReason, s.getMeta('last_error'), s.failedOps().length].join()
    const before = situation()
    try {
      // Always download first, so a change is sent on top of what the others already did.
      let pullFirst = true
      let limit = PUSH_BATCH_SIZE
      let stalls = 0
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        if (pullFirst) {
          const got = await pullAll(s, creds)
          pulledCount += got.pulled
          changed = changed || got.changed
        }
        const sent = await pushRound(s, creds, limit)
        pushedCount += sent.applied
        conflictCount += sent.conflicts || 0
        changed = changed || Boolean(sent.changed)
        if (sent.single) limit = 1
        stalls = sent.applied || sent.changed || sent.single ? 0 : stalls + 1
        if (!sent.more || stalls > 5) break
        pullFirst = Boolean(sent.pullFirst)
      }
      s.setMeta('last_sync_at', new Date().toISOString())
      s.deleteMeta('last_error')
      consecutiveErrors = 0
      pausedReason = null
      const waiting = STORE_KEYS.some((key) => !joined(s, key))
      if (changed || waiting || before !== situation()) notify({ changed, pulledCount })
      return { ok: true, pushedCount, pulledCount, conflictCount, stats: s.getStats() }
    } catch (error) {
      if (changed) notify({ changed, pulledCount })
      const message = error instanceof Error ? error.message : String(error)
      s.setMeta('last_error', message)
      if (error instanceof Refused) {
        pausedReason = error.reason
        notify({ changed: false })
        return { ok: false, paused: true, reason: pausedReason, status: error.status }
      }
      consecutiveErrors += 1
      return { ok: false, error: message, stats: s.getStats() }
    } finally {
      syncing = false
      if (syncAgain) scheduleDebouncedSync()
    }
  }

  async function fetchRemoteStatus() {
    const creds = readCreds()
    if (!creds || !creds.ok) return { ok: false, reason: creds ? creds.reason : 'no_credentials' }
    const reply = await apiJson('GET', '/api/sync/status', { creds })
    if (!reply.ok || !reply.data) return { ok: false, status: reply.status, error: reply.data?.error || 'Could not reach sync server.' }
    return { ok: true, remote: reply.data }
  }

  // --- Timers and status ---------------------------------------------------------

  const stopped = () => !running || pausedReason === 'seat_revoked' || pausedReason === 'auth_rejected'

  function nextDelayMs() {
    if (consecutiveErrors <= 0) return pollIntervalMs
    return Math.min(MAX_BACKOFF_MS, pollIntervalMs * Math.pow(2, Math.min(consecutiveErrors, 4)))
  }

  function scheduleNextPoll(delay = nextDelayMs()) {
    if (stopped()) return
    clearTimeout(pollTimer)
    pollTimer = setTimeout(async () => {
      if (stopped()) return
      await syncNow().catch((error) => console.error('[sync]', error))
      scheduleNextPoll()
    }, delay)
    pollTimer.unref?.()
  }

  function scheduleDebouncedSync() {
    if (stopped()) return
    clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      if (!stopped()) syncNow().catch((error) => console.error('[sync]', error))
    }, LOCAL_DEBOUNCE_MS)
    debounceTimer.unref?.()
  }

  function start() {
    if (running) return
    running = true
    pausedReason = null
    scheduleNextPoll(Math.min(1000, pollIntervalMs))
  }

  function stop() {
    running = false
    clearTimeout(pollTimer)
    clearTimeout(debounceTimer)
    pollTimer = null
    debounceTimer = null
  }

  /** Default true for a first or only computer; a computer that joins a company with records starts with false. */
  const getEmailSenderEnabled = () => ensureStore().getMeta('sends_scheduled_emails') !== 'false'

  function setEmailSenderEnabled(enabled) {
    const flag = Boolean(enabled)
    ensureStore().setMeta('sends_scheduled_emails', flag ? 'true' : 'false')
    return { ok: true, sendsScheduledEmails: flag }
  }

  function getStatus() {
    const creds = readCreds()
    const s = ensureStore()
    const enabled = Boolean(creds && creds.ok)
    return {
      enabled,
      running,
      syncing,
      pausedReason,
      downloading: enabled && s.getMeta('download_complete') !== '1',
      joined: Object.fromEntries(STORE_KEYS.map((key) => [key, joined(s, key)])),
      sendsScheduledEmails: getEmailSenderEnabled(),
      conflicts: s.listConflicts(),
      notShared: s.failedOps().map((op) => ({ title: titleOf(op.collection, op.entityId, op.payload), message: op.error })),
      ...s.getStats(),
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
    ingestLocalSnapshot,
    pullLocalSnapshot,
    shownInWindow,
    forgetJoin,
    resolveConflict,
    fetchRemoteStatus,
    syncNow,
    getEmailSenderEnabled,
    setEmailSenderEnabled,
    getStatus,
    start,
    stop,
    close,
  }
}

function register({ ipcMain, userDataDir, getWindows, fetchImpl, apiBaseUrl, publicKey, onDisableEmailSender, vault }) {
  const engine = createSyncEngine({
    userDataDir,
    fetchImpl,
    apiBaseUrl,
    publicKey,
    vault,
    onRemoteChange(info) {
      const windows = typeof getWindows === 'function' ? getWindows() : []
      for (const win of windows) {
        try {
          if (win && !win.isDestroyed() && win.webContents) win.webContents.send('hmc:sync-updated', info)
        } catch {
          // a closed window
        }
      }
    },
  })

  ipcMain.handle('hmc:sync-status', () => engine.getStatus())
  ipcMain.handle('hmc:sync-remote-status', () => engine.fetchRemoteStatus())
  ipcMain.handle('hmc:sync-now', () => engine.syncNow())
  /** Put a save on this computer's disk, answer the window, then share it. Sharing can fail without the save being lost. */
  const saveAndShare = (storeKey, text, options, answer) => {
    const allowBlank = Boolean(options?.allowBlank)
    const { store, ...saved } = vault.save(storeKey, text, { allowBlank, seq: Number(options?.seq) || 0 })
    answer(saved)
    if (!saved.ok || options?.share === false) return
    try {
      engine.ingestLocalSnapshot(storeKey, store, { allowBlank })
    } catch (error) {
      console.error('[sync] could not take in a save', error)
    }
  }
  ipcMain.handle('hmc:sync-local-snapshot', (_event, storeKey, text, options) => {
    let result
    saveAndShare(storeKey, text, options, (saved) => { result = saved })
    return result
  })
  ipcMain.on('hmc:records-save', (event, storeKey, text, options) => {
    saveAndShare(storeKey, text, options, (saved) => { event.returnValue = saved })
  })
  ipcMain.handle('hmc:sync-pull-snapshot', (_event, storeKey, snapshot, blankDefaults) =>
    engine.pullLocalSnapshot(storeKey, snapshot, blankDefaults))
  ipcMain.handle('hmc:sync-shown', (_event, storeKey, token, snapshot) => engine.shownInWindow(storeKey, token, snapshot))
  ipcMain.handle('hmc:sync-resolve', (_event, id, choice) => engine.resolveConflict(id, choice))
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
