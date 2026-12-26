'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const HMC = 'hmc-harvest-manager-v1'
const code = fs.readFileSync(path.join(__dirname, '..', 'dist', 'assets', 'cass.js'), 'utf8')
const hmc = (growers) => JSON.stringify({ version: 20, state: { growers: Array.from({ length: growers }, (_, i) => ({ id: `g${i}` })) } })

/** The built bundle in a window with only what it needs to start. */
function openWindow({ saved, answer = { ok: true }, disk = null }) {
  class Storage {
    constructor() { Object.defineProperty(this, 'map', { value: new Map() }) }
    getItem(key) { return this.map.has(String(key)) ? this.map.get(String(key)) : null }
    setItem(key, value) { this.map.set(String(key), String(value)) }
    removeItem(key) { this.map.delete(String(key)) }
    clear() { this.map.clear() }
  }
  const localStorage = new Storage()
  for (const [key, value] of Object.entries(saved)) localStorage.map.set(key, value)
  const nodes = []
  const node = (tag) => {
    const item = { tag, children: [], append: (...list) => item.children.push(...list), setAttribute() {}, focus() {}, remove() { item.removed = true } }
    nodes.push(item)
    return item
  }
  const seen = { on: {}, forwarded: [], reloads: 0, page: '' }
  const window = {
    localStorage,
    addEventListener(name, listener) { (seen.on[name] ||= []).push(listener) },
    location: { reload() { seen.reloads += 1 } },
    hmcDesktop: {
      recordsCheck: () => answer,
      recordsRestore: async (_keys, id) => ({ ok: true, stores: { [HMC]: hmc(id === 'a' ? 7 : 0) } }),
      syncLocalSnapshot: async (key, text, options) => { seen.forwarded.push([key, JSON.parse(text).state.growers.length, options.allowBlank]) },
    },
  }
  const document = { createElement: node, documentElement: node('html'), addEventListener() {}, querySelector: () => null, write(html) { seen.page += html } }
  if (disk) {
    const put = (key, text, options) => (disk.full || disk.refuse === key ? { ok: false, code: 'ENOSPC' } : (disk.saved.push({ key, text, ...options }), { ok: true }))
    window.hmcDesktop.recordsSave = put
    window.hmcDesktop.syncLocalSnapshot = async (...args) => put(...args)
  }
  const context = vm.createContext({ window, document, localStorage, Storage, console, setTimeout, clearTimeout, structuredClone, TextEncoder, TextDecoder, URL, navigator: {}, crypto: globalThis.crypto })
  context.globalThis = context
  let error = null
  try {
    vm.runInContext(code, context)
  } catch (thrown) {
    error = thrown
  }
  const click = (label) => nodes.find((item) => item.textContent === label).onclick()
  return { window, localStorage, nodes, seen, error, click }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('a damaged file stops the app before it opens, and nothing can be saved over it', async () => {
  const w = openWindow({
    saved: { [HMC]: '{"state":{"grow' },
    answer: { ok: false, shared: false, damaged: [{ key: HMC, reason: 'unreadable', savedCopy: '/x' }], backups: [{ id: 'a', createdAt: '2026-09-10T12:00:00Z', counts: { growers: 7, contracts: 0, loads: 0, other: 0 } }] },
  })
  assert.match(w.error.message, /did not open/)
  assert.equal(w.window.HmcCass, undefined)
  assert.match(w.seen.page, /<body><plaintext/, 'the scripts after this one turn into text and the page still has a body to draw')
  w.localStorage.setItem(HMC, hmc(0))
  w.localStorage.removeItem(HMC)
  w.localStorage.clear()
  assert.equal(w.localStorage.getItem(HMC), '{"state":{"grow')
  assert.ok(w.nodes.some((item) => item.textContent === '7 growers'))

  w.click('Open this backup')
  await wait(5)
  assert.equal(w.localStorage.getItem(HMC), hmc(7))
  assert.equal(w.seen.reloads, 1)
})

test('saves are passed on once they settle, and a blank one is asked about first', async () => {
  const w = openWindow({ saved: { [HMC]: hmc(4) } })
  assert.equal(w.error, null)
  w.localStorage.setItem(HMC, hmc(5))
  w.localStorage.setItem(HMC, hmc(6))
  await wait(130)
  assert.deepEqual(w.seen.forwarded, [[HMC, 6, false]])

  w.localStorage.setItem(HMC, hmc(0))
  w.localStorage.setItem(HMC, hmc(1))
  assert.equal(w.localStorage.getItem(HMC), hmc(6), 'the records stay while the question is open')
  w.click('Erase them')
  assert.equal(w.localStorage.getItem(HMC), hmc(1))

  const kept = openWindow({ saved: { [HMC]: hmc(4) } })
  kept.localStorage.setItem(HMC, hmc(0))
  kept.click('Keep my records')
  kept.localStorage.setItem(HMC, hmc(0))
  assert.equal(kept.localStorage.getItem(HMC), hmc(4))
  assert.equal(kept.seen.reloads, 1)

  const season = openWindow({ saved: { [HMC]: hmc(4) } })
  season.window.HmcRecords.allowBlank(() => season.localStorage.setItem(HMC, hmc(0)))
  assert.equal(season.localStorage.getItem(HMC), hmc(0))
  await wait(130)
  assert.deepEqual(season.seen.forwarded, [[HMC, 0, true]])
})

const CASS = 'hmc-cass-v1'
const addLoad = (w, ticketNumber) => () => w.window.HmcCass.updateCass((draft) => { draft.harvests.corn_silage.loads.push({ ticketNumber }) })
const tickets = (w) => Array.from(w.window.HmcCass.getCass().harvests.corn_silage.loads, (load) => load.ticketNumber)

test('a save is confirmed only once the disk has it, without waiting for the store to settle', () => {
  const disk = { full: false, saved: [] }
  const w = openWindow({ saved: { [HMC]: hmc(4) }, disk })
  assert.deepEqual({ ...w.window.HmcCass.saveRecord(addLoad(w, 'T-1')) }, { ok: true })
  const last = disk.saved.at(-1)
  assert.deepEqual([last.key, last.share], [CASS, true])
  assert.equal(JSON.parse(last.text).harvests.corn_silage.loads.at(-1).ticketNumber, 'T-1')
})

test('a save the disk refuses says so and is taken back, and works once there is room', () => {
  const disk = { full: false, saved: [] }
  const w = openWindow({ saved: { [HMC]: hmc(4) }, disk })
  w.window.HmcCass.saveRecord(addLoad(w, 'T-1'))
  disk.full = true
  const refused = w.window.HmcCass.saveRecord(addLoad(w, 'T-2'))
  assert.equal(refused.ok, false)
  assert.match(refused.message, /^Not saved\. The disk of this computer is full\./)
  assert.deepEqual(tickets(w), ['T-1'])
  const leave = { preventDefault() { leave.held = true } }
  for (const listener of w.seen.on.beforeunload) listener(leave)
  assert.equal(leave.held, undefined, 'nothing is unsaved, so the window can close')
  disk.full = false
  assert.equal(w.window.HmcCass.saveRecord(addLoad(w, 'T-2')).ok, true)
  assert.deepEqual(tickets(w), ['T-1', 'T-2'])
})

test('a load the disk took is saved, although another change is still waiting for the disk', () => {
  const disk = { full: false, refuse: HMC, saved: [] }
  const w = openWindow({ saved: { [HMC]: hmc(4) }, disk })
  w.localStorage.setItem(HMC, hmc(5))
  assert.equal(w.window.HmcCass.saveRecord(addLoad(w, 'T-1')).ok, true)
  assert.deepEqual(tickets(w), ['T-1'])
  disk.refuse = CASS
  assert.equal(w.window.HmcCass.saveRecord(addLoad(w, 'T-2')).ok, false)
  assert.deepEqual(tickets(w), ['T-1'])
})

test('a change saved by itself that the disk refuses keeps the window open and is saved later', async () => {
  const disk = { full: true, saved: [] }
  const w = openWindow({ saved: { [HMC]: hmc(4) }, disk })
  w.localStorage.setItem(HMC, hmc(5))
  await wait(130)
  assert.equal(w.localStorage.getItem(HMC), hmc(5))
  const leave = { preventDefault() { leave.held = true } }
  for (const listener of w.seen.on.beforeunload) listener(leave)
  assert.equal(leave.held, true)
  disk.full = false
  await wait(5200)
  assert.equal(disk.saved.at(-1).text, hmc(5))
})

test('full window storage does not lose a save: the app reads its own copy and the disk has it', () => {
  const disk = { full: false, saved: [] }
  const w = openWindow({ saved: { [HMC]: hmc(4) }, disk })
  w.localStorage.map.set = () => { throw new Error('QuotaExceededError') }
  w.localStorage.setItem(HMC, hmc(5))
  assert.equal(w.localStorage.getItem(HMC), hmc(5))
  for (const listener of w.seen.on.pagehide) listener()
  assert.equal(disk.saved.at(-1).text, hmc(5))
})

test('the newer copy on the disk opens in place of the one the window kept', () => {
  const w = openWindow({ saved: { [HMC]: hmc(4) }, answer: { ok: true, texts: { [HMC]: hmc(6) }, seqs: { [HMC]: 9 } } })
  assert.equal(w.localStorage.getItem(HMC), hmc(6))
  assert.equal(w.localStorage.map.get(HMC), hmc(6))
})

test('a second copy of the app closes before it opens any records', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  const lock = main.indexOf('requestSingleInstanceLock()')
  assert.ok(lock > main.indexOf("app.setPath('userData'"), 'the lock is per data folder')
  assert.ok(lock < main.indexOf('createRecordVault('))
  assert.match(main, /app\.on\('second-instance'/)
})
