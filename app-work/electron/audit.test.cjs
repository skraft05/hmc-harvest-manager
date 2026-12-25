/**
 * node --test app-work/electron/audit.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const M = require('../src/cass/cassMath.cjs')
const T = require('../src/cass/auditTrace.cjs')
const { auditAll } = require('../src/cass/auditChecks.cjs')
const { walkthroughHtml, findingsHtml } = require('../src/cass/auditDoc.cjs')
const demo = require('../src/harvest-day/demo-lines.json')

const F = M.F

/** The shipped HMC math from the main window's shared chunk (what the Load audit calls). */
let shipped = null
async function hmcMath() {
  if (shipped) return shipped
  if (!globalThis.document) globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) }
  const fs = require('node:fs')
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const main = fs.readFileSync(path.join(__dirname, '../dist/assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  const imports = main.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1]
  const local = (name) => imports.split(',').map((pair) => pair.trim().split(' as ')).find(([, as]) => as === name)[0]
  const calc = main.match(/(\w+)\(\{testedBushelWeight:n\.testedBushelWeight/)[1]
  const price = main.match(/\?(\w+)\(i\.tranches\[0\]\):0,c0?=/)[1]
  const mod = await import(pathToFileURL(path.join(__dirname, '../dist/assets', chunk)).href)
  const chunkSource = fs.readFileSync(path.join(__dirname, '../dist/assets', chunk), 'utf8')
  const exported = (name) => chunkSource.match(new RegExp(`[{,]${name} as (\\w+)[,}]`))[1]
  shipped = {
    calculateLoad: mod[local(calc)],
    tranchePrice: mod[local(price)],
    padDock: mod[local('__hrPad')],
    quality: mod[local('__hrQual')],
    pullOut: mod[local('__hrPull')],
    percentCell: mod[local('__hrPct')],
    loadBlock: mod[local('__hrBlock')],
    dairyRows: mod[exported('It')],
    dairyTotals: mod[exported('Lt')],
    normalizeSettings: mod[exported('Ct')],
    loadSheet: mod[exported('Zt')],
    settlementSheet: mod[exported('an')],
    progressSheet: mod[exported('on')],
    portal: mod[exported('An')],
    progressEmail: mod[exported('dn')],
    loadSheets: mod.hmcShared_hrSheets,
    loadSplit: mod.hmcShared_hrSplit,
    landownerOf: mod.hmcShared_hrOwner,
    loadFee: mod.hmcShared_hrFee,
    mainSource: main,
    chunkSource,
  }
  return shipped
}

function program(extra = {}) {
  return {
    ...F.defaultSilageProgram(),
    packing: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 1.5 },
    plastic: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 0.8 },
    inoculant: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 1.1 },
    labour: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 0.9 },
    chopping: { basis: 'acre', rate: 28 },
    supportVehicles: { rate: 6 },
    trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 4, perMile: 0.5, flatPerLoad: 0, straightTonRate: 0 },
    fuelSurcharge: { basis: 'percent_trucking', rate: 5 },
    extras: [{ id: 'x1', name: 'Pile cleanup', method: 'flat_load', rate: 12 }],
    ...extra,
  }
}

const scaleLoad = (ticket, grossLb, tareLb, moisturePct, extra = {}) => ({
  ticketNumber: ticket,
  customer: 'Bernie Hoogland 3T',
  arrivedAt: '2026-09-25T15:00:00.000Z',
  arrivedWall: 'Sep 25, 9:00 AM',
  grossLb,
  tareLb,
  netLb: grossLb - tareLb,
  wetTons: Math.round(((grossLb - tareLb) / 2000) * 1000) / 1000,
  truckNumber: '7',
  haulerName: 'Badger Trucking',
  moisturePct,
  dryMatterPct: 100 - moisturePct,
  ...extra,
})

function cleanCass(overrides = {}) {
  const loads = overrides.loads || [scaleLoad('5001', 80000, 28600, 67), scaleLoad('5002', 79100, 28400, 66.4), scaleLoad('5003', 81240, 28750, 68)]
  const assign = {}
  for (const load of loads) assign[load.ticketNumber] = { chopperId: 'ch1', truckingCompanyId: 'tc1' }
  return {
    commodity: 'corn_silage',
    harvest: { loads, samples: [], holds: {}, excluded: {}, assign, ...(overrides.harvest || {}) },
    program: overrides.program || program(),
    pricing: { ...M.defaultPricing('corn_silage'), ...(overrides.pricing || {}) },
    contracts: overrides.contracts || [{ id: 'c1', growerId: 'g1', commodity: 'corn_silage', pricePerPayTon: 40, infoPremiumAddon: true, harvestYear: '2026', active: true }],
    growers: overrides.growers || [{ id: 'g1', name: 'Bernie Hoogland', active: true }],
    fields: overrides.fields || [{ id: 'f1', name: 'Hoogland 3T', acres: 40, year: '2026', milesManual: 92, homeMiles: 92, active: true }],
    homeLocation: overrides.homeLocation || { name: 'Yard', lat: 43.1, lng: -89.4 },
    choppers: overrides.choppers || [{ id: 'ch1', name: 'Valley Custom', operatorType: 'custom' }],
    truckUnits: [],
    truckingCompanies: overrides.truckingCompanies || [{ id: 'tc1', name: 'Badger Trucking', active: true }],
    pileScales: [],
  }
}

const hmcContract = (extra = {}) => ({
  id: 'h1',
  growerId: 'g1',
  name: 'Hoogland HMC 2026',
  correctionSlope: 0.25,
  tranches: [{ option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }],
  ...extra,
})

const hmcLoad = (extra = {}) => ({
  id: 'l1',
  ticketNumber: '33066',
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

const hmcPgcil = { pgcil: { packingPerTon: 2, coveringPerTon: 1, inoculantPerTon: 1, labourPerTon: 1 } }

function cleanInput(math, extra = {}) {
  const ctx = cleanCass()
  return {
    cassContexts: { corn_silage: ctx },
    hmc: { loads: [hmcLoad()], contracts: [hmcContract()], settings: { fees: { padDockPerLoad: 25, pullOutPerLoad: 15 }, ...hmcPgcil } },
    growers: ctx.growers,
    truckUnits: [],
    truckingCompanies: ctx.truckingCompanies,
    calculateLoad: math.calculateLoad,
    tranchePrice: math.tranchePrice,
    asOf: '2026-11-25',
    ...extra,
  }
}

const titles = (report, section) => report.findings.filter((row) => !section || row.section === section).map((row) => row.title)

/* -------------------------------- trace mode -------------------------------- */

test('trace mode records steps without changing a single CASS number', () => {
  const contexts = [
    cleanCass(),
    { commodity: 'corn_silage', harvest: { loads: demo.lines.slice(0, 80).map((line) => ({ ...line })), samples: [], holds: {}, excluded: {}, assign: {} }, program: program(), pricing: M.defaultPricing('corn_silage'), contracts: [], growers: [], fields: [] },
  ]
  for (const ctx of contexts) {
    const plain = M.presentHarvest(ctx)
    const seen = []
    const traced = M.presentHarvest({ ...ctx, trace: (ticket, key) => seen.push(`${ticket}:${key}`) })
    assert.deepEqual(traced.lines, plain.lines)
    assert.ok(seen.length >= plain.lines.length * 2)
  }
  const again = M.presentHarvest(cleanCass())
  assert.deepEqual(again.lines, M.presentHarvest(cleanCass()).lines, 'the recorder is cleared after a traced run')
})

test('a CASS walkthrough shows inputs first and every step adds up to the app numbers', () => {
  const ctx = cleanCass()
  const trace = T.traceCassLoad(ctx, '5001')
  const line = M.presentHarvest(ctx).lines.find((row) => row.ticketNumber === '5001')
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((step) => !step.ok)))
  assert.deepEqual(trace.steps.map((step) => step.n), trace.steps.map((_, index) => index + 1))
  assert.deepEqual(trace.inputs.map((section) => section.title), ['Scale ticket', 'Moisture', 'Grower, contract, and field', 'CPHT (chopper and hauler)', 'Pricing Rules', 'PGCIL program used on this load'])
  const step = (id) => trace.steps.find((row) => row.id === id)
  assert.equal(step('net').result, 51400)
  assert.equal(step('wetTons').result, 25.7)
  assert.equal(step('payTons').plugged, '25.700 × (33.00 ÷ 30.00)')
  assert.ok(Math.abs(step('payTons').result - 28.27) < 1e-9)
  assert.equal(step('price').result, 40.5, '$40 contract + $0.50 information premium')
  assert.equal(step('growerGross').result, line.growerGross)
  assert.equal(step('growerGross').result, M.money(28.27 * 40.5))
  assert.equal(step('mileageDeduct').result, M.money((92 - 80) * 0.15 * 25.7))
  assert.equal(step('growerAmount').result, line.growerAmount)
  assert.equal(step('trucking').result, M.money(28.27 * 4 + 92 * 0.5))
  assert.equal(step('fuelSurcharge').result, M.money(line.pgcil.trucking * 0.05))
  assert.equal(step('extra-x1').result, 12)
  assert.equal(step('supportVehicles').result, 6)
  assert.equal(step('pgcilTotal').result, line.pgcil.total)
  assert.equal(step('allIn').result, M.money(line.growerAmount + line.pgcil.total))
  assert.equal(step('chopping-acres').result, 40 * 28)
})

test('acre charges split by pay tons and the last load takes the remainder to the cent', () => {
  const ctx = cleanCass()
  const shares = ['5001', '5002', '5003'].map((ticket) => T.traceCassLoad(ctx, ticket).steps.find((step) => step.id === 'chopping-share'))
  assert.ok(shares.every((step) => step.ok))
  assert.match(shares[2].formula, /^Last load/)
  assert.equal(M.money(shares.reduce((sum, step) => sum + step.result, 0)), 1120)
})

test('owned in-house chopping shows the campaign cost and each load share', () => {
  const ctx = cleanCass({
    program: program({ chopping: { basis: 'adjusted_ton', rate: 0 }, choppingInhouse: { costMode: 'owned', purchasePrice: 500000, salvageValue: 100000, expectedLifeYears: 10, annualHoursOfUse: 400, hours: 120, unitCount: 1 } }),
    choppers: [{ id: 'ch1', name: 'Kraft chopper', operatorType: 'inhouse' }],
  })
  const traces = ['5001', '5002', '5003'].map((ticket) => T.traceCassLoad(ctx, ticket))
  for (const trace of traces) assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((step) => !step.ok)))
  const cost = traces[0].steps.find((step) => step.id === 'chopping-owned-cost')
  assert.equal(cost.result, 12000)
  const total = traces.reduce((sum, trace) => sum + trace.steps.find((step) => step.id === 'chopping-owned-share').result, 0)
  assert.equal(M.money(total), 12000)
})

test('alfalfa names the cutting price it used', () => {
  const ctx = cleanCass({
    contracts: [{ id: 'c1', growerId: 'g1', commodity: 'alfalfa_silage', pricePerPayTon: 60, harvestYear: '2026', active: true, cuttings: { first: { on: true, price: 72, acres: 40 } } }],
    pricing: M.defaultPricing('alfalfa_silage'),
  })
  ctx.commodity = 'alfalfa_silage'
  ctx.program = program({ chopping: { basis: 'adjusted_ton', rate: 9 } })
  const trace = T.traceCassLoad(ctx, '5001')
  const price = trace.steps.find((step) => step.id === 'price')
  assert.equal(price.result, 72)
  assert.match(price.formula, /contract price for this cutting/)
  assert.equal(trace.ok, true)
})

test('a number that drifts from its formula is marked in the walkthrough', () => {
  const ctx = cleanCass()
  const { present, records } = T.collectCass(ctx)
  const line = { ...present.lines[0], growerGross: present.lines[0].growerGross + 1 }
  const trace = T.buildCassTrace(ctx, present, line, records.get(line.ticketNumber), null)
  assert.equal(trace.ok, false)
  assert.deepEqual(trace.steps.filter((step) => !step.ok).map((step) => step.id), ['growerGross', 'growerAmount'])
})

/* ----------------------------------- HMC ----------------------------------- */

test('the HMC walkthrough uses the shipped Load audit math and every step adds up', async () => {
  const math = await hmcMath()
  const trace = T.traceHmcLoad({ load: hmcLoad({ nightBefore: true, padDockApplied: true }), contracts: [hmcContract()], growers: [{ id: 'g1', name: 'Bernie Hoogland' }], settings: { fees: { padDockPerLoad: 25 } }, asOf: '2026-11-25', ...math })
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((step) => !step.ok)))
  const step = (id) => trace.steps.find((row) => row.id === id)
  assert.equal(step('moisture').result, 0.312)
  assert.ok(Math.abs(step('premiumMoisture').result - 0.292) < 1e-12)
  assert.ok(Math.abs(step('correctedTons').result - 24.5 * (1 - (0.312 - 0.155))) < 1e-9)
  assert.ok(Math.abs(step('correctedBushels').result - 24.5 * 0.843 * 35.71) < 1e-9)
  assert.equal(step('band').result, 0.05)
  assert.equal(step('price').result, 4.35)
  assert.equal(step('padDock').result, 25)
  assert.equal(step('compare').result, 0, 'one pricing option: Load audit and Dairy Analytics agree')
  assert.deepEqual(trace.inputs.map((section) => section.title), ['Load', 'Contract', 'Pricing Rules'])
})

const SPLIT_CONTRACT = () =>
  hmcContract({
    tranches: [
      { id: 't1', option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, percentOfTons: 0.6, payoutDueDate: '2026-12-10' },
      { id: 't2', option: 'opt2_dec_2026', cmePrice: 4.6, basis: 0.25, percentOfTons: 0.4, payoutDueDate: '2026-12-10' },
    ],
  })
const SPLIT_LOAD = () => hmcLoad({ testedMoisture: 29.8, testedBushelWeight: 56, foreignMaterial: 0.8, deliveredTons: 25.1 })
const normalSettings = (math, fees = {}) => math.normalizeSettings({ fees, pgcil: { packingPerTon: 0, grindingPerTon: 0, coveringPerTon: 0, inoculantPerTon: 0, labourPerTon: 0, electricityPerTon: 0 }, interest: { annualRatePercent: 0 } })

test('rule 1: a 60/40 contract splits every load across both options, and the Load audit and Dairy Analytics agree', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const load = SPLIT_LOAD()
  const input = { testedBushelWeight: 56, testedMoisture: 29.8, foreignMaterial: 0.8, deliveredTons: 25.1, nightBefore: false }
  // before: the whole load at the first option, $4.35
  const before = math.calculateLoad({ ...input, contractPricePerBu: 4.35 })
  assert.equal(M.money(before.grossPayout), 3379.85)
  assert.equal(M.money(before.netPayout), 3372.17)
  // after: 60% at $4.35 and 40% at $4.85
  const after = math.calculateLoad({ ...input, tranches: contract.tranches })
  assert.equal(M.money(after.correctedBushels), 768.15)
  assert.equal(after.blendedPricePerBu, 4.55)
  assert.equal(M.money(after.grossPayout), 3533.48)
  assert.equal(M.money(after.netPayout), 3525.8)
  assert.equal(M.money(after.netPayout - before.netPayout), 153.63)
  assert.deepEqual(after.tranchePayouts.map((row) => [row.share, row.price]), [[0.6, 4.35], [0.4, 4.85]])
  // Dairy Analytics, the app's own rows
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], [load], normalSettings(math))
  assert.equal(rows.length, 2)
  assert.equal(M.money(rows.reduce((sum, row) => sum + row.netAfterExtraFees, 0)), 3525.8)
  // and the CASS mirror of Dairy Analytics
  const statement = M.hmcCommodityStatement({ loads: [load], contracts: [contract], growers: [], settings: normalSettings(math), asOf: '2026-11-25' })
  assert.equal(M.money(statement.grower.total), 3525.8)
  // the walkthrough
  const trace = T.traceHmcLoad({ load, contracts: [contract], growers: [], settings: normalSettings(math), asOf: '2026-11-25', ...math })
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((step) => !step.ok)))
  assert.equal(trace.steps.find((step) => step.id === 'price').result, 4.55)
  assert.equal(M.money(trace.steps.find((step) => step.id === 'net').result), 3525.8)
  assert.equal(trace.steps.find((step) => step.id === 'compare').result, 0)
  assert.match(trace.steps.find((step) => step.id === 'net').plugged, /60% .*40%/)
  // and the Audit all report has nothing to say about the two screens
  const report = auditAll(cleanInput(math, { hmc: { loads: [load], contracts: [contract], settings: normalSettings(math) } }))
  assert.ok(!titles(report).includes('Load audit and Dairy Analytics dollars differ'))
  assert.ok(!titles(report).includes('Load audit net payout uses only the first pricing option'))
})

