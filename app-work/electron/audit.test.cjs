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
  const price = main.match(/\?(\w+)\(i\.tranches\[0\]\):0,c=/)[1]
  const mod = await import(pathToFileURL(path.join(__dirname, '../dist/assets', chunk)).href)
  shipped = { calculateLoad: mod[local(calc)], tranchePrice: mod[local(price)] }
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
    fields: overrides.fields || [{ id: 'f1', name: 'Hoogland 3T', acres: 40, year: '2026', milesManual: 92, active: true }],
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
  foreignMaterial: 0.012,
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
  assert.deepEqual(trace.inputs.map((section) => section.title), ['Scale ticket', 'Lab moisture', 'Grower, contract, and field', 'CPHT (chopper and hauler)', 'Pricing Rules', 'PGCIL program used on this load'])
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
  assert.equal(step('fees').result, 25)
  assert.equal(step('compare').result, 0, 'one pricing option: Load audit and Dairy Analytics agree')
  assert.deepEqual(trace.inputs.map((section) => section.title), ['Load', 'Contract', 'Pricing Rules'])
})

test('a two-option HMC contract shows how far the Load audit is from Dairy Analytics', async () => {
  const math = await hmcMath()
  const contract = hmcContract({
    tranches: [
      { option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, percentOfTons: 0.5, payoutDueDate: '2026-12-10' },
      { option: 'opt7_set_offer', setPricePerBu: 4.6, percentOfTons: 0.5, payoutDueDate: '2026-12-10' },
    ],
  })
  const trace = T.traceHmcLoad({ load: hmcLoad(), contracts: [contract], growers: [], settings: {}, asOf: '2026-11-25', ...math })
  const bushels = trace.result.correctedBushels
  const compare = trace.steps.find((step) => step.id === 'compare')
  assert.ok(Math.abs(compare.result - M.money(bushels * (4.475 - 4.35))) <= 0.02)
  assert.equal(trace.steps.find((step) => step.id === 'dairy').ok, true)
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
  for (const title of ['Duplicate ticket number', 'Scale weights do not add up', 'Tons do not match net pounds', 'No lab moisture', 'No grower contract or price', 'No grower', 'Chopper not found', 'Trucking company not found', 'Moisture and dry matter disagree']) {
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
    hmcLoad({ id: 'l3', ticketNumber: '33067', foreignMaterial: 0.8 }),
    hmcLoad({ id: 'l4', ticketNumber: '33068', growerId: 'nobody', contractId: '' }),
    hmcLoad({ id: 'l5', ticketNumber: '', deliveredTons: 0, date: '' }),
    hmcLoad({ id: 'l6', ticketNumber: '33070', contractId: 'gone' }),
    hmcLoad({ id: 'l7', ticketNumber: '33071', testedMoisture: undefined }),
  ]
  const contracts = [hmcContract({ tranches: [{ cmePrice: 4, basis: 0.2, percentOfTons: 0.6 }, { cmePrice: 0, basis: 0, percentOfTons: 0.3 }] })]
  const report = auditAll(cleanInput(math, { hmc: { loads, contracts, settings: { fees: { padDockPerTon: 3 }, ...hmcPgcil } } }))
  const found = titles(report)
  for (const title of [
    'Duplicate ticket number',
    'Moisture entry is ambiguous',
    'Foreign material entry is ambiguous',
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

test('Load audit checks flag first-option pricing and the per-ton pad dock fallback', async () => {
  const math = await hmcMath()
  const contract = hmcContract({
    tranches: [
      { option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, percentOfTons: 0.5 },
      { option: 'opt7_set_offer', setPricePerBu: 4.6, percentOfTons: 0.5 },
    ],
  })
  const report = auditAll(cleanInput(math, { hmc: { loads: [hmcLoad({ padDockApplied: true })], contracts: [contract], settings: { fees: { padDockPerTon: 3 }, ...hmcPgcil } } }))
  const found = titles(report, 'loadAudit')
  assert.ok(found.includes('Load audit net payout uses only the first pricing option'))
  assert.ok(found.includes('Pad dock per-ton rate charged per load'))
  const row = report.findings.find((item) => item.title === 'Load audit net payout uses only the first pricing option')
  assert.match(row.message, /difference/)
  assert.equal(row.link.kind, 'hmc-load')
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
