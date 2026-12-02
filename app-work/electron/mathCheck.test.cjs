/**
 * node --test app-work/electron/mathCheck.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const M = require('../src/cass/cassMath.cjs')
const Fx = require('../src/cass/mathFormulas.cjs')
const MC = require('../src/cass/mathCheck.cjs')
const T = require('../src/cass/auditTrace.cjs')

const F = M.F
const dist = (...parts) => path.join(__dirname, '../dist', ...parts)

/** The shipped HMC math from the main window's shared chunk, exactly as the Load audit calls it. */
let shipped = null
async function hmcMath() {
  if (shipped) return shipped
  if (!globalThis.document) globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) }
  const html = fs.readFileSync(dist('index.html'), 'utf8')
  const main = fs.readFileSync(dist('assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  const imports = main.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1]
  const local = (name) => imports.split(',').map((pair) => pair.trim().split(' as ')).find(([, as]) => as === name)[0]
  const calc = main.match(/(\w+)\(\{testedBushelWeight:n\.testedBushelWeight/)[1]
  const price = main.match(/\?(\w+)\(i\.tranches\[0\]\):0,c0?=/)[1]
  const mod = await import(pathToFileURL(dist('assets', chunk)).href)
  shipped = { calculateLoad: mod[local(calc)], tranchePrice: mod[local(price)] }
  return shipped
}

globalThis.HmcCass = { formulas: Fx }
test.afterEach(() => Fx.setActive({}))

function program() {
  return {
    ...F.defaultSilageProgram(),
    packing: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 1.5 },
    plastic: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 0.8 },
    inoculant: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 1.1 },
    labour: { dollarsPerHour: 0, hours: 0, tons: 0, dollarsPerTon: 0.9 },
    chopping: { basis: 'adjusted_ton', rate: 6 },
    supportVehicles: { rate: 6 },
    trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 4, perMile: 0.5, flatPerLoad: 0, straightTonRate: 0 },
    fuelSurcharge: { basis: 'percent_trucking', rate: 5 },
    extras: [],
  }
}

const scaleLoad = (ticket, grossLb, tareLb, moisturePct) => ({
  ticketNumber: ticket,
  customer: 'Sample Grower One',
  arrivedAt: '2026-09-25T15:00:00.000Z',
  arrivedWall: 'Sep 25, 9:00 AM',
  grossLb,
  tareLb,
  netLb: grossLb - tareLb,
  wetTons: Math.round(((grossLb - tareLb) / 2000) * 1000) / 1000,
  truckNumber: '7',
  haulerName: 'Sample Hauling',
  moisturePct,
  dryMatterPct: 100 - moisturePct,
})

const TICKETS = [scaleLoad('5001', 80000, 28600, 67), scaleLoad('5002', 79100, 28400, 66.4), scaleLoad('5003', 81240, 28750, 68), scaleLoad('5004', 77000, 27000, 65)]

function cassCtx(commodity = 'corn_silage', pricing = {}) {
  const assign = {}
  for (const load of TICKETS) assign[load.ticketNumber] = { chopperId: 'ch1', truckingCompanyId: 'tc1' }
  return {
    commodity,
    harvest: { loads: TICKETS.map((load) => ({ ...load })), samples: [], holds: {}, excluded: {}, assign },
    program: program(),
    pricing: { ...M.defaultPricing(commodity), growerPerPayTon: 40, includedMiles: 80, extraMileDeductPerTon: 0.15, ...pricing },
    contracts: [],
    growers: [{ id: 'g1', name: 'Sample Grower One', active: true }],
    fields: [{ id: 'f1', name: 'North field', acres: 40, year: '2026', milesManual: 92, homeMiles: 92, active: true }],
    homeLocation: { name: 'Yard', lat: 43.1, lng: -89.4 },
    choppers: [{ id: 'ch1', name: 'Sample Custom', operatorType: 'custom' }],
    truckUnits: [],
    truckingCompanies: [{ id: 'tc1', name: 'Sample Hauling', active: true }],
    pileScales: [],
  }
}

