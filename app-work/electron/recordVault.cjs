/**
 * Keeps the company's saved records from being lost on this computer.
 *
 * - `record-backups/latest.json` follows every good save, a few seconds behind.
 * - `record-backups/records-<date>.json` is made once a day, before that day's
 *   work, and one more is made before a first sync, an import or a clear.
 * - A saved file that can't be read, is gone or went blank is copied to
 *   `damaged-records/` and never written over. The window then offers these
 *   backups instead of opening (src/cass/recordGate.js).
 *
 * A backup has the company export format, so "Import company data" reads it too.
 */
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const companyMove = require('./companyMove.cjs')
const { CASS_STORE_KEY, HMC_STORE_KEY, countCore, readStore, totalCore: total } = require('./recordCounts.cjs')

const KEYS = [HMC_STORE_KEY, CASS_STORE_KEY]
const KEEP_DAILY = 30
const KEEP_NAMED = 20
const LATEST_DELAY_MS = 2000
const NAME = /^(?:latest|records-\d{4}-\d{2}-\d{2}|before-[a-z-]+-[\dT-]+Z?)\.json$/

function localDay(now) {
  const two = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeFileSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

function createRecordVault({ userDataDir, now = () => new Date() }) {
  const root = () => (typeof userDataDir === 'function' ? userDataDir() : userDataDir)
  const backups = () => path.join(root(), 'record-backups')
  const fileOf = (name) => path.join(backups(), name)
  /** The last good save of each store. */
  let last = null
  let timer = null

  function readBackup(file) {
    try {
      const payload = JSON.parse(fs.readFileSync(file, 'utf8'))
      const stores = {}
      for (const key of KEYS) {
        const store = payload.stores?.[key]
        const parsed = typeof store === 'string' ? readStore(key, store) : readStore(key, JSON.stringify(store ?? null))
        if (parsed) stores[key] = parsed
      }
      return { stores, createdAt: payload.createdAt || '' }
    } catch {
      return null
    }
  }

  function lastGood() {
    if (!last) last = readBackup(fileOf('latest.json'))?.stores || {}
    return last
  }

  function write(name, stores) {
    const payload = { ...companyMove.buildExport({ stores }), createdAt: now().toISOString() }
    writeAtomic(fileOf(name), JSON.stringify(payload))
    return fileOf(name)
  }

  function names() {
    try {
      return fs.readdirSync(backups()).filter((name) => NAME.test(name))
    } catch {
      return []
    }
  }

  function prune(pattern, keep) {
    const aged = names().filter((name) => pattern.test(name)).map((name) => ({ name, at: fs.statSync(fileOf(name)).mtimeMs }))
    for (const { name } of aged.sort((a, b) => b.at - a.at).slice(keep)) fs.rmSync(fileOf(name), { force: true })
  }

  /** A dated copy made before something that changes a lot at once. Throws when it can't be written. */
  function backupBefore(what, stores = {}) {
    const copy = { ...lastGood(), ...stores }
    if (!KEYS.some((key) => copy[key] && total(countCore(key, copy[key])))) return ''
    const file = write(`before-${what}-${now().toISOString().replace(/[:.]/g, '-')}.json`, copy)
    prune(/^before-/, KEEP_NAMED)
    return file
  }

  function flush() {
    clearTimeout(timer)
    timer = null
    if (last) write('latest.json', last)
  }

  /**
   * A save the window made. A blank one over real records is refused unless a person asked for it.
   * @returns {{ ok: boolean, store?: object, reason?: string }}
   */
  function save(key, raw, { allowBlank = false } = {}) {
    if (!KEYS.includes(key)) return { ok: false, reason: 'unknown' }
    const store = readStore(key, raw)
    if (!store) return { ok: false, reason: 'unreadable' }
    const before = lastGood()[key]
    if (before && total(countCore(key, before)) > 1 && total(countCore(key, store)) === 0) {
      if (!allowBlank) return { ok: false, reason: 'blank' }
      backupBefore('clearing')
    }
    last = { ...lastGood(), [key]: store }
    if (!timer) {
      timer = setTimeout(() => {
        try {
          flush()
        } catch (error) {
          console.error('[record-vault] could not write the backup', error)
        }
      }, LATEST_DELAY_MS)
      timer.unref?.()
    }
    return { ok: true, store }
  }

  function keepDamaged(key, raw) {
    const dir = path.join(root(), 'damaged-records')
    const mark = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12)
    fs.mkdirSync(dir, { recursive: true })
    const known = fs.readdirSync(dir).find((name) => name.startsWith(key) && name.includes(mark))
    const file = path.join(dir, known || `${key}-${now().toISOString().replace(/[:.]/g, '-')}-${mark}.txt`)
    if (!known) writeAtomic(file, raw)
    return file
  }

  /** Called with the saved text of each store before the app opens. */
  function check(raws) {
    const good = lastGood()
    const damaged = []
    const stores = {}
    for (const key of KEYS) {
      const raw = typeof raws?.[key] === 'string' ? raws[key] : null
      const store = raw === null ? null : readStore(key, raw)
      const had = good[key] ? total(countCore(key, good[key])) : 0
      if (raw !== null && !store) damaged.push({ key, reason: 'unreadable', savedCopy: keepDamaged(key, raw) })
      else if (!store && had > 0) damaged.push({ key, reason: 'missing', savedCopy: '' })
      else if (store && had > 1 && total(countCore(key, store)) === 0) damaged.push({ key, reason: 'blank', savedCopy: keepDamaged(key, raw) })
      else if (store) stores[key] = store
    }
    if (damaged.length) return { ok: false, damaged, backups: list(damaged.map((item) => item.key)) }
    if (Object.keys(stores).length) {
      last = { ...good, ...stores }
      const today = `records-${localDay(now())}.json`
      if (!fs.existsSync(fileOf(today)) && KEYS.some((key) => last[key] && total(countCore(key, last[key])))) {
        write(today, last)
        prune(/^records-/, KEEP_DAILY)
      }
      flush()
    }
    return { ok: true }
  }

  /** Backups that hold records for any of these stores, newest first. */
  function list(keys = KEYS) {
    const out = []
    for (const name of names()) {
      const backup = readBackup(fileOf(name))
      if (!backup) continue
      const counts = { growers: 0, contracts: 0, loads: 0, other: 0 }
      for (const key of keys) {
        if (!backup.stores[key]) continue
        const found = countCore(key, backup.stores[key])
        for (const part of Object.keys(counts)) counts[part] += found[part]
      }
      if (total(counts)) out.push({ id: name, createdAt: backup.createdAt, counts })
    }
    return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }

  /** The stores of a listed backup, or of a file a person chose. */
  function open(idOrFile, { chosen = false } = {}) {
    if (!chosen && !NAME.test(String(idOrFile))) return null
    const backup = readBackup(chosen ? idOrFile : fileOf(idOrFile))
    return backup && KEYS.some((key) => backup.stores[key]) ? backup.stores : null
  }

  /** After a person chose what to open with: `stores[key]` when it was restored, nothing when it starts empty. */
  function settle(keys, stores = {}) {
    backupBefore('recovery')
    const next = { ...lastGood() }
    for (const key of keys) {
      if (stores[key]) next[key] = stores[key]
      else delete next[key]
    }
    last = next
    flush()
  }

  return { save, check, list, open, settle, backupBefore, flush, stores: lastGood }
}

