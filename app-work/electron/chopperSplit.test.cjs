const { test } = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const T = require('../src/cass/auditTrace.cjs')
const A = require('../src/cass/auditChecks.cjs')
const D = require('../src/cass/dairyAnalytics.cjs')
const Qb = require('../src/cass/quickbooksIif.cjs')
const Sync = require('./syncDecompose.cjs')
const { F } = M

const CORN = 'corn_silage'
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`)
const chopper = (id, chopping, extra = {}) => ({ id, name: `Chopper ${id.toUpperCase()}`, active: true, operatorType: 'custom', rates: { [extra.commodity || CORN]: { chopping, ...extra.rates } }, ...extra.record })
const load = (ticketNumber, wetTons, chopperId, extra = {}) => ({ ticketNumber: String(ticketNumber), customer: 'Sample Farm', wetTons, moisturePct: 65, arrivedAt: '2026-09-10T10:00:00', chopperId, fieldId: 'f1', ...extra })
const percent = (...shares) => ({ mode: 'percent', shares: shares.map(([chopperId, value]) => ({ chopperId, percent: value })) })

function book({ commodity = CORN, loads, choppers, acres = 100, split, fieldChopper = '', defaultChopper = '', program = {}, contracts = [] }) {
  return {
    commodity,
    harvest: {
      loads: loads.map(({ chopperId, fieldId, assign, ...row }) => row),
      samples: [],
      assign: Object.fromEntries(loads.map((row) => [row.ticketNumber, { fieldId: row.fieldId, ...(row.chopperId ? { chopperId: row.chopperId } : {}), ...row.assign }])),
      chopperSplit: split || {},
    },
    program: { ...F.defaultSilageProgram(), ...program },
    pricing: { ...M.defaultPricing(commodity), growerPerPayTon: 40, defaultChopperId: defaultChopper },
    contracts,
    growers: [],
    fields: [{ id: 'f1', name: 'North 100', acres, chopperId: fieldChopper }, { id: 'f2', name: 'South 40', acres: 40 }],
    truckUnits: [],
    truckingCompanies: [],
    choppers,
  }
}

const pay = (ctx, id) => M.settlementFor('chopper', id, M.presentHarvest(ctx).lines, { commodity: ctx.commodity, company: ctx.choppers.find((row) => row.id === id) }).net
const total = (lines, key) => M.money(lines.reduce((sum, line) => sum + line.pgcil[key], 0))
const only = (ctx) => M.presentHarvest(ctx).chopperFields[0]

/** Every place that shows chopper cost has to agree. */
function agrees(ctx) {
  const present = M.presentHarvest(ctx)
  const { lines } = present
  const chopping = total(lines, 'chopping')
  const parties = M.settlementParties('chopper', lines).filter(Boolean)
  const settled = parties.map((id) => M.settlementFor('chopper', id, lines, { commodity: ctx.commodity }))
  assert.equal(M.money(settled.reduce((sum, row) => sum + row.totals.chopping, 0)), chopping, 'settlements add up to the loads')
  assert.equal(M.commodityStatement(lines).chopping.total, chopping, 'the statement matches')
  for (const field of present.chopperFields.filter((row) => row.pay != null)) assert.equal(M.money(field.rows.reduce((sum, row) => sum + row.pay, 0)), field.pay, 'the field rows add up')
  for (const line of lines) {
    const trace = T.traceCassLoad(ctx, line.ticketNumber)
    assert.deepEqual(trace.steps.filter((step) => !step.ok).map((step) => step.title), [], `the walkthrough of ${line.ticketNumber} reconciles`)
  }
  return { present, lines, chopping }
}

const TWO = [chopper('a', { basis: 'acre', rate: 75 }), chopper('b', { basis: 'acre', rate: 80 })]

test('two per-acre choppers share the field by the tons each delivered', () => {
  const ctx = book({ loads: [load(1, 30, 'a'), load(2, 30, 'a'), load(3, 40, 'b')], choppers: TWO })
  const { chopping } = agrees(ctx)
  assert.equal(pay(ctx, 'a'), 4500)
  assert.equal(pay(ctx, 'b'), 3200)
  assert.equal(chopping, 7700)
  const field = only(ctx)
  assert.equal(field.status, 'tons')
  assert.deepEqual(field.rows.map((row) => [row.chopperId, row.percent, row.acres, row.pay]), [['a', 60, 60, 4500], ['b', 40, 40, 3200]])
})

test('shares follow delivered tons, not dry tons, and move as loads arrive', () => {
  const loads = [load(1, 50, 'a', { moisturePct: 72 }), load(2, 50, 'b', { moisturePct: 60 })]
  const ctx = book({ loads, choppers: TWO })
  assert.deepEqual([pay(ctx, 'a'), pay(ctx, 'b')], [3750, 4000])
  const later = book({ loads: [...loads, load(3, 100, 'b')], choppers: TWO })
  assert.deepEqual([pay(later, 'a'), pay(later, 'b')], [1875, 6000])
  agrees(later)
})

test('per-ton rates pay each chopper on their own loads, also beside a per-acre chopper', () => {
  const ctx = book({ loads: [load(1, 40, 'a'), load(2, 35, 'b'), load(3, 25, 'c')], choppers: [TWO[0], chopper('b', { basis: 'straight_ton', rate: 9 }), chopper('c', { basis: 'adjusted_ton', rate: 10 })] })
  const { lines } = agrees(ctx)
  assert.equal(pay(ctx, 'a'), 3000)
  assert.equal(pay(ctx, 'b'), 315)
  assert.equal(pay(ctx, 'c'), M.money(lines[2].payTons * 10))
})

test('uneven shares keep every acre and every cent', () => {
  const choppers = ['a', 'b', 'c'].map((id) => chopper(id, { basis: 'acre', rate: 77.77 }))
  for (const acres of [100, 33.3, 71.37]) {
    const byTons = book({ acres, choppers, loads: [load(1, 20, 'a'), load(2, 20, 'b'), load(3, 20, 'c')] })
    const byPercent = book({ acres, choppers, loads: [load(1, 21.3, ''), load(2, 19.77, ''), load(3, 23.01, '')], split: { 'field:f1': percent(['a', 33.33], ['b', 33.33], ['c', 33.34]) } })
    for (const ctx of [byTons, byPercent]) {
      const { chopping, present } = agrees(ctx)
      assert.equal(chopping, M.money(acres * 77.77))
      near(present.chopperFields[0].rows.reduce((sum, row) => sum + row.acres, 0), acres)
    }
  }
})

test('percentages pay each chopper their part at their own rate, for every rate type', () => {
  const choppers = [...TWO, chopper('t', { basis: 'straight_ton', rate: 9 }), chopper('p', { basis: 'adjusted_ton', rate: 10 })]
  const loads = [load(1, 60, 'a'), load(2, 40, '')]
  const acre = book({ loads, choppers, split: { 'field:f1': percent(['a', 70], ['b', 30]) } })
  assert.deepEqual([pay(acre, 'a'), pay(acre, 'b')], [5250, 2400])
  assert.equal(agrees(acre).chopping, 7650)
  const mixed = book({ loads, choppers, split: { 'field:f1': percent(['a', 50], ['t', 25], ['p', 25]) } })
  const { lines } = agrees(mixed)
  assert.deepEqual([pay(mixed, 'a'), pay(mixed, 't')], [3750, 225])
  near(pay(mixed, 'p'), (lines[0].payTons + lines[1].payTons) * 2.5, 0.0051)
  assert.equal(M.settlementFor('chopper', 'a', lines).totals.wetTons, 50)
})

test('percentages can replace tons on a field where every load names its chopper, and on a one-chopper field', () => {
  const split = { 'field:f1': percent(['a', 25], ['b', 75]) }
  const named = book({ loads: [load(1, 90, 'a'), load(2, 10, 'b')], choppers: TWO, split })
  assert.deepEqual([pay(named, 'a'), pay(named, 'b')], [1875, 6000])
  const one = book({ loads: [load(1, 90, 'a')], choppers: TWO, split })
  assert.deepEqual([pay(one, 'a'), pay(one, 'b')], [1875, 6000])
})

test('nobody is paid until the percentages are complete', () => {
  const loads = [load(1, 50, 'a'), load(2, 50, 'b')]
  const cases = [
    [percent(['a', 60], ['b', 30]), /add up to 90%/],
    [percent(['a', 60], ['b', 50]), /add up to 110%/],
    [percent(['a', 99.9999]), /99\.9999%/],
    [percent(), /No percentages/],
    [percent(['a', 50], ['', 50]), /Pick a chopper/],
    [percent(['a', 50], ['a', 50]), /listed twice/],
    [percent(['a', 100], ['b', 0]), /above 0/],
    [percent(['a', 50], ['gone', 50]), /no longer on CPHT/],
  ]
  for (const [split, message] of cases) {
    const ctx = book({ loads, choppers: TWO, split: { 'field:f1': split } })
    const { lines, chopping } = agrees(ctx)
    assert.equal(chopping, 0)
    assert.match(M.chopperHolds(lines)[0].message, message)
    assert.equal(only(ctx).pay, null)
    assert.deepEqual([pay(ctx, 'a'), pay(ctx, 'b')], [0, 0])
  }
})

test('loads that name no chopper hold the whole field and are listed', () => {
  const ctx = book({ loads: [load(1, 50, 'a'), load(2, 50, 'b'), load(3, 20, '')], choppers: TWO })
  const [hold] = M.chopperHolds(agrees(ctx).lines)
  assert.match(hold.message, /1 of 3 loads does not name a chopper \(ticket 3\)/)
  assert.deepEqual([pay(ctx, 'a'), pay(ctx, 'b')], [0, 0])
  const oneNamed = book({ loads: [load(1, 50, 'a'), load(2, 50, '')], choppers: TWO })
  assert.equal(only(oneNamed).status, 'hold')
})

test('the Pricing Rules default does not name a chopper on a shared field, the field default does', () => {
  const loads = [load(1, 50, 'b'), load(2, 50, '')]
  assert.equal(only(book({ loads, choppers: TWO, defaultChopper: 'a' })).status, 'hold')
  const ctx = book({ loads, choppers: TWO, fieldChopper: 'a' })
  assert.deepEqual([pay(ctx, 'a'), pay(ctx, 'b')], [3750, 4000])
})

test('a load with no delivered tons holds a shared field', () => {
  assert.match(only(book({ loads: [load(1, 50, 'a'), load(2, 0, 'b')], choppers: TWO })).problem, /Ticket 2 has no delivered tons/)
})

test('one chopper is paid as before with nothing to enter', () => {
  const program = { chopping: { basis: 'acre', rate: 60 }, supportVehicles: { rate: 5 } }
  for (const options of [
    { loads: [load(1, 50, 'a'), load(2, 31.7, 'a')] },
    { loads: [load(1, 50, ''), load(2, 31.7, '')], defaultChopper: 'b' },
    { loads: [load(1, 50, ''), load(2, 31.7, '')] },
    { loads: [load(1, 50, 'a'), load(2, 31.7, 'b', { fieldId: 'f2' })] },
    { loads: [load(1, 50, 'a', { fieldId: '' }), load(2, 31.7, 'b', { fieldId: '' })] },
  ]) {
    const ctx = book({ choppers: TWO, program, ...options })
    const now = M.presentHarvest(ctx)
    assert.deepEqual(now.lines.map((line) => line.pgcil), M.presentHarvest({ ...ctx, oldChopperMath: true }).lines.map((line) => line.pgcil))
    assert.ok(now.chopperFields.every((field) => field.status === 'single'))
    assert.deepEqual(M.chopperPayChange(ctx, now), [])
  }
})

test('a hold on one field leaves the other fields payable, and a trip fee waits for the first payable field', () => {
  const choppers = [chopper('a', { basis: 'acre', rate: 75 }, { record: { fuelUse: { [CORN]: { mobilizationFee: 500 } } } }), TWO[1]]
  const loads = [load(1, 50, 'a'), load(2, 50, 'b'), load(3, 5, '')]
  assert.equal(pay(book({ loads, choppers }), 'a'), 0)
  const ctx = book({ loads: [...loads, load(4, 20, 'a', { fieldId: 'f2' })], choppers })
  assert.equal(pay(ctx, 'a'), 40 * 75 + 500)
  assert.equal(M.settlementFor('chopper', 'a', M.presentHarvest(ctx).lines).heldFields.length, 1)
})

test('swathing, merging and support follow the same shares, one alfalfa cutting at a time', () => {
  const commodity = 'alfalfa_silage'
  const rates = (swathing, merging) => ({ commodity, rates: { swathing: { basis: 'acre', rate: swathing }, merging: { basis: 'acre', rate: merging }, support: { rate: 12 } } })
  const choppers = [chopper('a', { basis: 'acre', rate: 30 }, rates(10, 5)), chopper('b', { basis: 'acre', rate: 40 }, rates(12, 6))]
  const contracts = [{ id: 'c1', name: 'Hay', commodity, growerId: '', status: 'final', active: true, scaleNames: 'Sample Farm', fields: [{ name: 'North 100', acresByCutting: { first: 80, second: 60 } }], cuttings: { first: { on: true, acres: 80 }, second: { on: true, acres: 60 } } }]
  const cut = (cutting) => ({ assign: { contractId: 'c1', cutting } })
  const loads = [load(1, 30, 'a', cut('first')), load(2, 10, 'b', cut('first')), load(3, 20, 'a', cut('second'))]
  const ctx = book({ commodity, choppers, contracts, loads })
  const { lines } = agrees(ctx)
  assert.equal(M.presentHarvest(ctx).chopperFields.length, 2)
  assert.equal(pay(ctx, 'a'), (60 + 60) * 45)
  assert.equal(pay(ctx, 'b'), 20 * 58)
  assert.equal(total(lines, 'supportVehicles'), 36)
  const split = { 'field:f1|first': percent(['a', 50], ['b', 50]) }
  const byPercent = book({ commodity, choppers, contracts, loads, split })
  agrees(byPercent)
  assert.equal(pay(byPercent, 'a'), 40 * 45 + 60 * 45)
  assert.equal(pay(byPercent, 'b'), 40 * 58)
})

test('in-house equipment on a shared field carries its campaign cost once', () => {
  const owned = { costMode: 'owned', purchasePrice: 500000, salvageValue: 100000, expectedLifeYears: 10, annualHoursOfUse: 400, unitCount: 1, hours: 100 }
  const cost = F.ownedCampaignCost(owned)
  const inhouse = chopper('h', owned, { record: { operatorType: 'inhouse' }, rates: { support: { costMode: 'lease', rate: 2 } } })
  const loads = [load(1, 50, 'h'), load(2, 50, 'b')]
  for (const split of [undefined, { 'field:f1': percent(['h', 40], ['b', 60]) }]) {
    const ctx = book({ loads, choppers: [inhouse, TWO[1]], split })
    const { lines } = agrees(ctx)
    const settled = M.settlementFor('chopper', 'h', lines)
    assert.equal(settled.totals.chopping, cost)
    assert.equal(pay(ctx, 'b'), split ? 4800 : 4000)
  }
})

test('QuickBooks and Dairy Analytics use the same shares and leave a held field out', () => {
  const analytics = (ctx) => D.loadsOf(CORN, { cass: { harvests: { [CORN]: ctx.harvest }, pricing: { [CORN]: ctx.pricing }, contracts: [], fields: ctx.fields, choppers: ctx.choppers, pileScales: [] }, growers: [], truckUnits: [], truckingCompanies: [], programFor: () => ctx.program })
  const entries = (ctx) => Qb.collectCommodityEntries({ commodity: CORN, lines: M.presentHarvest(ctx).lines, choppers: ctx.choppers, include: { grower: false } })
  const loads = [load(1, 50, 'a'), load(2, 50, 'b')]
  const good = book({ loads, choppers: TWO, split: { 'field:f1': percent(['a', 70], ['b', 30]) } })
  assert.deepEqual(entries(good).map((row) => row.net), [5250, 2400])
  assert.equal(M.money(analytics(good).reduce((sum, row) => sum + row.source.pgcil.chopping, 0)), 7650)
  assert.ok(analytics(good).every((row) => !row.needs.chopping.length))
  const held = book({ loads, choppers: TWO, split: { 'field:f1': percent(['a', 70], ['b', 20]) } })
  assert.deepEqual(entries(held), [])
  assert.ok(analytics(held).every((row) => row.needs.chopping.includes('chopperSplit')))
  assert.equal(M.commodityStatement(M.presentHarvest(held).lines).chopperHeld, 2)
})

test('the audit names the field that is not payable', () => {
  const ctx = book({ loads: [load(1, 50, 'a'), load(2, 50, '')], choppers: TWO })
  const report = A.auditAll({ cassContexts: { [CORN]: ctx } })
  const found = report.findings.filter((row) => row.title === 'Choppers not payable')
  assert.equal(found.length, 1)
  assert.match(found[0].message, /North 100: 1 of 2 loads/)
  assert.equal(report.findings.filter((row) => /reconcile|add up/.test(row.title)).length, 0)
})

test('the old total and the difference are shown without touching anything saved', () => {
  const ctx = book({ loads: [load(1, 50, 'a'), load(2, 50, 'b')], choppers: TWO })
  const before = structuredClone(ctx)
  assert.deepEqual(M.chopperPayChange(ctx, M.presentHarvest(ctx)), [
    { chopperId: 'a', before: 7500, now: 3750, waiting: false, difference: -3750 },
    { chopperId: 'b', before: 8000, now: 4000, waiting: false, difference: -4000 },
  ])
  assert.deepEqual(ctx, before)
  const held = book({ loads: [load(1, 50, 'a'), load(2, 50, '')], choppers: TWO })
  assert.deepEqual(M.chopperPayChange(held, M.presentHarvest(held)).map((row) => [row.waiting, row.difference]), [[true, null]])
})

test('percentages are saved per field, kept when the office goes back to tons, and sync between stations', () => {
  const harvest = {}
  M.Split.saveSplit(harvest, 'field:f1', percent(['a', 60], ['b', 40]))
  M.Split.saveSplit(harvest, 'field:f1', { ...harvest.chopperSplit['field:f1'], mode: 'tons' })
  assert.deepEqual(harvest.chopperSplit['field:f1'], { mode: 'tons', shares: [{ chopperId: 'a', percent: 60 }, { chopperId: 'b', percent: 40 }] })
  M.Split.saveSplit(harvest, 'field:f2', { mode: 'tons', shares: [] })
  assert.deepEqual(Object.keys(harvest.chopperSplit), ['field:f1'])
  const map = Sync.decomposeCassState({ harvests: { [CORN]: { loads: [], ...harvest } } })
  const back = Sync.rehydrateCassState([...map.values()], {})
  assert.deepEqual(back.harvests[CORN].chopperSplit, harvest.chopperSplit)
})
