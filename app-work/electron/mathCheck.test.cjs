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
const Checkoff = require('../src/cass/cornCheckoffStates.cjs')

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

test('the corn assessment step proves itself in a state with its own rate', async () => {
  const src = await sources()
  globalThis.HmcCass = { checkoff: Checkoff }
  Checkoff.setActiveState('TX')
  try {
    const step = MC.buildCheck(src, 'hmc', 'l1').steps.find((row) => row.id === 'cca')
    assert.equal(step.checked, true)
    assert.equal(step.ok, true, `${step.expected} against ${step.result}`)
  } finally {
    Checkoff.setActiveState('CO')
    delete globalThis.HmcCass
  }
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

/* ---------------------------------- shipped wiring ---------------------------------- */

test('the shipped app has the Math Check tab, route and screen, and stays Simple Harvest', () => {
  const html = fs.readFileSync(dist('index.html'), 'utf8')
  const main = fs.readFileSync(dist('assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = fs.readFileSync(dist('assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]), 'utf8')
  const cass = fs.readFileSync(dist('assets', 'cass.js'), 'utf8')
  assert.ok(main.includes('{id:`export`,label:`Export`},{id:`mathcheck`,label:`Math Check`},{id:`archive`,label:`Season Archive`'), 'sidebar tab sits between Export and Season Archive')
  assert.match(main, /Te=\[[^\]]*`auditall`,`mathcheck`/, 'scale-house users can open it')
  assert.ok(main.includes('e===`mathcheck`&&__cass&&__cass.MathCheck?(0,X.jsx)(__cass.MathCheck,{}):null'))
  assert.ok(cass.includes('MathCheck:') && cass.includes('Pick new random loads') && cass.includes('How the app got each answer'))
  assert.ok(!/HMC Harvest Manager/.test(cass), 'the screens bundle keeps the old name out')
  for (const file of ['mathCheck.jsx', 'mathCheck.cjs', 'mathFormulas.cjs']) assert.ok(!/HMC Harvest Manager/.test(fs.readFileSync(path.join(__dirname, '../src/cass', file), 'utf8')))
})

test('nothing in the shipped app can change a formula', () => {
  const html = fs.readFileSync(dist('index.html'), 'utf8')
  const main = fs.readFileSync(dist('assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = fs.readFileSync(dist('assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]), 'utf8')
  const cass = fs.readFileSync(dist('assets', 'cass.js'), 'utf8')
  assert.doesNotMatch(cass, /Fails my math|Apply to my program only|Send as a suggestion only|data-math-fix/)
  assert.doesNotMatch(main, /HmcCass\?\.formulas/)
  assert.doesNotMatch(chunk, /hmcFormulaFx|HmcCass\.formulas/)
  for (const name of ['setActive', 'apply', 'withOverrides']) assert.equal(Fx[name], undefined, name)
  for (const file of ['cassMath.cjs', 'dryCorn.cjs', 'auditTrace.cjs', 'hmcRules.cjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../src/cass', file), 'utf8'), /mathFormulas|savedFormulas|mathOverrides/, file)
  }
})
