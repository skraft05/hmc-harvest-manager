'use strict'

/**
 * Settled High Moisture Corn loads: Finalize settlement and Mark paid settle the
 * loads that are in the pay, settled loads are guarded, Unsettle is explicit,
 * and HMC pay is untouched (only marks are added).
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const M = require('../src/cass/cassMath.cjs')
const S = require('../src/cass/hmcSettled.cjs')

let shipped = null
async function hmc() {
  if (shipped) return shipped
  if (!globalThis.document) globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) }
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const main = fs.readFileSync(path.join(__dirname, '../dist/assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  const imports = main.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1]
  const local = (name) => imports.split(',').map((pair) => pair.trim().split(' as ')).find(([, as]) => as === name)[0]
  const calc = main.match(/(\w+)\(\{testedBushelWeight:n\.testedBushelWeight/)[1]
  const mod = await import(pathToFileURL(path.join(__dirname, '../dist/assets', chunk)).href)
  const chunkSource = fs.readFileSync(path.join(__dirname, '../dist/assets', chunk), 'utf8')
  const exported = (name) => chunkSource.match(new RegExp(`[{,]${name} as (\\w+)[,}]`))[1]
  shipped = { calculateLoad: mod[local(calc)], settlementSheet: mod[exported('an')], mainSource: main }
  return shipped
}

const grower = { id: 'g1', name: 'Hoogland Farms', email: 'a@b.c' }
const contract = (extra = {}) => ({
  id: 'h1',
  growerId: 'g1',
  name: 'Hoogland HMC 2026',
  correctionSlope: 0.25,
  contractedBushels: 0,
  tranches: [{ option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }],
  ...extra,
})
const load = (ticket, extra = {}) => ({
  id: `l_${ticket}`,
  ticketNumber: ticket,
  growerId: 'g1',
  contractId: 'h1',
  date: '2026-10-01',
  timeArrived: '08:15',
  testedMoisture: 31.2,
  testedBushelWeight: 55,
  foreignMaterial: 1.2,
  deliveredTons: 24.5,
  nightBefore: false,
  ...extra,
})

/* Corrected bushels the way the Settlements screen sees them: tons x 35.71. */
const bushelsOf = (item) => Number(item.deliveredTons) * 35.71
const NOW = new Date('2026-12-05T09:00:00Z')

function settle(contracts, loads, extra = {}) {
  return S.settleLoads({ growerId: 'g1', contracts, loads, bushelsOf, as: 'finalized', now: NOW, ...extra })
}

test('Finalize settlement settles the HMC loads in the pay and keeps everything else on them', () => {
  const loads = [load('T1'), load('T2'), load('T3', { growerId: 'g2' })]
  const result = settle([contract()], loads)
  assert.equal(result.settled, 2, "only this grower's loads are settled")
  assert.deepEqual(result.skipped, [])
  const first = result.loads[0]
  assert.equal(first.settled, true)
  assert.equal(first.settledAs, 'finalized')
  assert.equal(first.settledAt, '2026-12-05T09:00:00.000Z')
  const { settled, settledAs, settledAt, ...rest } = first
  assert.deepEqual(rest, { ...loads[0], docksApply: true }, 'only the marks are new, contract and weights stay')
  assert.equal(first.contractId, 'h1', 'the contract stays on the load')
})

test('settling again changes nothing, and Mark paid records paid', () => {
  const loads = [load('T1'), load('T2')]
  const once = settle([contract()], loads)
  assert.equal(once.settled, 2)
  const again = settle([contract()], once.loads)
  assert.equal(again.settled, 0)
  assert.deepEqual(again.loads, once.loads)
  const paid = settle([contract()], loads, { as: 'paid' })
  assert.ok(paid.loads.every((item) => item.settledAs === 'paid'))
  assert.equal(S.isSettled(paid.loads[0]), true)
})

test('only the loads asked for are settled when tickets are given', () => {
  const loads = [load('T1'), load('T2')]
  const result = settle([contract()], loads, { tickets: ['t2'] })
  assert.equal(result.settled, 1)
  assert.equal(S.isSettled(result.loads[0]), false)
  assert.equal(S.isSettled(result.loads[1]), true)
})

test('loads that are not in the pay stay open and are named with the reason', () => {
  const contracts = [contract({ contractedBushels: 1500 }), contract({ id: 'unpriced', name: 'No CME', tranches: [{ option: 'opt2_dec_2026', cmePrice: 0, basis: 0.25, percentOfTons: 1, payoutDueDate: '2026-12-10' }] })]
  const loads = [
    load('A1', { deliveredTons: 30 }),
    load('B1', { contractId: 'nope' }),
    load('B2', { contractId: '' }),
    load('C1', { deliveredTons: 0 }),
    load('D1', { testedMoisture: '' }),
    load('E1', { contractId: 'unpriced' }),
    load('F1', { deliveredTons: 30 }),
    load('G1', { deliveredTons: 30 }),
  ]
  const result = settle(contracts, loads)
  const reasons = Object.fromEntries(result.skipped.map((row) => [row.ticketNumber, row.reason]))
  assert.equal(reasons.B1, 'no contract')
  assert.equal(reasons.B2, 'no contract')
  assert.equal(reasons.C1, 'no tons')
  assert.equal(reasons.D1, 'no moisture')
  assert.equal(reasons.E1, 'unpriced')
  // 30 tons is 1071 bu: A1 fits, F1 crosses 1500 and is held, G1 is held.
  assert.equal(reasons.F1, 'held off the check')
  assert.equal(reasons.G1, 'held off the check')
  assert.equal(result.settled, 1)
  assert.equal(S.isSettled(result.loads[0]), true)
  for (const item of result.loads.slice(1)) assert.equal(S.isSettled(item), false)
  assert.deepEqual(result.loads.slice(1), loads.slice(1), 'loads that stay open are untouched')
})

