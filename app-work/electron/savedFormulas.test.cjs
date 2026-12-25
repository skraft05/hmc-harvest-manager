/**
 * node --test app-work/electron/savedFormulas.test.cjs
 *
 * A formula an older version changed on one computer stays in the saved data,
 * is never calculated with, and is named in a notice. All names are made up.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const S = require('../src/cass/savedFormulas.cjs')
const { calculateDryCornLoad } = require('../src/cass/dryCorn.cjs')
const { decomposeCassState, rehydrateCassState } = require('./syncDecompose.cjs')

const load = (ticketNumber, netLb, moisturePct) => ({
  ticketNumber,
  customer: 'Sample Grower One',
  arrivedAt: '2026-09-25T15:00:00.000Z',
  grossLb: netLb + 28000,
  tareLb: 28000,
  netLb,
  wetTons: netLb / 2000,
  moisturePct,
  dryMatterPct: 100 - moisturePct,
})

function ctx(commodity) {
  const loads = commodity === 'dry_corn' ? [load('1', 50000, 18), load('2', 48000, 15)] : [load('1', 51400, 67), load('2', 50700, 66.4)]
  return {
    commodity,
    harvest: { loads, samples: [], holds: {}, excluded: {}, assign: commodity === 'dry_corn' ? {} : { 1: { fieldId: 'f1' }, 2: { fieldId: 'f1' } } },
    program: M.F.defaultSilageProgram(),
    pricing: { ...M.defaultPricing(commodity), growerPerPayTon: 40, includedMiles: 80, extraMileDeductPerTon: 0.15 },
    contracts: [{ id: 'c1', growerId: 'g1', commodity, pricePerBu: 5, pricePerTon: 40, harvestYear: '2026', active: true, live: true, scaleNames: 'Sample Grower One', contractedBushels: 9000, acres: 80 }],
    growers: [{ id: 'g1', name: 'Sample Grower One', active: true }],
    fields: [{ id: 'f1', name: 'North field', growerId: 'g1', acres: 40, year: '2026', milesManual: 92, homeMiles: 92, active: true }],
    homeLocation: { name: 'Yard', lat: 43.1, lng: -89.4 },
    choppers: [],
    truckUnits: [],
    truckingCompanies: [],
    pileScales: [],
  }
}

const sources = { cassContext: ctx, hmc: { loads: [], contracts: [], growers: [], settings: {} } }
const LOG = [{ id: 'mlog-1', at: '2026-12-02T10:00:00.000Z', action: 'apply', commodity: 'corn_silage', formulaId: 'payTons', from: 'a', to: 'b', explanation: 'The contract target is 32.' }]
const CHANGED = { corn_silage: { payTons: { expr: 'wetTons * (dryMatterPct / (payTargetDmPct + 2))', changedAt: '2026-12-02T10:00:00.000Z', explanation: 'The contract target is 32.' } } }

const settled = (commodity) => M.settlementFor('grower', 'g1', M.presentHarvest(ctx(commodity)).lines, { commodity }).net

test('the notice names the formula and gives grower pay with it and with the standard formula', () => {
  const notice = S.formulaNotice(sources, CHANGED)
  assert.deepEqual(notice.formulas, [
    { commodity: 'corn_silage', commodityLabel: 'Corn Silage', formulaId: 'payTons', label: 'Pay tons', saved: 'wetTons * (dryMatterPct / (payTargetDmPct + 2))', standard: 'wetTons * (dryMatterPct / payTargetDmPct)', changedAt: '2026-12-02T10:00:00.000Z' },
  ])
  const [pay] = notice.pay
  assert.equal(pay.loads, 2)
  assert.equal(pay.standard, settled('corn_silage'), 'the standard side is what settlements pay')
  const deduct = M.money(12 * 0.15 * 25.7) + M.money(12 * 0.15 * 25.35)
  assert.ok(Math.abs(pay.saved - (M.money(25.7 * (33 / 32) * 40) + M.money(25.35 * (33.6 / 32) * 40) - deduct)) < 0.001)
  assert.equal(S.formulaNotice(sources, {}), null)
})

test('changed dry corn steps carry through to net pay, and an unusable one falls back to the standard step', () => {
  const doubled = S.growerPay(sources, 'dry_corn', { dryMoisturePremium: { expr: 'correctedBushels * moisturePerBu * 2' } })
  const premium = [18, 15].map((moisturePct, index) => calculateDryCornLoad({ wetTons: 25 - index, moisturePct, pricePerBu: 5 }).premium)
  assert.equal(doubled.standard, settled('dry_corn'))
  assert.ok(premium[0] < 0)
  assert.ok(Math.abs(doubled.saved - doubled.standard - (premium[0] + premium[1])) < 0.011)
  const broken = S.growerPay(sources, 'dry_corn', { dryNetPay: { expr: 'cornValue / 0' } })
  assert.equal(broken.saved, broken.standard)
})

test('the saved change and its log stay in the data, and formulas that never worked are dropped', () => {
  const state = S.normalizeMathState({
    mathOverrides: { ...CHANGED, hmc: { payTons: { expr: 'wetTons * 2' }, shrinkFactor: { expr: 'process.exit()' } } },
    mathLog: LOG,
    mathReports: [{ id: 'MC-1' }],
  })
  assert.deepEqual(Object.keys(state.mathOverrides), ['corn_silage'])
  assert.equal(state.mathOverrides.corn_silage.payTons.explanation, 'The contract target is 32.')
  assert.deepEqual(state.mathLog, LOG)
  assert.deepEqual(state.mathReports, [{ id: 'MC-1' }])
  assert.deepEqual(S.normalizeMathState(undefined), { mathOverrides: {}, mathLog: [], mathReports: [], mathChecks: [], mathReportTo: '' })
})

test('a changed formula arriving by sync brings the notice and the log, and settlements stay on the standard formula', () => {
  const before = settled('corn_silage')
  const entities = [...decomposeCassState({ mathOverrides: CHANGED, mathLog: LOG, contracts: [], harvests: {} }).values()]
  const arrived = S.normalizeMathState(rehydrateCassState(entities, {}))
  assert.deepEqual(arrived.mathLog, LOG)
  assert.equal(S.formulaNotice(sources, arrived.mathOverrides).formulas[0].label, 'Pay tons')
  assert.equal(settled('corn_silage'), before)
})

test('a dismissed notice comes back when a different changed formula arrives', () => {
  const other = { corn_silage: { payTons: { ...CHANGED.corn_silage.payTons, expr: 'wetTons * 1.2' } } }
  const key = (overrides) => S.noticeKey(S.savedFormulas(overrides))
  assert.equal(key(CHANGED), key(structuredClone(CHANGED)))
  assert.notEqual(key(CHANGED), key(other))
})
