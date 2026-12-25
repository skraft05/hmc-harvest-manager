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
function openWindow({ saved, answer = { ok: true } }) {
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
  const seen = { forwarded: [], reloads: 0, page: '' }
  const window = {
    localStorage,
    addEventListener() {},
    location: { reload() { seen.reloads += 1 } },
    hmcDesktop: {
      recordsCheck: () => answer,
      recordsRestore: async (_keys, id) => ({ ok: true, stores: { [HMC]: hmc(id === 'a' ? 7 : 0) } }),
      syncLocalSnapshot: async (key, text, options) => { seen.forwarded.push([key, JSON.parse(text).state.growers.length, options.allowBlank]) },
    },
  }
  const document = { createElement: node, documentElement: node('html'), addEventListener() {}, querySelector: () => null, write(html) { seen.page += html } }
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
