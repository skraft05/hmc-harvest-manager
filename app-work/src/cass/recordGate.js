/**
 * Stands between the app and its two saved stores. It is the first thing the
 * window runs.
 *
 * - Before anything opens, the saved text is checked. When it can't be read, is
 *   gone or went blank, nothing else runs, nothing is written over it, and the
 *   person picks a backup (electron/recordVault.cjs).
 * - A save that would leave the company blank stops and asks first.
 * - Every accepted save goes to the main process, which puts it on the disk
 *   (electron/recordFiles.cjs) and shares it with the company's other computers.
 *   The window's own storage is a second copy: it reaches the disk late, and it
 *   can be full.
 * - `saveNow` answers whether everything is on the disk. "Saved" waits for it.
 */
import Counts from '../../electron/recordCounts.cjs'

const { CASS_STORE_KEY, HMC_STORE_KEY, countCore, readStore, totalCore } = Counts
const KEYS = [HMC_STORE_KEY, CASS_STORE_KEY]
const MARKS_KEY = 'hmc-record-marks'
const FORWARD_MS = 100
const RETRY_MS = 5000

const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
const canGuard = Boolean(desk && typeof desk.recordsCheck === 'function' && typeof Storage === 'function')
const write = canGuard ? Storage.prototype.setItem : null
const remove = canGuard ? Storage.prototype.removeItem : null
const read = canGuard ? Storage.prototype.getItem : null

/**
 * What each store holds: its text, how many records are in it, and the number of its save.
 * `sent` and `onDisk` are the last save handed to the main process and the last one it has on the disk.
 */
const held = new Map()
/** The number of the save in the window's own storage, per store. */
const marks = {}
const beforeSaving = new Set()
const listeners = new Set()
let problem = null
let sending = 0
let timer = 0
let blankAllowed = false
let closed = false
let question = null

const coreOf = (key, text) => {
  const store = readStore(key, text)
  return store ? totalCore(countCore(key, store)) : 0
}

/** Called right before `saveNow`, for a store that waits a moment before it writes. */
export const onSaveNow = (write) => beforeSaving.add(write)

