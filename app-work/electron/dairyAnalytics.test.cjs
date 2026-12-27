/**
 * Dairy Analytics counts every uploaded load of every commodity, whatever is
 * missing from it. All names and numbers here are made up.
 * node --test app-work/electron/dairyAnalytics.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { COMMODITIES } = require('../src/cass/commodities.cjs')

// Put on the one commodity list before anything reads it: a future commodity needs no other change.
COMMODITIES.push({ id: 'moon_melon', label: 'Moon Melon', short: 'Melon', cass: true })

const M = require('../src/cass/cassMath.cjs')
const A = require('../src/cass/dairyAnalytics.cjs')
const Scale = require('../src/cass/scaleImport.cjs')

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`)

function book() {
  return {
    harvests: Object.fromEntries(COMMODITIES.map(({ id }) => [id, { loads: [], samples: [], holds: {}, excluded: {}, assign: {}, held: [], readings: [], moistureChoice: {} }])),
    pricing: Object.fromEntries(M.CASS_IDS.map((id) => [id, M.defaultPricing(id)])),
    contracts: [],
    fields: [],
    choppers: [],
    pileScales: [],
    homeLocation: {},
  }
}

function inputFor(cass, over = {}) {
  return { cass, hmcLoads: [], hmcContracts: [], growers: [], truckUnits: [], truckingCompanies: [], dairySettings: {}, programFor: () => M.F.defaultSilageProgram(), statementOptions: { asOf: '2026-11-01' }, ...over }
}

const PRODUCTS = { hmc: 'High Moisture Corn', dry_corn: 'Dry Corn', corn_silage: 'Corn Silage', alfalfa_silage: 'Alfalfa Haylage', sorghum_silage: 'Sorghum Silage', small_grains_silage: 'Small Grains Silage', moon_melon: 'Moon Melon' }

/** Two loads of each commodity, 20 and 30 tons. The second has only a ticket and tons. */
function importedBook() {
  const cass = book()
  let n = 0
  const tickets = Object.entries(PRODUCTS).flatMap(([commodity, product], index) => [
    { ticketNumber: `7${index}001`, commodity, product, tons: 20, customer: 'Rill Farm East', truckNumber: '7', haulerName: 'Comet Hauling', arrivedAt: '2026-10-05T15:00:00.000Z' },
    { ticketNumber: `7${index}002`, commodity, product, tons: 30, customer: '', truckNumber: '', haulerName: '', arrivedAt: '' },
  ])
  Scale.saveTickets(cass, Scale.routeTickets(tickets).byCommodity, { newId: (kind) => `${kind}${(n += 1)}`, whenText: () => '' })
  return cass
}

const setTests = (cass, at, moisture, weight) => Object.assign(cass.harvests.hmc.held[at].load, { testedMoisture: moisture, testedBushelWeight: weight })

const HMC_CONTRACT = { id: 'c1', growerId: 'g1', fields: [{ id: 'f1', name: 'North' }], tranches: [{ option: 'opt2_dec_2026', cmePrice: 4, basis: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }] }
const finished = (over) => ({ id: 'l1', ticketNumber: '70001', growerId: 'g1', contractId: 'c1', fieldId: 'f1', date: '2026-10-05', deliveredTons: 20, testedMoisture: 28, testedBushelWeight: 55, ...over })

test('every commodity on the list shows its imported loads and tons, with nothing but tons on them', () => {
  const { rows, total } = A.analyze(inputFor(importedBook()))
  assert.deepEqual(rows.map((row) => row.id), COMMODITIES.map((item) => item.id))
  for (const row of rows) {
    assert.equal(row.counts.loads, 2, row.id)
    assert.equal(row.counts.tons.value, 50, row.id)
    assert.equal(row.counts.avgMoisture.value, null, row.id)
    assert.equal(A.missingText(row.counts.avgMoisture), '2 of 2 loads missing moisture')
    assert.deepEqual([row.costs.grower.value, row.costs.allIn.value, row.costs.allIn.missing], [null, null, 2], row.id)
  }
  const hmc = rows.find((row) => row.id === 'hmc')
  assert.equal(hmc.counts.waiting, 2)
  assert.equal(A.missingText(hmc.costs.allIn), '2 of 2 loads still on the waiting list')
  assert.deepEqual([total.counts.loads, total.counts.tons.value], [14, 350])
})