const hmcContract = { id: 'h1', growerId: 'g1', name: 'Sample HMC', correctionSlope: 0.25, tranches: [{ option: 'opt2_dec_2026', cmePrice: 4.1, basis: 0.25, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }] }
const hmcLoads = [
  { id: 'l1', ticketNumber: '33066', growerId: 'g1', contractId: 'h1', date: '2026-10-01', testedMoisture: 31.2, testedBushelWeight: 55, foreignMaterial: 1.2, deliveredTons: 24.5, nightBefore: false },
  { id: 'l2', ticketNumber: '33067', growerId: 'g1', contractId: 'h1', date: '2026-10-01', testedMoisture: 28.4, testedBushelWeight: 56, foreignMaterial: 0.8, deliveredTons: 26.1, nightBefore: false },
]

async function sources(extra = {}) {
  const math = await hmcMath()
  return {
    cassContext: (commodity) => (extra.ctx ? extra.ctx(commodity) : cassCtx(commodity)),
    hmc: { loads: hmcLoads, contracts: [hmcContract], growers: [{ id: 'g1', name: 'Sample Grower One' }], settings: { fees: { padDockPerLoad: 25, pullOutPerLoad: 15 } } },
    calculateLoad: math.calculateLoad,
    tranchePrice: math.tranchePrice,
    asOf: '2026-11-25',
  }
}

function seeded(seed) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

/* ----------------------------------- formulas ----------------------------------- */

test('the formula language does arithmetic with the usual precedence', () => {
  assert.equal(Fx.evaluate('1 + 2 * 3'), 7)
  assert.equal(Fx.evaluate('(1 + 2) * 3'), 9)
  assert.equal(Fx.evaluate('10 - 4 - 3'), 3)
  assert.equal(Fx.evaluate('2 ^ 3 ^ 2'), 512)
  assert.equal(Fx.evaluate('-2 ^ 2'), -4)
  assert.equal(Fx.evaluate('a * -0.01', { a: 5 }), -0.05)
  assert.equal(Fx.evaluate('max(0, wet - 80) * 2', { wet: 92 }), 24)
  assert.equal(Fx.evaluate('round(2.345, 2)'), 2.35)
  assert.equal(Fx.evaluate('12 × 3 ÷ 4 − 1'), 8, 'the signs printed on the page work too')
  assert.equal(Fx.plugIn('wet * (dm / target)', { wet: 25.7, dm: 33, target: 30 }), '25.7 × (33 ÷ 30)')
})

test('a formula can only be arithmetic: code, property access and unknown names are refused', () => {
  const bad = ['process.exit()', 'constructor', 'a.b', 'x = 1', 'alert(1)', '1; 2', '__proto__', 'a[0]', '`1`', 'require("fs")', 'sqrt', 'toString(1)', '1 +', '(1', '1 2']
  for (const text of bad) assert.throws(() => Fx.evaluate(text, { a: 1, x: 1 }), Error, text)
  assert.throws(() => Fx.evaluate('wet / 0', { wet: 1 }), /usable number/)
  assert.throws(() => Fx.evaluate('nothere + 1', {}), /not one of the numbers/)
  assert.throws(() => Fx.evaluate('1+'.repeat(200) + '1'), /longer/)
  assert.throws(() => Fx.evaluate('('.repeat(60) + '1' + ')'.repeat(60)), /nests too deeply|longer/)
  assert.match(Fx.validate('wetTons * bogus', ['wetTons']), /"bogus" is not available/)
  assert.equal(Fx.validate('wetTons * 2', ['wetTons']), '')
})

test('every stock formula gives the app’s own number for CASS and HMC loads', async () => {
  const src = await sources()
  const covered = new Set()
  for (const id of M.CASS_IDS) {
    for (const ticket of ['5001', '5002', '5003', '5004']) {
      const check = MC.buildCheck(src, id, ticket)
      assert.ok(check, `${id} ${ticket}`)
      for (const step of check.steps.filter((row) => row.formulaId)) {
        covered.add(`${id}:${step.formulaId}`)
        assert.equal(step.ok, true, `${id} ${ticket} ${step.id}: ${step.plugged} gives ${step.expected}, app says ${step.result}`)
        assert.equal(step.expression, step.stock)
      }
    }
  }
  for (const key of ['l1', 'l2']) {
    const check = MC.buildCheck(src, 'hmc', key)
    for (const step of check.steps.filter((row) => row.formulaId)) {
      covered.add(`hmc:${step.formulaId}`)
      assert.equal(step.ok, true, `hmc ${key} ${step.id}`)
    }
  }
  for (const formula of Fx.FORMULAS) {
    for (const commodity of formula.commodities) assert.ok(covered.has(`${commodity}:${formula.id}`), `${commodity} ${formula.id} is shown with its formula`)
  }
})