test('rule 1: Audit all notices when the Load audit and Dairy Analytics drift apart', async () => {
  const math = await hmcMath()
  const stale = (input) => math.calculateLoad({ ...input, tranches: undefined, contractPricePerBu: 4.35 })
  const report = auditAll(cleanInput(math, { calculateLoad: stale, hmc: { loads: [SPLIT_LOAD()], contracts: [SPLIT_CONTRACT()], settings: normalSettings(math) } }))
  assert.ok(titles(report).includes('Load audit and Dairy Analytics dollars differ'))
  assert.ok(titles(report).includes('Math does not reconcile'))
})

test('rule 2: a pad dock per-ton rate charges the rate times that load’s tons', async () => {
  const math = await hmcMath()
  const fees = { padDockRatePerTon: 3 }
  const heavy = hmcLoad({ id: 'a', ticketNumber: '1', deliveredTons: 24.5, padDockApplied: true })
  const light = hmcLoad({ id: 'b', ticketNumber: '2', deliveredTons: 10, padDockApplied: true })
  const off = hmcLoad({ id: 'c', ticketNumber: '3', deliveredTons: 30, padDockApplied: false })
  assert.equal(math.padDock(heavy, fees), 73.5, 'before: $3 once per load; now $3 x 24.5 t')
  assert.equal(math.padDock(light, fees), 30)
  // Dairy Analytics, the app's own rows, charges the same
  const contract = hmcContract()
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], [heavy, light, off], normalSettings(math, fees))
  assert.equal(M.money(rows.reduce((sum, row) => sum + row.padDockFees, 0)), 103.5)
  // the CASS mirror
  const statement = M.hmcCommodityStatement({ loads: [heavy, light, off], contracts: [contract], growers: [], settings: { ...normalSettings(math, fees) }, asOf: '2026-11-25' })
  const noFee = M.hmcCommodityStatement({ loads: [{ ...heavy, padDockApplied: false }, { ...light, padDockApplied: false }, off], contracts: [contract], growers: [], settings: normalSettings(math), asOf: '2026-11-25' })
  assert.equal(M.money(noFee.grower.total - statement.grower.total), 103.5)
  // a per-load rate still wins and is still once per load
  assert.equal(math.padDock(heavy, { padDockPerLoad: 25, padDockRatePerTon: 3 }), 25)
  // the walkthrough shows rate x tons
  const trace = T.traceHmcLoad({ load: heavy, contracts: [contract], growers: [], settings: normalSettings(math, fees), asOf: '2026-11-25', ...math })
  const step = trace.steps.find((row) => row.id === 'padDock')
  assert.equal(step.result, 73.5)
  assert.match(step.plugged, /\$3\.0000 × 24\.500/)
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((row) => !row.ok)))
  // the setting survives the app's own settings clean-up
  assert.equal(normalSettings(math, fees).fees.padDockRatePerTon, 3)
})

test('rule 3: a fee saved on the load is charged when the rate is $0, on both screens', async () => {
  const math = await hmcMath()
  const load = hmcLoad({ padDockApplied: true, padDockFee: 25, pullOutApplied: true, pullOutFee: 15 })
  assert.equal(math.padDock(load, { padDockPerLoad: 0, pullOutPerLoad: 0 }), 25, 'before: the Load audit showed $0 here')
  assert.equal(math.pullOut(load, { padDockPerLoad: 0, pullOutPerLoad: 0 }), 15)
  assert.equal(math.padDock(load, { padDockPerLoad: 30 }), 30, 'a current rate still replaces the saved fee')
  const contract = hmcContract()
  const settings = normalSettings(math)
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], [load], settings)
  assert.equal(rows[0].padDockFees, 25)
  assert.equal(rows[0].pullOutFees, 15)
  const trace = T.traceHmcLoad({ load, contracts: [contract], growers: [], settings, asOf: '2026-11-25', ...math })
  assert.equal(trace.steps.find((step) => step.id === 'padDock').result, 25)
  assert.equal(trace.steps.find((step) => step.id === 'compare').result, 0)
  const report = auditAll(cleanInput(math, { hmc: { loads: [load], contracts: [contract], settings } }))
  assert.ok(titles(report, 'loadAudit').includes('Pad dock uses the fee saved on the load'))
  assert.ok(!titles(report, 'loadAudit').includes('Pad dock rate is $0'))
})

test('rule 4: moisture and foreign material are percents exactly as typed', async () => {
  const math = await hmcMath()
  const run = (testedMoisture, foreignMaterial) => math.calculateLoad({ testedBushelWeight: 56, testedMoisture, foreignMaterial, deliveredTons: 20 })
  assert.equal(run(35, 1).moisture, 0.35)
  assert.equal(run(1, 1).moisture, 0.01, 'moisture 1 is 1%')
  assert.ok(Math.abs(run(0.35, 1).moisture - 0.0035) < 1e-12, 'moisture .35 is 0.35%, not 35%')
  assert.equal(run(30, 1.8).foreignMaterialPass, true, 'FM 1.80 is 1.8%')
  assert.equal(run(30, 2.5).foreignMaterialPass, false)
  assert.equal(run(30, 0.8).foreignMaterialPass, true, 'FM .80 is 0.8% (before: 80%, a fail)')
  assert.equal(run(30, 0.8).foreignMaterialPass, run(30, 0.80).foreignMaterialPass)
  assert.equal(run(30, 1).foreignMaterialPass, true, 'FM 1 is 1%')
  assert.equal(math.mainSource.includes('foreignMaterial>1?'), false)
  // the CASS side agrees
  assert.equal(M.hmcCommodityStatement({ loads: [hmcLoad({ testedMoisture: 28, deliveredTons: 20 })], contracts: [hmcContract()], growers: [], settings: {}, asOf: '2026-11-25' }).payTons, 17.5)
  assert.equal(M.hmcCommodityStatement({ loads: [hmcLoad({ testedMoisture: 0.28, deliveredTons: 20 })], contracts: [hmcContract()], growers: [], settings: {}, asOf: '2026-11-25' }).payTons, 23.044)
  // the walkthrough says so
  const trace = T.traceHmcLoad({ load: hmcLoad({ testedMoisture: 1 }), contracts: [hmcContract()], growers: [], settings: {}, asOf: '2026-11-25', ...math })
  assert.match(trace.steps.find((step) => step.id === 'moisture').formula, /always a percent/)
  // an Excel percent cell keeps its meaning; a plain number stays as typed
  assert.equal(math.percentCell({ v: 0.247, w: '24.7%' }), 24.7)
  assert.equal(math.percentCell({ v: 0.003, w: '0.3%' }), 0.3)
  assert.equal(math.percentCell({ v: 24.7, w: '24.7' }), 24.7)
  assert.equal(math.percentCell({ v: '1.8' }), 1.8)
  assert.equal(math.percentCell(undefined), 0)
})

test('finding 1: corrected bushel weight is BW + slope x (moisture % - 15.5), and pay uses it only for the light corn dock', async () => {
  const math = await hmcMath()
  const run = (extra = {}) => math.calculateLoad({ testedBushelWeight: 56, testedMoisture: 29.8, foreignMaterial: 0.8, deliveredTons: 25.1, contractPricePerBu: 4.35, correctionSlope: 0.25, ...extra })
  // before: 56 + 0.25 / (0.298 - 0.155) = 57.75; now: 56 + 0.25 x 14.3
  assert.equal(M.money(run().correctedBushelWeight), 59.58)
  assert.equal(run({ testedMoisture: 15.5 }).correctedBushelWeight, 56, 'at 15.5% nothing is corrected')
  assert.equal(M.money(run({ testedMoisture: 35, correctionSlope: 0.5 }).correctedBushelWeight), 65.75)
  assert.equal(M.money(run({ testedMoisture: 12, correctionSlope: 0.25 }).correctedBushelWeight), 55.13, 'drier than 15.5% lowers it')
  assert.equal(run({ testedMoisture: 0 }).correctedBushelWeight, 56, 'a blank moisture leaves the weight as tested')
  // pay does not move with the slope or the tested weight at 54 lb or more
  const base = run()
  for (const other of [run({ correctionSlope: 0 }), run({ correctionSlope: 5 }), run({ testedBushelWeight: 51 })]) {
    assert.equal(other.netPayout, base.netPayout)
    assert.equal(other.grossPayout, base.grossPayout)
    assert.equal(other.correctedBushels, base.correctedBushels)
  }
  const light = run({ testedBushelWeight: 40 })
  assert.equal(light.bushelWeightPass, false)
  // 40 + 0.25 x 14.3 = 43.575 lb, 10.425 lb under 54, at $0.02 a bushel each
  assert.equal(M.money(base.netPayout - light.netPayout), M.money(10.425 * 0.02 * base.correctedBushels))
  // the walkthrough shows the same math
  const trace = T.traceHmcLoad({ load: SPLIT_LOAD(), contracts: [SPLIT_CONTRACT()], growers: [], settings: normalSettings(math), asOf: '2026-11-25', ...math })
  const step = trace.steps.find((row) => row.id === 'bushelWeight')
  assert.match(step.formula, /Slope × \(Moisture % − 15\.5\)/)
  assert.equal(M.money(step.result), 59.58)
  assert.equal(step.ok, true)
  assert.match(step.note, /only through the light corn dock/)
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((row) => !row.ok)))
})

test('finding 2: a load whose picked contract is missing is unpriced on every screen, with no fallback', async () => {
  const math = await hmcMath()
  const settings = normalSettings(math)
  const contract = SPLIT_CONTRACT()
  const other = { ...hmcContract({ id: 'h2', name: 'Second contract', tranches: [{ id: 'x', option: 'opt2_dec_2026', cmePrice: 9, basis: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }] }) }
  const good = SPLIT_LOAD()
  const gone = { ...SPLIT_LOAD(), id: 'gone', ticketNumber: '99001', contractId: 'deleted-contract' }
  const none = { ...SPLIT_LOAD(), id: 'none', ticketNumber: '99002', contractId: '' }
  const wrongGrower = { ...SPLIT_LOAD(), id: 'wrong', ticketNumber: '99003', contractId: 'foreign' }
  const foreign = hmcContract({ id: 'foreign', growerId: 'someone-else', name: 'Not theirs' })
  const contracts = [contract, other, foreign]
  // Dairy Analytics: only the load on its picked contract has rows, and it is priced there
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], contracts, [good, gone, none, wrongGrower], settings)
  assert.equal(M.money(rows.reduce((sum, row) => sum + row.netAfterExtraFees, 0)), 3525.8, 'before: contract-less loads were also priced on every contract')
  assert.ok(rows.filter((row) => row.deliveredTons > 0).every((row) => row.contractId === contract.id))
  assert.equal(math.dairyRows([{ id: 'g1', name: 'G' }], contracts, [gone, none, wrongGrower], settings).filter((row) => row.deliveredTons > 0).length, 0)
  // the CASS mirror: no dollars, but the tons still count
  for (const load of [gone, none, wrongGrower]) {
    const statement = M.hmcCommodityStatement({ loads: [load], contracts, growers: [], settings, asOf: '2026-11-25' })
    assert.equal(statement.grower.total, 0)
    assert.equal(statement.wetTons, 25.1)
  }
  // the Load audit's own lookup and pay
  for (const load of [gone, none, wrongGrower]) {
    const { contract: found, unpriced, result } = T.hmcLoadResult(load, { contracts, settings, ...math })
    assert.equal(found, null)
    assert.equal(unpriced, true)
    assert.equal(result.netPayout, 0)
    assert.equal(result.grossPayout, 0)
    assert.ok(result.correctedBushels > 700, 'moisture and tons still show')
  }
  assert.equal(T.hmcLoadResult(good, { contracts, settings, ...math }).unpriced, false)
  // the walkthrough
  const trace = T.traceHmcLoad({ load: gone, contracts, growers: [], settings, asOf: '2026-11-25', ...math })
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((row) => !row.ok)))
  const step = trace.steps.find((row) => row.id === 'unpriced')
  assert.equal(step.shown, 'UNPRICED')
  assert.equal(trace.steps.find((row) => row.id === 'dairy').result, 0)
  assert.ok(!trace.steps.some((row) => row.id === 'net'))
  // the shipped screens no longer fall back to the grower's first contract
  assert.equal(math.mainSource.includes('??t.find(e=>e.growerId===n.growerId)'), false)
  assert.equal(math.mainSource.includes('x.find(e=>e.id===h.contractId)??x[0]'), false)
  // Audit all flags each one as an error, with a one-click pick when the grower has one contract
  const growers = [{ id: 'g1', name: 'G', active: true }]
  const report = auditAll(cleanInput(math, { hmc: { loads: [good, gone, none, wrongGrower], contracts: [contract, foreign], settings } }))
  const find = (title, ticket) => report.findings.find((row) => row.title === title && new RegExp(`ticket ${ticket}\\b`).test(row.message))
  assert.equal(find('Picked contract not found', '99001').severity, 'error')
  assert.deepEqual(find('Picked contract not found', '99001').fix, { loadId: 'gone', field: 'contractId', value: contract.id, label: `Pick ${contract.name}` })
  assert.equal(find('No contract picked on the load', '99002').severity, 'error')
  assert.equal(find('Contract belongs to another grower', '99003').severity, 'error')
  assert.equal(report.findings.filter((row) => row.title === 'Picked contract not found').length, 1)
  assert.ok(!titles(report).includes('Load audit and Dairy Analytics dollars differ'), 'unpriced loads are left out of both sides')
  void growers
})