test('an average uses only the loads with the value and says how many are missing it', () => {
  const cass = importedBook()
  setTests(cass, 0, 28, null)
  const [hmc] = A.analyze(inputFor(cass)).rows
  near(hmc.counts.avgMoisture.value, 28)
  near(hmc.counts.avgDryMatter.value, 72)
  assert.equal(A.missingText(hmc.counts.avgMoisture), '1 of 2 loads missing moisture')
  near(hmc.counts.payTons.value, 20 * (1 - (0.28 - 0.155)))
  near(hmc.counts.bushels.value, 20 * (1 - (0.28 - 0.155)) * 35.71)
  assert.equal(hmc.counts.avgBushelWeight.value, null)
  assert.equal(A.missingText(hmc.counts.avgBushelWeight), '2 of 2 loads missing bushel weight')
})

test('a silage load with 0 moisture or no tons is missing it, not zero', () => {
  const cass = book()
  cass.harvests.corn_silage.loads = [
    { ticketNumber: '1', wetTons: 20, moisturePct: 65 },
    { ticketNumber: '2', wetTons: 30, moisturePct: 0 },
    { ticketNumber: '3', moisturePct: 60 },
  ]
  const counts = A.countsOf(A.loadsOf('corn_silage', inputFor(cass)))
  assert.deepEqual([counts.loads, counts.tons.value, counts.avgMoisture.value], [3, 50, 65])
  assert.equal(A.missingText(counts.tons), '1 of 3 loads missing tons')
  assert.equal(A.missingText(counts.avgMoisture), '2 of 3 loads left out: 1 missing moisture, 1 missing tons')
})

test('dollars use only the loads whose cost is known', () => {
  const cass = book()
  cass.pricing.corn_silage.growerPerPayTon = 50
  cass.harvests.corn_silage.loads = [
    { ticketNumber: '1', wetTons: 20, moisturePct: 65 },
    { ticketNumber: '2', wetTons: 30 },
  ]
  const program = { ...M.F.defaultSilageProgram(), trucking: { mode: 'straight_ton_miles', flatPerLoad: 0, adjustedTonRate: 0, straightTonRate: 3, perMile: 0 } }
  const input = inputFor(cass, { programFor: () => program })
  const loads = A.loadsOf('corn_silage', input)
  const costs = A.costsOf('corn_silage', loads, input)
  assert.deepEqual([costs.grower.used, costs.grower.missing, costs.trucking.value], [1, 1, 60])
  near(costs.allIn.perPayTon, costs.allIn.value / loads[0].payTons)
  near(costs.allIn.dmPounds, 20 * 0.35 * 2000)
  const { lines, allIn } = A.costLines(loads)
  assert.equal(lines.find((line) => line.label === 'Trucking').value, 60)
  assert.equal(allIn.missing, 1)

  program.trucking.perMile = 4
  assert.deepEqual(A.costsOf('corn_silage', A.loadsOf('corn_silage', input), input).trucking.reasons, { moisture: 1, miles: 2 })
})

test('blank growers, fields, haulers, and trucks are one Not entered row; scale names are kept', () => {
  const input = inputFor(importedBook())
  for (const { id } of COMMODITIES) {
    const loads = A.loadsOf(id, input)
    const labels = (by) => A.groupLoads(id, loads, by, input).map((row) => row.label)
    assert.deepEqual(labels('grower'), ['Rill Farm East', A.NOT_ENTERED], id)
    assert.deepEqual(labels('hauler'), ['Comet Hauling', A.NOT_ENTERED], id)
    assert.deepEqual(labels('truck'), ['7 · Comet Hauling', A.NOT_ENTERED], id)
    assert.deepEqual(labels('field'), [A.NOT_ENTERED], id)
    assert.equal(A.groupLoads(id, loads, 'day', input).reduce((sum, row) => sum + row.counts.loads, 0), 2)
  }
})

test('an HMC ticket counts once while it waits, after it moves, and if both copies are there', () => {
  const cass = importedBook()
  const read = (hmcLoads) => {
    const counts = A.countsOf(A.loadsOf('hmc', inputFor(cass, { hmcLoads })))
    return [counts.loads, counts.waiting, counts.tons.value]
  }
  assert.deepEqual(read([]), [2, 2, 50])
  assert.deepEqual(read([finished({ ticketNumber: 'T-70001' })]), [2, 1, 50])
  cass.harvests.hmc.held.shift()
  assert.deepEqual(read([finished()]), [2, 1, 50])
})