test('every step carries a plain-language reason and the numbers plugged in', async () => {
  const src = await sources()
  for (const [commodity, key] of [['corn_silage', '5001'], ['hmc', 'l1']]) {
    const check = MC.buildCheck(src, commodity, key)
    assert.ok(check.inputs.length >= 3, 'inputs are listed')
    for (const step of check.steps) {
      assert.ok(step.why && step.why.length > 20, `${commodity} ${step.id} has a reason`)
      assert.ok(step.formula && step.plugged, `${commodity} ${step.id} shows its formula and numbers`)
    }
  }
})

/* ----------------------------- overrides in the real math ----------------------------- */

test('with no local change the app math is untouched', () => {
  const plain = M.presentHarvest(cassCtx())
  const hooked = Fx.withOverrides({}, () => M.presentHarvest(cassCtx()))
  assert.deepEqual(hooked.lines, plain.lines)
  assert.equal(Fx.apply('corn_silage', 'payTons', { wetTons: 1, dryMatterPct: 1, payTargetDmPct: 1 }, () => 'stock'), 'stock')
})

test('a local CASS change reaches pay tons, grower dollars and the all-in, for the picked commodity only', () => {
  const baseline = M.presentHarvest(cassCtx('corn_silage')).lines
  const other = M.presentHarvest(cassCtx('sorghum_silage')).lines
  const change = { corn_silage: { payTons: { expr: 'wetTons * (dryMatterPct / (payTargetDmPct + 2))' } } }
  Fx.setActive(change)
  const changed = M.presentHarvest(cassCtx('corn_silage')).lines
  const unchanged = M.presentHarvest(cassCtx('sorghum_silage')).lines
  const row = changed.find((line) => line.ticketNumber === '5001')
  const was = baseline.find((line) => line.ticketNumber === '5001')
  assert.ok(Math.abs(row.payTons - 25.7 * (33 / 32)) < 1e-9)
  assert.ok(row.payTons < was.payTons)
  assert.ok(row.growerGross < was.growerGross)
  assert.ok(row.pgcil.total < was.pgcil.total, 'per pay ton PGCIL follows the pay tons')
  assert.deepEqual(unchanged, other, 'a commodity that was not picked is unchanged')
  Fx.setActive({})
  assert.deepEqual(M.presentHarvest(cassCtx('corn_silage')).lines, baseline, 'reverting returns the stock numbers exactly')
})

test('each editable CASS step really changes the number it names', () => {
  const was = M.presentHarvest(cassCtx()).lines.find((line) => line.ticketNumber === '5001')
  const run = (id, expr) => {
    Fx.setActive({ corn_silage: { [id]: { expr } } })
    return M.presentHarvest(cassCtx()).lines.find((line) => line.ticketNumber === '5001')
  }
  assert.equal(run('growerGross', 'payTons * growerPrice + 100').growerGross, M.money(was.payTons * was.growerPrice + 100))
  assert.equal(run('mileageDeduct', 'extraMiles * ratePerWetTonMile * wetTons * 2').mileageDeduct, M.money(was.mileageDeduct * 2))
  assert.equal(run('growerAmount', 'growerGross - mileageDeduct - 5').growerAmount, M.money(was.growerAmount - 5))
})

