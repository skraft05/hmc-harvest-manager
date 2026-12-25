'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const M = require('../src/cass/cassMath.cjs')
const R = require('../src/cass/hmcRules.cjs')
const T = require('../src/cass/auditTrace.cjs')
const L = require('../src/cass/priceLock.cjs')
const Settled = require('../src/cass/hmcSettled.cjs')
const Iif = require('../src/cass/quickbooksIif.cjs')
const Audit = require('../src/cass/auditChecks.cjs')

const dist = path.join(__dirname, '../dist')
const main = fs.readFileSync(path.join(dist, 'assets', fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]

let shipped
/** The load math and sheets the app ships, from its shared chunk. */
async function app() {
  if (shipped) return shipped
  if (!globalThis.document) globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) }
  const file = path.join(dist, 'assets', chunkName)
  const source = fs.readFileSync(file, 'utf8')
  const mod = await import(pathToFileURL(file).href)
  const get = (name) => mod[source.match(new RegExp(`[{,]${name} as (\\w+)[,}]`))[1]]
  const calc = main.match(/(\w+)\(\{testedBushelWeight:n\.testedBushelWeight/)[1]
  const from = main.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1].split(',').map((pair) => pair.trim().split(' as ')).find(([, as]) => as === calc)[0]
  shipped = { calculateLoad: mod[from], rows: get('It'), totals: get('Lt'), settings: get('Ct'), loadSheet: get('Zt'), settlementSheet: get('an') }
  return shipped
}

// Made-up grower, contract and loads throughout.
const grower = { id: 'g1', name: 'Test Grower' }
const contract = (extra = {}) => ({ id: 'c1', growerId: 'g1', name: 'North', active: true, correctionSlope: 0, tranches: [{ id: 't1', option: 'opt2_dec_2026', cmePrice: 4, basis: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }], ...extra })
const signed = (extra = {}) => contract({ priceLock: { v: 1, status: 'signed', signedOn: '2026-05-01', months: { ZCZ26: { price: 4, source: 'paper' } }, rows: {}, history: [], ...extra } })
// 15.5% moisture and no slope: 20 tons are 714.2 bushels, and the tested weight is the corrected weight.
const load = (extra = {}) => ({ id: 'l1', ticketNumber: 'T1', growerId: 'g1', contractId: 'c1', date: '2026-10-01', testedMoisture: 15.5, testedBushelWeight: 56, foreignMaterial: 1, deliveredTons: 20, nightBefore: false, ...extra })
const BU = 20 * 35.71
const cents = (value) => Math.round(value * 100) / 100

const result = async (one, on = contract()) => T.hmcLoadResult(one, { contracts: [on], settings: {}, calculateLoad: (await app()).calculateLoad }).result
const dockOf = async (extra, on) => {
  const [clean, docked] = [await result(load(), on), await result(load(extra), on)]
  assert.ok(Math.abs(clean.netPayout - docked.netPayout - docked.qualityDock) < 1e-6, 'pay drops by the docks')
  return docked
}

test('foreign material is docked $0.05 a bushel per point over 2%, part points prorated', async () => {
  assert.equal((await dockOf({ foreignMaterial: 2 })).qualityDock, 0, '2% is not over')
  assert.equal(cents((await dockOf({ foreignMaterial: 3 })).fmDock), cents(0.05 * BU))
  assert.equal(cents((await dockOf({ foreignMaterial: 4.5 })).fmDock), cents(0.125 * BU))
})

test('light corn is docked $0.02 a bushel per lb under the limit, part pounds prorated', async () => {
  assert.equal((await dockOf({ testedBushelWeight: 54 })).qualityDock, 0)
  assert.equal(cents((await dockOf({ testedBushelWeight: 53 })).lightDock), cents(0.02 * BU))
  assert.equal(cents((await dockOf({ testedBushelWeight: 50.5 })).lightDock), cents(0.07 * BU))
  assert.equal((await dockOf({ testedBushelWeight: '' })).lightDock, 0, 'a blank weight is not light corn')
  const sloped = contract({ correctionSlope: 0.25 })
  assert.equal((await result(load({ testedMoisture: 31.5, testedBushelWeight: 50 }), sloped)).lightDock, 0, '50 lb at 31.5% corrects to 54')
})

test('heat damage over 1% is a flat $0.12 a bushel, and the docks add up', async () => {
  assert.equal((await dockOf({ heatDamage: 1 })).qualityDock, 0)
  assert.equal(cents((await dockOf({ heatDamage: 1.1 })).heatDock), cents(0.12 * BU))
  assert.equal(cents((await dockOf({ heatDamage: 5, heatDecision: 'dock' })).heatDock), cents(0.12 * BU))
  const all = await dockOf({ foreignMaterial: 4, testedBushelWeight: 51, heatDamage: 2 })
  assert.equal(cents(all.qualityDock), cents((0.1 + 0.06 + 0.12) * BU))
})

