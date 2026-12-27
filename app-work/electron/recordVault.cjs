/**
 * Keeps the company's saved records from being lost on this computer.
 *
 * - `records/` has the records themselves, written and flushed before the app
 *   says "Saved" (recordFiles.cjs).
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
const { createRecordFiles } = require('./recordFiles.cjs')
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
  const files = createRecordFiles({ userDataDir: root })
  /** Stores whose newest save is not on the disk. */
  const failing = new Set()
  /** The number of the save each store opened with. */
  const numbers = {}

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

  function tryBackup(action) {
    try {
      action()
    } catch (error) {
      console.error('[record-vault] could not write the backup', error)
    }
  }

  function flush() {
    clearTimeout(timer)
    timer = null
    if (last) write('latest.json', last)
  }

  /**
   * A save the window made. A blank one over real records is refused unless a person asked for it.
   * `ok` means it is on the disk.
   * @returns {{ ok: boolean, store?: object, reason?: string, code?: string }}
   */
  function save(key, raw, options = {}) {
    let result
    try {
      result = put(key, raw, options)
    } catch (error) {
      console.error('[record-vault] could not save the records', error)
      result = { ok: false, reason: 'disk', code: String(error?.code || '') }
    }
    if (result.ok) failing.delete(key)
    else failing.add(key)
    return result
  }

  function put(key, raw, { allowBlank = false, seq = 0 }) {
    if (!KEYS.includes(key)) return { ok: false, reason: 'unknown' }
    const store = readStore(key, raw)
    if (!store) return { ok: false, reason: 'unreadable' }
    const before = lastGood()[key]
    if (before && total(countCore(key, before)) > 1 && total(countCore(key, store)) === 0) {
      if (!allowBlank) return { ok: false, reason: 'blank' }
      backupBefore('clearing')
    }
    files.write(key, raw, seq)
    last = { ...lastGood(), [key]: store }
    if (!timer) {
      timer = setTimeout(() => tryBackup(flush), LATEST_DELAY_MS)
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

  /** The copy is a help, not a condition: without room for it, the damaged file is still not written over. */
  function tryKeepDamaged(key, raw) {
    try {
      return keepDamaged(key, raw)
    } catch (error) {
      console.error('[record-vault] could not copy the damaged records', error)
      return ''
    }
  }

  /** The newer of the two places a store is saved in: its file, or the window's own storage, which can lag behind. */
  function newest(key, inWindow, mark) {
    const file = files.read(key)
    const usable = inWindow !== null && readStore(key, inWindow)
    if (file.text !== null && (!usable || file.seq > mark)) {
      if (inWindow !== null && !usable) tryKeepDamaged(key, inWindow)
      return { raw: file.text, seq: Math.max(file.seq, mark), damaged: file.damaged, bad: file.bad }
    }
    return { raw: inWindow, seq: Math.max(file.seq, mark), damaged: file.damaged, bad: file.bad }
  }

  /**
   * Called before the app opens with the text of each store in the window's own
   * storage, and the number of the save each is from. `texts` is what to open with.
   */
  function check(raws, marks) {
    const good = lastGood()
    const damaged = []
    const stores = {}
    const texts = {}
    const seqs = {}
    for (const key of KEYS) {
      const found = newest(key, typeof raws?.[key] === 'string' ? raws[key] : null, Number(marks?.[key]) || 0)
      const { raw } = found
      seqs[key] = found.seq
      numbers[key] = found.seq
      if (raw !== null && raw !== raws?.[key]) texts[key] = raw
      const store = raw === null ? null : readStore(key, raw)
      const had = good[key] ? total(countCore(key, good[key])) : 0
      if (found.damaged) {
        // What could still be read may be behind, so it is offered with the backups and not opened by itself.
        if (store) tryBackup(() => backupBefore('recovery', { [key]: store }))
        const copies = found.bad.map((data) => tryKeepDamaged(key, data))
        damaged.push({ key, reason: 'unreadable', savedCopy: copies[0] || '' })
      } else if (raw !== null && !store) damaged.push({ key, reason: 'unreadable', savedCopy: tryKeepDamaged(key, raw) })
      else if (!store && had > 0) damaged.push({ key, reason: 'missing', savedCopy: '' })
      else if (store && had > 1 && total(countCore(key, store)) === 0) damaged.push({ key, reason: 'blank', savedCopy: tryKeepDamaged(key, raw) })
      else if (store) stores[key] = store
    }
    if (damaged.length) return { ok: false, damaged, backups: list(damaged.map((item) => item.key)) }
    if (Object.keys(stores).length) {
      last = { ...good, ...stores }
      tryBackup(() => {
        const today = `records-${localDay(now())}.json`
        if (!fs.existsSync(fileOf(today)) && KEYS.some((key) => last[key] && total(countCore(key, last[key])))) {
          write(today, last)
          prune(/^records-/, KEEP_DAILY)
        }
        flush()
      })
    }
    return { ok: true, texts, seqs }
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
      if (stores[key]) {
        // Grower portal PINs are gone from the app, and an old backup can still have them.
        if (stores[key].state?.portalPinVault) stores[key].state.portalPinVault = {}
        files.write(key, JSON.stringify(stores[key]), (numbers[key] || files.read(key).seq) + 1)
        next[key] = stores[key]
      } else {
        files.remove(key)
        delete next[key]
      }
    }
    last = next
    flush()
  }

  return { save, check, list, open, settle, backupBefore, flush, stores: lastGood, isBehind: () => failing.size > 0 }
}

function register({ ipcMain, dialog, vault, getWindow, onReplaced, isShared }) {
  ipcMain.on('hmc:records-check', (event, raws, marks) => {
    try {
      event.returnValue = { ...vault.check(raws, marks), shared: Boolean(isShared()) }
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