test('finding 3: a load cannot be finalized unless the contract is complete and its options add up to exactly 100%', async () => {
  const math = await hmcMath()
  const option = (extra = {}) => ({ id: `o${Math.random()}`, option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, percentOfTons: 1, payoutDueDate: '2026-12-10', ...extra })
  const contractWith = (tranches) => hmcContract({ id: 'c1', tranches })
  const ready = contractWith([option({ percentOfTons: 0.6 }), option({ cmePrice: 4.6, percentOfTons: 0.4 })])
  const messageFor = (contract, load = {}) => math.loadBlock([contract], { ticketNumber: '5001', growerId: 'g1', contractId: 'c1', ...load })
  assert.equal(messageFor(ready), '')
  assert.equal(messageFor(contractWith([option({ percentOfTons: 0.7 }), option({ percentOfTons: 0.2 }), option({ percentOfTons: 0.1 })])), '', 'floating point does not break exactly 100%')
  assert.equal(messageFor(contractWith([option({ option: 'opt7_set_offer', cmePrice: 0, basis: 0, setPricePerBu: 5 })])), '', 'a set offer needs a set price, not a CME price')
  const blocked = (tranches, expected) => {
    const message = messageFor(contractWith(tranches))
    assert.match(message, /^Ticket 5001 cannot be saved: Hoogland HMC 2026 is not ready to price loads: /)
    assert.match(message, expected)
  }
  blocked([option({ percentOfTons: 0.6 }), option({ percentOfTons: 0.3 })], /add up to 90%, not 100%/)
  blocked([option({ percentOfTons: 0.6 }), option({ percentOfTons: 0.5 })], /add up to 110%, not 100%/)
  blocked([option({ percentOfTons: 0.999 })], /add up to 99\.9%, not 100%/)
  blocked([], /no pricing options/)
  blocked([option({ cmePrice: 0 })], /pricing option 1 has no CME price/)
  blocked([option({ option: 'opt7_set_offer', setPricePerBu: 0 })], /no set price/)
  blocked([option({ payoutDueDate: '' })], /no payout date/)
  blocked([option({ percentOfTons: 0.5 }), option({ percentOfTons: 0, cmePrice: 4 }), option({ percentOfTons: 0.5 })], /pricing option 2 has no share of tons/)
  assert.match(math.loadBlock([ready], { ticketNumber: '5002', growerId: 'g1', contractId: 'nope' }), /pick one of the grower's contracts/)
  assert.match(math.loadBlock([ready], { ticketNumber: '5003', growerId: 'other', contractId: 'c1' }), /pick one of the grower's contracts/)

  // the store's own add and edit paths in the shipped bundle
  const src = math.mainSource
  const addAt = src.indexOf('addLoad:t=>{')
  const updateAt = src.indexOf('updateLoad:(t,r)=>{')
  const addCode = src.slice(addAt, src.indexOf(',updateLoad:', addAt))
  const updateCode = src.slice(updateAt, src.indexOf(',removeLoad:', updateAt))
  const makeStore = (contracts, loads) => {
    const state = { contracts, loads }
    const set = (fn) => Object.assign(state, typeof fn === 'function' ? fn(state) : fn)
    const duplicate = (list, ticket, ignore) => list.find((load) => load.ticketNumber === ticket && load.id !== ignore)
    const store = new Function('e', 'n', 'wt', '__hrBlock', '__hrTonsPatch', `return {${addCode},${updateCode}}`)(set, () => state, duplicate, math.loadBlock, require('../src/cass/hmcRules.cjs').hmcRuleTonsPatch)
    return { state, store }
  }
  const bad = contractWith([option({ percentOfTons: 0.6 }), option({ percentOfTons: 0.3 })])
  const loadFor = (id, ticket, contractId) => ({ id, ticketNumber: ticket, growerId: 'g1', contractId })
  {
    const { state, store } = makeStore([bad], [])
    const result = store.addLoad(loadFor('n1', '7001', 'c1'))
    assert.equal(result.ok, false)
    assert.match(result.message, /add up to 90%, not 100%/)
    assert.equal(state.loads.length, 0, 'nothing is saved')
  }
  {
    const { state, store } = makeStore([ready], [])
    assert.equal(store.addLoad(loadFor('n2', '7002', 'c1')).ok, true)
    assert.equal(state.loads.length, 1)
    assert.equal(store.addLoad(loadFor('n3', '', 'c1')).message, 'Ticket number is required.')
    assert.match(store.addLoad(loadFor('n4', '7003', '')).message, /pick one of the grower's contracts/)
  }
  {
    // a saved load already on a failing contract is left exactly as it is
    const saved = { ...loadFor('old', '6001', 'c1'), testedMoisture: 28, deliveredTons: 20 }
    const { state, store } = makeStore([bad, { ...ready, id: 'ok' }], [saved])
    const before = JSON.stringify(state.loads)
    assert.equal(store.updateLoad('old', { padDockApplied: true }).ok, true, 'an ordinary edit still saves')
    assert.equal(store.updateLoad('old', { contractId: 'c1', growerId: 'g1' }).ok, true, 'saving it on the same contract is not a new finalization')
    assert.equal(state.loads[0].testedMoisture, 28)
    assert.notEqual(JSON.stringify(state.loads), before)
    assert.equal(store.updateLoad('old', { contractId: 'ok' }).ok, true, 'moving it to a ready contract works')
    const third = makeStore([bad, hmcContract({ id: 'bad2', name: 'Other', tranches: [] })], [saved])
    const refused = third.store.updateLoad('old', { contractId: 'bad2' })
    assert.equal(refused.ok, false)
    assert.match(refused.message, /Other is not ready to price loads: it has no pricing options/)
    assert.equal(third.state.loads[0].contractId, 'c1', 'the load is not moved')
  }
  // no scale-by-total: shares are used as saved
  const run = (tranches) => math.calculateLoad({ testedBushelWeight: 56, testedMoisture: 29.8, foreignMaterial: 0.8, deliveredTons: 25.1, tranches })
  const short = run(bad.tranches)
  assert.equal(M.money(short.blendedPricePerBu), 3.92, 'before: 4.35, the 3.915 scaled up by 1 / 0.9')
  assert.equal(M.money(short.grossPayout), M.money(0.9 * (4.35 * short.correctedBushels + short.premiumPerLoad)), 'pay is the 90% that was actually assigned, as before')
  const dairy = math.dairyRows([{ id: 'g1', name: 'G' }], [bad], [{ ...SPLIT_LOAD(), contractId: 'c1' }], normalSettings(math))
  assert.equal(M.money(dairy.reduce((sum, row) => sum + row.grossPayout, 0)), M.money(short.grossPayout))
  // Audit all: flagged on the contract with the saved loads listed, loads untouched
  const loads = [{ ...SPLIT_LOAD(), id: 'a', ticketNumber: '6001', contractId: 'c1' }, { ...SPLIT_LOAD(), id: 'b', ticketNumber: '6002', contractId: 'c1' }]
  const snapshot = JSON.stringify(loads)
  const report = auditAll(cleanInput(math, { hmc: { loads, contracts: [bad], settings: normalSettings(math) } }))
  const finding = report.findings.find((row) => row.title === 'Pricing options do not add up to 100%')
  assert.equal(finding.severity, 'error')
  assert.match(finding.message, /add up to 90%, not 100%/)
  assert.match(finding.message, /2 saved loads are on it \(tickets 6001, 6002\); they were not changed or unfinalized/)
  assert.equal(JSON.stringify(loads), snapshot)
  const incomplete = auditAll(cleanInput(math, { hmc: { loads, contracts: [contractWith([option({ cmePrice: 0, payoutDueDate: '' })])], settings: normalSettings(math) } }))
  assert.ok(titles(incomplete).includes('Pricing option has no price'))
  assert.ok(titles(incomplete).includes('Pricing option has no payout date'))
  const emptyContract = auditAll(cleanInput(math, { hmc: { loads, contracts: [contractWith([])], settings: normalSettings(math) } }))
  assert.ok(titles(emptyContract).includes('Contract has no pricing options'))
  // the walkthrough says whether the contract is ready
  const trace = T.traceHmcLoad({ load: loads[0], contracts: [bad], growers: [], settings: normalSettings(math), asOf: '2026-11-25', ...math })
  const rows = trace.inputs.flatMap((group) => group.rows)
  assert.match(rows.find((row) => row[0] === 'Ready to finalize loads')[1], /^No: the pricing options add up to 90%, not 100%/)
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((row) => !row.ok)))
})

test('finding 4: the corn silage miles deduct applies only to fields more than 80 miles from home', () => {
  // the amount is the existing calculation: miles past the included 80, $ / wet ton / mile
  const pricing = { includedMiles: 80, extraMileDeductPerTon: 0.15 }
  assert.equal(M.mileageDeduct(40, 92, pricing, 92), 72, '12 miles past 80 x $0.15 x 40 wet tons')
  assert.equal(M.mileageDeduct(40, 92, pricing, 80), 0, 'a field exactly 80 miles from home has no deduct')
  assert.equal(M.mileageDeduct(40, 92, pricing, 79.9), 0)
  assert.equal(M.mileageDeduct(40, 92, pricing, 80.01), 72, 'over 80 means the deduct applies')
  assert.equal(M.mileageDeduct(40, 92, pricing, 0), 0)
  assert.equal(M.mileageDeduct(40, 92, pricing, null), 72, 'no home distance yet: figured as before, and flagged')
  assert.equal(M.mileageDeduct(40, 70, pricing, 95), 0, 'delivery miles under 80 still pay nothing')
  assert.equal(M.mileageDeduct(40, 92, { includedMiles: 80, extraMileDeductPerTon: 0 }, 92), 0, 'a $0 rate is $0')
  // the forced 80 mi / $0.15 is gone: a stored 0 / 0 stays 0 / 0
  const zero = M.normalizePricing('corn_silage', { includedMiles: 0, extraMileDeductPerTon: 0 })
  assert.equal(zero.includedMiles, 0)
  assert.equal(zero.extraMileDeductPerTon, 0)
  assert.equal(M.normalizePricing('corn_silage', { includedMiles: 80, extraMileDeductPerTon: 0 }).extraMileDeductPerTon, 0)
  assert.equal(M.normalizePricing('corn_silage', {}).extraMileDeductPerTon, 0.15, 'a pricing record that never set the deduct still starts at the contract default')
  assert.equal(M.normalizePricing('corn_silage', { includedMiles: 60, extraMileDeductPerTon: 0.2 }).extraMileDeductPerTon, 0.2)

  // the app's own line figuring
  const settle = (field, extra = {}) => M.presentHarvest(cleanCass({ fields: [{ id: 'f1', name: 'Hoogland 3T', acres: 40, year: '2026', milesManual: 92, active: true, ...field }], ...extra }))
  const total = (presented) => presented.lines.reduce((sum, line) => sum + (line.mileageDeduct || 0), 0)
  const far = settle({ homeMiles: 92 })
  const near = settle({ homeMiles: 80 })
  const typed = settle({ homeMiles: 120, homeMilesManual: 70 })
  const unknown = settle({})
  assert.ok(total(far) > 0)
  assert.equal(total(near), 0)
  assert.equal(total(typed), 0, 'a typed distance from home wins over the route')
  assert.equal(total(unknown), total(far), 'no home distance: unchanged from before')
  assert.equal(far.lines[0].homeMilesSource, 'route')
  assert.equal(typed.lines[0].homeMilesSource, 'manual')
  assert.equal(unknown.lines[0].homeMilesSource, 'unset')
  const zeroRate = settle({ homeMiles: 92 }, { pricing: { includedMiles: 0, extraMileDeductPerTon: 0 } })
  assert.equal(total(zeroRate), 0)

  // the walkthrough
  const nearCtx = cleanCass({ fields: [{ id: 'f1', name: 'Hoogland 3T', acres: 40, year: '2026', milesManual: 92, homeMiles: 80, active: true }] })
  const nearTrace = T.traceCassLoad(nearCtx, '5001')
  const nearStep = nearTrace.steps.find((step) => step.id === 'mileageDeduct')
  assert.equal(nearStep.result, 0)
  assert.match(nearStep.plugged, /80\.00 miles from home, 80 or under: no deduct/)
  assert.equal(nearStep.ok, true)
  const farTrace = T.traceCassLoad(cleanCass(), '5001')
  const farStep = farTrace.steps.find((step) => step.id === 'mileageDeduct')
  assert.ok(farStep.result > 0)
  assert.match(farStep.plugged, /92\.00 miles from home, over 80/)
  assert.equal(farStep.ok, true)
  assert.equal(farTrace.ok, true, JSON.stringify(farTrace.steps.filter((row) => !row.ok)))

  // Audit all flags what is missing
  const flagged = (ctx) => auditAll({ cassContexts: { corn_silage: ctx }, growers: ctx.growers, truckUnits: [], truckingCompanies: ctx.truckingCompanies, asOf: '2026-11-25' })
  const clean = flagged(cleanCass())
  assert.ok(!titles(clean).includes('Home location not set'))
  assert.ok(!titles(clean).includes('Field has no distance from home'))
  const noHome = flagged(cleanCass({ homeLocation: { name: '', lat: null, lng: null } }))
  assert.ok(titles(noHome).includes('Home location not set'))
  const noDistance = flagged(cleanCass({ fields: [{ id: 'f1', name: 'Hoogland 3T', acres: 40, year: '2026', milesManual: 92, active: true }] }))
  const missing = noDistance.findings.find((row) => row.title === 'Field has no distance from home')
  assert.match(missing.message, /Hoogland 3T has no distance from the home location \(3 loads\)/)
  const noRate = flagged({ ...cleanCass({ pricing: { includedMiles: 80, extraMileDeductPerTon: 0 }, homeLocation: { name: '', lat: null, lng: null } }) })
  assert.ok(!titles(noRate).includes('Home location not set'), 'nothing to flag when there is no deduct')
})

test('finding 5: the information premium is a setting, and the Dashboard uses the shared HMC bushel math', async () => {
  const math = await hmcMath()
  const fs = require('node:fs')
  // the premium: default $0.50, so default results do not change
  assert.equal(M.defaultPricing('corn_silage').infoPremiumPerPayTon, 0.5)
  assert.equal(M.defaultPricing('small_grains_silage').infoPremiumPerPayTon, 0)
  assert.equal(M.normalizePricing('corn_silage', {}).infoPremiumPerPayTon, 0.5)
  assert.equal(M.normalizePricing('corn_silage', { growerPerPayTon: 40 }).infoPremiumPerPayTon, 0.5, 'saved pricing from before the setting existed reads $0.50')
  assert.equal(M.normalizePricing('corn_silage', { infoPremiumPerPayTon: 0.75 }).infoPremiumPerPayTon, 0.75)
  assert.equal(M.normalizePricing('corn_silage', { infoPremiumPerPayTon: 0 }).infoPremiumPerPayTon, 0, 'a typed $0 stays $0')
  assert.equal(M.normalizePricing('corn_silage', { infoPremiumPerPayTon: -1 }).infoPremiumPerPayTon, 0)
  const lines = (pricing) => M.presentHarvest(cleanCass({ pricing })).lines
  const base = lines({})
  assert.ok(base.every((line) => line.growerPrice === 40.5), 'default: $40 + $0.50')
  assert.ok(lines({ infoPremiumPerPayTon: 0.5 }).every((line, index) => line.growerGross === base[index].growerGross))
  assert.ok(lines({ infoPremiumPerPayTon: 0.75 }).every((line) => line.growerPrice === 40.75))
  assert.ok(lines({ infoPremiumPerPayTon: 0 }).every((line) => line.growerPrice === 40))
  const trace = T.traceCassLoad(cleanCass({ pricing: { infoPremiumPerPayTon: 0.75 } }), '5001')
  const price = trace.steps.find((step) => step.id === 'price')
  assert.match(price.formula, /\$0\.75 information premium/)
  assert.equal(price.ok, true)
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((row) => !row.ok)))
  const withoutAddon = M.presentHarvest(cleanCass({ pricing: { infoPremiumPerPayTon: 0.75 }, contracts: [{ id: 'c1', growerId: 'g1', commodity: 'corn_silage', pricePerPayTon: 40, infoPremiumAddon: false, harvestYear: '2026', active: true }] })).lines
  assert.ok(withoutAddon.every((line) => line.growerPrice === 40), 'no add-on on the contract, no premium')

  // the Dashboard shows the Load audit's bushels
  const loads = [
    hmcLoad({ id: 'a', testedMoisture: 29.8, deliveredTons: 25.1 }),
    hmcLoad({ id: 'b', testedMoisture: 1, deliveredTons: 10 }),
    hmcLoad({ id: 'c', testedMoisture: 35, deliveredTons: 24.5, nightBefore: true }),
    hmcLoad({ id: 'd', testedMoisture: 0.8, deliveredTons: 3 }),
    hmcLoad({ id: 'e', testedMoisture: undefined, deliveredTons: 12 }),
    hmcLoad({ id: 'f', testedMoisture: '', deliveredTons: 5 }),
  ]
  const settings = normalSettings(math)
  for (const load of loads) {
    const dashboard = M.hmcLoadBushels(load, math.calculateLoad)
    const loadAudit = T.hmcLoadResult(load, { contracts: [SPLIT_CONTRACT()], settings, ...math }).result.correctedBushels
    assert.ok(Math.abs(dashboard - loadAudit) < 1e-9, `${load.id}: ${dashboard} vs ${loadAudit}`)
  }
  const old = (load) => (Number(load.deliveredTons) || 0) * (1 - ((Number.isFinite(Number(load.testedMoisture ?? load.moisturePct)) ? Number(load.testedMoisture ?? load.moisturePct) / 100 : 0) - 0.155)) * 35.71
  for (const load of loads) assert.ok(Math.abs(old(load) - M.hmcLoadBushels(load, math.calculateLoad)) < 1e-9, 'no change to the Dashboard numbers')
  assert.equal(M.hmcLoadBushels(loads[0], undefined), 0)
  const dashboardSource = fs.readFileSync(path.join(__dirname, '../src/cass/dashboard.jsx'), 'utf8')
  assert.match(dashboardSource, /M\.hmcLoadBushels\(load, D\.calculateLoad\)/)
  assert.ok(!dashboardSource.includes('35.71') && !dashboardSource.includes('0.155'), 'the Dashboard has no bushel math of its own')
})

test('rule 4: saved loads that now read differently are flagged, each with a one-click fix', async () => {
  const math = await hmcMath()
  const loads = [
    hmcLoad({ id: 'a', ticketNumber: '1', testedMoisture: 0.247 }),
    hmcLoad({ id: 'b', ticketNumber: '2', testedMoisture: 1 }),
    hmcLoad({ id: 'c', ticketNumber: '3', foreignMaterial: 0.003 }),
    hmcLoad({ id: 'd', ticketNumber: '4', foreignMaterial: 0.8 }),
    hmcLoad({ id: 'e', ticketNumber: '5', testedMoisture: 31.2, foreignMaterial: 1.8 }),
  ]
  const report = auditAll(cleanInput(math, { hmc: { loads, contracts: [hmcContract()], settings: normalSettings(math) } }))
  const find = (title, ticket) => report.findings.find((row) => row.title === title && row.message.includes(`ticket ${ticket}:`))
  const moisture = find('Moisture entry is under 1%', '1')
  assert.equal(moisture.severity, 'error')
  assert.deepEqual(moisture.fix, { loadId: 'a', field: 'testedMoisture', value: 24.7, label: 'Change to 24.7' })
  assert.match(moisture.message, /0\.25%/)
  assert.match(moisture.message, /24\.7%/)
  assert.equal(find('Moisture entry is under 1%', '2').fix, null, 'a 1 cannot be corrected on its own')
  assert.deepEqual(find('Foreign material may be a fraction', '3').fix, { loadId: 'c', field: 'foreignMaterial', value: 0.3, label: 'Change to 0.3' })
  assert.equal(find('Foreign material may be a fraction', '4'), undefined, 'FM .8 is a normal percent now')
  assert.equal(find('Foreign material may be a fraction', '5'), undefined)
  assert.equal(find('Moisture entry is under 1%', '5'), undefined)
})