test('a contract signed at 52 lb/bu stays at 52; an open or newly signed one is at 54', async () => {
  const light = { testedBushelWeight: 51 }
  assert.equal(cents((await result(load(light), signed())).lightDock), cents(0.02 * BU), 'signed before the limit was recorded')
  assert.equal(cents((await result(load(light), signed({ lightLimit: 52 }))).lightDock), cents(0.02 * BU))
  assert.equal(cents((await result(load(light), signed({ lightLimit: 54 }))).lightDock), cents(0.06 * BU))
  assert.equal(cents((await result(load(light))).lightDock), cents(0.06 * BU), 'not signed yet')

  const now = new Date(2027, 2, 10, 14, 0)
  const sign = (signedOn, extra = {}) => L.signContract(contract({ priceLock: L.openLock() }), { signedOn, now, ...extra }).priceLock.lightLimit
  assert.equal(sign('2026-12-24'), 52)
  assert.equal(sign('2026-12-25'), 54)
  assert.equal(sign('2027-03-10', { lightLimit: 52 }), 52, 'older paper signed later')
  assert.throws(() => L.changeLightLimit(signed(), { reason: 'x', admin: false }), /admin/)
  assert.throws(() => L.changeLightLimit(signed(), { reason: ' ', admin: true }), /reason/)
  const changed = L.changeLightLimit(signed(), { reason: 'Paper says 54', admin: true, now })
  assert.equal(R.hmcRuleLightLimit(changed), 54)
  assert.equal(changed.priceLock.history.at(-1).reason, 'Paper says 54')
})

test('a load the office rejects for heat is paid nothing and charged no fees', async () => {
  const { calculateLoad, rows, settings } = await app()
  const fees = { padDockApplied: true, padDockFee: 25, pullOutApplied: true, pullOutFee: 15 }
  const good = load()
  const bad = load({ id: 'l2', ticketNumber: 'T2', heatDamage: 2, heatDecision: 'reject', ...fees })
  const rejected = await result(bad)
  assert.equal(rejected.rejected, true)
  for (const key of ['netPayout', 'grossPayout', 'correctedBushels', 'qualityDock']) assert.equal(rejected[key] || 0, 0, key)
  assert.equal((await result({ ...bad, heatDamage: 0.9 })).rejected, false, 'reject only counts over 1%')

  const input = { contracts: [contract()], growers: [grower], settings: settings({}), asOf: '2026-11-25' }
  const net = (loads) => cents(rows([grower], input.contracts, loads, input.settings).reduce((sum, row) => sum + row.netAfterExtraFees, 0))
  assert.equal(net([good, bad]), net([good]))
  assert.equal(M.hmcCommodityStatement({ ...input, loads: [good, bad] }).grower.total, M.hmcCommodityStatement({ ...input, loads: [good] }).grower.total)
  assert.equal(M.hmcLoadBushels(bad, calculateLoad), 0)

  const settled = Settled.settleLoads({ growerId: 'g1', contracts: input.contracts, loads: [good, bad], bushelsOf: (one) => M.hmcLoadBushels(one, calculateLoad), as: 'finalized' })
  assert.equal(settled.settled, 2, 'a rejected load can still be closed out')
  assert.equal((await result(settled.loads[1])).netPayout || 0, 0)
})

test('Load audit math, Dairy Analytics, the statement, the payment calendar and QuickBooks agree on docked pay', async () => {
  const { rows, totals, settings } = await app()
  const loads = [
    load({ foreignMaterial: 3.4, testedMoisture: 29, testedBushelWeight: 49, heatDamage: 1.5 }),
    load({ id: 'l2', ticketNumber: 'T2', foreignMaterial: 2.5, testedMoisture: 33 }),
    load({ id: 'l3', ticketNumber: 'T3', heatDamage: 3, heatDecision: 'reject' }),
  ]
  for (const on of [contract({ correctionSlope: 0.25 }), { ...signed({ lightLimit: 52 }), correctionSlope: 0.25 }]) {
    const input = { contracts: [on], growers: [grower], loads, settings: settings({}), asOf: '2026-11-25' }
    let audit = 0
    let docks = 0
    for (const one of loads) {
      const r = await result(one, on)
      audit += r.netPayout
      docks += r.qualityDock
    }
    assert.ok(docks > 0)
    const table = rows([grower], [on], loads, input.settings)
    const sum = totals(table)
    assert.equal(cents(sum.netPayout), cents(audit))
    assert.equal(cents(sum.qualityDock), cents(docks))
    const lines = R.hmcRuleAllInLines(sum)
    assert.equal(cents(lines.net + lines.cca + lines.quality + lines.padDock + lines.pullOut), lines.gross)
    assert.equal(M.hmcCommodityStatement(input).grower.total, cents(audit))
    assert.equal(cents(M.payoutCalendar({ commodity: 'hmc', ...input }).rows.reduce((all, row) => all + row.total, 0)), cents(audit))
    const [check] = Iif.collectCommodityEntries({ commodity: 'hmc', trancheMode: 'full', ...input })
    assert.equal(check.net, cents(audit))
    assert.deepEqual(check.loads.map((one) => one.net), [cents((await result(loads[0], on)).netPayout), cents((await result(loads[1], on)).netPayout)], 'each load on the check, without the rejected one')
    const trace = T.traceHmcLoad({ load: loads[0], ...input, calculateLoad: (await app()).calculateLoad, tranchePrice: R.hmcRuleTranchePrice })
    assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((step) => !step.ok)))
    assert.ok(trace.steps.some((step) => step.id === 'docks'))
  }
})