test('a local HMC change reaches the shipped calculateLoad and stock() switches it off', async () => {
  const math = await hmcMath()
  const input = { testedBushelWeight: 53.6, testedMoisture: 24.7, foreignMaterial: 0.3, deliveredTons: 32.09 }
  const was = math.calculateLoad(input)
  assert.ok(Math.abs(was.bushelWeightAdjFactor - 0.908) < 1e-9)
  Fx.setActive({ hmc: { shrinkFactor: { expr: '1 - (moisture - 0.14)' } } })
  const now = math.calculateLoad(input)
  assert.ok(Math.abs(now.bushelWeightAdjFactor - 0.893) < 1e-9)
  assert.ok(now.correctedTons < was.correctedTons)
  assert.ok(now.correctedBushels < was.correctedBushels, 'bushels follow the changed tons')
  assert.deepEqual(Fx.stock(() => math.calculateLoad(input)), was, 'the health check golden case still runs on the stock math')
  Fx.setActive({ hmc: { correctedBushels: { expr: 'correctedTons * 36' }, coloradoCornAssessment: { expr: 'correctedBushels * -0.02' } } })
  const bushels = math.calculateLoad(input)
  assert.ok(Math.abs(bushels.correctedBushels - was.correctedTons * 36) < 1e-9)
  assert.ok(Math.abs(bushels.coloradoCornAssessment - bushels.correctedBushels * -0.02) < 1e-9)
  Fx.setActive({})
  assert.deepEqual(math.calculateLoad(input), was)
})

test('a formula that fails never blanks the app: the stock number is used', () => {
  for (const expr of ['wetTons /', 'wetTons / (dryMatterPct - dryMatterPct)', 'unknownName * 2', 'process.exit()']) {
    Fx.setActive({ corn_silage: { payTons: { expr } } })
    const row = M.presentHarvest(cassCtx()).lines.find((line) => line.ticketNumber === '5001')
    assert.ok(Math.abs(row.payTons - 25.7 * (33 / 30)) < 1e-9, expr)
  }
})

test('Audit all does not call a deliberate local change a math error', () => {
  Fx.setActive({ corn_silage: { payTons: { expr: 'wetTons * (dryMatterPct / (payTargetDmPct + 2))' } } })
  const trace = T.traceCassLoad(cassCtx(), '5001')
  const step = trace.steps.find((row) => row.id === 'payTons')
  assert.equal(step.localChange, true)
  assert.equal(step.ok, true)
  assert.match(step.note, /changed on this computer|saved on this computer/)
})

/* ------------------------------ proposing and applying ------------------------------ */

test('a proposed formula needs a real written explanation, a changed formula and commodities', () => {
  const ok = { formulaId: 'payTons', expr: 'wetTons * (dryMatterPct / 32)', explanation: 'The target dry matter on our contract is 32, not 30, so the divisor must follow it.', commodities: ['corn_silage'] }
  assert.deepEqual(MC.proposalProblems(ok), [])
  assert.match(MC.proposalProblems({ ...ok, explanation: '' })[0], /cannot be saved without/)
  assert.match(MC.proposalProblems({ ...ok, explanation: 'it is wrong' })[0], /Say more/)
  assert.match(MC.proposalProblems({ ...ok, expr: 'wetTons * (dryMatterPct / payTargetDmPct)' }).join(' '), /same as the app/)
  assert.match(MC.proposalProblems({ ...ok, expr: 'wetTons * moisture' }).join(' '), /"moisture" is not available/)
  assert.match(MC.proposalProblems({ ...ok, commodities: [] }).join(' '), /at least one commodity/)
  assert.match(MC.proposalProblems({ ...ok, commodities: ['hmc'] }).join(' '), /does not have this step/)
  assert.match(MC.proposalProblems({ ...ok, formulaId: 'nothing' })[0], /cannot be changed/)
})