test('an HMC result that does not match its formula is caught', async () => {
  const math = await hmcMath()
  const broken = (input) => ({ ...math.calculateLoad(input), correctedBushels: math.calculateLoad(input).correctedBushels + 1 })
  const report = auditAll(cleanInput(math, { calculateLoad: broken }))
  assert.ok(report.findings.some((row) => row.title === 'Math does not reconcile' && /Corrected bushels/.test(row.message)))
})

/* ------------------------------- audit checks ------------------------------- */

test('a clean season passes with no problems and no items to check', async () => {
  const report = auditAll(cleanInput(await hmcMath()))
  assert.deepEqual(
    report.findings.filter((row) => row.severity !== 'info').map((row) => `${row.title}: ${row.message}`),
    [],
  )
  assert.equal(report.status, 'pass')
  assert.equal(report.loadsChecked, 4)
  assert.ok(report.stepsChecked > 40)
  assert.deepEqual(report.sections.map((section) => section.id), ['cass:corn_silage', 'hmc', 'loadAudit', 'growers', 'cpht', 'pgcil'])
})

test('CASS entry problems are each found and linked to the load', async () => {
  const math = await hmcMath()
  const loads = [
    scaleLoad('5001', 80000, 28600, 67),
    scaleLoad('5001', 79100, 28400, 66.4),
    { ...scaleLoad('5003', 81240, 28750, 68), netLb: 50000 },
    { ...scaleLoad('5004', 80000, 28000, 66), moisturePct: null, dryMatterPct: null, customer: 'Somebody Else' },
    { ...scaleLoad('5005', 80000, 28000, 66), dryMatterPct: 30 },
  ]
  const ctx = cleanCass({ loads })
  ctx.harvest.assign['5003'] = { chopperId: 'gone', truckingCompanyId: 'tc1' }
  ctx.harvest.assign['5005'] = { chopperId: 'ch1', truckingCompanyId: 'missing' }
  const report = auditAll({ ...cleanInput(math), cassContexts: { corn_silage: ctx } })
  const found = titles(report, 'cass:corn_silage')
  for (const title of ['Duplicate ticket number', 'Scale weights do not add up', 'Tons do not match net pounds', 'Moisture needed', 'No grower contract or price', 'No grower', 'Chopper not found', 'Trucking company not found', 'Moisture and dry matter disagree']) {
    assert.ok(found.includes(title), `${title} in ${found.join(', ')}`)
  }
  const dup = report.findings.find((row) => row.title === 'Duplicate ticket number' && row.section === 'cass:corn_silage')
  assert.deepEqual(dup.link, { kind: 'cass-load', commodity: 'corn_silage', ticket: '5001' })
  assert.equal(report.status, 'fail')
})

test('HMC harvest entry problems are each found', async () => {
  const math = await hmcMath()
  const loads = [
    hmcLoad(),
    hmcLoad({ id: 'l2', ticketNumber: '33066', testedMoisture: 1 }),
    hmcLoad({ id: 'l3', ticketNumber: '33067', foreignMaterial: 0.003 }),
    hmcLoad({ id: 'l4', ticketNumber: '33068', growerId: 'nobody', contractId: '' }),
    hmcLoad({ id: 'l5', ticketNumber: '', deliveredTons: 0, date: '' }),
    hmcLoad({ id: 'l6', ticketNumber: '33070', contractId: 'gone' }),
    hmcLoad({ id: 'l7', ticketNumber: '33071', testedMoisture: undefined }),
  ]
  const contracts = [hmcContract({ tranches: [{ cmePrice: 4, basis: 0.2, percentOfTons: 0.6 }, { cmePrice: 0, basis: 0, percentOfTons: 0.3 }] })]
  const report = auditAll(cleanInput(math, { hmc: { loads, contracts, settings: { fees: { padDockRatePerTon: 3 }, ...hmcPgcil } } }))
  const found = titles(report)
  for (const title of [
    'Duplicate ticket number',
    'Moisture entry is under 1%',
    'Foreign material may be a fraction',
    'Grower not found',
    'Missing ticket number',
    'Missing or zero tons',
    'Missing date',
    'Picked contract not found',
    'Pricing options do not add up to 100%',
    'Pricing option has no price',
  ]) {
    assert.ok(found.includes(title), `${title} in ${found.join(', ')}`)
  }
  const ticket33071 = report.findings.filter((row) => row.message.includes('33071')).map((row) => row.title)
  assert.ok(ticket33071.includes('No moisture'))
  assert.ok(!ticket33071.includes('Bushel weight under 54 lb'), 'a missing moisture is not also reported as a light bushel weight')
})

test('growers, CPHT, and PGCIL setup problems are found', async () => {
  const math = await hmcMath()
  const ctx = cleanCass({ program: program({ packing: {}, plastic: {}, inoculant: {}, labour: {}, trucking: { mode: 'flat_load', flatPerLoad: 0 } }) })
  ctx.contracts = [...ctx.contracts, { id: 'c9', growerId: 'ghost', commodity: 'corn_silage', pricePerPayTon: 40, active: true }]
  const report = auditAll({
    ...cleanInput(math),
    cassContexts: { corn_silage: ctx },
    growers: [...ctx.growers, { id: 'g2', name: 'bernie  hoogland', active: true }],
    truckUnits: [{ id: 'u1', truckNumber: '12', companyId: 'nope', active: true }],
  })
  assert.ok(titles(report, 'growers').includes('Duplicate grower name'))
  assert.ok(titles(report, 'growers').includes('Contract grower not found'))
  assert.ok(titles(report, 'cpht').includes('Truck has no company'))
  assert.ok(titles(report, 'cpht').includes('Trucking rate is $0'))
  assert.ok(titles(report, 'pgcil').includes('PGCIL rates are $0'))
})

test('the demo corn silage season runs every load through the audit', async () => {
  const ctx = { commodity: 'corn_silage', harvest: { loads: demo.lines.map((line) => ({ ...line })), samples: [], holds: {}, excluded: {}, assign: {} }, program: program(), pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 38 }, contracts: [], growers: [], fields: [] }
  const report = auditAll({ cassContexts: { corn_silage: ctx }, hmc: { loads: [], contracts: [] }, growers: [], asOf: '2026-11-25' })
  assert.equal(report.loadsChecked, demo.lines.length)
  assert.equal(report.findings.filter((row) => row.title === 'Math does not reconcile').length, 0)
  assert.ok(report.findings.some((row) => row.title === 'Harvest stop (over the moisture cap)'))
})

/* ------------------------------ printable pages ----------------------------- */

test('the printable walkthrough lists inputs before numbered steps and escapes text', () => {
  const ctx = cleanCass()
  ctx.harvest.loads[0].customer = 'Bernie <Hoogland> 3T'
  const html = walkthroughHtml(T.traceCassLoad(ctx, '5001'), { generatedAt: 'Nov 25, 2026' })
  assert.ok(html.indexOf('Original inputs') < html.indexOf('Math, step by step'))
  assert.ok(html.indexOf('Math, step by step') < html.indexOf('Final results'))
  assert.match(html, /<td class="aw-n">1<\/td>/)
  assert.match(html, /Bernie &lt;Hoogland&gt; 3T/)
  assert.doesNotMatch(html, /<Hoogland>/)
  assert.match(html, /Every step adds up/)
})

test('the printable findings list groups problems by section', async () => {
  const math = await hmcMath()
  const report = auditAll(cleanInput(math, { hmc: { loads: [hmcLoad({ deliveredTons: 0 })], contracts: [hmcContract()], settings: hmcPgcil } }))
  const html = findingsHtml(report)
  assert.match(html, /Audit all — Problems found/)
  assert.match(html, /HMC harvest — 1 problem/)
  assert.match(html, /Missing or zero tons/)
})

test('the representative load is the median complete load', () => {
  const lines = M.presentHarvest(cleanCass()).lines
  const pick = T.representativeLine(lines)
  const sorted = [...lines].sort((a, b) => a.payTons - b.payTons)
  assert.equal(pick.ticketNumber, sorted[1].ticketNumber)
  assert.equal(T.representativeHmcLoad([hmcLoad({ id: 'a', deliveredTons: 10 }), hmcLoad({ id: 'b', deliveredTons: 30 }), hmcLoad({ id: 'c', deliveredTons: 20 })]).id, 'c')
})

/* ------------------- the rules everywhere: sheets, Settlements, portal, GAC ------------------- */

const usd = (value) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const grower = { id: 'g1', name: 'Bernie Hoogland', email: '', portalEnabled: true }
const company = { legalName: 'Hoogland Milling Co', shortName: 'HMC' }
const seasonLoads = () => [
  hmcLoad({ id: 'l1', ticketNumber: '33066', padDockApplied: true, padDockFee: 25 }),
  hmcLoad({ id: 'l2', ticketNumber: '33067', testedMoisture: 29.8, testedBushelWeight: 56, foreignMaterial: 0.8, deliveredTons: 25.1 }),
]
const sheetText = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ')
const directPayments = (text) => [...text.matchAll(/Grower Direct Payment\s+\$([\d,]+\.\d\d)/g)].map((found) => Number(found[1].replace(/,/g, '')))
const totalsFor = (math, contract, loads) => {
  const results = loads.map((load) => math.calculateLoad({ testedBushelWeight: load.testedBushelWeight, testedMoisture: load.testedMoisture, foreignMaterial: load.foreignMaterial, deliveredTons: load.deliveredTons, nightBefore: load.nightBefore, tranches: contract.tranches }))
  return {
    results,
    gross: results.reduce((sum, row) => sum + row.grossPayout, 0),
    net: results.reduce((sum, row) => sum + row.netPayout, 0),
    option: (index) => results.reduce((sum, row) => sum + row.tranchePayouts[index].share * row.tranchePayouts[index].net, 0),
  }
}

test('everywhere (a): the printed settlement sheet splits every load across both options and deducts the fees, same math as Dairy Analytics', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const html = math.settlementSheet(grower, [contract], loads, { company, fees: {} })
  const text = sheetText(html)
  assert.equal(usd(M.money(expected.gross)), '$6,963.02')
  assert.equal(usd(M.money(expected.net)), '$6,947.96')
  assert.ok(text.includes(usd(M.money(expected.gross))), 'payout without the CCA deduction is the split gross (before: $6,661.88, every load at option 1)')
  assert.match(text, /Grower Payout with CCA Deduct[^$]*\$6,947\.96/, 'payout with the CCA deduction is the split net (before: $6,646.83)')
  assert.match(text, /Pad Dock and Pull-out Fees[^$]*-\$25\.00/, 'the saved $25 pad dock on ticket 33066 is shown')
  assert.match(text, /after Pad Dock and Pull-out[^$]*\$6,922\.96/, 'and taken off the payout')
  assert.ok(!text.includes('$6,661.88') && !text.includes('$6,646.83') && !text.includes('$2,658.73'), 'the old first-option numbers are gone')
  // the option payments are each option's share of the net, less its share of the fee, and add up to the total
  const pays = directPayments(text)
  const first = M.money(expected.option(0) - 0.6 * 25)
  assert.deepEqual(pays, [first, M.money(6922.96 - first)])
  assert.equal(M.money(pays[0] + pays[1]), 6922.96, 'the rows add up to the net after fees to the cent')
  // Dairy Analytics, same loads and the same fee settings
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], loads, normalSettings(math))
  assert.equal(M.money(rows.reduce((sum, row) => sum + row.netAfterExtraFees, 0)), 6922.96)
})

test('everywhere (a): a single-option contract prints its net after fees as the one option payment', async () => {
  const math = await hmcMath()
  const contract = hmcContract()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const text = sheetText(math.settlementSheet(grower, [contract], loads, { company, fees: {} }))
  assert.match(text, /Grower Payout with CCA Deduct[^$]*\$/)
  assert.deepEqual(directPayments(text), [M.money(expected.net - 25)])
  const noFee = sheetText(math.settlementSheet(grower, [contract], loads.map((load) => ({ ...load, padDockApplied: false, padDockFee: 0 })), { company, fees: {} }))
  assert.deepEqual(directPayments(noFee), [M.money(expected.net)], 'no fee, no change from before')
})

test('everywhere (a): the printed load sheet shows each load at its blended price, and a load with no contract is UNPRICED', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const html = math.loadSheet(grower, contract, loads, company)
  assert.match(html, /Contract \$\/bu: \$4\.55/, 'the header shows the blended price (before: $4.35, the first option)')
  assert.equal((html.match(/<td class="n">\$4\.55<\/td>/g) || []).length, 2, 'every load row shows $4.55')
  assert.ok(html.includes(usd(M.money(expected.results[0].netPayout))))
  assert.ok(html.includes(usd(M.money(expected.net))), 'the net total is the split net')
  assert.ok(!html.includes('$4.35</td>'))
  const loose = { ...hmcLoad({ id: 'lx', ticketNumber: '99001', contractId: 'gone' }) }
  const sheet = math.loadSheet(grower, contract, [...loads, loose], company)
  assert.ok(!sheet.includes('99001') || sheet.includes('UNPRICED'), 'a load that is not on this contract is unpriced on the sheet')
  assert.ok(sheet.includes(usd(M.money(expected.net))), 'and it adds no dollars to the totals')
  const unpriced = math.loadSheet(grower, null, [loose], company)
  assert.match(unpriced, /UNPRICED/)
  assert.ok(!/\$\d/.test(unpriced.replace(/<[^>]+>/g, ' ').replace(/\$0\.00/g, '')), 'no money anywhere on an unpriced sheet')
})

test('everywhere (a): the settlement sheet never prices a load with no contract on the first contract', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const loads = [...seasonLoads(), hmcLoad({ id: 'lx', ticketNumber: '99001', contractId: 'gone' })]
  const expected = totalsFor(math, contract, seasonLoads())
  const html = math.settlementSheet(grower, [contract], loads, { company })
  assert.ok(html.includes(usd(M.money(expected.net))), 'only the two priced loads are paid')
  const daily = math.progressSheet(grower, [contract], loads, '2026-10-01', company)
  assert.ok(typeof daily === 'string' && daily.length > 0)
})

test('everywhere (a,b): Settlements totals match Dairy Analytics, fees included, with unpriced loads out of the dollars', async () => {
  const math = await hmcMath()
  const source = math.mainSource
  const from = source.indexOf('function P(e){let t=k.find(t=>t.id===e.contractId)??null')
  const to = source.indexOf(',U=z.length||1', from)
  assert.ok(from > 0 && to > from, 'the Settlements math is in the shipped bundle')
  const run = new Function('k', 'L', 'm', 'M', 'A', '__fe', '__hrFee', 'O', '__hrSplit', '__hrQual', `${source.slice(from, to)};return{V,te,R,ee,z,__sm}`)
  const contract = SPLIT_CONTRACT()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const settle = (all, fees = {}, selected = null) => run([contract], math.calculateLoad, undefined, 0, all, fees, math.loadFee, selected, math.loadSplit, math.quality)
  const clean = settle(loads)
  assert.equal(M.money(clean.V.gross), M.money(expected.gross))
  assert.equal(M.money(clean.V.net), 6947.96)
  assert.equal(clean.V.fees, 25, 'the saved pad dock fee')
  assert.equal(M.money(clean.V.net - clean.V.fees), 6922.96, 'the Settlements net after fees (before: $6,646.83)')
  assert.equal(Math.round(clean.te * 1e4) / 1e4, 4.55, 'average price is the blended price (before: $4.35)')
  for (const fees of [{}, { padDockRatePerTon: 1.5 }, { padDockPerLoad: 30 }]) {
    const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], loads, normalSettings(math, fees))
    const result = settle(loads, fees)
    assert.equal(M.money(result.V.net - result.V.fees), M.money(rows.reduce((sum, row) => sum + row.netAfterExtraFees, 0)), `matches Dairy Analytics with ${JSON.stringify(fees)}`)
  }
  assert.equal(settle(loads, { padDockRatePerTon: 1.5 }).V.fees, 36.75, 'per-ton rate x that load tons')
  const withLoose = settle([...loads, hmcLoad({ id: 'lx', ticketNumber: '99001', contractId: 'gone', padDockApplied: true, padDockFee: 50, pullOutApplied: true, pullOutFee: 40 })])
  assert.equal(M.money(withLoose.V.net - withLoose.V.fees), 6922.96, 'an unpriced load adds no dollars and no fees')
  assert.equal(withLoose.V.unpriced, 1)
  assert.equal(Math.round(withLoose.te * 1e4) / 1e4, 4.55, 'and does not drag the average price down')
  assert.ok(withLoose.V.deliveredTons > clean.V.deliveredTons, 'its tons are still counted')
})

