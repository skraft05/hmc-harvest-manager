/**
 * Stands between the app and its two saved stores. It is the first thing the
 * window runs.
 *
 * - Before anything opens, the saved text is checked. When it can't be read, is
 *   gone or went blank, nothing else runs, nothing is written over it, and the
 *   person picks a backup (electron/recordVault.cjs).
 * - A save that would leave the company blank stops and asks first.
 * - Every accepted save goes to the main process, for the backups and for the
 *   company's other computers.
 */
import Counts from '../../electron/recordCounts.cjs'

const { CASS_STORE_KEY, HMC_STORE_KEY, countCore, readStore, totalCore } = Counts
const KEYS = [HMC_STORE_KEY, CASS_STORE_KEY]
const FORWARD_MS = 100

const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
const canGuard = Boolean(desk && typeof desk.recordsCheck === 'function' && typeof Storage === 'function')
const write = canGuard ? Storage.prototype.setItem : null
const remove = canGuard ? Storage.prototype.removeItem : null

/** What each store last held: how many records, and how long its text was. */
const held = new Map()
const waiting = new Map()
let timer = 0
let blankAllowed = false
let closed = false
let question = null

const coreOf = (key, text) => {
  const store = readStore(key, text)
  return store ? totalCore(countCore(key, store)) : 0
}

/** Send the saves made so far to the main process. */
export function flushSaves() {
  clearTimeout(timer)
  timer = 0
  for (const [key, save] of waiting) {
    desk.syncLocalSnapshot(key, save.text, { allowBlank: save.allowBlank })
      .catch((error) => console.error('[records] could not pass on a save', error))
  }
  waiting.clear()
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
  write.call(window.localStorage, key, text)
  const last = held.get(key)
  held.set(key, { core: last && text.length === last.length ? last.core : coreOf(key, text), length: text.length })
  waiting.set(key, { text, allowBlank: blankAllowed || Boolean(waiting.get(key)?.allowBlank) })
  if (!timer) timer = setTimeout(flushSaves, FORWARD_MS)
}

function save(key, text) {
  if (closed) return
  if (question?.key === key) {
    question.text = text
    return
  }
  const last = held.get(key)
  if (!blankAllowed && last && last.core > 1 && text.length < last.length && coreOf(key, text) === 0) {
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
  // The app never removes a whole store. Nothing else may either.
  Storage.prototype.removeItem = function removeItem(key) {
    if (this === window.localStorage && KEYS.includes(String(key))) return
    remove.call(this, key)
  }
  Storage.prototype.clear = function clear() {
    for (const key of Object.keys(this)) this.removeItem(key)
  }
  window.addEventListener('pagehide', flushSaves)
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
  const found = desk.recordsCheck(raws)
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
  for (const key of KEYS) if (raws[key]) held.set(key, { core: coreOf(key, raws[key]), length: raws[key].length })
}