test('a grower with no contracted bushels set has no held loads', () => {
  const result = settle([contract({ contractedBushels: 0 })], [load('A1', { deliveredTons: 500 }), load('A2', { deliveredTons: 500 })])
  assert.equal(result.settled, 2)
})

test('unsettling is explicit, per load or all, and only clears the marks', () => {
  const loads = settle([contract()], [load('T1'), load('T2'), load('T3')]).loads
  const one = S.unsettleLoads(loads, ['T2'])
  assert.equal(one.count, 1)
  assert.equal(S.isSettled(one.loads[0]), true)
  assert.equal(S.isSettled(one.loads[1]), false)
  assert.deepEqual(one.loads[1], load('T2'), 'the load is back exactly as it was before settling')
  const all = S.unsettleLoads(one.loads, ['T1', 'T3', 'T2', 'missing'])
  assert.equal(all.count, 2)
  assert.deepEqual(all.loads, [load('T1'), load('T2'), load('T3')])
  assert.equal(S.unsettleLoads(all.loads, ['T1']).count, 0, 'unsettling an open load does nothing')
})

test('existing HMC data without the marks is unchanged, and nothing settles by itself', () => {
  const loads = [load('T1'), load('T2')]
  const before = JSON.stringify(loads)
  assert.ok(loads.every((item) => !S.isSettled(item)))
  assert.equal(S.isSettled(undefined), false)
  assert.equal(S.isSettled({}), false)
  const unsettled = S.unsettleLoads(loads, ['T1', 'T2'])
  assert.equal(unsettled.count, 0)
  assert.equal(JSON.stringify(unsettled.loads), before)
  assert.equal(JSON.stringify(loads), before)
})

test('HMC pay is unchanged by settling: the load math and the settlement sheet are the same', async () => {
  const math = await hmc()
  const contracts = [contract()]
  const loads = [load('T1'), load('T2', { deliveredTons: 19.2, testedMoisture: 28.4, nightBefore: true })]
  const settled = settle(contracts, loads).loads
  assert.ok(settled.every((item) => S.isSettled(item)))
  for (let i = 0; i < loads.length; i += 1) {
    const input = (item) => ({ testedBushelWeight: item.testedBushelWeight, testedMoisture: item.testedMoisture, foreignMaterial: item.foreignMaterial, deliveredTons: item.deliveredTons, nightBefore: item.nightBefore, correctionSlope: 0.25, contractPricePerBu: 0, tranches: contracts[0].tranches })
    assert.deepEqual(math.calculateLoad(input(settled[i])), math.calculateLoad(input(loads[i])))
  }
  const company = { name: 'Kraft Dairies' }
  const sheet = (list) => math.settlementSheet(grower, contracts, list, { company, fees: {} })
  assert.equal(sheet(settled), sheet(loads))
})

test('the shipped HMC screens carry the guards and the Settled label, and the patch is idempotent', async () => {
  const math = await hmc()
  const main = math.mainSource
  assert.match(main, /Ticket \$\{__cur\.ticketNumber\} is settled, so it cannot be changed\. Unsettle it in Settlements first\./)
  assert.match(main, /removeLoad:t=>\{let __l=n\(\)\.loads\.find\(e=>e\.id===t\);if\(__l&&\(__l\.settled\|\|__l\.settledAt\)\)/)
  assert.match(main, /if\(t==null\|\|!\(t>0\)\|\|e\.settled\|\|e\.settledAt\)return e;/)
  assert.match(main, /"data-settled-load":e\.load\.ticketNumber/)
  const { execFileSync } = require('node:child_process')
  const out = execFileSync(process.execPath, [path.join(__dirname, '../scripts/patch-main-hmc-settled.mjs')], { encoding: 'utf8' })
  assert.ok(!/^patched/m.test(out), out)
  const bundle = fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')
  for (const needle of ['data-hmc-settle', 'its contract, grower, weights and moisture can be changed']) assert.ok(bundle.includes(needle), needle)
})

test('the HMC settlement panel is only added to the HMC Settlements screen', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/cass/settlements.jsx'), 'utf8')
  assert.match(source, /\{Hmc \? <Hmc key=\{otherCorn\} \/> : null\}\s*<HmcSettledPanel \/>/)
  assert.equal(source.split('<HmcSettledPanel />').length - 1, 1)
  assert.ok(M.hmcLoadBushels)
})