test('everywhere (a,b): the grower portal splits every load by share and charges pad dock the same way Dairy Analytics does', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const feed = (fees, rows = loads) => math.portal.buildGrowerSnapshot(grower, [contract], rows, company, undefined, {}, fees)
  const saved = feed({})
  assert.equal(saved.loads[0].padDockFee, 25, 'a saved fee is charged when the rate is $0')
  assert.equal(saved.loads[1].padDockFee, 0, 'a load without pad dock pays none')
  assert.equal(saved.loads[0].pullOutFee, 0)
  assert.equal(feed({ padDockRatePerTon: 1.5 }).loads[0].padDockFee, 36.75, 'per-ton rate x that load tons (24.5 t x $1.50)')
  assert.equal(feed({ padDockPerLoad: 30, padDockRatePerTon: 1.5 }).loads[0].padDockFee, 30, 'a per-load rate wins')
  assert.equal(saved.loads[0].padDockFee, math.padDock(loads[0], {}), 'the portal charges what the shared rule charges')
  const pulled = feed({ pullOutPerLoad: 40 }, [{ ...loads[0], pullOutApplied: true, pullOutFee: 12 }])
  assert.equal(pulled.loads[0].pullOutFee, math.pullOut({ ...loads[0], pullOutApplied: true, pullOutFee: 12 }, { pullOutPerLoad: 40 }))
  assert.ok(saved.settlementHtml.includes(usd(M.money(expected.net))), 'the settlement sheet inside the portal is the split net')
  assert.ok(saved.progressHtml.length > 0)
  const unpriced = feed({}, [hmcLoad({ id: 'lx', ticketNumber: '99001', contractId: 'gone' })])
  assert.equal(unpriced.loads[0].premiumPerLoad, 0, 'a load with no contract carries no premium in the portal')
  assert.equal(unpriced.totals.premium, 0)
})

test('everywhere (c): the sample-label moisture is the typed percent, never a fraction', async () => {
  const math = await hmcMath()
  const found = math.mainSource.match(/function xt\(e\)\{return Number\.isFinite\(e\)[^}]*\}/)
  assert.ok(found, 'the converter is in the shipped bundle')
  const convert = new Function(`${found[0]};return xt`)()
  for (const [typed, shown] of [[0.8, 0.8], [1, 1], [0.5, 0.5], [0.1, 0.1], [1.8, 1.8], [29.84, 29.8], [35, 35], [30, 30], [0, 0]]) {
    assert.equal(convert(typed), shown, `${typed} reads as ${shown}%`)
  }
  assert.equal(convert(NaN), 0)
  assert.equal(convert(Infinity), 0)
  assert.ok(!/e>0&&e<=1\?Math\.round\(e\*1e3\)\/10/.test(math.mainSource), 'the 0-to-1 fraction branch is gone')
})

const noFees = (rows) => rows.map((load) => ({ ...load, padDockApplied: false, padDockFee: 0 }))

test('everywhere (b): the settlement sheet follows the shared fee rules: per-load rate, else per-ton rate x tons, else the saved fee', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const after = (fees, rows = loads) => {
    const text = sheetText(math.settlementSheet(grower, [contract], rows, { company, fees }))
    return Number(text.match(/after Pad Dock and Pull-out[^$]*\$([\d,]+\.\d\d)/)[1].replace(/,/g, ''))
  }
  assert.equal(after({}), M.money(expected.net - 25), 'saved fee when the rate is $0')
  assert.equal(after({ padDockRatePerTon: 1.5 }), M.money(expected.net - 36.75), 'per-ton rate x that load tons (24.5 t)')
  assert.equal(after({ padDockPerLoad: 30, padDockRatePerTon: 1.5 }), M.money(expected.net - 30), 'a per-load rate wins')
  const pulled = [{ ...loads[0], pullOutApplied: true, pullOutFee: 12 }, loads[1]]
  assert.equal(after({ pullOutPerLoad: 40 }, pulled), M.money(expected.net - 25 - 40), 'pull-out follows the same rule')
  assert.equal(after({}, pulled), M.money(expected.net - 25 - 12))
  assert.equal(after({ padDockRatePerTon: 1.5 }, noFees(loads)), M.money(expected.net), 'a load without pad dock pays none')
  // the same function the rules use
  assert.equal(math.loadFee(loads[0], { padDockRatePerTon: 1.5 }), math.padDock(loads[0], { padDockRatePerTon: 1.5 }))
})

test('everywhere (b): option payments always add up to the net after fees to the cent', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const sample = noFees(seasonLoads())
  const sheet = (rows, fees = {}) => directPayments(sheetText(math.settlementSheet(grower, [contract], rows, { company, fees })))
  // before: $3,988.10 + $2,959.87 = $6,947.97 against a $6,947.96 payout
  const pays = sheet(sample)
  assert.deepEqual(pays, [3988.1, 2959.86])
  assert.equal(M.money(pays[0] + pays[1]), 6947.96)
  const split3 = hmcContract({
    tranches: [
      { id: 'a', option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, percentOfTons: 0.34, payoutDueDate: '2026-12-10' },
      { id: 'b', option: 'opt2_dec_2026', cmePrice: 4.6, basis: 0.25, percentOfTons: 0.33, payoutDueDate: '2026-12-10' },
      { id: 'c', option: 'opt2_dec_2026', cmePrice: 4.9, basis: 0.1, percentOfTons: 0.33, payoutDueDate: '2026-12-10' },
    ],
  })
  for (const [index, extra] of [{}, { testedMoisture: 27.7 }, { deliveredTons: 23.37 }, { deliveredTons: 19.13, testedMoisture: 33.3 }, { padDockApplied: true, padDockFee: 17.33 }].entries()) {
    const rows = [hmcLoad({ id: `a${index}`, ticketNumber: `5${index}`, ...extra }), hmcLoad({ id: `b${index}`, ticketNumber: `6${index}`, deliveredTons: 21.77, padDockApplied: true, padDockFee: 11.11 })]
    const text = sheetText(math.settlementSheet(grower, [split3], rows, { company, fees: {} }))
    const total = Number(text.match(/after Pad Dock and Pull-out[^$]*\$([\d,]+\.\d\d)/)[1].replace(/,/g, ''))
    const parts = directPayments(text)
    assert.equal(parts.length, 3)
    assert.equal(M.money(parts.reduce((sum, value) => sum + value, 0)), total, `three options, case ${index}`)
  }
})

test('everywhere (b): the printed load sheet shows the fees and the net after fees, and they match Dairy Analytics', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const text = sheetText(math.loadSheet(grower, contract, loads, company, { padDockRatePerTon: 1.5 }))
  assert.match(text, /Pad dock and pull-out fees -\$36\.75/)
  assert.match(text, new RegExp(`Net payout after fees ${usd(M.money(expected.net - 36.75)).replace(/[$.]/g, '\\$&')}`))
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], loads, normalSettings(math, { padDockRatePerTon: 1.5 }))
  assert.equal(M.money(rows.reduce((sum, row) => sum + row.netAfterExtraFees, 0)), M.money(expected.net - 36.75))
  // one sheet per contract plus an unpriced sheet, each with its own fees; the unpriced sheet carries none
  const loose = hmcLoad({ id: 'lx', ticketNumber: '99001', contractId: 'gone', padDockApplied: true, padDockFee: 50 })
  const all = sheetText(math.loadSheets(grower, [contract], [...loads, loose], company, {}))
  assert.equal((all.match(/Pad dock and pull-out fees/g) || []).length, 2, 'a sheet for the contract and one for the unpriced load')
  assert.match(all, /Contract \$\/bu: UNPRICED/)
  assert.ok(!all.includes('-$50.00'), 'the unpriced load pays no fee')
  assert.equal(math.loadSheets(grower, [contract], [], company, {}), '', 'nothing to print with no loads')
  // the season export no longer prints the load sheet on the first contract only
  assert.ok(!math.mainSource.includes('let t=a[0],n=i(e,t,o,l)'))
  assert.ok(!math.mainSource.includes('return a.length?i(e,t[0],a,l)'))
  assert.ok(math.mainSource.includes('__hrSheets(e,a,o,l,__hmcFees())') && math.mainSource.includes('__hrSheets(e,t,a,l,__hmcFees())'))
})

test('everywhere (b): the progress sheet, its email and the portal all end on the same net after fees', async () => {
  const math = await hmcMath()
  const contract = SPLIT_CONTRACT()
  const loads = seasonLoads()
  const expected = totalsFor(math, contract, loads)
  const feesOf = { padDockRatePerTon: 1.5 }
  const net = M.money(expected.net - 36.75)
  const progress = sheetText(math.progressSheet(grower, [contract], loads, '2026-10-01', company, feesOf))
  assert.match(progress, new RegExp(`after Pad Dock and Pull-out[^$]*${usd(net).replace(/[$.]/g, '\\$&')}`))
  assert.match(progress, /Campaign totals/)
  assert.ok(progress.includes('Net after fees') && progress.includes(usd(net)), 'campaign totals per contract end on the net after fees')
  assert.equal(directPayments(progress).reduce((sum, value) => sum + value, 0).toFixed(2), net.toFixed(2))
  const email = math.progressEmail({ ...grower, email: 'b@example.com' }, [contract], loads, '2026-10-01', company, feesOf)
  assert.ok(sheetText(email.html).includes(usd(net)), 'the emailed progress sheet')
  const portal = math.portal.buildGrowerSnapshot(grower, [contract], loads, company, undefined, {}, feesOf)
  assert.ok(sheetText(portal.settlementHtml).includes(usd(net)), 'the settlement sheet in the portal')
  assert.ok(sheetText(portal.progressHtml).includes(usd(net)), 'the progress sheet in the portal')
  assert.equal(portal.loads[0].padDockFee, 36.75, 'and its load rows')
  // no fee settings given: the saved fee is charged, not nothing
  assert.ok(sheetText(math.progressSheet(grower, [contract], loads, '2026-10-01', company, {})).includes(usd(M.money(expected.net - 25))))
})

/* ---------------------------------- landowner split ---------------------------------- */

const SPLIT_DATES = () => {
  const contract = SPLIT_CONTRACT()
  contract.tranches[1].payoutDueDate = '2027-01-10'
  return contract
}
const landownerGrower = (extra = {}) => ({ ...grower, landownerSplit: true, landownerSplitPercent: 25, landownerName: 'Owner Ranch', ...extra })
const checks = (text, label) => [...text.matchAll(new RegExp(`${label}\\s+\\$([\\d,]+\\.\\d\\d)`, 'g'))].map((found) => Number(found[1].replace(/,/g, '')))
const landownerChecks = (text) => [...text.matchAll(/Landowner Check — [^$]*?\$([\d,]+\.\d\d)/g)].map((found) => Number(found[1].replace(/,/g, '')))

test('landowner: the rules split a payout to the cent, the grower gets the remainder, and a contract beats the grower', async () => {
  const R = require('../src/cass/hmcRules.cjs')
  const owner = R.hmcRuleLandowner({}, { landownerSplit: true, landownerSplitPercent: 25, landownerName: 'Owner Ranch' })
  assert.deepEqual([owner.on, owner.percent, owner.name, owner.percentInherited, owner.flagInherited], [true, 25, 'Owner Ranch', true, true])
  const split = R.hmcRuleSplit(6922.96, owner)
  assert.deepEqual([split.landowner, split.grower], [1730.74, 5192.22])
  assert.equal(R.hmcRuleSplit(0.01, owner).landowner, 0)
  for (const amount of [0.07, 1234.565, 4101.01, 99.99, 3988.105]) {
    const part = R.hmcRuleSplit(amount, R.hmcRuleLandowner({ landownerSplitPercent: 33.3 }, { landownerSplit: true }))
    assert.equal(Math.round((part.landowner + part.grower) * 100), Math.round(R.hmcRuleCents(amount) * 100), `${amount} splits with nothing lost`)
  }
  assert.equal(R.hmcRuleLandowner({ landownerSplitPercent: 40 }, { landownerSplit: true, landownerSplitPercent: 25 }).percent, 40, 'the contract percent wins')
  assert.equal(R.hmcRuleLandowner({ landownerSplitPercent: null }, { landownerSplit: true, landownerSplitPercent: 25 }).percent, 25, 'blank means the grower percent')
  assert.equal(R.hmcRuleLandowner({ landownerSplitPercent: '' }, { landownerSplit: true, landownerSplitPercent: 25 }).percent, 25)
  assert.equal(R.hmcRuleLandowner({ landownerSplit: false }, { landownerSplit: true, landownerSplitPercent: 25 }).on, false, 'No on the contract beats the grower Yes')
  assert.equal(R.hmcRuleLandowner({ landownerSplit: true, landownerSplitPercent: 10 }, { landownerSplit: false }).on, true, 'Yes on the contract beats the grower No')
  assert.equal(R.hmcRuleLandowner({ landownerName: 'Contract Payee' }, { landownerSplit: true, landownerName: 'Grower Payee' }).name, 'Contract Payee')
  assert.equal(R.hmcRuleLandowner({ fields: [{ landownerName: 'Field Owner' }] }, { landownerSplit: true }).name, 'Field Owner')
  assert.equal(R.hmcRuleLandowner({}, { landownerSplit: true }).name, 'Landowner')
  const missing = R.hmcRuleLandowner({}, { landownerSplit: true })
  assert.equal(missing.percentMissing, true)
  assert.deepEqual(R.hmcRuleSplit(500, missing), { amount: 500, landowner: 0, grower: 500, percent: 0, percentMissing: true }, 'no percent pays the grower 100%')
  assert.equal(R.hmcRuleSplit(500, R.hmcRuleLandowner({}, {})).landowner, 0, 'no split, no landowner check')
  assert.deepEqual(R.hmcRuleReconcile([0.005, 0.005, 0.005]), [0.01, 0.01, 0], 'rows add up to the rounded total')
})

test('landowner: the settlement sheet pays the grower direct, adds a landowner check per option, and the two equal the Dairy Analytics net', async () => {
  const math = await hmcMath()
  const contract = SPLIT_DATES()
  const loads = seasonLoads()
  const g = landownerGrower()
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], loads, normalSettings(math))
  const dairyNet = M.money(rows.reduce((sum, row) => sum + row.netAfterExtraFees, 0))
  assert.equal(dairyNet, 6922.96)
  const text = sheetText(math.settlementSheet(g, [contract], loads, { company, fees: {} }))
  const growerChecks = directPayments(text)
  const ownerChecks = landownerChecks(text)
  assert.equal(growerChecks.length, 2)
  assert.equal(ownerChecks.length, 2)
  const before = directPayments(sheetText(math.settlementSheet(grower, [contract], loads, { company, fees: {} })))
  assert.equal(M.money(before[0] + before[1]), dairyNet)
  before.forEach((amount, index) => {
    assert.equal(ownerChecks[index], M.money(amount * 0.25), `option ${index + 1}: the landowner check is 25% of the option payment`)
    assert.equal(M.money(growerChecks[index] + ownerChecks[index]), amount, `option ${index + 1}: the two checks equal the option payment`)
  })
  assert.equal(M.money(growerChecks[0] + growerChecks[1] + ownerChecks[0] + ownerChecks[1]), dairyNet, 'grower plus landowner checks equal the Dairy Analytics net to the cent')
  assert.match(text, /Landowner Check — Owner Ranch — 25%/)
  assert.match(text, /Contract 1 Payout\s+Yes — 25%/)
  assert.match(text, /Landowner Checks — Owner Ranch\s+\$[\d,.]+\s+Grower Checks\s+\$[\d,.]+/)
  assert.equal(checks(text, 'Landowner Checks — Owner Ranch')[0], M.money(ownerChecks[0] + ownerChecks[1]))
  assert.equal(checks(text, 'Grower Checks')[0], M.money(growerChecks[0] + growerChecks[1]))
  assert.deepEqual(before, [3973.1, 2949.86], 'sample season option payments with no split')
  assert.deepEqual(growerChecks, [2979.82, 2212.39], 'sample season, grower direct payments')
  assert.deepEqual(ownerChecks, [993.28, 737.47], 'sample season, landowner checks at 25%')
  assert.equal(M.money(ownerChecks[0] + ownerChecks[1]), 1730.75, 'sample season, landowner total (each payout is split on its own, so one cent over 25% of the net)')
  assert.equal(M.money(growerChecks[0] + growerChecks[1]), 5192.21, 'sample season, grower total')
})

