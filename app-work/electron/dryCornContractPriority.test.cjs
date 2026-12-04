'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const M = require('../src/cass/cassMath.cjs')
const E = require('../src/cass/harvestDayEntry.cjs')

const { Alloc, DC } = M
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`)

const growers = [
  { id: 'g1', name: 'Test Farm', active: true },
  { id: 'g2', name: 'Other Farm', active: true },
]

function contract(id, extra = {}) {
  return { id, growerId: 'g1', commodity: 'dry_corn', name: id, harvestYear: '2026', contractDate: '', pricePerBu: 5, contractedBushels: 0, payoutDueDate: '2026-12-10', active: true, live: true, ...extra }
}

function load(ticket, tons, moisture, extra = {}) {
  return { ticketNumber: ticket, customer: 'Test Farm', arrivedAt: `2026-10-05T${String(10 + Number(ticket.slice(1))).padStart(2, '0')}:00:00.000Z`, wetTons: tons, netLb: tons * 2000, moisturePct: moisture, moistureSource: 'typed', ...extra }
}

function book(contracts, loads, assign = {}, pricing = {}) {
  return {
    contracts,
    fields: [],
    harvests: { dry_corn: { loads, assign, holds: {}, held: [], samples: [] } },
    pricing: { dry_corn: { dryCorn: { assessment: { enabled: true, perBu: 0.01 }, ...pricing } } },
  }
}

function present(cass) {
  return M.presentHarvest({ commodity: 'dry_corn', harvest: cass.harvests.dry_corn, pricing: cass.pricing.dry_corn, contracts: cass.contracts, growers, fields: cass.fields })
}

const lineOf = (result, ticket) => result.lines.find((line) => line.ticketNumber === ticket)

/* A 15.5% load has no shrink, so tons x 35.71 is its corrected bushels. */
const BU = 35.71

function formLoad(ticket, tons, extra = {}) {
  return { ticketNumber: ticket, growerId: 'g1', contractId: '', fieldId: '', testedMoisture: 15.5, testedBushelWeight: 56, foreignMaterial: 0, deliveredTons: tons, nightBefore: false, truckingCompanyId: '', truckingCompanyName: '', truckNumber: '', driverName: '', ...extra }
}

/** What the Harvest Day form does: it offers the grower's first listed contract, and saves with it. */
function save(cass, ticket, tons, extra = {}) {
  const lines = present(cass).lines
  const first = E.entryContracts(cass, lines).find((item) => item.growerId === (extra.growerId || 'g1'))
  return E.saveLoad(cass, formLoad(ticket, tons, { contractId: first ? first.id : '', ...extra }), ctx())
}

let ids = 0
const ctx = (extra = {}) => ({ growers, readings: [], newId: (p) => `${p}_${(ids += 1)}`, now: new Date('2026-12-04T16:00:00Z'), ...extra })

/* --------------------------------- priority --------------------------------- */

test('the earlier contract date has priority; a contract with no date goes last', () => {
  const list = [contract('late', { contractDate: '2026-03-01' }), contract('none'), contract('early', { contractDate: '2026-01-15' }), contract('other', { growerId: 'g2', contractDate: '2025-01-01' }), contract('off', { active: false, contractDate: '2025-06-01' })]
  assert.deepEqual(Alloc.rankContracts(list, 'g1').map((c) => c.id), ['early', 'late', 'none'])
  assert.deepEqual(Alloc.rankContracts(list, 'g2').map((c) => c.id), ['other'])
})

test('new loads go to the priority contract until it reaches its amount, then roll to the next', () => {
  const contracts = [contract('b', { contractDate: '2026-02-01', contractedBushels: 5000 }), contract('a', { contractDate: '2026-01-01', contractedBushels: 1000 })]
  const cass = book(contracts, [])
  const tons = 10
  const picked = []
  for (const ticket of ['D1', 'D2', 'D3', 'D4', 'D5']) {
    const result = save(cass, ticket, tons)
    assert.equal(result.ok, true)
    picked.push(cass.harvests.dry_corn.assign[ticket])
  }
  // 10 tons = 357.1 bu: D1, D2 land on A (714.2), D3 crosses A's 1,000 (285.8 left), the rest are B's.
  assert.equal(picked[0].contractId, 'a')
  assert.equal(picked[1].contractId, 'a')
  assert.equal(picked[2].contractId, 'a', 'a split load is listed under its first contract')
  assert.equal(picked[2].split.length, 2)
  assert.equal(picked[3].contractId, 'b')
  assert.equal(picked[4].contractId, 'b')
  assert.equal(picked[3].split, undefined)
  assert.ok(picked.every((entry) => entry.auto === true))
})

test('a load that crosses the amount is split so the first contract lands exactly on its amount', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 1000, pricePerBu: 4 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 5000, pricePerBu: 6 })]
  const cass = book(contracts, [load('D1', 20, 15.5), load('D2', 6, 15.5)], { D1: { contractId: 'a' }, D2: { contractId: 'a' } })
  // A already holds 26 tons = 928.46 bu; room is 71.54 bu.
  const result = save(cass, 'D3', 10)
  assert.equal(result.ok, true)
  assert.match(result.saved, /Split by contract amount: 71\.54 bu to a \(now at its amount\), 285\.56 bu to b\./)
  const assign = cass.harvests.dry_corn.assign.D3
  assert.deepEqual(assign.split.map((part) => part.contractId), ['a', 'b'])
  near(assign.split[0].share + assign.split[1].share, 1, 1e-12)

  const out = present(cass)
  const line = lineOf(out, 'D3')
  assert.equal(line.contractId, 'a')
  assert.equal(line.portions.length, 2)
  const filled = Alloc.filledByContract(out.lines)
  near(filled.get('a'), 1000, 1e-6)
  near(filled.get('b'), 10 * BU - (1000 - 26 * BU), 1e-6)
  near(line.dryCorn.correctedBushels, 10 * BU, 1e-6)
  near(line.portions[0].correctedBushels, 1000 - 26 * BU, 1e-6)

  const first = DC.calculateDryCornLoad({ wetTons: 10 * (line.portions[0].share), moisturePct: 15.5, pricePerBu: 4, settings: cass.pricing.dry_corn.dryCorn })
  const second = DC.calculateDryCornLoad({ wetTons: 10 * (line.portions[1].share), moisturePct: 15.5, pricePerBu: 6, settings: cass.pricing.dry_corn.dryCorn })
  assert.equal(line.growerAmount, M.money(first.netPay + second.netPay), 'each part is paid at its own contract price')
  assert.equal(line.portions[0].amount + line.portions[1].amount, line.growerAmount)
  assert.ok(line.growerPrice > 4 && line.growerPrice < 6, 'the load shows a blended price')
})

test('once every contract is at its amount, new loads stay on the last contract and say so', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 100 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 100 })]
  const cass = book(contracts, [load('D1', 3, 15.5), load('D2', 3, 15.5)], { D1: { contractId: 'a' }, D2: { contractId: 'b' } })
  const result = save(cass, 'D3', 10)
  assert.equal(cass.harvests.dry_corn.assign.D3.contractId, 'b')
  assert.match(result.saved, /Every contract is at its amount; this load went on b, past its amount/)
})

test('a contract with no amount never fills, and a grower with one contract is unchanged', () => {
  const open = [contract('only', { contractedBushels: 0 })]
  const cass = book(open, [])
  save(cass, 'D1', 50)
  assert.deepEqual(cass.harvests.dry_corn.assign.D1, { contractId: 'only', fieldId: '', truckingCompanyId: '' })
  const two = book([contract('a', { contractDate: '2026-01-01' }), contract('b', { contractDate: '2026-02-01', contractedBushels: 50 })], [])
  save(two, 'D1', 500)
  assert.equal(two.harvests.dry_corn.assign.D1.contractId, 'a', 'no amount on the first contract: it takes everything')
})

test('the form lists the contract the next load goes to first', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 100 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 1000 })]
  const cass = book(contracts, [load('D1', 10, 15.5)], { D1: { contractId: 'a' } })
  const lines = present(cass).lines
  assert.deepEqual(E.entryContracts(cass, lines).filter((c) => c.growerId === 'g1').map((c) => c.id), ['b', 'a'])
  const empty = book(contracts, [])
  assert.deepEqual(E.entryContracts(empty, []).map((c) => c.id), ['a', 'b'])
})

test('the result strip previews a split load the way it will be saved', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 500, pricePerBu: 4 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 5000, pricePerBu: 6 })]
  const cass = book(contracts, [])
  const settings = DC.normalizeSettings(cass.pricing.dry_corn.dryCorn)
  const input = { testedMoisture: 15.5, deliveredTons: 20, contractPricePerBu: 4 }
  const preview = E.calculateFor(cass, 'g1', new Map(), input, settings)
  assert.match(preview.contractHint, /split across 2 contracts/)
  save(cass, 'D1', 20)
  const line = lineOf(present(cass), 'D1')
  assert.equal(preview.netPayout, line.growerAmount)
  near(preview.blendedPricePerBu, line.growerPrice, 1e-9)
  const unsplit = E.calculateFor(cass, 'g1', new Map([['a', 0]]), { ...input, deliveredTons: 5 }, settings)
  assert.doesNotMatch(unsplit.contractHint, /split/)
})

/* ---------------------------- manual reassignment ---------------------------- */

test('a load placed by hand is never moved, and counts toward its contract', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 1000 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 1000 })]
  const cass = book(contracts, [load('D1', 10, 15.5), load('D2', 10, 15.5), load('D3', 10, 15.5, { customer: 'Test Farm' })], { D1: { contractId: 'b' }, D2: { contractId: 'none' } })
  const before = JSON.stringify(cass.harvests.dry_corn.assign)
  const result = E.placeByPriority(cass, { growers })
  assert.equal(result.placed, 1, 'only the load nobody placed')
  assert.equal(cass.harvests.dry_corn.assign.D1.contractId, 'b')
  assert.equal(cass.harvests.dry_corn.assign.D2.contractId, 'none')
  assert.equal(cass.harvests.dry_corn.assign.D3.contractId, 'a')
  assert.ok(JSON.parse(before).D1.auto === undefined)
  const again = E.placeByPriority(cass, { growers })
  assert.equal(again.placed, 0, 'running it twice changes nothing')
})

test('choosing a contract by hand on a split load drops the split and the load is paid whole at that contract', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 100, pricePerBu: 4 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 5000, pricePerBu: 6 })]
  const cass = book(contracts, [])
  save(cass, 'D1', 10)
  assert.equal(lineOf(present(cass), 'D1').portions.length, 2)
  const next = { ...cass.harvests.dry_corn.assign.D1, contractId: 'b' }
  delete next.split
  delete next.auto
  cass.harvests.dry_corn.assign.D1 = next
  const line = lineOf(present(cass), 'D1')
  assert.equal(line.contractId, 'b')
  assert.equal(line.portions.length, 1)
  const whole = DC.calculateDryCornLoad({ wetTons: 10, moisturePct: 15.5, pricePerBu: 6, settings: cass.pricing.dry_corn.dryCorn })
  assert.equal(line.growerAmount, whole.netPay)
  const stale = { ...cass.harvests.dry_corn.assign.D1, split: [{ contractId: 'a', share: 0.5 }, { contractId: 'b', share: 0.5 }] }
  cass.harvests.dry_corn.assign.D1 = stale
  assert.equal(lineOf(present(cass), 'D1').portions.length, 1, 'a split that does not start with the chosen contract is ignored')
})

test('a placed load keeps its split when a contract amount or later loads change', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 100, pricePerBu: 4 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 5000, pricePerBu: 6 })]
  const cass = book(contracts, [])
  save(cass, 'D1', 10)
  const before = lineOf(present(cass), 'D1')
  cass.contracts[0].contractedBushels = 9000
  save(cass, 'D2', 10)
  const after = lineOf(present(cass), 'D1')
  assert.deepEqual(after.portions, before.portions)
  assert.equal(after.growerAmount, before.growerAmount)
})

test('a scale-file load without a moisture gets placed when the form completes it, and existing hand choices stay', () => {
  const contracts = [contract('a', { contractDate: '2026-01-01', contractedBushels: 5000 }), contract('b', { contractDate: '2026-02-01', contractedBushels: 5000 })]
  const scale = { ticketNumber: 'S1', customer: 'Test Farm', arrivedAt: '2026-10-05T10:00:00.000Z', wetTons: 10, netLb: 20000 }
  const cass = book(contracts, [scale, { ...scale, ticketNumber: 'S2' }], { S2: { contractId: 'b' } })
  assert.equal(save(cass, 'S1', 0).ok, true)
  assert.equal(cass.harvests.dry_corn.assign.S1.contractId, 'a')
  assert.equal(save(cass, 'S2', 0).ok, true)
  assert.equal(cass.harvests.dry_corn.assign.S2.contractId, 'b', 'a contract chosen by hand is kept')
})

/* ------------------------------- payout months ------------------------------- */

test('a contract with payout months pays every load across them in their percentages, to the cent', () => {
  const months = [
    { id: 'm1', percentOfTons: 0.6, payoutDueDate: '2027-01-10' },
    { id: 'm2', percentOfTons: 0.4, payoutDueDate: '2026-12-10' },
  ]
  const contracts = [contract('a', { tranches: months, pricePerBu: 4.1234 })]
  const cass = book(contracts, [load('D1', 13.37, 16.2), load('D2', 21.11, 17.9)], { D1: { contractId: 'a' }, D2: { contractId: 'a' } })
  const out = present(cass)
  for (const line of out.lines) {
    assert.deepEqual(line.payouts.map((row) => row.date), ['2026-12-10', '2027-01-10'], 'in date order')
    near(line.payouts[0].percent, 0.4, 1e-12)
    assert.equal(M.money(line.payouts[0].amount + line.payouts[1].amount), line.growerOnCheck, 'the months add to the load to the cent')
    assert.equal(line.payouts[0].amount, M.money(line.growerOnCheck * 0.4))
  }
  const calendar = M.payoutCalendar({ commodity: 'dry_corn', growers, contracts, lines: out.lines })
  assert.deepEqual(calendar.dates.map((date) => date.key), ['2026-12-10', '2027-01-10'])
  const row = calendar.rows[0]
  const owed = out.lines.reduce((sum, line) => sum + line.growerOnCheck, 0)
  assert.equal(M.money(row.cells['2026-12-10'] + row.cells['2027-01-10']), M.money(owed))
  assert.equal(row.cells['2026-12-10'], M.money(out.lines.reduce((sum, line) => sum + line.payouts[0].amount, 0)))
})

test('a contract with no payout months pays on its Payout due date, as before', () => {
  const contracts = [contract('a', { payoutDueDate: '2026-12-15' })]
  const cass = book(contracts, [load('D1', 20, 17)], { D1: { contractId: 'a' } })
  const out = present(cass)
  assert.deepEqual(lineOf(out, 'D1').payouts.map((row) => [row.date, row.percent]), [['2026-12-15', 1]])
  const calendar = M.payoutCalendar({ commodity: 'dry_corn', growers, contracts, lines: out.lines })
  assert.equal(calendar.dates[0].key, '2026-12-15')
  assert.equal(calendar.rows[0].total, lineOf(out, 'D1').growerOnCheck)
})

test('payout months that do not add to 100% are paid in proportion and flagged for the contract editor', () => {
  const c = contract('a', { tranches: [{ percentOfTons: 0.5, payoutDueDate: '2026-12-10' }, { percentOfTons: 0.25, payoutDueDate: '2027-01-10' }] })
  assert.match(Alloc.scheduleProblem(c), /add to 75%/)
  near(Alloc.payoutSchedule(c).reduce((sum, row) => sum + row.percent, 0), 1, 1e-12)
  assert.equal(Alloc.scheduleProblem(contract('b')), '')
  assert.equal(Alloc.scheduleProblem(contract('c', { tranches: [{ percentOfTons: 1, payoutDueDate: '' }] })), 'Every payout month needs a date.')
  assert.deepEqual(Alloc.splitCents(100.01, [0.5, 0.5]), [50.01, 50])
  assert.deepEqual(Alloc.splitCents(0.05, [1 / 3, 1 / 3, 1 / 3]), [0.02, 0.02, 0.01])
})

test('a split load pays each contract on its own payout months, and Settlements adds them up', () => {
  const contracts = [
    contract('a', { contractDate: '2026-01-01', contractedBushels: 500, pricePerBu: 4, payoutDueDate: '2026-12-10' }),
    contract('b', { contractDate: '2026-02-01', contractedBushels: 5000, pricePerBu: 6, tranches: [{ percentOfTons: 0.7, payoutDueDate: '2026-12-10' }, { percentOfTons: 0.3, payoutDueDate: '2027-02-10' }] }),
  ]
  const cass = book(contracts, [])
  save(cass, 'D1', 20)
  const out = present(cass)
  const line = lineOf(out, 'D1')
  assert.deepEqual(line.payouts.map((row) => [row.contractId, row.date]), [['a', '2026-12-10'], ['b', '2026-12-10'], ['b', '2027-02-10']])
  assert.equal(M.money(line.payouts.reduce((sum, row) => sum + row.amount, 0)), line.growerOnCheck)
  const calendar = M.payoutCalendar({ commodity: 'dry_corn', growers, contracts, lines: out.lines })
  const cells = calendar.rows[0].cells
  assert.equal(M.money(cells['2026-12-10'] + cells['2027-02-10']), line.growerOnCheck)
  assert.equal(cells['2027-02-10'], line.payouts[2].amount)
})

/* ----------------------- foreign material and overnight ----------------------- */

const SAMPLE = { wetTons: 25, moisturePct: 18, pricePerBu: 5 }

test('with no foreign material or overnight preference set, pay is the same whatever is on the load', () => {
  const plain = DC.calculateDryCornLoad(SAMPLE)
  const marked = DC.calculateDryCornLoad({ ...SAMPLE, foreignMaterialPct: 7.5, overnight: true })
  assert.equal(marked.netPay, plain.netPay)
  assert.equal(marked.fmDock, 0)
  assert.equal(marked.overnightApplied, false)
  assert.deepEqual(DC.normalizeSettings(undefined).foreignMaterial, { freePct: 2, dockPerBuPerPoint: 0 })
  assert.deepEqual(DC.normalizeSettings(undefined).overnight, { pointsOff: 0 })
  assert.deepEqual(DC.normalizeSettings({ baseMoisturePct: 15.5, bands: DC.defaultBands() }).overnight, { pointsOff: 0 }, 'settings saved before these existed')
})

test('a foreign material dock takes dollars per bushel for each point over the allowed percent', () => {
  const settings = { foreignMaterial: { freePct: 2, dockPerBuPerPoint: 0.02 } }
  const plain = DC.calculateDryCornLoad({ ...SAMPLE, settings })
  const under = DC.calculateDryCornLoad({ ...SAMPLE, settings, foreignMaterialPct: 1.5 })
  const over = DC.calculateDryCornLoad({ ...SAMPLE, settings, foreignMaterialPct: 3.5 })
  assert.equal(under.fmDock, 0)
  assert.equal(under.netPay, plain.netPay)
  near(over.fmDock, -over.correctedBushels * 1.5 * 0.02, 1e-9)
  assert.equal(over.netPay, M.money(plain.grossPay + over.fmDock + plain.assessment))
  assert.ok(over.netPay < plain.netPay)
  assert.equal(over.premium, plain.premium, 'the moisture premium is not mixed with the dock')
  const step = over.steps.find((item) => item.id === 'fmDock')
  assert.ok(step && step.ok, 'the walkthrough shows the dock and its check passes')
  assert.ok(over.steps.every((item) => item.ok))
})

test('an overnight load is read in a drier premium range when the company sets overnight points', () => {
  const settings = { overnight: { pointsOff: 2 } }
  const plain = DC.calculateDryCornLoad({ ...SAMPLE, settings })
  const night = DC.calculateDryCornLoad({ ...SAMPLE, settings, overnight: true })
  assert.equal(plain.moisturePerBu, -0.05, '18% is in the 17 to 20 range')
  assert.equal(night.moisturePerBu, -0.02, '16% is in the 15 to 17 range')
  assert.equal(night.overnightApplied, true)
  near(night.premiumMoisturePct, 16, 1e-9)
  near(night.correctedBushels, plain.correctedBushels, 1e-9)
  assert.ok(night.netPay > plain.netPay)
  assert.equal(night.correctedTons, plain.correctedTons, 'shrink still uses the real moisture')
  assert.ok(night.steps.every((item) => item.ok))
  assert.equal(DC.calculateDryCornLoad({ ...SAMPLE, settings: { overnight: { pointsOff: 40 } }, overnight: true }).settings.overnight.pointsOff, 10, 'pulled back to the limit')
})

test('the Dry Corn load list, strip and settlement pay the dock and overnight rules, and HMC is not involved', () => {
  const pricing = { foreignMaterial: { freePct: 2, dockPerBuPerPoint: 0.02 }, overnight: { pointsOff: 2 } }
  const contracts = [contract('a', { pricePerBu: 5, payoutDueDate: '2026-12-10' })]
  const loads = [load('D1', 25, 18, { foreignMaterial: 3.5, nightBefore: true }), load('D2', 25, 18, { foreignMaterial: 0.5 })]
  const withPrefs = book(contracts, loads, { D1: { contractId: 'a' }, D2: { contractId: 'a' } }, pricing)
  const without = book(contracts, loads, { D1: { contractId: 'a' }, D2: { contractId: 'a' } })
  const set = present(withPrefs)
  const none = present(without)
  const d1 = lineOf(set, 'D1')
  const expected = DC.calculateDryCornLoad({ ...SAMPLE, settings: DC.normalizeSettings(pricing), foreignMaterialPct: 3.5, overnight: true })
  assert.equal(d1.growerAmount, expected.netPay)
  assert.equal(d1.dryCorn.fmDock, M.money(expected.fmDock))
  assert.equal(d1.dryCorn.overnightApplied, true)
  assert.equal(lineOf(set, 'D2').growerAmount, lineOf(none, 'D2').growerAmount, 'a clean, day-time load is paid the same either way')
  assert.equal(lineOf(none, 'D1').growerAmount, lineOf(none, 'D2').growerAmount, 'with nothing set, the marked load is not paid differently')
  const totals = M.summarize(set.lines)
  assert.equal(totals.fmDock, M.money(expected.fmDock))
  assert.equal(M.money(totals.growerTotal), M.money(set.lines.reduce((sum, line) => sum + line.growerAmount, 0)))
  const calendar = M.payoutCalendar({ commodity: 'dry_corn', growers, contracts, lines: set.lines })
  assert.equal(calendar.rows[0].total, M.money(totals.growerOnCheck))
  const settlement = M.settlementFor('grower', 'g1', set.lines, { commodity: 'dry_corn' })
  assert.equal(settlement.net, M.money(totals.growerOnCheck))

  const strip = E.calculate({ testedMoisture: 18, foreignMaterial: 3.5, nightBefore: true, deliveredTons: 25, contractPricePerBu: 5 }, pricing)
  assert.equal(strip.netPayout, d1.growerAmount, 'the result strip and the load list agree to the cent')
  assert.equal(strip.premiumHint, 'Moisture + foreign material dock')
  near(strip.moistureForPremium, 0.16, 1e-9)
  const quiet = E.calculate({ testedMoisture: 18, foreignMaterial: 3.5, nightBefore: true, deliveredTons: 25, contractPricePerBu: 5 }, {})
  assert.equal(quiet.netPayout, lineOf(none, 'D1').growerAmount)
  assert.equal(quiet.premiumHint, 'Moisture premium / discount')
})

test('the form says what the overnight box does for the company settings', () => {
  assert.match(E.textFor({}).nightBefore, /no overnight setting in Pricing rules, so pay is unchanged/)
  assert.match(E.textFor({ overnight: { pointsOff: 2 } }).nightBefore, /2 points drier/)
  assert.match(E.textFor({ foreignMaterial: { freePct: 2, dockPerBuPerPoint: 0.02 } }).foreignMaterial, /over 2% docks \$0\.02/)
  assert.equal(E.textFor({}).foreignMaterial, '')
})

test('the formula editor knows the foreign material dock variable', () => {
  const formula = require('../src/cass/mathFormulas.cjs').formulaFor('dry_corn', 'dryNetPay')
  assert.equal(formula.stock, 'cornValue + premium + fmDock + assessment')
  assert.ok(formula.vars.fmDock)
})

/* ------------------------------- existing data ------------------------------- */

test('loads saved before this change are paid exactly as before', () => {
  const contracts = [contract('a', { pricePerBu: 4.5, payoutDueDate: '2026-12-15' }), contract('b', { pricePerBu: 5, contractDate: '2026-05-01' })]
  const loads = [load('D1', 24.5, 17.3), load('D2', 26.1, 19.2), load('D3', 25, 15.1)]
  const cass = book(contracts, loads, { D1: { contractId: 'a' }, D2: { contractId: 'b', fieldId: 'f1' } })
  const out = present(cass)
  for (const row of out.lines) {
    const owner = contracts.find((item) => item.id === row.contractId)
    if (!owner) {
      assert.equal(row.portions.length, 0)
      continue
    }
    const old = DC.calculateDryCornLoad({ wetTons: row.wetTons, moisturePct: row.moisturePct, pricePerBu: owner.pricePerBu, settings: cass.pricing.dry_corn.dryCorn })
    assert.equal(row.growerAmount, old.netPay)
    assert.equal(row.portions.length, 1)
    assert.equal(row.splitContracts, 0)
  }
})

test('the shipped files carry the contract priority, payout months and dock settings', () => {
  const built = fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')
  for (const text of ['Place waiting loads by contract date', 'Payout months', 'Foreign material and overnight loads', 'Split by contract amount', 'Overnight (night-before) moisture points']) assert.ok(built.includes(text), text)
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const main = fs.readFileSync(path.join(__dirname, '../dist/assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const screen = main.slice(main.indexOf('function as(__p){'), main.indexOf('function os(e){'))
  assert.ok(screen.includes('__L=__dc?__dc.calculateNew:L,'), 'the new-load strip plans the split')
  assert.ok(screen.includes('i0=(__dc?__dc.calculate:L)({'), 'Recent loads figure each saved load as saved')
})