test('applying a change refuses without an explanation and saves only the chosen commodities', () => {
  const draft = { programs: {}, mathOverrides: {} }
  const change = { formulaId: 'payTons', expr: 'wetTons * (dryMatterPct / 32)', explanation: 'The target dry matter on our contract is 32, so the divisor must follow it.', commodities: ['corn_silage', 'sorghum_silage'] }
  assert.throws(() => MC.applyChange(draft, { ...change, explanation: '' }, '2026-12-02T10:00:00.000Z'), /cannot be saved without/)
  assert.deepEqual(draft.mathOverrides, {}, 'nothing was saved')
  MC.applyChange(draft, change, '2026-12-02T10:00:00.000Z')
  assert.deepEqual(Object.keys(draft.mathOverrides).sort(), ['corn_silage', 'sorghum_silage'])
  assert.equal(draft.mathOverrides.alfalfa_silage, undefined, 'a commodity that was not picked stays stock')
  assert.equal(draft.mathOverrides.corn_silage.payTons.explanation, change.explanation)
  assert.equal(draft.mathOverrides.corn_silage.payTons.changedAt, '2026-12-02T10:00:00.000Z')
  assert.equal(draft.mathLog.length, 2)
  assert.deepEqual(draft.mathLog.map((row) => [row.action, row.commodity, row.from, row.to]), [
    ['apply', 'corn_silage', 'wetTons * (dryMatterPct / payTargetDmPct)', 'wetTons * (dryMatterPct / 32)'],
    ['apply', 'sorghum_silage', 'wetTons * (dryMatterPct / payTargetDmPct)', 'wetTons * (dryMatterPct / 32)'],
  ])
  assert.ok(draft.mathLog.every((row) => row.explanation === change.explanation && row.at === '2026-12-02T10:00:00.000Z'))
})

test('a change can be put back to the stock formula, and the log keeps both events', () => {
  const draft = {}
  const change = { formulaId: 'growerGross', expr: 'payTons * growerPrice + 1', explanation: 'There is a one dollar load fee that belongs in the gross, so it is added.', commodities: ['corn_silage'] }
  MC.applyChange(draft, change, '2026-12-02T10:00:00.000Z')
  assert.equal(MC.activeChanges(draft.mathOverrides).length, 1)
  assert.equal(MC.revertChange(draft, 'corn_silage', 'growerGross', '2026-12-03T10:00:00.000Z'), true)
  assert.deepEqual(draft.mathOverrides, {})
  assert.equal(MC.revertChange(draft, 'corn_silage', 'growerGross', '2026-12-03T10:00:00.000Z'), false)
  assert.deepEqual(draft.mathLog.map((row) => row.action), ['apply', 'revert'])
  assert.equal(draft.mathLog[1].to, 'payTons * growerPrice')
})

test('saved changes that no longer make sense are dropped when the data loads', () => {
  const saved = {
    mathOverrides: {
      corn_silage: { payTons: { expr: 'wetTons * 2', explanation: 'kept', changedAt: '2026-12-01' }, gone: { expr: '1' }, growerGross: { expr: 'process.exit()' } },
      hmc: { payTons: { expr: 'wetTons * 2' }, shrinkFactor: { expr: '1 - (moisture - 0.15)' } },
    },
    mathLog: 'not a list',
  }
  const clean = MC.normalizeMathState(saved)
  assert.deepEqual(Object.keys(clean.mathOverrides.corn_silage), ['payTons'])
  assert.deepEqual(Object.keys(clean.mathOverrides.hmc), ['shrinkFactor'])
  assert.deepEqual(clean.mathLog, [])
  assert.deepEqual(MC.normalizeMathState(undefined), { mathOverrides: {}, mathLog: [], mathReports: [], mathChecks: [], mathReportTo: '' })
})

test('the proposed formula is confirmed only when it gives the calculator answer', () => {
  const discrepancy = { formulaId: 'payTons', vars: { wetTons: 25.7, dryMatterPct: 33, payTargetDmPct: 30 }, expectedValue: 25.7 * (33 / 32) }
  assert.equal(MC.proposalMatchesHandMath(discrepancy, 'wetTons * (dryMatterPct / 32)').ok, true)
  assert.equal(MC.proposalMatchesHandMath(discrepancy, 'wetTons * (dryMatterPct / 31)').ok, false)
  assert.equal(MC.proposalMatchesHandMath(discrepancy, 'wetTons * (').ok, false)
})