test('landowner: a single-option contract and a contract that overrides the grower percent', async () => {
  const math = await hmcMath()
  const loads = seasonLoads()
  const single = hmcContract()
  const net = totalsFor(math, single, loads).net - 25
  const text = sheetText(math.settlementSheet(landownerGrower(), [single], loads, { company, fees: {} }))
  assert.deepEqual(landownerChecks(text), [M.money(net * 0.25)])
  assert.deepEqual(directPayments(text), [M.money(net - M.money(net * 0.25))])
  const over = sheetText(math.settlementSheet(landownerGrower(), [{ ...single, landownerSplitPercent: 40, landownerName: 'Contract Payee' }], loads, { company, fees: {} }))
  assert.deepEqual(landownerChecks(over), [M.money(net * 0.4)], 'the contract percent beats the grower percent')
  assert.match(over, /Landowner Check — Contract Payee — 40%/)
  const off = sheetText(math.settlementSheet(landownerGrower(), [{ ...single, landownerSplit: false }], loads, { company, fees: {} }))
  assert.equal(landownerChecks(off).length, 0, 'No on the contract means no landowner check')
  assert.deepEqual(directPayments(off), [M.money(net)])
  assert.match(off, /Payout Split\s+No/)
  const none = sheetText(math.settlementSheet(grower, [single], loads, { company, fees: {} }))
  assert.equal(landownerChecks(none).length, 0, 'a grower with no split is unchanged')
  assert.deepEqual(directPayments(none), [M.money(net)])
})

test('landowner: Yes with no percent says "percent not set", pays the grower 100%, and Audit all flags it', async () => {
  const math = await hmcMath()
  const loads = seasonLoads()
  const contract = hmcContract()
  const net = M.money(totalsFor(math, contract, loads).net - 25)
  const g = landownerGrower({ landownerSplitPercent: 0 })
  const text = sheetText(math.settlementSheet(g, [contract], loads, { company, fees: {} }))
  assert.match(text, /Payout Split\s+Yes — percent not set/)
  assert.match(text, /Landowner Check — Owner Ranch — percent not set\s+\$0\.00/)
  assert.deepEqual(directPayments(text), [net], 'the grower is paid 100%')
  const summary = math.loadSplit(g, [contract], loads, {})
  assert.equal(summary.missing, true)
  assert.match(summary.lines[0], /no percent is set/)
  const report = auditAll(cleanInput(math, { growers: [g], hmc: { loads, contracts: [contract], settings: normalSettings(math) } }))
  const finding = report.findings.find((row) => row.title === 'Landowner split has no percent')
  assert.ok(finding, 'Audit all raises it')
  assert.equal(finding.severity, 'warn')
  assert.match(finding.message, /pay the grower 100%/)
  assert.ok(!report.findings.some((row) => row.title === 'Landowner checks are calculated'))
})

test('landowner: Audit all lists the contracts that now show a landowner check and flags a bad percent or missing name', async () => {
  const math = await hmcMath()
  const loads = seasonLoads()
  const contract = hmcContract()
  const run = (g, c) => auditAll(cleanInput(math, { growers: [g], hmc: { loads, contracts: [c], settings: normalSettings(math) } }))
  const info = run(landownerGrower(), contract).findings.find((row) => row.title === 'Landowner checks are calculated')
  assert.ok(info)
  assert.equal(info.severity, 'info')
  assert.match(info.message, /Hoogland HMC 2026 \(Bernie Hoogland\): 25% to Owner Ranch \(percent from the grower\), 2 saved loads/)
  assert.ok(!run(grower, contract).findings.some((row) => /Landowner/.test(row.title)), 'a grower with no split raises nothing')
  assert.ok(!run(landownerGrower(), { ...contract, landownerSplit: false }).findings.some((row) => /Landowner/.test(row.title)), 'a contract that says No raises nothing')
  assert.equal(run(landownerGrower(), { ...contract, landownerSplitPercent: 140 }).findings.find((row) => row.title === 'Landowner percent is outside 0 to 100').severity, 'error')
  assert.ok(run(landownerGrower({ landownerName: '' }), contract).findings.some((row) => row.title === 'Landowner split has no landowner name'))
})

test('landowner: the CASS payout calendar and the HMC settlement sheet agree, date by date', async () => {
  const math = await hmcMath()
  const contract = SPLIT_DATES()
  const loads = seasonLoads()
  const g = landownerGrower({ lienHolder: 'Farm Credit' })
  const calendar = M.payoutCalendar({ commodity: 'hmc', growers: [g], contracts: [contract], loads, settings: normalSettings(math) })
  const row = calendar.rows[0]
  const text = sheetText(math.settlementSheet(g, [contract], loads, { company, fees: {} }))
  const growerChecks = directPayments(text)
  const ownerChecks = landownerChecks(text)
  const [first, second] = ['2026-12-10', '2027-01-10']
  assert.equal(row.cells[first], growerChecks[0], 'grower check, first date')
  assert.equal(row.cells[second], growerChecks[1], 'grower check, second date')
  assert.equal(row.landowners[0].cells[first], ownerChecks[0], 'landowner check, first date')
  assert.equal(row.landowners[0].cells[second], ownerChecks[1], 'landowner check, second date')
  assert.equal(M.money(row.total + row.landowners[0].total), 6922.96, 'the calendar adds up to the Dairy Analytics net')
  assert.equal(row.landowner.total, row.landowners[0].total, 'the combined landowner row matches the single payee')
  assert.equal(row.lien.total, row.total, 'the lien holder stays on the grower share only')
  assert.deepEqual([row.landowners[0].name, row.landowners[0].percent], ['Owner Ranch', 25])
})

test('landowner: the calendar splits each payee on its own contract, and a missing percent pays the grower 100%', async () => {
  const math = await hmcMath()
  const a = { ...hmcContract({ id: 'h1', name: 'Home farm', landownerSplitPercent: 40, landownerName: 'Home Owner' }) }
  const b = { ...hmcContract({ id: 'h2', name: 'North farm', landownerSplit: false }) }
  const loads = [hmcLoad({ id: 'a1', contractId: 'h1' }), hmcLoad({ id: 'b1', contractId: 'h2', ticketNumber: '2' })]
  const calendar = M.payoutCalendar({ commodity: 'hmc', growers: [landownerGrower()], contracts: [a, b], loads, settings: normalSettings(math) })
  const row = calendar.rows[0]
  assert.equal(row.landowners.length, 1, 'only the contract with a split has a landowner row')
  assert.equal(row.landowners[0].percent, 40)
  assert.equal(row.landowners[0].name, 'Home Owner')
  const none = M.payoutCalendar({ commodity: 'hmc', growers: [landownerGrower({ landownerSplitPercent: 0 })], contracts: [a.landownerSplitPercent ? { ...a, landownerSplitPercent: null } : a], loads: [loads[0]], settings: normalSettings(math) }).rows[0]
  assert.equal(none.landowners[0].percentMissing, true)
  assert.equal(none.landowners[0].total, 0)
  assert.ok(none.total > 0, 'the grower keeps it all')
})

test('landowner: the portal, progress sheet and progress email show the landowner row and amount like the settlement sheet', async () => {
  const math = await hmcMath()
  const contract = SPLIT_DATES()
  const loads = seasonLoads()
  const g = landownerGrower()
  const snapshot = math.portal.buildGrowerSnapshot(g, [contract], loads, company, undefined, {}, {})
  const portalText = sheetText(snapshot.settlementHtml)
  const sheetChecks = landownerChecks(sheetText(math.settlementSheet(g, [contract], loads, { company, fees: {} })))
  assert.deepEqual(landownerChecks(portalText), sheetChecks, 'the portal copy matches the sheet')
  assert.deepEqual(landownerChecks(sheetText(snapshot.progressHtml)).length > 0, true, 'the portal progress sheet shows the landowner row')
  const progress = sheetText(math.progressSheet(g, [contract], loads, '2026-10-01', company, {}))
  assert.match(progress, /Landowner Check — Owner Ranch — 25%/)
  assert.match(progress, /Landowner check\s+Grower check/, 'the campaign totals have both columns')
  const email = sheetText(math.progressEmail(g, [contract], loads, '2026-10-01', company, {}).html || '')
  assert.match(email, /Landowner Check — Owner Ranch — 25%/)
  const plain = sheetText(math.progressSheet(grower, [contract], loads, '2026-10-01', company, {}))
  assert.ok(!/Landowner/.test(plain), 'no landowner text for a grower with no split')
})

test('landowner: Settlements shows the landowner checks, and a missing percent shows a warning', async () => {
  const math = await hmcMath()
  const contract = SPLIT_DATES()
  const loads = seasonLoads()
  const summary = math.loadSplit(landownerGrower(), [contract], loads, {})
  assert.equal(summary.active, true)
  assert.equal(summary.landownerTotal, 1730.75)
  assert.equal(summary.growerTotal, 5192.21)
  assert.equal(M.money(summary.landownerTotal + summary.growerTotal), 6922.96)
  assert.deepEqual(summary.lines, ['Landowner check — Owner Ranch — 25%: $1,730.75 · grower check: $5,192.21'])
  assert.equal(math.loadSplit(grower, [contract], loads, {}).active, false)
  assert.equal(math.loadSplit(landownerGrower({ landownerSplitPercent: 0 }), [contract], loads, {}).missing, true)
  assert.equal(math.loadSplit(landownerGrower(), [contract], [], {}).active, false, 'no loads, no landowner line')
  const source = math.mainSource
  assert.ok(source.includes('__sm=O?__hrSplit(O,k,z,__fe):null'), 'Settlements works the split out from the picked grower')
  assert.ok(source.includes('Landowner percent of each payout (default for this grower'), 'the Growers screen has the percent')
  assert.ok(source.includes('Landowner split — this contract'), 'the contract editor has the split, percent and payee')
})

test('auditDoc: findingsHtml singularizes 1 problem and 1 note and Audit All forwards homeLocation', () => {
  const html = findingsHtml(
    {
      loadsChecked: 3,
      stepsChecked: 20,
      errors: 1,
      warnings: 1,
      notes: 1,
      sections: [
        {
          id: 'hmc',
          label: 'HMC harvest',
          errors: 1,
          warnings: 1,
          notes: 1,
          groups: [
            {
              title: 'Contracts',
              findings: [{ severity: 'error', message: 'Missing price' }],
            },
          ],
        },
      ],
    },
    { scope: 'all', company: 'Kraft Family Dairies' },
  )
  assert.match(html, /1 problem · 1 to check · 1 note/)
  assert.doesNotMatch(html, /1 problems|1 notes/)

  const auditAllSrc = require('node:fs').readFileSync(path.join(__dirname, '../src/cass/auditAll.jsx'), 'utf8')
  assert.match(auditAllSrc, /homeLocation:\s*cass\.homeLocation/)
  const ctx = cleanCass({ homeLocation: { name: 'Yard', lat: 40.25, lng: -103.8 } })
  const cassReport = auditAll({ cassContexts: { corn_silage: ctx }, growers: ctx.growers, truckUnits: [], truckingCompanies: ctx.truckingCompanies, asOf: '2026-11-25' })
  const cornSec = cassReport.sections.find((s) => s.id.includes('corn_silage'))
  assert.ok(cornSec)
  const homeMissing = cornSec.groups.flatMap((g) => g.findings).filter((f) => /Home location not set/.test(f.message))
  assert.equal(homeMissing.length, 0)
})

/* ------------------- no CME price: a basis alone is never a price ------------------- */

const CLEARED_CME = (extra = {}) =>
  hmcContract({ id: 'hc', name: 'Cleared CME', tranches: [{ id: 'tc', option: 'opt2_dec_2026', cmePrice: 0, basis: -0.25, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }], ...extra })
const CLEARED_LOAD = (extra = {}) => hmcLoad({ id: 'lc', ticketNumber: '88001', contractId: 'hc', testedMoisture: 31.2, testedBushelWeight: 55, foreignMaterial: 1.2, deliveredTons: 24.5, ...extra })
const loadInput = (load, tranches) => ({ testedBushelWeight: load.testedBushelWeight, testedMoisture: load.testedMoisture, foreignMaterial: load.foreignMaterial, deliveredTons: load.deliveredTons, nightBefore: load.nightBefore, tranches })

test('no CME price: the rule says which contracts can price a load', () => {
  const R = require('../src/cass/hmcRules.cjs')
  const option = (extra) => ({ option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2026-12-10', ...extra })
  assert.equal(R.hmcRuleContractPriced({ tranches: [option()] }), true)
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ cmePrice: 0 })] }), false, 'a cleared CME price is no price')
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ cmePrice: 0, basis: -0.25 })] }), false, 'basis alone is never a price')
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ cmePrice: 0, basis: 0.4 })] }), false, 'a positive basis alone is not a price either')
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ cmePrice: undefined })] }), false, 'an unset CME price')
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ cmePrice: '' })] }), false)
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ option: 'opt7_set_offer', cmePrice: 4.1, setPricePerBu: 0 })] }), false, 'a set offer needs its set price')
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ option: 'opt7_set_offer', cmePrice: 0, setPricePerBu: 4.4 })] }), true)
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ percentOfTons: 0.6 }), option({ percentOfTons: 0.4, cmePrice: 0 })] }), false, 'every option that takes a share needs a price')
  assert.equal(R.hmcRuleContractPriced({ tranches: [option({ percentOfTons: 1 }), option({ percentOfTons: 0, cmePrice: 0 })] }), true, 'an option with no share does not matter')
  assert.equal(R.hmcRuleContractPriced({ tranches: [] }), false)
  assert.equal(R.hmcRuleContractPriced({}), false)
  assert.equal(R.hmcRuleContractPriced(null), false)
})

test('no CME price: the shipped load math pays nothing instead of negative dollars from the basis', async () => {
  const math = await hmcMath()
  const load = CLEARED_LOAD()
  const cleared = math.calculateLoad(loadInput(load, CLEARED_CME().tranches))
  assert.equal(cleared.unpriced, true)
  for (const key of ['grossPayout', 'netPayout', 'premiumPerLoad', 'coloradoCornAssessment', 'blendedPricePerBu']) assert.equal(cleared[key], 0, key)
  assert.deepEqual(cleared.tranchePayouts, [])
  assert.ok(cleared.correctedTons > 20 && cleared.correctedBushels > 700, 'the tons and bushels still show')
  // what the same load paid before: the basis alone, a negative price on every bushel
  const asBefore = math.calculateLoad({ ...loadInput(load), contractPricePerBu: -0.25 })
  assert.equal(M.money(asBefore.netPayout), -118.01, 'the old result for this load: the basis alone on every bushel, as the -$253.23 load in the season')
  assert.ok(cleared.netPayout > asBefore.netPayout)
  // with a CME price it is priced as always
  const priced = math.calculateLoad(loadInput(load, [{ ...CLEARED_CME().tranches[0], cmePrice: 4.1 }]))
  assert.equal(priced.unpriced, undefined)
  assert.ok(priced.netPayout > 2000, String(priced.netPayout))
  // the plain math with no contract options is unchanged
  assert.equal(math.calculateLoad(loadInput(load)).unpriced, undefined)
})

test('no CME price: Load audit, Dairy Analytics and the walkthrough all show UNPRICED and total nothing', async () => {
  const math = await hmcMath()
  const settings = normalSettings(math, { padDockPerLoad: 25 })
  const contract = CLEARED_CME()
  const load = CLEARED_LOAD({ padDockApplied: true, padDockFee: 25 })
  const hmc = { loads: [load], contracts: [contract], settings }
  const before = JSON.stringify(hmc)
  const row = T.hmcLoadResult(load, { contracts: [contract], settings, ...math })
  assert.equal(row.contract.id, 'hc', 'the picked contract is still the one found')
  assert.equal(row.unpriced, true)
  assert.equal(row.result.netPayout, 0)
  assert.ok(row.result.netPayout >= 0, 'never negative dollars')
  assert.equal(row.result.blendedPricePerBu, 0)
  const statement = M.hmcCommodityStatement({ loads: [load], contracts: [contract], growers: [], settings, asOf: '2026-11-25' })
  assert.equal(statement.grower.total, 0)
  assert.equal(statement.wetTons, 24.5, 'its tons still count')
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [contract], [load], settings)
  assert.ok(rows.every((entry) => !(entry.netAfterExtraFees < 0)), 'no negative grower dollars in Dairy Analytics')
  const trace = T.traceHmcLoad({ load, contracts: [contract], growers: [], settings, asOf: '2026-11-25', ...math })
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((step) => !step.ok)))
  const step = trace.steps.find((entry) => entry.id === 'unpriced')
  assert.equal(step.shown, 'UNPRICED')
  assert.equal(step.title, 'No CME price on the contract')
  assert.ok(!trace.steps.some((entry) => entry.id === 'net'))
  assert.equal(trace.steps.find((entry) => entry.id === 'dairy').result, 0)
  const calendar = M.payoutCalendar({ commodity: 'hmc', growers: [{ id: 'g1', name: 'G' }], contracts: [contract], loads: [load], settings })
  assert.equal(calendar.rows.reduce((sum, entry) => sum + entry.total, 0), 0, 'the payout calendar pays nothing on it')
  assert.equal(JSON.stringify(hmc), before, 'the saved load and contract are not changed')
  assert.equal(load.finalized, undefined, 'and nothing is finalized')
})