function register({ ipcMain, dialog, vault, getWindow, onReplaced, isShared }) {
  ipcMain.on('hmc:records-check', (event, raws) => {
    try {
      event.returnValue = { ...vault.check(raws), shared: Boolean(isShared()) }
    } catch (error) {
      console.error('[record-vault]', error)
      event.returnValue = { ok: true, error: String((error && error.message) || error) }
    }
  })
  const restore = (keys, stores) => {
    const found = KEYS.filter((key) => (keys || []).includes(key) && stores?.[key])
    if (!found.length) return { ok: false, message: 'That file has no backup of these records.' }
    vault.settle(found, stores)
    onReplaced(found)
    return { ok: true, stores: Object.fromEntries(found.map((key) => [key, JSON.stringify(stores[key])])) }
  }
  ipcMain.handle('hmc:records-restore', (_event, keys, id) => restore(keys, vault.open(id)))
  ipcMain.handle('hmc:records-restore-file', async (_event, keys) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: 'Choose a backup or company export',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (canceled || !filePaths?.[0]) return { ok: false, cancelled: true }
    return restore(keys, vault.open(filePaths[0], { chosen: true }))
  })
  ipcMain.handle('hmc:records-start-empty', (_event, keys) => {
    const found = KEYS.filter((key) => (keys || []).includes(key))
    vault.settle(found)
    onReplaced(found)
    return { ok: true }
  })
}

module.exports = { KEYS, createRecordVault, register }