export function subscribeSaves(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Why the last changes are not on the disk and what to do, without a period at the end, or null when they are. */
export const getSaveProblem = () => problem

const FULL = 'The disk of this computer is full. Free up some space'
const REFUSED = 'This computer does not let the app write to its records folder. Ask whoever looks after this computer'
const OTHER = 'The disk of this computer did not take the change. Check the disk'
const WHY = {
  ENOSPC: FULL,
  EDQUOT: FULL,
  EROFS: REFUSED,
  EACCES: REFUSED,
  EPERM: REFUSED,
}

function settle(store, seq, result) {
  if (result?.ok === false && seq > store.onDisk) {
    store.failed = WHY[result.code] || OTHER
    store.sent = Math.min(store.sent, store.onDisk)
  } else if (seq > store.onDisk) {
    store.onDisk = seq
    store.failed = ''
    if (store.seq === seq) store.allowBlank = false
  }
  const now = [...held.values()].find((item) => item.failed)?.failed || null
  if (now && !timer) timer = setTimeout(flushSaves, RETRY_MS)
  if (now === problem) return
  problem = now
  for (const listener of listeners) listener()
}

const optionsOf = (store, share) => ({ allowBlank: store.allowBlank, seq: store.seq, share })

/** Send the saves made so far to the main process. One round at a time, so a slow disk is not given more than it can take. */
export function flushSaves() {
  clearTimeout(timer)
  timer = 0
  if (sending) return
  for (const [key, store] of held) {
    if (store.sent >= store.seq) continue
    const { seq } = store
    store.sent = store.seq
    sending += 1
    desk.syncLocalSnapshot(key, store.text, optionsOf(store, true))
      .catch((error) => {
        console.error('[records] could not pass on a save', error)
        return { ok: false }
      })
      .then((result) => {
        sending -= 1
        settle(store, seq, result)
        if (!sending && !timer && [...held.values()].some((item) => item.sent < item.seq)) flushSaves()
      })
  }
}

/**
 * Put everything on the disk now, and wait for it.
 * `unshared` names a store that must not be compared with the shared records yet.
 * @returns {{ ok: boolean, message?: string }}
 */
export function saveNow({ unshared } = {}) {
  if (!canGuard || typeof desk.recordsSave !== 'function') return { ok: true }
  for (const write of beforeSaving) write()
  for (const [key, store] of held) {
    if (store.onDisk >= store.seq) continue
    const { seq } = store
    store.sent = store.seq
    let result
    try {
      result = desk.recordsSave(key, store.text, optionsOf(store, key !== unshared))
    } catch (error) {
      console.error('[records] could not save', error)
      result = { ok: false }
    }
    settle(store, seq, result)
  }
  return problem ? { ok: false, message: problem } : { ok: true }
}

/**
 * Before a change that is taken back when it can't be saved.
 * - `problem()`, after the change and `saveNow`: why the change is not on the disk, or ''.
 *   Another store that is still waiting for the disk is not this change's problem.
 * - `takenBack()`, after it was taken back: what the disk already had counts as saved again,
 *   although the app may write the same records in other words than the file has.
 */
export function savePoint() {
  for (const write of beforeSaving) write()
  const before = new Map(KEYS.map((key) => [key, { seq: held.get(key)?.seq || 0, onDisk: held.get(key)?.onDisk || 0 }]))
  return {
    problem() {
      const failed = [...held].find(([key, store]) => store.failed && store.seq > before.get(key).seq)
      return failed ? failed[1].failed : ''
    },
    takenBack() {
      for (const [key, { seq, onDisk }] of before) {
        const store = held.get(key)
        if (!store || onDisk < seq || store.onDisk !== onDisk) continue
        store.sent = store.seq
        settle(store, store.seq, { ok: true })
      }
      saveNow()
    },
  }
}

/** Run `change`, whose saves may leave a store blank because a person or another computer cleared it. */
export function allowBlank(change) {
  const before = blankAllowed
  blankAllowed = true
  try {
    return change()
  } finally {
    blankAllowed = before
  }
}

function accept(key, text) {
  if (!held.has(key)) held.set(key, { text: '', core: 0, seq: 0, sent: 0, onDisk: 0, allowBlank: false, failed: '' })
  const store = held.get(key)
  if (text.length !== store.text.length) store.core = coreOf(key, text)
  store.text = text
  store.seq += 1
  store.allowBlank ||= blankAllowed
  keepInWindow(key, store)
  if (!timer) timer = setTimeout(flushSaves, FORWARD_MS)
}

function keepInWindow(key, store) {
  try {
    write.call(window.localStorage, key, store.text)
    marks[key] = store.seq
    write.call(window.localStorage, MARKS_KEY, JSON.stringify(marks))
  } catch (error) {
    console.error('[records] the window storage is full; the records are kept on the disk only', error)
  }
}

function save(key, text) {
  if (closed) return
  if (question?.key === key) {
    question.text = text
    return
  }
  const last = held.get(key)
  if (!blankAllowed && last && last.core > 1 && text.length < last.text.length && coreOf(key, text) === 0) {
    askAboutBlank(key, text)
    return
  }
  accept(key, text)
}

function guardStorage() {
  Storage.prototype.setItem = function setItem(key, value) {
    if (this === window.localStorage && KEYS.includes(String(key))) save(String(key), String(value))
    else write.call(this, key, value)
  }
  Storage.prototype.getItem = function getItem(key) {
    if (this === window.localStorage && held.has(String(key))) return held.get(String(key)).text
    return read.call(this, key)
  }
  // The app never removes a whole store. Nothing else may either.
  Storage.prototype.removeItem = function removeItem(key) {
    if (this === window.localStorage && KEYS.includes(String(key))) return
    remove.call(this, key)
  }
  Storage.prototype.clear = function clear() {
    for (const key of Object.keys(this)) this.removeItem(key)
  }
  window.addEventListener('pagehide', () => saveNow())
  window.addEventListener('beforeunload', (event) => {
    if (closed || saveNow().ok) return
    event.preventDefault()
    event.returnValue = ''
  })
}

// --- Plain page elements: React is not there yet when these are needed ----------

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function sheet(title, ...children) {
  const heading = el('h1', { id: 'hmc-records-title', textContent: title })
  const box = el('div', { className: 'hmc-records-box' }, heading, ...children)
  box.setAttribute('role', 'alertdialog')
  box.setAttribute('aria-modal', 'true')
  box.setAttribute('aria-labelledby', heading.id)
  const cover = el('div', { className: 'hmc-records' }, el('style', { textContent: STYLE }), box)
  document.documentElement.append(cover)
  return cover
}

const STYLE = `
.hmc-records { position: fixed; inset: 0; z-index: 2147483000; overflow: auto; padding: 48px 20px; background: #eef2ea; color: #1c3520; font: 15px/1.5 "DM Sans", system-ui, sans-serif; }
.hmc-records-box { box-sizing: border-box; max-width: 660px; margin: 0 auto; padding: 28px 32px; border: 1px solid #c7d9c2; border-radius: 12px; background: #fff; }
.hmc-records h1 { margin: 0 0 10px; font-size: 24px; line-height: 1.25; }
.hmc-records h2 { margin: 22px 0 8px; font-size: 16px; }
.hmc-records p { margin: 0 0 10px; }
.hmc-records code { font-size: 12.5px; word-break: break-all; }
.hmc-records ul { list-style: none; margin: 0; padding: 0; max-height: 292px; overflow: auto; border: 1px solid #dbe5d7; border-radius: 8px; }
.hmc-records li { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 14px; }
.hmc-records li + li { border-top: 1px solid #dbe5d7; }
.hmc-records small { display: block; color: #485947; }
.hmc-records button { flex: none; padding: 8px 14px; border: 1px solid #9db596; border-radius: 7px; background: #fff; color: #1c3520; font: inherit; font-weight: 600; cursor: pointer; }
.hmc-records button:hover { background: #edf5ea; }
.hmc-records button.main { border-color: #1d4d2a; background: #1d4d2a; color: #fff; }
.hmc-records button.main:hover { background: #163d21; }
.hmc-records button.danger { border-color: #a33; color: #841e1e; }
.hmc-records button:disabled { opacity: .55; cursor: default; }
.hmc-records button:focus-visible { outline: 3px solid #7fae72; outline-offset: 2px; }
.hmc-records .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
.hmc-records .problem { color: #841e1e; font-weight: 600; }
`

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

function countText(counts) {
  const parts = [[counts.growers, 'grower'], [counts.contracts, 'contract'], [counts.loads, 'load'], [counts.other, 'field or sale record']]
  return parts.filter(([n]) => n).map(([n, word]) => plural(n, word)).join(', ')
}

function whenText(iso) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? 'Date unknown' : date.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function askAboutBlank(key, text) {
  const { core } = held.get(key)
  question = { key, text }
  const keep = el('button', { type: 'button', className: 'main', textContent: 'Keep my records' })
  const erase = el('button', { type: 'button', className: 'danger', textContent: 'Erase them' })
  const cover = sheet(
    'This would erase your records',
    el('p', { textContent: `The app was about to save an empty company over ${plural(core, 'saved record')} (growers, contracts, loads, fields and sales). Nothing has been erased.` }),
    el('p', { textContent: 'If you erase them, a backup is saved first, and they are erased on the company’s other computers too.' }),
    el('div', { className: 'actions' }, keep, erase),
  )
  keep.onclick = () => {
    closed = true
    window.location.reload()
  }
  erase.onclick = () => {
    const latest = question.text
    question = null
    cover.remove()
    allowBlank(() => accept(key, latest))
  }
  keep.focus()
}

const REASONS = {
  unreadable: 'The saved records file is damaged and can’t be read.',
  missing: 'The saved records are missing from this computer.',
  blank: 'The saved records are empty, but this computer had records the last time it was open.',
}

function offerRecovery({ damaged, backups, shared }) {
  const keys = damaged.map((item) => item.key)
  const copies = damaged.map((item) => item.savedCopy).filter(Boolean)
  const problem = el('p', { className: 'problem' })
  problem.setAttribute('role', 'alert')
  const buttons = []
  const button = (props) => {
    const node = el('button', { type: 'button', ...props })
    buttons.push(node)
    return node
  }

  async function run(action) {
    problem.textContent = ''
    for (const node of buttons) node.disabled = true
    try {
      const result = await action()
      if (result?.ok) {
        for (const key of keys) {
          if (result.stores?.[key]) write.call(window.localStorage, key, result.stores[key])
          else if (!result.stores) remove.call(window.localStorage, key)
        }
        window.location.reload()
        return
      }
      if (result?.message) problem.textContent = result.message
    } catch (error) {
      problem.textContent = `That did not work: ${error.message}`
    }
    for (const node of buttons) node.disabled = false
  }

  const list = el('ul')
  backups.forEach((backup, n) => {
    const open = button({ className: n ? '' : 'main', textContent: 'Open this backup' })
    open.onclick = () => run(() => desk.recordsRestore(keys, backup.id))
    list.append(el('li', {}, el('div', {}, el('strong', { textContent: whenText(backup.createdAt) }), el('small', { textContent: countText(backup.counts) })), open))
  })

  const file = button({ textContent: 'Choose a backup file…' })
  file.onclick = () => run(() => desk.recordsRestoreFile(keys))
  const empty = button({ textContent: 'Open without these records' })
  empty.onclick = () => {
    if (empty.className !== 'danger') {
      empty.className = 'danger'
      empty.textContent = 'Yes, open with no records'
      return
    }
    run(() => desk.recordsStartEmpty(keys))
  }

  const reasons = [...new Set(damaged.map((item) => REASONS[item.reason]))]
  sheet(
    'Your records did not open',
    el('p', { textContent: `${reasons.join(' ')} The app stopped so nothing is saved over them.` }),
    ...copies.map((copy) => el('p', {}, 'A copy of the file as it was found: ', el('code', { textContent: copy }))),
    el('h2', { textContent: backups.length ? 'Open a backup' : 'No backup was found on this computer' }),
    ...(backups.length ? [list] : []),
    ...(shared ? [el('p', { style: 'margin-top: 12px', textContent: 'This computer shares records with the company’s other computers. Newer shared records are added after it opens.' })] : []),
    problem,
    el('div', { className: 'actions' }, file, empty),
  )
  document.title = 'Your records did not open'
  buttons[0].focus()
}

if (canGuard) {
  const raws = Object.fromEntries(KEYS.map((key) => [key, window.localStorage.getItem(key)]))
  try {
    Object.assign(marks, JSON.parse(window.localStorage.getItem(MARKS_KEY)))
  } catch {
    // Without its number, a store counts as older than the file on the disk.
  }
  const found = desk.recordsCheck(raws, { ...marks })
  guardStorage()
  window.HmcRecords = { allowBlank }
  if (found && found.ok === false) {
    closed = true
    // Everything after this script, the rest of the app included, becomes hidden text
    // that never runs. window.stop() would leave a page the window never draws.
    document.write('</head><body><plaintext hidden>')
    offerRecovery(found)
    throw new Error('The saved records did not open. Waiting for a person to choose a backup.')
  }
  for (const key of KEYS) {
    const text = found?.texts?.[key] ?? raws[key]
    if (!text) continue
    const seq = Math.max(found?.seqs?.[key] || 0, marks[key] || 0)
    held.set(key, { text, core: coreOf(key, text), seq, sent: seq, onDisk: seq, allowBlank: false, failed: '' })
    if (text !== raws[key]) keepInWindow(key, held.get(key))
  }
}