test('no CME price: Audit all reports the contract, leaves the saved load alone, and does not call the screens different', async () => {
  const math = await hmcMath()
  const contract = CLEARED_CME()
  const load = CLEARED_LOAD({ padDockApplied: true, padDockFee: 25 })
  const good = hmcLoad()
  const settings = { fees: { padDockPerLoad: 25, pullOutPerLoad: 15 }, ...hmcPgcil }
  const hmc = { loads: [load, good], contracts: [contract, hmcContract()], settings }
  const before = JSON.stringify(hmc)
  const report = auditAll(cleanInput(math, { hmc }))
  const finding = report.findings.find((row) => row.title === 'Pricing option has no price')
  assert.ok(finding, 'the contract is flagged')
  assert.match(finding.message, /88001/)
  assert.match(finding.message, /not changed or unfinalized/)
  assert.match(finding.message, /UNPRICED/)
  assert.ok(!titles(report).includes('Load audit and Dairy Analytics dollars differ'))
  assert.equal(JSON.stringify(hmc), before, 'Audit all changes no saved load')
})

test('no CME price: the load sheets and the settlement sheet show UNPRICED and never print a negative price or payout', async () => {
  const math = await hmcMath()
  const contract = CLEARED_CME()
  const load = CLEARED_LOAD({ padDockApplied: true, padDockFee: 25 })
  const sheet = math.loadSheet(grower, contract, [load], company)
  assert.match(sheet, /Contract \$\/bu: UNPRICED/)
  assert.match(sheet, /UNPRICED/)
  assert.ok(!/-\$|\(\$\d|−\$/.test(sheetText(sheet)), 'no negative money on the load sheet')
  const settlement = sheetText(math.settlementSheet(grower, [contract], [load], { company, fees: { padDockPerLoad: 25 } }))
  const bad = settlement.match(/.{0,120}(-\$|\(\$\d|−\$|-253).{0,60}/)
  assert.ok(!bad, bad && JSON.stringify(bad[0]))
  const split = math.loadSplit(landownerGrowerFor(), [contract], [load], {})
  assert.ok(!(split.growerTotal < 0) && !(split.landownerTotal < 0))
  const snapshot = math.portal.buildGrowerSnapshot(grower, [contract], [load], company, undefined, {}, { padDockPerLoad: 25 })
  assert.equal(snapshot.totals.premium, 0)
  assert.equal(snapshot.loads[0].premiumPerLoad, 0)
})

function landownerGrowerFor() {
  return { ...grower, landownerSplit: false, landownerSplitPercent: 0 }
}

test('no CME price: Settlements totals leave the load out and say why, and the Load audit and recent-loads screens show UNPRICED', async () => {
  const math = await hmcMath()
  const source = math.mainSource
  const from = source.indexOf('function P(e){let t=k.find(t=>t.id===e.contractId)??null')
  const to = source.indexOf(',U=z.length||1', from)
  assert.ok(from > 0 && to > from)
  const run = new Function('k', 'L', 'm', 'M', 'A', '__fe', '__hrFee', 'O', '__hrSplit', '__hrQual', `${source.slice(from, to)};return{V,te,R,ee,z,__sm}`)
  const good = SPLIT_CONTRACT()
  const cleared = CLEARED_CME({ id: 'hc', growerId: 'g1' })
  const goodLoads = seasonLoads()
  const clearedLoad = CLEARED_LOAD({ padDockApplied: true, padDockFee: 50, pullOutApplied: true, pullOutFee: 40 })
  const settle = (loads) => run([good, cleared], math.calculateLoad, undefined, 0, loads, {}, math.loadFee, null, math.loadSplit, math.quality)
  const clean = settle(goodLoads)
  const withCleared = settle([...goodLoads, clearedLoad])
  assert.equal(withCleared.V.unpriced, 1)
  assert.equal(M.money(withCleared.V.net), M.money(clean.V.net), 'the load adds no dollars')
  assert.equal(M.money(withCleared.V.gross), M.money(clean.V.gross))
  assert.equal(withCleared.V.fees, clean.V.fees, 'and no fees')
  assert.equal(Math.round(withCleared.te * 1e4) / 1e4, Math.round(clean.te * 1e4) / 1e4, 'and does not drag the average price down')
  assert.ok(withCleared.V.net >= 0)
  assert.ok(withCleared.V.deliveredTons > clean.V.deliveredTons, 'its tons are still counted')
  assert.ok(source.includes('(no contract or no CME price) not in the dollars'), 'the Settlements banner names both reasons')
  assert.ok(source.includes('unpriced:!i||c.unpriced'), 'the Load audit rows are unpriced without a CME price too')
  assert.ok(source.includes('e.padDock+=t.unpriced?0:t.padFee'), 'and total no fees for them')
  assert.ok(source.includes('n&&!i.unpriced?q(i.netPayout)'), 'the HMC recent loads show UNPRICED')
})

test('no CME price: the patch script is safe to run again and changes nothing the second time', () => {
  const fs = require('node:fs')
  const { execFileSync } = require('node:child_process')
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const main = path.join(__dirname, '../dist/assets', html.match(/assets\/(main-[\w-]+\.js)/)[1])
  const before = fs.readFileSync(main, 'utf8')
  const chunk = path.join(__dirname, '../dist/assets', before.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1])
  const chunkBefore = fs.readFileSync(chunk, 'utf8')
  const out = execFileSync(process.execPath, [path.join(__dirname, '../scripts/patch-main-hmc-unpriced.mjs')], { encoding: 'utf8' })
  assert.ok(out.trim().split('\n').every((line) => line.startsWith('already applied')), out)
  assert.equal(fs.readFileSync(main, 'utf8'), before)
  assert.equal(fs.readFileSync(chunk, 'utf8'), chunkBefore)
})

test('every patch script runs again on the shipped bundle without an error or a change', () => {
  const fs = require('node:fs')
  const os = require('node:os')
  const { execFileSync } = require('node:child_process')
  const root = path.join(__dirname, '..')
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-patch-'))
  try {
    for (const dir of ['dist', 'scripts', 'src']) fs.cpSync(path.join(root, dir), path.join(copy, dir), { recursive: true })
    const assets = path.join(copy, 'dist/assets')
    const snapshot = () => fs.readdirSync(assets).map((name) => fs.readFileSync(path.join(assets, name), 'utf8')).join('\0')
    const before = snapshot()
    const scripts = fs.readdirSync(path.join(copy, 'scripts')).filter((name) => /^patch-main-.*\.mjs$/.test(name))
    assert.ok(scripts.length >= 10)
    for (const name of scripts) {
      const out = execFileSync(process.execPath, [path.join(copy, 'scripts', name)], { cwd: copy, encoding: 'utf8' })
      assert.ok(!/^patched/m.test(out), `${name} changed the shipped bundle:\n${out}`)
    }
    assert.equal(snapshot(), before)
  } finally {
    fs.rmSync(copy, { recursive: true, force: true })
  }
})

test('money that rounds to zero prints $0.00, never -$0.00, and an unpriced contract row has -0 CCA', async () => {
  const math = await hmcMath()
  const mod = await import(pathToFileURL(path.join(__dirname, '../dist/assets', math.mainSource.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1])).href)
  const imports = math.mainSource.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1]
  const money = mod[imports.split(',').map((pair) => pair.trim().split(' as ')).find(([, as]) => as === 'q')[0]]
  assert.equal(money(-0), '$0.00')
  assert.equal(money(-0.004), '$0.00')
  assert.equal(money(-0.005), '-$0.01')
  assert.equal(money(-60.49), '-$60.49')
  const rows = math.dairyRows([{ id: 'g1', name: 'G' }], [hmcContract({ tranches: [{ option: 'opt2_dec_2026', cmePrice: 0, basis: 0.25, percentOfTons: 1, payoutDueDate: '2026-12-10' }] })], [hmcLoad()], normalSettings(math))
  assert.ok(Object.is(rows[0].cca, -0), 'the row value itself is -0')
  assert.equal(money(rows[0].cca), '$0.00')
})

/* --------------------- pounds typed as HMC delivered tons -------------------- */

test('delivered tons over 60 are pounds: 1,000 to 120,000 lb becomes tons, anything else between is left for a person', () => {
  const R = require('../src/cass/hmcRules.cjs')
  assert.deepEqual(R.hmcRuleTons(24.5), { tons: 24.5, fromLb: 0, bad: false })
  assert.deepEqual(R.hmcRuleTons(60), { tons: 60, fromLb: 0, bad: false }, '60 tons is still tons')
  assert.deepEqual(R.hmcRuleTons(49000), { tons: 24.5, fromLb: 49000, bad: false })
  assert.deepEqual(R.hmcRuleTons('55,000'.replace(',', '')), { tons: 27.5, fromLb: 55000, bad: false })
  assert.deepEqual(R.hmcRuleTons(1000), { tons: 0.5, fromLb: 1000, bad: false })
  assert.deepEqual(R.hmcRuleTons(120000), { tons: 60, fromLb: 120000, bad: false })
  assert.equal(R.hmcRuleTons(61).bad, true, 'a missed decimal point is not pounds')
  assert.equal(R.hmcRuleTons(245).bad, true)
  assert.equal(R.hmcRuleTons(999).bad, true)
  assert.equal(R.hmcRuleTons(120001).bad, true, 'more than one load even as pounds')
  assert.equal(R.hmcRuleTons('').fromLb, 0)
  assert.match(R.hmcRuleTonsNote(49000), /49,000 lb ÷ 2,000 = 24\.5 tons/)
  assert.match(R.hmcRuleTonsNote(245), /245 tons is more than one truck load \(60 tons\) and too small to be pounds/)
  assert.match(R.hmcRuleTonsNote(130000), /even as pounds/)
  assert.equal(R.hmcRuleTonsNote(24.5), '')

  assert.deepEqual(R.hmcRuleTonsPatch(null, { deliveredTons: 49000 }), { deliveredTons: 24.5, tonsConvertedFromLb: 49000 })
  const converted = { deliveredTons: 24.5, tonsConvertedFromLb: 49000 }
  assert.deepEqual(R.hmcRuleTonsPatch(converted, { deliveredTons: '24.5', notes: 'x' }), { deliveredTons: '24.5', notes: 'x' }, 'saving the same tons keeps the note')
  assert.deepEqual(R.hmcRuleTonsPatch(converted, { deliveredTons: 25 }), { deliveredTons: 25, tonsConvertedFromLb: undefined }, 'new tons drop it')
  assert.deepEqual(R.hmcRuleTonsPatch(converted, { padDockApplied: true }), { padDockApplied: true })
})

test('pounds typed as tons: the store converts them on add, edit, scale import and workbook load, in the shipped bundle', async () => {
  const math = await hmcMath()
  const R = require('../src/cass/hmcRules.cjs')
  const src = math.mainSource
  const slice = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)))
  const code = [slice('addLoad:t=>{', ',updateLoad:'), slice('updateLoad:(t,r)=>{', ',removeLoad:'), slice('applyScaleTons:t=>{', ',replaceAll:'), slice('replaceAll:t=>{', ',clearAll:')].join(',')
  const state = { contracts: [hmcContract()], loads: [], dairySettings: { fees: {} } }
  const set = (fn) => Object.assign(state, typeof fn === 'function' ? fn(state) : fn)
  const duplicate = (list, ticket, ignore) => list.find((load) => load.ticketNumber === ticket && load.id !== ignore)
  const store = new Function('e', 'n', 'wt', '__hrBlock', '__hrTonsPatch', '__hrPad', '__hrPull', 'yn', `return {${code}}`)(set, () => state, duplicate, math.loadBlock, R.hmcRuleTonsPatch, math.padDock, math.pullOut, (c) => c)

  assert.equal(store.addLoad(hmcLoad({ deliveredTons: 49000 })).ok, true)
  assert.equal(state.loads[0].deliveredTons, 24.5)
  assert.equal(state.loads[0].tonsConvertedFromLb, 49000)
  assert.equal(store.updateLoad('l1', { deliveredTons: 24.5, notes: 'checked' }).ok, true)
  assert.equal(state.loads[0].tonsConvertedFromLb, 49000, 'an edit that keeps the tons keeps the note')
  store.updateLoad('l1', { deliveredTons: 51000 })
  assert.equal(state.loads[0].deliveredTons, 25.5)
  assert.equal(state.loads[0].tonsConvertedFromLb, 51000)
  store.updateLoad('l1', { deliveredTons: 26 })
  assert.equal(state.loads[0].tonsConvertedFromLb, undefined, 'typing real tons drops it')

  assert.equal(store.applyScaleTons([{ ticketNumber: '33066', deliveredTons: 55000 }]), 1)
  assert.equal(state.loads[0].deliveredTons, 27.5)
  assert.equal(state.loads[0].tonsConvertedFromLb, 55000)
  assert.equal(state.loads[0].tonsFromScale, true)
  store.applyScaleTons([{ ticketNumber: '33066', deliveredTons: 24.1 }])
  assert.equal(state.loads[0].tonsConvertedFromLb, undefined, 'a later scale file in tons clears it')

  store.replaceAll({ growers: [], contracts: [hmcContract()], loads: [hmcLoad({ id: 'w1', ticketNumber: '40001', deliveredTons: 48000 })] })
  assert.equal(state.loads[0].deliveredTons, 24)
  assert.equal(state.loads[0].tonsConvertedFromLb, 48000)

  assert.ok(src.includes('if(__tn.bad){w(__hrTonsNote(y.deliveredTons))'), 'HMC Harvest will not save a number that is neither tons nor pounds')
  assert.ok(src.includes('tonsConvertedFromLb:__tn.fromLb||void 0'), 'and keeps the pounds on the load it saves')
  assert.ok(src.includes('__tonsHint(y.deliveredTons)') && src.includes('__tonsHint(h.deliveredTons)'), 'both tons boxes show the conversion as you type')
  assert.ok(src.includes('if(__tE.bad){v(__hrTonsNote(h.deliveredTons));return}'), 'the Load audit editor refuses it too')
  assert.ok(src.includes('...__hrTonsPatch(null,{deliveredTons:n})'), 'season workbooks go through the rule')
})

test('pounds typed as tons: Audit all flags a converted load to check, and a load still carrying pounds as an error with a fix', async () => {
  const math = await hmcMath()
  const R = require('../src/cass/hmcRules.cjs')
  const converted = hmcLoad({ id: 'c1', ticketNumber: '33070', deliveredTons: 24.5, tonsConvertedFromLb: 49000 })
  const old = hmcLoad({ id: 'o1', ticketNumber: '33071', deliveredTons: 49000 })
  const odd = hmcLoad({ id: 'x1', ticketNumber: '33072', deliveredTons: 245 })
  const report = auditAll(cleanInput(math, { hmc: { loads: [converted, old, odd], contracts: [hmcContract()], settings: { fees: {}, ...hmcPgcil } } }))
  const find = (title) => report.findings.filter((row) => row.title === title)
  const conv = find('Delivered tons converted from pounds')
  assert.equal(conv.length, 1)
  assert.equal(conv[0].severity || conv[0].level, 'warn')
  assert.match(conv[0].message, /33070.*49,000 lb ÷ 2,000 = 24\.5 tons/)
  const pounds = find('Delivered tons look like pounds')
  assert.equal(pounds.length, 1)
  assert.equal(pounds[0].severity || pounds[0].level, 'error')
  assert.match(pounds[0].message, /33071 has 49,000 delivered tons/)
  assert.deepEqual(pounds[0].fix, { loadId: 'o1', field: 'deliveredTons', value: 49000, label: 'Convert to 24.5 tons' })
  assert.deepEqual(R.hmcRuleTonsPatch(old, { [pounds[0].fix.field]: pounds[0].fix.value }), { deliveredTons: 24.5, tonsConvertedFromLb: 49000 }, 'the fix goes through the store rule')
  const over = find('Delivered tons over one truck load')
  assert.equal(over.length, 1)
  assert.match(over[0].message, /33072.*too small to be pounds/)
  assert.equal(over[0].fix, undefined)
})

/* ------------------------- unpriced Dairy Analytics rows ------------------------- */