test('a load settled before the docks keeps that pay, and settling now takes them', async () => {
  const { calculateLoad } = await app()
  const bad = load({ foreignMaterial: 5 })
  const old = { ...bad, settled: true, settledAs: 'finalized', settledAt: '2026-11-01T00:00:00.000Z' }
  assert.equal((await result(old)).qualityDock, 0)
  const settle = (one, as) => Settled.settleLoads({ growerId: 'g1', contracts: [contract()], loads: [one], bushelsOf: (x) => M.hmcLoadBushels(x, calculateLoad), as }).loads[0]
  assert.equal((await result(settle(old, 'paid'))).qualityDock, 0, 'marking it paid does not dock it')
  assert.equal(cents((await result(settle(bad, 'finalized'))).fmDock), cents(0.15 * BU))
  assert.equal(cents((await result(Settled.unsettleLoads([old], ['T1']).loads[0])).fmDock), cents(0.15 * BU), 'unsettled, it is figured the new way')
})

test('the settlement and load sheets list the docks', async () => {
  const { loadSheet, settlementSheet } = await app()
  const docked = load({ foreignMaterial: 4 })
  const sheet = settlementSheet(grower, [contract()], [docked])
  assert.match(sheet, /Exhibit B Docks/)
  assert.ok(sheet.includes('$71.42'), 'the dock, 714.2 bu x $0.10')
  assert.match(loadSheet(grower, contract(), [docked]), /foreign material -\$71\.42/)
  assert.doesNotMatch(settlementSheet(grower, [contract()], [load()]), /Exhibit B Docks/)
})

test('Audit all asks for a decision on heat over 1% until the office picks one', async () => {
  const { calculateLoad, settings } = await app()
  const asks = (extra) => Audit.auditAll({ cassContexts: {}, hmc: { loads: [load(extra)], contracts: [contract()], settings: settings({}) }, growers: [grower], truckUnits: [], truckingCompanies: [], calculateLoad, tranchePrice: R.hmcRuleTranchePrice, asOf: '2026-11-25' }).findings.some((item) => /dock or reject/.test(item.title))
  assert.equal(asks({ heatDamage: 1.5 }), true)
  assert.equal(asks({ heatDamage: 1.5, heatDecision: 'dock' }), false)
  assert.equal(asks({ heatDamage: 1.5, heatDecision: 'reject' }), false)
  assert.equal(asks({ heatDamage: 1 }), false)
})

test('Exhibit B says 54 lb/bu in the printed contract and the Word template, and a contract signed at 52 prints 52', async () => {
  assert.ok(main.includes('Test Weight &lt; 54 lb/bu'))
  assert.ok(!main.includes('Test Weight &lt; 52'))
  const from = main.indexOf('_i=`<p><strong>')
  const start = main.indexOf('function vi(e){return`<span class="fill">')
  const html = new Function('ae', 'ue', 'K', 'U', 'HmcCass', '__hrLight', `const globalThis={HmcCass},window={HmcCass},Y={getState:()=>({})};let ${main.slice(from, main.indexOf('`', from + 4) + 1)};${main.slice(start, main.indexOf('function wi(e)', start))};return Ci`)(
    (t) => t.cmePrice + t.basis, 35.71, (n, d) => Number(n).toFixed(d), String, { cme: { printParts: L.printParts }, fillBuyerMarkup: (s) => s }, R.hmcRuleLightLimit)
  const slice = main.slice(main.indexOf('var rr=/<w:t'), main.indexOf('async function Sr('))
  const word = new Function('ae', 'ue', 'K', '__hrLight', `${slice}; return xr`)((t) => t.cmePrice + t.basis, 35.71, (n, d = 2) => Number(n).toFixed(d), R.hmcRuleLightLimit)
  const zip = await require('jszip').loadAsync(fs.readFileSync(path.join(dist, 'templates/2026_HMC_Contract.docx')))
  const xml = await zip.file('word/document.xml').async('string')
  const plain = (s) => s.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<')
  const limit = (s) => plain(s).match(/Test Weight\s*<\s*(\d+)/)[1]
  assert.equal(limit(xml), '54')
  const who = { ...grower, contractDate: '2026-12-26' }
  for (const [on, want] of [[contract(), '54'], [signed({ lightLimit: 54 }), '54'], [signed(), '52']]) {
    assert.equal(limit(html(who, on)), want)
    assert.equal(limit(word(xml, who, on)), want)
  }
})