test('before and after run through the real math and leave the program as it was', async () => {
  const src = await sources()
  const samples = [{ commodity: 'corn_silage', key: '5001' }, { commodity: 'hmc', key: 'l1' }]
  const change = { formulaId: 'payTons', expr: 'wetTons * (dryMatterPct / (payTargetDmPct + 2))', commodities: ['corn_silage'] }
  Fx.setActive({})
  const rows = MC.previewChange(src, change, {}, samples)
  assert.ok(rows.length >= 3 && rows.every((row) => row.commodity === 'corn_silage'))
  const first = rows.find((row) => row.key === '5001')
  assert.ok(first.changed)
  assert.ok(Math.abs(first.stepBefore - 25.7 * (33 / 30)) < 1e-9)
  assert.ok(Math.abs(first.stepAfter - 25.7 * (33 / 32)) < 1e-9)
  const amount = (row) => row.headlines.find((item) => item.label === 'Grower amount')
  assert.ok(amount(first).after < amount(first).before)
  assert.deepEqual(Fx.getActive(), {}, 'the preview did not leave the change switched on')

  const hmc = MC.previewChange(src, { formulaId: 'correctedBushels', expr: 'correctedTons * 36', commodities: ['hmc'] }, {}, samples)
  const bu = hmc.find((row) => row.key === 'l1').headlines.find((item) => item.label === 'Corrected bushels')
  assert.ok(Math.abs(bu.after / bu.before - 36 / 35.71) < 1e-9)
})

/* ------------------------------------- the walk ------------------------------------- */

test('the calculator runs the plugged-in numbers of a real step and compares with the app', async () => {
  const src = await sources()
  const check = MC.buildCheck(src, 'corn_silage', '5001')
  const pay = check.steps.find((step) => step.id === 'payTons')
  assert.equal(pay.calc.expression, '25.7 × (33 ÷ 30)')
  assert.equal(MC.compareStep(pay, MC.calculate(pay.calc.expression).value).agree, true)
  assert.equal(MC.compareStep(pay, MC.calculate('25.7 × (33 ÷ 32)').value).agree, false)
  const gross = check.steps.find((step) => step.id === 'growerGross')
  assert.equal(MC.compareStep(gross, MC.calculate(String(gross.result)).value).agree, true)
  assert.equal(MC.calculate('$1,234.50 × 2').value, 2469)
  assert.equal(MC.calculate('2 +').ok, false)
  assert.equal(MC.pluggedToExpression('$1,234.50 × 2 ÷ 4'), '1234.50 × 2 ÷ 4')
  assert.equal(MC.pluggedToExpression('No sample matched this load'), '')
  const printed = check.steps.filter((step) => step.result != null && step.calc.expression)
  assert.ok(printed.length >= 6, 'most steps can be re-run on the calculator from what is printed')
})

test('the walk records the first step marked as differing, with the app value against the calculator value', async () => {
  const src = await sources()
  const check = MC.buildCheck(src, 'corn_silage', '5001')
  const marks = {
    net: { verdict: 'ok', expression: '80000 − 28600' },
    payTons: { verdict: 'differs', expression: '25.7 × (33 ÷ 32)' },
    growerGross: { verdict: 'differs', expression: '1 + 1' },
  }
  const found = MC.discrepancyFrom(check, marks, 'growerGross')
  assert.equal(found.stepId, 'payTons')
  assert.equal(found.stepTitle, 'Pay tons')
  assert.ok(Math.abs(found.appValue - 25.7 * (33 / 30)) < 1e-9)
  assert.ok(Math.abs(found.expectedValue - 25.7 * (33 / 32)) < 1e-9)
  assert.equal(found.formulaId, 'payTons')
  assert.equal(found.suspectedStepTitle, 'Grower gross')
  assert.equal(found.suspectedWasRight, false)
  assert.equal(MC.discrepancyFrom(check, { net: { verdict: 'ok', expression: '1' } }, ''), null)
})

/* ------------------------------------ random loads ------------------------------------ */

test('random loads come from the user’s own data, spread across commodities, and repeat for the same seed', async () => {
  const src = await sources()
  const pool = MC.loadPool(src)
  assert.equal(pool.filter((item) => item.commodity === 'hmc').length, 2)
  assert.equal(pool.filter((item) => item.commodity === 'corn_silage').length, 4)
  assert.equal(pool.filter((item) => item.commodity === 'sorghum_silage').length, 4)
  const a = MC.pickSample(pool, 3, seeded(7))
  const b = MC.pickSample(pool, 3, seeded(7))
  assert.deepEqual(a, b)
  assert.equal(a.length, 3)
  assert.equal(new Set(a.map((item) => item.commodity)).size, 3, 'three commodities with data give one load each')
  for (const item of a) assert.ok(pool.some((row) => row.commodity === item.commodity && row.key === item.key))
  const many = MC.pickSample(pool, 50, seeded(3))
  assert.equal(many.length, pool.length, 'asking for more than exist returns each once')
  assert.equal(new Set(many.map((item) => `${item.commodity}:${item.key}`)).size, many.length)
  const seen = new Set()
  for (let seed = 1; seed < 40; seed += 1) for (const item of MC.pickSample(pool, 1, seeded(seed))) seen.add(`${item.commodity}:${item.key}`)
  assert.ok(seen.size > 4, 'different draws pick different loads')
  assert.deepEqual(MC.pickSample([], 3), [])
})