test('Dairy Analytics leaves the basis and finish $/ton blank on an unpriced row and changes no number or total', async () => {
  const math = await hmcMath()
  const settings = normalSettings(math)
  const priced = hmcContract()
  const unpriced = hmcContract({ id: 'h2', growerId: 'g2', name: 'Unpriced', tranches: [{ option: 'opt2_dec_2026', cmePrice: 0, basis: -0.25, percentOfTons: 1, payoutDueDate: '2026-12-10' }] })
  const growers = [{ id: 'g1', name: 'Priced' }, { id: 'g2', name: 'Unpriced' }]
  const loads = [hmcLoad(), hmcLoad({ id: 'l2', ticketNumber: '33067', growerId: 'g2', contractId: 'h2' })]
  const rows = math.dairyRows(growers, [priced, unpriced], loads, settings)
  const [p, u] = rows
  assert.equal(p.unpriced, false)
  assert.equal(u.unpriced, true)
  assert.equal(u.basis, -0.25, 'the saved basis is still on the row')
  assert.equal(u.netAfterExtraFees, 0)
  const alone = math.dairyRows([growers[0]], [priced], [loads[0]], settings)
  assert.deepEqual({ ...p }, { ...alone[0] }, 'the priced row is identical with or without the unpriced one')
  const src = math.mainSource
  assert.ok(src.includes('(0,X.jsx)(`td`,{children:e.unpriced?``:q(e.basis)})'), 'the table cell is blank')
  for (const field of ['finishPerTon', 'finishPerTonAfterShrink', 'shrinkAddPerTon', 'finishPerTonAfterInterest']) {
    assert.ok(src.includes(`(0,X.jsx)(\`td\`,{children:e.unpriced?\`\`:q(e.${field})})`), `table ${field}`)
    assert.ok(src.includes(`e.unpriced?\`\`:q(e.${field})`), `sheet ${field}`)
  }
  assert.ok(src.includes('q(e.cmePrice),e.unpriced?``:q(e.basis),q(e.totalPerBu)'), 'the saved sheet is blank there too')
  assert.ok(src.includes('(0,X.jsx)(`td`,{children:q(e.pgcilPerTon)})'), 'PGCIL $/t is the Pricing Rules rate and stays')
})

/* ------------------- Dairy Analytics: all-in cost and pile before shrink ------------------- */

function pileFixture(math, shrink, interest = 0) {
  const F = require('./fixtures/dairy-pile-fixture.json')
  const settings = math.normalizeSettings({ fees: F.fees, pgcil: F.pgcil, interest: { annualRatePercent: interest }, feedShrinkPercent: shrink })
  const rows = math.dairyRows(F.growers, F.contracts, F.loads, settings)
  return { rows, totals: math.dairyTotals(rows) }
}

async function dairyTotalsFn() {
  return (await hmcMath()).dairyTotals
}

test('all-in cost is net paid to growers plus PGCIL: the assessment and grower-paid docks are not the buyer cost, and an unpriced row is nothing', () => {
  const R = require('../src/cass/hmcRules.cjs')
  assert.equal(R.hmcRuleAllInCost(100, -10, 25, 15, 5, true), 105)
  assert.equal(R.hmcRuleAllInCost(100, -10, 25, 15, 5, false), 0)
  assert.equal(R.hmcRuleAllInCost(undefined, undefined, undefined, undefined, undefined, true), 0)
  assert.ok(R.SHARED_FUNCTIONS.includes(R.hmcRuleAllInCost), 'the shipped chunk runs this very function')
})

test('Pile before shrink equals the all-in cost to the cent at 0% shrink (recheck fixture $52,967.11), grower pay unchanged', async () => {
  const math = await hmcMath()
  const { rows, totals } = pileFixture({ ...math, dairyTotals: await dairyTotalsFn() }, 0)
  const cents = (v) => Math.round(v * 100) / 100
  const priced = rows.filter((row) => !row.unpriced)
  const unpriced = rows.filter((row) => row.unpriced)
  assert.equal(priced.length, 3)
  assert.equal(unpriced.length, 2)

  assert.equal(cents(totals.netPayout), 51356.89, 'Net after fees is what growers are paid and is unchanged')
  assert.equal(cents(totals.grossCorn), 51235.58)
  assert.equal(cents(totals.moisturePremium), 521.32)
  assert.equal(cents(totals.cca), -115)
  assert.equal(cents(totals.padDockFees + totals.pullOutFees), 285)
  assert.equal(cents(totals.pgcilCost), 1610.22)
  assert.equal(cents(totals.allInCost), 52967.11)
  assert.equal(cents(totals.fullPileBeforeShrink), cents(totals.allInCost), 'pile before shrink = all-in cost at 0% shrink')
  assert.equal(cents(totals.fullPileAfterShrinkCost), cents(totals.allInCost), 'nothing is added at 0% shrink')
  assert.equal(cents(totals.shrinkLossCost), 0)

  const build = totals.netPayout + totals.pgcilCost
  assert.ok(Math.abs(build - totals.allInCost) < 1e-6, 'net after fees + PGCIL is the all-in cost')
  const R = require('../src/cass/hmcRules.cjs')
  const lines = R.hmcRuleAllInLines(totals)
  assert.deepEqual(lines, { corn: 51235.57, premium: 521.32, gross: 51756.89, net: 51356.89, cca: 115, quality: 0, padDock: 225, pullOut: 60, pgcil: 1610.22, total: 52967.11 })
  assert.equal(R.hmcRuleCents(lines.corn + lines.premium), lines.gross, 'corn + premium = gross')
  assert.equal(R.hmcRuleCents(lines.net + lines.cca + lines.padDock + lines.pullOut), lines.gross, 'paid to growers + CCA + fees = gross')
  assert.equal(R.hmcRuleCents(lines.net + lines.pgcil), lines.total, 'net + PGCIL = all-in cost')
  assert.equal(lines.total, cents(totals.allInCost))
  assert.ok(Math.abs(totals.allInCost - (totals.netPayout + totals.pgcilCost)) < 1e-6)
  const priceOnly = rows.reduce((sum, row) => sum + row.totalPerBu * row.correctedBushels, 0)
  assert.ok(Math.abs(totals.grossCorn - priceOnly) < 1e-6, 'corn is price x corrected bushels (35.71 bu/ton)')

  for (const row of priced) {
    assert.ok(Math.abs(row.allInCost - (row.netAfterExtraFees + row.pgcilCost)) < 1e-6, `${row.label}: all-in = net after fees + PGCIL`)
    assert.equal(row.fullPileBeforeShrink, row.allInCost)
    assert.ok(Math.abs(row.correctedBushels / row.correctedTons - 35.71) < 1e-9, 'payout bushels per ton stay 35.71')
  }
  for (const row of unpriced) {
    assert.equal(row.allInCost, 0)
    assert.equal(row.fullPileBeforeShrink, 0)
    assert.equal(row.netAfterExtraFees, 0)
  }
})

test('with feed shrink, Pile before shrink is still the all-in cost and pile after shrink marks it up; grower pay does not move', async () => {
  const math = { ...(await hmcMath()), dairyTotals: await dairyTotalsFn() }
  const flat = pileFixture(math, 0)
  const shrunk = pileFixture(math, 10)
  const cents = (v) => Math.round(v * 100) / 100
  assert.equal(cents(shrunk.totals.fullPileBeforeShrink), 52967.11, 'before shrink does not depend on the shrink %')
  assert.equal(cents(shrunk.totals.allInCost), 52967.11)
  assert.equal(cents(shrunk.totals.fullPileAfterShrinkCost), cents(52967.11 * 1.1))
  assert.equal(cents(shrunk.totals.shrinkLossCost), cents(shrunk.totals.fullPileAfterShrinkCost - shrunk.totals.fullPileBeforeShrink), 'shrink extra = after - before')
  assert.ok(shrunk.totals.finishedCorrectedTons < shrunk.totals.correctedTons)
  assert.equal(cents(shrunk.totals.finishPerTonBeforeShrink), cents(52967.11 / shrunk.totals.finishedCorrectedTons))
  assert.equal(cents(shrunk.totals.netPayout), 51356.89)
  assert.deepEqual(shrunk.rows.map((row) => row.netAfterExtraFees), flat.rows.map((row) => row.netAfterExtraFees), 'every grower row is paid the same')
  assert.deepEqual(shrunk.rows.map((row) => row.grossPayout), flat.rows.map((row) => row.grossPayout))
  for (const row of shrunk.rows.filter((r) => r.unpriced)) {
    assert.equal(row.fullPileBeforeShrink + row.fullPileAfterShrinkCost + row.shrinkLossCost, 0, 'unpriced rows stay out of the pile')
  }
})

test('Cost + interest is the all-in cost plus interest, and interest itself is unchanged', async () => {
  const math = { ...(await hmcMath()), dairyTotals: await dairyTotalsFn() }
  const noInterest = pileFixture(math, 0, 0)
  const withInterest = pileFixture(math, 0, 8.5)
  assert.ok(withInterest.totals.interestCarry > 0)
  for (const [i, row] of withInterest.rows.entries()) {
    assert.ok(Math.abs(row.costWithInterest - (row.allInCost + row.interestCarry)) < 1e-9, row.label)
    assert.equal(row.interestCarry === 0, row.unpriced || row.interestCarry === 0)
    assert.equal(row.allInCost, noInterest.rows[i].allInCost, 'interest does not change the all-in cost')
  }
})

test('Dairy Analytics screen, printed sheet and labels use the all-in cost and show the build-up', async () => {
  const src = (await hmcMath()).mainSource
  assert.ok(src.includes('`Pile before shrink (all-in)`}),(0,X.jsx)(`strong`,{children:q(d.fullPileBeforeShrink)})'), 'summary label')
  assert.ok(src.includes('(0,X.jsx)(`th`,{children:`Pile before shrink (all-in)`})'), 'table header')
  assert.ok(src.includes('Pile before shrink (all-in),Pile after shrink,Shrink extra $'), 'sheet header')
  assert.ok(src.includes('<span>Pile before shrink (all-in)</span>'), 'sheet summary')
  assert.ok(src.includes('(0,X.jsx)(`th`,{children:`All-in cost + interest`})'))
  assert.ok(src.includes('q(d.allInCost+d.interestCarry)'), 'table total')
  assert.ok(src.includes('v=o.allInCost+o.interestCarry,'), 'sheet total')
  assert.ok(!src.includes('d.netPayout+d.pgcilCost'), 'the old total cost is gone')
  assert.ok(!src.includes('o.netPayout+o.pgcilCost'), 'the old sheet total is gone')
  for (const label of ['All-in cost build-up', 'Corn: price × corrected bushels (35.71 bu/ton)', '+ Moisture premium', '= Gross: what the loads come to, before the assessment and docks come off', '    of which paid to growers (Net after fees, unchanged)', '    of which CCA, withheld for the Colorado Corn Promotion Council (not your cost; the grower does not keep it)', '    of which pad dock fees, paid by the grower, not by you', '    of which pull-out fees, paid by the grower, not by you', '+ PGCIL', '= All-in cost before shrink (Pile before shrink at 0% shrink)']) {
    assert.ok(src.includes(label), `screen: ${label}`)
  }
  for (const label of ['Corn: price × corrected bu (35.71 bu/ton)', 'Moisture premium', 'Gross, before the assessment and docks come off', 'of which paid to growers (Net after fees)', 'of which CCA (withheld for the Colorado Corn Promotion Council; not your cost; the grower does not keep it)', 'of which pad dock fees (paid by the grower, not by you)', 'of which pull-out fees (paid by the grower, not by you)', 'PGCIL', 'All-in cost before shrink', 'Net after fees (paid to growers)']) {
    assert.ok(src.includes(`<span>${label}</span>`), `sheet: ${label}`)
  }
  assert.ok(!src.includes('paid by you'), 'the buyer is not charged the assessment or the docks')
  assert.ok(!src.includes('you still pay them out'), 'the old cost sentence is gone')
  assert.match(src, /With 0% shrink, pile before shrink equals the all-in cost/)
  assert.ok(!src.includes('finished corrected tons × finish $/ton (remaining inventory'), 'old definition is gone')
})

/* ------------------------------ Season Archive ------------------------------ */

test('Season Archive snapshot saves under this calendar year once, and its message shows in one card', async () => {
  const math = await hmcMath()
  const src = math.mainSource
  const from = src.indexOf('function w(){let __yr=')
  assert.ok(from > 0)
  const body = src.slice(from, src.indexOf('}function T(){', from) + 1)
  assert.ok(!body.includes('_.trim()||'), 'the Harvest year box no longer picks the year')
  const run = (archives, typed) => {
    const saved = []
    let message = ''
    let selected = null
    const nC = (e) => ({ id: `a${archives.length + saved.length + 1}`, harvestYear: e.harvestYear, label: e.label, archivedAt: '2026-11-26T10:00:00.000Z', dairySettings: e.dairySettings, growers: e.growers.map((g) => ({ ...g })), contracts: e.contracts.map((c) => ({ ...c })), loads: e.loads.map((l) => ({ ...l })) })
    const w = new Function('e', '_', 't', 'n', 'r', 'i', 'nC', 'a', 'b', 'm', `let __arcAt;${body};return w`)(archives, typed, { fees: {} }, [{ id: 'g1' }], [hmcContract()], [hmcLoad()], nC, (x) => saved.push(x), (id) => (selected = id), (text) => (message = text))
    w()
    return { saved, message, selected }
  }
  const year = String(new Date().getFullYear())
  const first = run([], String(Number(year) - 1))
  assert.equal(first.saved.length, 1)
  assert.equal(first.saved[0].harvestYear, year)
  assert.match(first.message, new RegExp(`Snapshotted live season as ${year} \\(1 growers, 1 loads\\)\\. The Harvest year box \\(${Number(year) - 1}\\) is only for workbook imports`))
  const again = run(first.saved, '')
  assert.equal(again.saved.length, 0, 'an identical snapshot of the same year is not saved twice')
  assert.equal(again.selected, first.saved[0].id)
  assert.match(again.message, new RegExp(`^Nothing new to save: the ${year} snapshot from `))
  const changed = run([{ ...first.saved[0], loads: [] }], '')
  assert.equal(changed.saved.length, 1, 'a changed season saves a new snapshot')
  assert.ok(src.includes('p&&__arcAt!==`detail`?(0,X.jsx)(`div`,{className:`banner ok`'))
  assert.ok(src.includes('p&&__arcAt===`detail`?(0,X.jsx)(`div`,{className:`banner ok`'))
  assert.equal((src.match(/__arcAt=`detail`/g) || []).length, 2, 'recall and apply parameters answer in the archive card')
})

test('a Texas grower over contract is paid one figure on the settlement, calendar, QuickBooks, statement, Dairy Analytics and load sheet', async () => {
  const math = await hmcMath()
  const Checkoff = require('../src/cass/cornCheckoffStates.cjs')
  const QbIif = require('../src/cass/quickbooksIif.cjs')
  const contract = hmcContract({ contractedBushels: 2000 })
  const loads = [1, 2, 3].map((n) => hmcLoad({ id: `load-${n}`, ticketNumber: `90${n}`, testedMoisture: 28, deliveredTons: 25 }))
  const growers = [{ id: contract.growerId, name: 'Test Grower' }]
  const settings = normalSettings(math)
  const before = Checkoff.getActiveState()
  const windowApi = globalThis.HmcCass
  globalThis.HmcCass = { checkoff: Checkoff }
  Checkoff.setActiveState('TX')
  try {
    const figured = loads.map((load) => math.calculateLoad({ ...load, correctionSlope: 0.25, tranches: contract.tranches }))
    assert.ok(Math.abs(figured[0].coloradoCornAssessment + figured[0].correctedBushels * 0.02) < 1e-9, 'Texas takes 2 cents')
    const payable = M.money(figured[0].netPayout + figured[1].netPayout)
    const input = { commodity: 'hmc', growers, contracts: [contract], loads, settings }
    for (const calculateLoad of [math.calculateLoad, undefined]) {
      const [row] = M.payoutCalendar({ ...input, calculateLoad }).rows
      assert.equal(row.total, payable)
      assert.deepEqual(row.held.map((load) => load.ticketNumber), ['903'])
      const entries = QbIif.collectCommodityEntries({ ...input, calculateLoad })
      assert.equal(M.money(entries.reduce((sum, entry) => sum + entry.net, 0)), payable)
      assert.equal(entries[0].loads.length, 2)
    }
    const paid = loads.slice(0, 2)
    assert.equal(M.hmcCommodityStatement({ loads: paid, contracts: [contract], growers, settings, asOf: '2026-11-25' }).grower.total, payable)
    const rows = math.dairyRows(growers, [contract], paid, settings)
    assert.equal(M.money(rows.reduce((sum, row) => sum + row.netAfterExtraFees, 0)), payable)
    const sheet = math.loadSheets(growers[0], [contract], loads, {}, {})
    assert.equal(sheet.match(/>HELD</g).length, 1)
    assert.ok(sheet.includes(payable.toLocaleString('en-US', { minimumFractionDigits: 2 })))
  } finally {
    Checkoff.setActiveState(before)
    globalThis.HmcCass = windowApi
  }
})