test('a waiting HMC ticket with another letter still counts beside a load saved without one', () => {
  const cass = book()
  cass.harvests.hmc.held = [{ id: 'h1', ticketNumber: 'B70001', load: { deliveredTons: 20 } }]
  assert.equal(A.loadsOf('hmc', inputFor(cass, { hmcLoads: [finished({ ticketNumber: '70001' })] })).length, 2)
})

test('a parked silage load counts once and has no dollars yet', () => {
  const cass = book()
  cass.pricing.corn_silage.growerPerPayTon = 50
  cass.harvests.corn_silage.loads = [{ ticketNumber: '1', wetTons: 20, moisturePct: 65 }]
  const row = (ticket) => ({ id: ticket, ticketNumber: ticket, growerId: '', fieldId: '', row: { ticketNumber: ticket, wetTons: 30, moisturePct: 60 } })
  cass.harvests.corn_silage.held = [row('1'), row('2')]
  const input = inputFor(cass)
  const loads = A.loadsOf('corn_silage', input)
  const counts = A.countsOf(loads)
  assert.deepEqual([counts.loads, counts.waiting, counts.tons.value], [2, 1, 50])
  const alone = A.loadsOf('corn_silage', inputFor({ ...cass, harvests: { ...cass.harvests, corn_silage: { ...cass.harvests.corn_silage, held: [] } } }))
  assert.equal(A.costsOf('corn_silage', loads, input).grower.value, A.costsOf('corn_silage', alone, input).grower.value)
})

test('with nothing missing, HMC dollars equal the printed statement', () => {
  const loads = [finished(), finished({ id: 'l2', ticketNumber: '70009', deliveredTons: 25, testedMoisture: 31 })]
  const dairySettings = { feedShrinkPercent: 10, pgcil: { packingPerTon: 2 }, interest: { annualRatePercent: 8 } }
  const input = inputFor(book(), { hmcLoads: loads, hmcContracts: [HMC_CONTRACT], dairySettings })
  const printed = M.hmcCommodityStatement({ loads, contracts: [HMC_CONTRACT], growers: [], settings: dairySettings, asOf: '2026-11-01' })
  const costs = A.costsOf('hmc', A.loadsOf('hmc', input), input)
  for (const key of ['grower', 'pgcil', 'shrink', 'interest', 'allIn']) assert.equal(costs[key].value, printed[key].total, key)
  assert.equal(A.countsOf(A.loadsOf('hmc', input)).avgMoisture.value.toFixed(3), printed.avgMoisturePct.toFixed(3))
  assert.equal(costs.chopping.value, null)
  // A finished load without moisture is left out of the dollars, not figured at 0%.
  const short = inputFor(book(), { hmcLoads: [...loads, finished({ id: 'l3', ticketNumber: '70010', testedMoisture: null })], hmcContracts: [HMC_CONTRACT], dairySettings })
  const after = A.costsOf('hmc', A.loadsOf('hmc', short), short)
  assert.deepEqual([after.grower.value, after.grower.missing], [printed.grower.total, 1])
})

test('analytics changes nothing in the book, so settlements, exports, and pay still see finished loads only', () => {
  const cass = importedBook()
  setTests(cass, 0, 28, 55)
  const before = structuredClone(cass)
  const input = inputFor(cass)
  const { rows } = A.analyze(input)
  A.groupLoads('hmc', rows[0].loads, 'grower', input)
  assert.deepEqual(cass, before)
  const code = (name) => fs.readFileSync(path.join(__dirname, '../src/cass', name), 'utf8')
  for (const name of fs.readdirSync(path.join(__dirname, '../src/cass'))) {
    if (/\.(cjs|jsx?)$/.test(name) && !['dairy.jsx', 'dairyAnalytics.cjs'].includes(name)) assert.doesNotMatch(code(name), /(from |require\()'\.\/dairyAnalytics/, name)
  }
  // The printed statement on the same screen is still built from the finished loads.
  assert.match(code('dairy.jsx'), /sheets=\{\[\{ commodity: 'hmc', hmc: \{ loads: hmcLoads, contracts, growers \} \}, \.\.\.rows\]\}/)
  assert.match(code('dairy.jsx'), /include=\{M\.COMMODITIES\.map/)
})