test('loads with no moisture match or tons are not offered', async () => {
  const src = await sources({ ctx: (commodity) => ({ ...cassCtx(commodity), harvest: { loads: [{ ...scaleLoad('9001', 80000, 28600, 67), moisturePct: null, dryMatterPct: null }], samples: [], holds: {}, excluded: {}, assign: {} } }) })
  const pool = MC.loadPool({ ...src, hmc: { ...src.hmc, loads: [{ ...hmcLoads[0], deliveredTons: 0 }] } })
  assert.equal(pool.filter((item) => item.commodity === 'hmc').length, 0)
  assert.ok(pool.every((item) => item.rank === 0), 'an unmatched scale load is only a last resort')
})

/* --------------------------------------- report --------------------------------------- */

test('the report has the discrepancy, both formulas, the reason, the samples and the commodities, and no names', async () => {
  const src = await sources()
  const check = MC.buildCheck(src, 'corn_silage', '5001')
  const discrepancy = MC.discrepancyFrom(check, { payTons: { verdict: 'differs', expression: '25.7 × (33 ÷ 32)' } }, 'payTons')
  const explanation = 'Our contract target is 32 percent dry matter, so wet tons are restated against 32.'
  const preview = MC.previewChange(src, { formulaId: 'payTons', expr: 'wetTons * (dryMatterPct / 32)', commodities: ['corn_silage'] }, {}, [{ commodity: 'corn_silage', key: '5001' }])
  const report = MC.buildReport({
    id: 'MC-20261202-101500',
    createdAt: '2026-12-02T10:15:00.000Z',
    appVersion: '1.20.78',
    verdicts: [{ commodity: 'corn_silage', commodityLabel: 'Corn Silage', ticket: '5001', verdict: 'fails' }],
    discrepancy,
    proposal: { formulaId: 'payTons', label: 'Pay tons', stock: Fx.formulaFor('corn_silage', 'payTons').stock, expr: 'wetTons * (dryMatterPct / 32)', vars: Fx.formulaFor('corn_silage', 'payTons').vars, explanation, commodities: ['corn_silage', 'sorghum_silage'], preview, applied: true, appliedAt: '2026-12-02T10:15:00.000Z' },
  })
  const text = report.text
  for (const part of ['Math Check report', 'App version: 1.20.78', 'WHERE THE MATH DIFFERS', 'Step 5: Pay tons', "App's value: 28.270 pay tons", 'Original (stock) formula: wetTons * (dryMatterPct / payTargetDmPct)', 'Proposed formula: wetTons * (dryMatterPct / 32)', 'WHY THE FORMULA MOVES THE WAY IT DOES', explanation, 'Corn Silage, Sorghum Silage', 'Applied on this computer only on 2026-12-02', 'SAMPLE LOADS: BEFORE → AFTER', 'ticket 5001']) {
    assert.ok(text.includes(part), `report says: ${part}`)
  }
  assert.ok(!/Sample Grower|Sample Hauling|Sample Custom/.test(text + report.json), 'no grower, hauler or driver names')
  assert.ok(!/HMC Harvest Manager/.test(text), 'the app is Simple Harvest')
  const parsed = JSON.parse(report.json)
  assert.equal(parsed.proposal.expr, 'wetTons * (dryMatterPct / 32)')
  assert.equal(parsed.discrepancy.stepId, 'payTons')
  assert.equal(report.filename, 'Simple_Harvest_Math_Check_MC-20261202-101500')
})

test('the email draft goes to the app owner with a short body, and a suggestion says it was not applied', () => {
  const report = MC.buildReport({
    id: 'MC-1',
    createdAt: '2026-12-02T10:15:00.000Z',
    verdicts: [],
    discrepancy: { commodity: 'hmc', ticket: '33066', stepNumber: 7, stepTitle: 'Corrected tons', formula: 'a', plugged: 'b', appValue: 1, appShown: '1', expectedValue: 2, expectedExpression: '1 + 1' },
    proposal: { label: 'Corrected tons', stock: 'a', expr: 'b', vars: {}, explanation: 'x '.repeat(900), commodities: ['hmc'], preview: [], applied: false },
  })
  assert.match(report.text, /Not applied on this computer\. This is a suggestion only\./)
  assert.equal(MC.reportMailto(report, ''), '', 'no draft without an address')
  assert.equal(MC.reportMailto(report, 'not an address'), '')
  assert.equal(MC.validAddress('office@example.com'), true)
  const url = MC.reportMailto(report, 'office@example.com')
  assert.ok(url.startsWith('mailto:office%40example.com?subject='))
  assert.ok(url.length < 4500, 'short enough for a mail link')
  assert.match(decodeURIComponent(url), /full report is saved as a file/)
  const passed = MC.buildReport({ id: 'MC-2', createdAt: '2026-12-02T10:15:00.000Z', verdicts: [{ commodity: 'hmc', commodityLabel: 'High Moisture Corn', ticket: '33066', verdict: 'passes' }] })
  assert.match(passed.text, /Every load checked was marked as passing/)
})

/* ---------------------------------- shipped wiring ---------------------------------- */

test('the shipped app has the Math Check tab, route, screen and the HMC hook, and stays Simple Harvest', () => {
  const html = fs.readFileSync(dist('index.html'), 'utf8')
  const main = fs.readFileSync(dist('assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = fs.readFileSync(dist('assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]), 'utf8')
  const cass = fs.readFileSync(dist('assets', 'cass.js'), 'utf8')
  assert.ok(main.includes('{id:`export`,label:`Export`},{id:`mathcheck`,label:`Math Check`},{id:`archive`,label:`Season Archive`'), 'sidebar tab sits between Export and Season Archive')
  assert.match(main, /Te=\[[^\]]*`auditall`,`mathcheck`/, 'scale-house users can open it')
  assert.ok(main.includes('e===`mathcheck`&&__cass&&__cass.MathCheck?(0,X.jsx)(__cass.MathCheck,{}):null'))
  assert.ok(main.includes('window.HmcCass?.formulas?.stock'))
  assert.ok(chunk.includes('function hmcFormulaFx('))
  assert.equal(chunk.split('hmcFormulaFx(`').length - 1, 4, 'shrink, tons, bushels and assessment')
  assert.ok(cass.includes('MathCheck:') && cass.includes('Send reports to') && cass.includes('Pick new random loads'))
  assert.ok(!/HMC Harvest Manager/.test(cass), 'the screens bundle keeps the old name out')
  for (const file of ['mathCheck.jsx', 'mathCheck.cjs', 'mathFormulas.cjs']) assert.ok(!/HMC Harvest Manager/.test(fs.readFileSync(path.join(__dirname, '../src/cass', file), 'utf8')))
})

test('a fresh install has no local changes, and the only place they are saved is this install’s own CASS data', () => {
  const store = fs.readFileSync(path.join(__dirname, '../src/cass/store.js'), 'utf8')
  assert.match(store, /mathOverrides: \{\},\n\s+mathLog: \[\],\n\s+mathReports: \[\],/)
  assert.match(store, /Fx\.setActive\(state\.mathOverrides\)/)
  assert.match(store, /localStorage\.setItem\(KEY/)
  const stockSources = ['cassMath.cjs', 'mathFormulas.cjs'].map((file) => fs.readFileSync(path.join(__dirname, '../src/cass', file), 'utf8')).join('\n')
  assert.ok(!/fetch\(|XMLHttpRequest|https?:\/\//.test(fs.readFileSync(path.join(__dirname, '../src/cass/mathFormulas.cjs'), 'utf8')), 'the formula engine never reaches the network')
  assert.ok(stockSources.includes('wetTons * (dryMatterPct / payTargetDmPct)'))
})
