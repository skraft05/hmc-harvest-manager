/**
 * node --test app-work/electron/dryCorn.test.cjs
 *
 * Dry Corn: a CASS commodity modelled on HMC corn, with company-editable base
 * moisture, shrink per point, a moisture premium / discount table, and the
 * Colorado Corn Assessment. Sample names here are made up.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const M = require('../src/cass/cassMath.cjs')
const T = require('../src/cass/auditTrace.cjs')
const Fx = require('../src/cass/mathFormulas.cjs')
const MC = require('../src/cass/mathCheck.cjs')
const DS = require('../src/cass/dryCornSamples.cjs')
const DC = require('../src/cass/dryCorn.cjs')
const { auditAll } = require('../src/cass/auditChecks.cjs')
const profiles = require('./harvestProfiles.cjs')
const dayBuild = require('./harvestDayBuild.cjs')

const F = M.F
const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`)

function load(ticket, wetTons, moisturePct, extra = {}) {
  const netLb = wetTons * 2000
  return {
    ticketNumber: ticket,
    customer: 'Test Farm North',
    arrivedAt: '2026-10-05T15:00:00.000Z',
    arrivedWall: 'Oct 5, 9:00 AM',
    wetTons,
    grossLb: netLb + 30000,
    tareLb: 30000,
    netLb,
    truckNumber: '4',
    ...(moisturePct == null ? {} : { moisturePct }),
    ...extra,
  }
}

function dryCtx(over = {}) {
  const loads = over.loads || [load('D1', 25, 18), load('D2', 24, 15), load('D3', 26, 22.5), load('D4', 20, null)]
  return {
    commodity: 'dry_corn',
    harvest: { loads, samples: [], holds: {}, excluded: {}, assign: {} },
    program: F.defaultSilageProgram(),
    pricing: over.pricing,
    contracts: over.contracts || [{ id: 'c1', growerId: 'g1', commodity: 'dry_corn', pricePerBu: 5, harvestYear: '2026', active: true, live: true, scaleNames: 'Test Farm', contractedBushels: 5000, acres: 80, payoutDueDate: '2026-12-15' }],
    growers: over.growers || [{ id: 'g1', name: 'Test Farm', active: true }],
    fields: [],
    choppers: [],
    truckUnits: [],
    truckingCompanies: [],
    pileScales: [],
    homeLocation: { name: '', lat: null, lng: null },
  }
}

const lineOf = (present, ticket) => present.lines.find((row) => row.ticketNumber === ticket)

/* ---------------------------------- the math --------------------------------- */

test('dry corn shrinks tons above the base moisture and prices the corrected bushels', () => {
  const calc = DC.calculateDryCornLoad({ wetTons: 25, moisturePct: 18, pricePerBu: 5 })
  near(calc.shrinkPoints, 2.5)
  near(calc.factor, 1 - 0.01 * 2.5)
  near(calc.correctedTons, 25 * 0.975)
  near(calc.correctedBushels, 25 * 0.975 * 35.71)
  assert.equal(calc.band.perBu, -0.05, '17% up to 20% is a five cent discount by default')
  near(calc.cornValue, 5 * calc.correctedBushels)
  near(calc.premium, -0.05 * calc.correctedBushels)
  near(calc.assessment, -0.01 * calc.correctedBushels)
  assert.equal(calc.netPay, M.money(calc.cornValue + calc.premium + calc.assessment))
})

test('corn at or under the base gets no shrink unless the company credits dry corn', () => {
  const dry = DC.calculateDryCornLoad({ wetTons: 24, moisturePct: 13, pricePerBu: 5 })
  assert.equal(dry.factor, 1)
  assert.equal(dry.correctedTons, 24)
  assert.equal(dry.moisturePerBu, 0)
  const credited = DC.calculateDryCornLoad({ wetTons: 24, moisturePct: 13, pricePerBu: 5, settings: { creditBelowBase: true } })
  near(credited.factor, 1 + 0.01 * 2.5)
  assert.ok(credited.correctedTons > 24)
})

test('the company can change the base, the shrink, the table, and the assessment', () => {
  const settings = {
    baseMoisturePct: 14,
    shrinkPctPerPoint: 1,
    assessment: { enabled: false, perBu: 0.01 },
    bands: [
      { id: 'a', label: 'Dry bonus', minPct: 0, maxPct: 14, perBu: 0.03 },
      { id: 'b', label: 'Wet', minPct: 14, maxPct: 100, perBu: -0.08 },
    ],
  }
  const calc = DC.calculateDryCornLoad({ wetTons: 10, moisturePct: 16, pricePerBu: 4, settings })
  near(calc.factor, 0.98)
  assert.equal(calc.moisturePerBu, -0.08)
  assert.equal(calc.assessment, 0)
  const bonus = DC.calculateDryCornLoad({ wetTons: 10, moisturePct: 12, pricePerBu: 4, settings })
  assert.equal(bonus.moisturePerBu, 0.03)
  assert.ok(bonus.premium > 0)
})

test('moisture ranges include the From value and stop before the Up to value', () => {
  const bands = DC.defaultBands()
  assert.equal(DC.bandFor(14.99, bands).perBu, 0)
  assert.equal(DC.bandFor(15, bands).perBu, -0.02)
  assert.equal(DC.bandFor(17, bands).perBu, -0.05)
  assert.equal(DC.bandFor(25, bands).perBu, -0.2)
  assert.equal(DC.bandFor(100, bands).perBu, -0.2)
  assert.equal(DC.bandFor(30, [{ minPct: 0, maxPct: 20, perBu: 0 }]), null)
})

test('a load with no moisture is not figured and carries no steps', () => {
  const calc = DC.calculateDryCornLoad({ wetTons: 20, moisturePct: null, pricePerBu: 5 })
  assert.equal(calc.matched, false)
  assert.deepEqual(calc.steps, [])
  assert.equal(calc.netPay, 0)
})

test('the steps use the walkthrough shape Audit all and Math Check read, and every check passes', () => {
  const calc = DC.calculateDryCornLoad({ wetTons: 25, moisturePct: 18, pricePerBu: 5 })
  assert.deepEqual(calc.steps.map((step) => step.id), ['moisture', 'shrink', 'correctedTons', 'correctedBushels', 'band', 'price', 'cornValue', 'premium', 'gross', 'cca', 'netPay'])
  for (const step of calc.steps) {
    for (const key of ['n', 'id', 'group', 'title', 'formula', 'plugged', 'result', 'shown', 'expected', 'checked', 'ok', 'note']) assert.ok(key in step, `${step.id} has ${key}`)
    assert.equal(step.ok, true, step.id)
  }
  assert.deepEqual(calc.steps.map((step) => step.n), calc.steps.map((_, index) => index + 1))
})

/* -------------------------------- settings --------------------------------- */

test('the starting settings are valid and have no gaps', () => {
  const check = DC.validateSettings(DC.defaultSettings())
  assert.deepEqual(check.errors, [])
  assert.deepEqual(check.warnings, [])
  assert.equal(DC.defaultSettings().baseMoisturePct, 15.5)
  assert.equal(DC.defaultSettings().shrinkPctPerPoint, 1)
  assert.equal(DC.defaultSettings().maxMoisturePct, 25)
  assert.deepEqual(DC.defaultSettings().assessment, { enabled: true, perBu: 0.01 })
  assert.deepEqual(DC.defaultBands().map((band) => [band.minPct, band.maxPct, band.perBu]), [[0, 15, 0], [15, 17, -0.02], [17, 20, -0.05], [20, 25, -0.1], [25, 100, -0.2]])
})

test('overlapping, backwards, missing, and silly values are errors', () => {
  const base = DC.defaultSettings()
  const withBands = (bands) => DC.validateSettings({ ...base, bands })
  assert.match(withBands([{ minPct: 0, maxPct: 16, perBu: 0 }, { minPct: 15, maxPct: 20, perBu: -0.02 }]).errors.join(' '), /overlaps/)
  assert.match(withBands([{ minPct: 18, maxPct: 15, perBu: 0 }]).errors.join(' '), /must be above From/)
  assert.match(withBands([{ minPct: '', maxPct: 15, perBu: 0 }]).errors.join(' '), /both the From and Up to/)
  assert.match(withBands([{ minPct: 0, maxPct: 15, perBu: '' }]).errors.join(' '), /premium or discount per bushel/)
  assert.match(withBands([{ minPct: 0, maxPct: 15, perBu: 5 }]).errors.join(' '), /outside plus or minus/)
  assert.match(withBands([{ minPct: -1, maxPct: 15, perBu: 0 }]).errors.join(' '), /between 0% and 100%/)
  assert.match(DC.validateSettings({ ...base, baseMoisturePct: 'abc' }).errors.join(' '), /Base moisture must be a number/)
  assert.match(DC.validateSettings({ ...base, baseMoisturePct: 60 }).errors.join(' '), /Base moisture must be between/)
  assert.match(DC.validateSettings({ ...base, shrinkPctPerPoint: -1 }).errors.join(' '), /Shrink/)
  assert.match(DC.validateSettings({ ...base, assessment: { enabled: true, perBu: 3 } }).errors.join(' '), /assessment/i)
})

test('ranges that touch are fine, and a gap is a warning rather than an error', () => {
  const base = DC.defaultSettings()
  const touching = DC.validateSettings({ ...base, bands: [{ minPct: 0, maxPct: 15, perBu: 0 }, { minPct: 15, maxPct: 100, perBu: -0.1 }] })
  assert.deepEqual(touching.errors, [])
  const gap = DC.validateSettings({ ...base, bands: [{ minPct: 0, maxPct: 15, perBu: 0 }, { minPct: 17, maxPct: 100, perBu: -0.1 }] })
  assert.deepEqual(gap.errors, [])
  assert.match(gap.warnings.join(' '), /15% to 17%/)
  assert.match(DC.validateSettings({ ...base, bands: [] }).warnings.join(' '), /no ranges/)
})

test('saved settings of any shape become complete, sane settings', () => {
  for (const saved of [undefined, null, {}, 'junk', 7, { bands: 'x' }]) {
    const normal = DC.normalizeSettings(saved)
    assert.equal(normal.baseMoisturePct, 15.5)
    assert.equal(normal.bands.length, 5)
    assert.equal(normal.assessment.enabled, true)
  }
  const odd = DC.normalizeSettings({ baseMoisturePct: 99, shrinkPctPerPoint: -5, bands: [{ minPct: 20, maxPct: 10, perBu: 0 }, { minPct: 5, maxPct: 10, perBu: 9 }, { minPct: 0, maxPct: 5, perBu: 'x' }] })
  assert.equal(odd.baseMoisturePct, 30, 'pulled back to the limit')
  assert.equal(odd.shrinkPctPerPoint, 0)
  assert.deepEqual(odd.bands.map((band) => [band.minPct, band.maxPct, band.perBu]), [[5, 10, 2]], 'bad ranges are dropped and the amount is capped')
  assert.equal(DC.normalizeSettings({ bands: [] }).bands.length, 0, 'a company that wants no table gets none')
})

/* ------------------------------ in the CASS book ----------------------------- */

test('Dry Corn is a CASS commodity and HMC is untouched', () => {
  assert.ok(M.CASS_IDS.includes('dry_corn'))
  assert.equal(M.commodityLabel('dry_corn'), 'Dry Corn')
  assert.equal(M.COMMODITIES.find((item) => item.id === 'hmc').cass, false)
  assert.deepEqual(M.CASS_IDS.filter((id) => id !== 'dry_corn'), ['corn_silage', 'alfalfa_silage', 'sorghum_silage', 'small_grains_silage'])
  assert.equal(M.defaultPricing('corn_silage').dryCorn, undefined)
  assert.equal(M.normalizePricing('dry_corn', undefined).dryCorn.baseMoisturePct, 15.5)
  assert.equal(M.normalizePricing('dry_corn', { dryCorn: { baseMoisturePct: 14.5 } }).dryCorn.baseMoisturePct, 14.5)
  assert.equal(M.normalizePricing('dry_corn', { dryCorn: { maxMoisturePct: 28 } }).maxMoisturePct, 28)
})

test('each dry corn load shows its corrected bushels, range, premium, assessment, and pay', () => {
  const present = M.presentHarvest(dryCtx())
  const d1 = lineOf(present, 'D1')
  assert.equal(d1.matched, true)
  assert.equal(d1.moisturePct, 18)
  near(d1.dryCorn.correctedBushels, 25 * 0.975 * 35.71, 0.005)
  assert.equal(d1.dryCorn.bandRange, '17% to 20%')
  assert.equal(d1.dryCorn.moisturePerBu, -0.05)
  assert.ok(d1.dryCorn.premium < 0)
  assert.ok(d1.dryCorn.assessment < 0)
  assert.equal(d1.growerPrice, 5)
  assert.equal(d1.growerGross, d1.dryCorn.netPay)
  assert.equal(d1.growerAmount, d1.dryCorn.netPay)
  assert.equal(d1.payTons, d1.dryCorn.correctedTons)

  const d2 = lineOf(present, 'D2')
  assert.equal(d2.dryCorn.moisturePerBu, -0.02, '15% falls in the 15% to 17% range')
  assert.equal(d2.dryCorn.correctedTons, 24, 'no shrink at the base')

  const d3 = lineOf(present, 'D3')
  assert.equal(d3.dryCorn.moisturePerBu, -0.1)
  assert.equal(d3.overCap, false, '22.5% is under the default 25% limit')

  const d4 = lineOf(present, 'D4')
  assert.equal(d4.matched, false)
  assert.equal(d4.dryCorn, null)
  assert.equal(d4.growerGross, null)
  assert.equal(d4.contractStatus, 'unmatched')
})

test('the contract price wins, the Pricing Rules default fills in, and no price pays nothing', () => {
  const noPrice = dryCtx({ contracts: [{ id: 'c1', growerId: 'g1', commodity: 'dry_corn', harvestYear: '2026', active: true, live: true, scaleNames: 'Test Farm' }] })
  assert.equal(lineOf(M.presentHarvest(noPrice), 'D1').growerGross, null)
  const withDefault = M.presentHarvest({ ...noPrice, pricing: { dryCorn: { defaultPricePerBu: 4.25 } } })
  assert.equal(lineOf(withDefault, 'D1').growerPrice, 4.25)
  assert.ok(lineOf(withDefault, 'D1').growerGross > 0)
})

test('changing the company settings changes every load, and the over-moisture flag follows the limit', () => {
  const strict = M.presentHarvest({ ...dryCtx(), pricing: { dryCorn: { maxMoisturePct: 20, bands: [{ id: 'x', minPct: 0, maxPct: 100, perBu: -0.5 }] } } })
  assert.equal(lineOf(strict, 'D3').overCap, true)
  assert.equal(lineOf(strict, 'D1').dryCorn.moisturePerBu, -0.5)
})

test('totals, the grower settlement, and the commodity statement carry dry corn dollars', () => {
  const present = M.presentHarvest(dryCtx())
  const paid = present.lines.filter((line) => line.dryCorn)
  const totals = M.summarize(present.lines)
  near(totals.correctedBushels, paid.reduce((sum, line) => sum + line.dryCorn.correctedBushels, 0))
  near(totals.moistureAdjust, paid.reduce((sum, line) => sum + line.dryCorn.premium, 0), 0.005)
  near(totals.assessment, paid.reduce((sum, line) => sum + line.dryCorn.assessment, 0), 0.005)
  near(totals.growerTotal, paid.reduce((sum, line) => sum + line.dryCorn.netPay, 0), 0.005)
  const settlement = M.settlementFor('grower', 'g1', present.lines, { commodity: 'dry_corn' })
  assert.equal(settlement.net, M.money(totals.growerOnCheck))
  const statement = M.commodityStatement(present.lines, {})
  assert.equal(statement.grower.total, M.money(totals.growerTotal))
})

test('a held load stays off the grower check', () => {
  const ctx = dryCtx()
  ctx.harvest.holds = { D1: true }
  const line = lineOf(M.presentHarvest(ctx), 'D1')
  assert.equal(line.holdGrower, true)
  assert.equal(line.growerOnCheck, null)
  assert.equal(line.growerHeld, line.growerAmount)
})

test('the payout calendar pays a dry corn contract once, on its payout date', () => {
  const present = M.presentHarvest(dryCtx())
  const calendar = M.payoutCalendar({ commodity: 'dry_corn', growers: [{ id: 'g1', name: 'Test Farm', active: true }], contracts: dryCtx().contracts, lines: present.lines })
  assert.equal(calendar.rows.length, 1)
  assert.equal(calendar.dates.length, 1)
  assert.equal(calendar.dates[0].key, '2026-12-15')
  assert.equal(calendar.rows[0].total, M.money(M.summarize(present.lines).growerOnCheck))
})

test('grower progress counts corrected bushels against contracted bushels', () => {
  const present = M.presentHarvest(dryCtx())
  const rows = M.growerProgress({ growers: [{ id: 'g1', name: 'Test Farm', active: true }], hmcContracts: [], hmcLoads: [], cassContracts: dryCtx().contracts, linesByCommodity: { dry_corn: present.lines }, commodity: 'dry_corn' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].commodity, 'dry_corn')
  assert.equal(rows[0].contractedBushels, 5000)
  near(rows[0].correctedBushels, M.summarize(present.lines).correctedBushels)
  near(rows[0].progress, rows[0].correctedBushels / 5000)
})

/* ------------------------- walkthroughs and Audit all ------------------------ */

test('the dry corn walkthrough shows every step and they all add up to the load', () => {
  const trace = T.traceCassLoad(dryCtx(), 'D1')
  assert.equal(trace.ok, true, JSON.stringify(trace.steps.filter((step) => !step.ok)))
  const ids = trace.steps.map((step) => step.id)
  for (const id of ['net', 'wetTons', 'moisture', 'shrink', 'correctedBushels', 'band', 'premium', 'cca', 'netPay', 'lineMatches', 'growerAmount']) assert.ok(ids.includes(id), id)
  assert.deepEqual(trace.steps.map((step) => step.n), trace.steps.map((_, index) => index + 1))
  assert.ok(trace.inputs.some((section) => section.title === 'Pricing Rules (Dry Corn)'))
  assert.ok(trace.results.some(([label]) => label === 'Moisture premium / discount'))
  const missing = T.traceCassLoad(dryCtx(), 'D4')
  assert.equal(missing.steps.find((step) => step.id === 'moisture').shown, 'Not figured')
})

function auditInput(ctx) {
  return { cassContexts: { dry_corn: ctx }, growers: ctx.growers, truckUnits: [], truckingCompanies: [], asOf: '2026-11-25' }
}

test('Audit all checks dry corn loads without chopper or hauler complaints and reconciles the totals', () => {
  const report = auditAll(auditInput(dryCtx()))
  const mine = report.findings.filter((row) => row.section === 'cass:dry_corn')
  const titles = mine.map((row) => row.title)
  assert.ok(!titles.includes('Math does not reconcile'), JSON.stringify(mine))
  assert.ok(!titles.includes('Totals do not reconcile'), JSON.stringify(mine))
  assert.ok(!titles.includes('No chopper') && !titles.includes('No trucking company') && !titles.includes('Trucking company not found') && !titles.includes('Chopper not found'))
  assert.ok(titles.includes('No lab moisture'), 'the load with no moisture is flagged')
  assert.equal(mine.filter((row) => row.severity === 'error').length, 0, JSON.stringify(mine))
})

test('Audit all flags overlapping Dry Corn ranges saved in Pricing Rules', () => {
  const bad = dryCtx({})
  bad.pricing = { dryCorn: { bands: [{ id: 'a', minPct: 0, maxPct: 18, perBu: 0 }, { id: 'b', minPct: 15, maxPct: 100, perBu: -0.1 }] } }
  const report = auditAll(auditInput(bad))
  const row = report.findings.find((item) => item.title === 'Dry Corn moisture settings' && item.severity === 'error')
  assert.ok(row, JSON.stringify(report.findings.map((item) => item.title)))
  assert.match(row.message, /overlaps/)
})

test('Audit all asks for a Dry Corn price on a contract that has none', () => {
  const ctx = dryCtx({ contracts: [{ id: 'c1', growerId: 'g1', commodity: 'dry_corn', harvestYear: '2026', active: true, live: true, scaleNames: 'Test Farm' }] })
  const report = auditAll(auditInput(ctx))
  const row = report.findings.find((item) => item.section === 'growers' && item.title === 'Contract has no price')
  assert.ok(row)
  assert.match(row.message, /\$ \/ bu/)
})

/* ------------------------------ storage and sheets ---------------------------- */

async function freshCassStore(storage) {
  const keys = new Map(Object.entries(storage || {}))
  globalThis.localStorage = {
    getItem: (k) => (keys.has(k) ? keys.get(k) : null),
    setItem: (k, v) => keys.set(k, String(v)),
    removeItem: (k) => keys.delete(k),
  }
  const url = pathToFileURL(path.join(__dirname, '../src/cass/store.js'))
  url.searchParams.set('fresh', `${Date.now()}-${Math.random()}`)
  return { store: await import(url.href), keys }
}

test('older saved CASS data with no Dry Corn loads and fills in Dry Corn', async () => {
  const saved = {
    harvests: { corn_silage: { loads: [{ ticketNumber: '1', wetTons: 20 }], samples: [], holds: {}, excluded: {}, assign: {} } },
    pricing: { corn_silage: { growerPerPayTon: 41 } },
    contracts: [{ id: 'c1', growerId: 'g1', commodity: 'corn_silage', pricePerPayTon: 40 }],
  }
  const { store } = await freshCassStore({ 'hmc-cass-v1': JSON.stringify(saved) })
  const book = store.getCass()
  assert.deepEqual(book.harvests.dry_corn.loads, [])
  assert.equal(book.pricing.dry_corn.dryCorn.baseMoisturePct, 15.5)
  assert.equal(book.pricing.dry_corn.dryCorn.bands.length, 5)
  assert.equal(book.harvests.corn_silage.loads.length, 1, 'silage data is kept')
  assert.equal(book.pricing.corn_silage.growerPerPayTon, 41)
  const fresh = await freshCassStore({})
  assert.equal(fresh.store.getCass().pricing.dry_corn.dryCorn.shrinkPctPerPoint, 1)
})

test('Dry Corn settings, loads, and contracts are saved with the existing CASS storage and read back', async () => {
  const first = await freshCassStore({})
  first.store.updateCass((draft) => {
    draft.pricing.dry_corn = { ...M.normalizePricing('dry_corn', draft.pricing.dry_corn), dryCorn: DC.normalizeSettings({ baseMoisturePct: 14, shrinkPctPerPoint: 1.1, bands: [{ id: 'z', label: 'All', minPct: 0, maxPct: 100, perBu: -0.03 }] }) }
    draft.harvests.dry_corn.loads.push(load('D9', 22, 16.5))
    draft.contracts.push(DC.blankContract('g1', 0, 'dc1', 2026))
  })
  first.store.flushCass()
  assert.ok(first.keys.has('hmc-cass-v1'), 'saved under the same key as the rest of CASS')
  const second = await freshCassStore(Object.fromEntries(first.keys))
  const book = second.store.getCass()
  assert.equal(book.pricing.dry_corn.dryCorn.baseMoisturePct, 14)
  assert.equal(book.pricing.dry_corn.dryCorn.bands[0].perBu, -0.03)
  assert.equal(book.harvests.dry_corn.loads[0].moisturePct, 16.5)
  assert.equal(book.contracts.find((row) => row.id === 'dc1').commodity, 'dry_corn')
})

test('settlement and load sheets show the moisture premium or discount on each load', async () => {
  const { settlementSheet, loadSheet } = await import(pathToFileURL(path.join(__dirname, '../src/cass/docs.js')).href)
  const present = M.presentHarvest(dryCtx())
  const settlement = M.settlementFor('grower', 'g1', present.lines, { commodity: 'dry_corn' })
  const party = { name: 'Test Farm' }
  const sheet = settlementSheet({ kind: 'grower', commodity: 'dry_corn', settlement, party, company: {}, program: present.program, pricing: present.pricing, fields: [] })
  assert.match(sheet, /Corrected bushels/)
  assert.match(sheet, /Moisture premium \/ discount/)
  assert.match(sheet, /Colorado corn assessment/)
  assert.match(sheet, /Paid on bushels at 15.5% moisture/)
  const loads = loadSheet({ kind: 'grower', commodity: 'dry_corn', settlement, party })
  assert.match(loads, /Moisture premium \/ discount/)
  assert.match(loads, /\$0\.05 \/ bu/, 'the range amount is printed beside the dollars')
  assert.match(loads, /17\.00%|18\.00%/)
})

test('the grower export has dry corn settlements and load sheets and skips silage-only files', async () => {
  const { buildCassExport } = await import(pathToFileURL(path.join(__dirname, '../src/cass/cassExport.js')).href)
  const ctx = dryCtx()
  const present = M.presentHarvest(ctx)
  const packet = buildCassExport({ commodity: 'dry_corn', lines: present.lines, growers: ctx.growers, contracts: ctx.contracts, program: present.program, pricing: present.pricing, company: {}, fields: [] })
  const names = packet.files.map((file) => file.relativePath)
  assert.ok(names.some((name) => /Settlement sheets/.test(name)), names.join('\n'))
  assert.ok(names.some((name) => /Grower load sheets/.test(name)))
  assert.ok(!names.some((name) => /Contracts|Chopper|Hauler|Truck|Packer/.test(name)), names.join('\n'))
})

/* ---------------------------- intake and HMC safety ---------------------------- */

test('the dry corn profile reads GAC moisture like HMC, and HMC profiles are unchanged', () => {
  const dry = profiles.getHarvestProfile('dry_corn')
  assert.equal(dry.id, 'dry_corn')
  assert.equal(dry.intakeMode, 'gac')
  assert.equal(dry.defaultTargetMoisture, 15.5)
  assert.equal(dry.unitBasis, 'bushels')
  assert.deepEqual(dry.feedstuffMatchers, [])
  assert.equal(profiles.resolveHarvestProfile({ commodity: 'Dry Corn' }).id, 'dry_corn')
  assert.equal(profiles.resolveHarvestProfile({ commodity: 'HMC' }).id, 'hmc')
  assert.equal(profiles.resolveHarvestProfile({ commodity: 'High Moisture Corn' }).id, 'hmc')
  assert.equal(profiles.resolveHarvestProfile({ feedstuff: 'High Moisture Corn' }).id, 'hmc')
  assert.equal(profiles.resolveHarvestProfile({ commodity: 'Corn Silage' }).id, 'corn_silage')
  assert.equal(profiles.getHarvestProfile('hmc').defaultTargetMoisture, 15.5)
  assert.ok(dayBuild.CASS_PROFILE_IDS.includes('dry_corn'))
  assert.ok(!dayBuild.CASS_PROFILE_IDS.includes('hmc'))
})

test('the shipped HMC bundle is not touched by Dry Corn', () => {
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const main = fs.readFileSync(path.join(__dirname, '../dist/assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const chunk = fs.readFileSync(path.join(__dirname, '../dist/assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]), 'utf8')
  const withoutLabelList = main.slice(0, main.indexOf('var gt=')) + main.slice(main.indexOf('function _t('))
  assert.ok(!/dry_corn|Dry Corn/.test(withoutLabelList), 'only the sample label commodity list and its settings migration name Dry Corn')
  assert.ok(!/dry_corn|Dry Corn/.test(chunk))
})

test('the built CASS bundle carries the Dry Corn screens', () => {
  const built = fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')
  for (const text of ['Pricing Rules \\u2014 Dry Corn', 'Moisture premium / discount', 'Growers \\u2014 Dry Corn', 'Moisture (%)']) assert.ok(built.includes(text), text)
})

/* ----------------------------- Math Check ----------------------------- */

function mathSources(pricing) {
  return {
    cassContext: () => dryCtx({ pricing }),
    hmc: { loads: [], contracts: [], growers: [], settings: {} },
    calculateLoad: () => null,
    tranchePrice: () => 0,
    asOf: '2026-11-25',
  }
}

test('Math Check lists Dry Corn loads and shows every Dry Corn step with its formula and plugged-in numbers', () => {
  Fx.setActive({})
  const src = mathSources()
  const pool = MC.loadPool(src).filter((item) => item.commodity === 'dry_corn')
  assert.ok(pool.length >= 3, 'dry corn loads are offered to check')
  const check = MC.buildCheck(src, 'dry_corn', 'D1')
  assert.ok(check)
  const withFormula = check.steps.filter((step) => step.formulaId)
  assert.deepEqual(
    withFormula.map((step) => step.formulaId),
    ['dryShrinkFactor', 'dryCorrectedTons', 'dryCorrectedBushels', 'dryCornValue', 'dryMoisturePremium', 'dryAssessment', 'dryNetPay'],
  )
  for (const step of withFormula) {
    assert.equal(step.ok, true, `${step.id}: ${step.plugged} gives ${step.expected}, app says ${step.result}`)
    assert.equal(step.expression, step.stock)
  }
  for (const step of check.steps) assert.ok(step.why && step.why.length > 20, `${step.id} has a reason`)
  const net = check.steps.find((step) => step.id === 'netPay')
  assert.equal(net.formulaId, 'dryNetPay')
  assert.equal(net.result, M.presentHarvest(dryCtx()).lines.find((line) => line.ticketNumber === 'D1').growerGross)
  const labels = check.headline.map(([label]) => label)
  assert.ok(labels.includes('Corrected bushels') && labels.includes('Moisture premium / discount'))
  assert.ok(check.inputs.length >= 3)
})

test('Math Check follows the company moisture settings', () => {
  Fx.setActive({})
  const pricing = { ...M.defaultPricing('dry_corn'), dryCorn: { ...DC.defaultSettings(), baseMoisturePct: 14, shrinkPctPerPoint: 1.5, assessment: { enabled: false, perBu: 0.01 } } }
  const check = MC.buildCheck(mathSources(pricing), 'dry_corn', 'D1')
  const shrink = check.steps.find((step) => step.formulaId === 'dryShrinkFactor')
  near(shrink.result, 1 - 0.015 * 4)
  assert.equal(check.steps.find((step) => step.formulaId === 'dryAssessment').result, 0)
  assert.ok(check.steps.every((step) => step.ok !== false))
})

test('a local Dry Corn formula change reaches the load, the Math Check preview, and leaves HMC alone', () => {
  const baseline = M.presentHarvest(dryCtx()).lines.find((line) => line.ticketNumber === 'D1')
  const change = { formulaId: 'dryMoisturePremium', expr: 'correctedBushels * moisturePerBu * 2', commodities: ['dry_corn'] }
  assert.deepEqual(MC.proposalProblems({ ...change, explanation: 'Our moisture discounts are double the posted table, per the grain buyer.' }), [])
  const rows = MC.previewChange(mathSources(), change, {}, [{ commodity: 'dry_corn', key: 'D1' }])
  const first = rows.find((row) => row.key === 'D1')
  assert.ok(first.changed)
  near(first.stepAfter, first.stepBefore * 2, 0.01)
  Fx.setActive({ dry_corn: { dryMoisturePremium: { expr: change.expr } } })
  const changed = M.presentHarvest(dryCtx()).lines.find((line) => line.ticketNumber === 'D1')
  assert.ok(changed.growerGross < baseline.growerGross, 'a bigger discount lowers the payout')
  const trace = T.traceCassLoad(dryCtx(), 'D1')
  const premiumStep = trace.steps.find((step) => step.id === 'premium')
  assert.equal(premiumStep.localChange, true, 'the walkthrough says a local change is in use')
  assert.equal(premiumStep.ok, true)
  Fx.setActive({})
  assert.deepEqual(M.presentHarvest(dryCtx()).lines.find((line) => line.ticketNumber === 'D1'), baseline, 'reverting restores the stock numbers')
  assert.equal(Fx.formulaFor('hmc', 'dryMoisturePremium'), null, 'HMC does not get the Dry Corn steps')
})

/* ------------------------- GAC units and sample labels ------------------------- */

const reading = (sampleId, moisturePct, extra = {}) => ({
  id: `gac_${sampleId}`,
  receivedAt: '2026-10-05T15:20:00.000Z',
  gacUnit: 'GAC-A',
  date: '10/5/2026',
  time: '14:05',
  product: 'CORN',
  sampleId,
  customerId: 'Test Farm',
  moisturePct,
  testWeightLbsBu: 56.4,
  temperatureF: 61,
  status: 'pending',
  ...extra,
})

test('a GAC reading fills a dry corn load whose ticket is its Sample ID, and only that load', () => {
  const loads = [load('D1', 25, null), load('D2', 24, null)]
  const readings = [reading('D1', 18.2), reading(' D 2 ', 16.1, { id: 'gac_two' }), reading('99999', 14, { id: 'gac_hmc' }), reading('D1', 18.4, { id: 'gac_newer' }), reading('D2', 15, { id: 'gac_done', status: 'applied' })]
  const pending = DS.pendingForLoads(readings, loads)
  assert.deepEqual(pending.map((item) => item.id).sort(), ['gac_newer', 'gac_two'], 'the newest pending reading per ticket; HMC and applied readings are left alone')
  assert.deepEqual(DS.pendingElsewhere(readings, loads).map((item) => item.id).sort(), ['gac_D1', 'gac_hmc'].sort(), 'readings not used here stay in the shared inbox')
  assert.equal(DS.pendingForLoads([reading('D1', 0)], loads).length, 0, 'a reading without a moisture is not offered')
  assert.equal(DS.pendingForLoads([reading('D1', 18, { testWeightLbsBu: 0 })], loads).length, 0, 'the HMC inbox needs a test weight too')

  const filled = DS.applyReading(loads[0], pending.find((item) => item.sampleId === 'D1'))
  assert.equal(filled.moisturePct, 18.4)
  assert.equal(filled.testWeightLbsBu, 56.4)
  assert.equal(filled.moistureSource, 'gac')
  assert.equal(filled.gacUnit, 'GAC-A')
  assert.equal(filled.ticketNumber, 'D1')
  assert.equal(loads[0].moisturePct, undefined, 'the original load is not changed')
})

test('a GAC moisture is paid exactly like a typed one, and shows where it came from', () => {
  const typed = M.presentHarvest(dryCtx({ loads: [load('D1', 25, 18.4)] })).lines[0]
  const gac = M.presentHarvest(dryCtx({ loads: [DS.applyReading(load('D1', 25, null), reading('D1', 18.4))] })).lines[0]
  assert.equal(gac.growerGross, typed.growerGross)
  assert.equal(gac.dryCorn.premium, typed.dryCorn.premium)
  assert.equal(gac.moistureSource, 'gac')
  assert.equal(gac.moistureSourceLabel, 'GAC-A sample D1')
  assert.equal(gac.moistureNeeded, false)
  assert.equal(gac.gacUnit, 'GAC-A')
  assert.equal(gac.testWeightLbsBu, 56.4)
  assert.equal(typed.moistureSource, 'typed')
  assert.equal(M.presentHarvest(dryCtx()).lines.find((row) => row.ticketNumber === 'D4').moistureSource, 'none', 'no moisture, no source')
})

test('typing a moisture over a GAC reading replaces it, and clearing the box clears it', () => {
  const filled = DS.applyReading(load('D1', 25, null), reading('D1', 18.4))
  const typed = DS.typeMoisture(filled, '17.5')
  assert.equal(typed.moisturePct, 17.5)
  assert.equal(typed.moistureSource, 'typed')
  for (const key of DS.DEVICE_FIELDS.filter((key) => key !== 'moistureSource')) assert.equal(typed[key], undefined, key)
  const cleared = DS.typeMoisture(typed, '  ')
  assert.equal(cleared.moisturePct, undefined)
  assert.equal(DS.sourceOf(cleared), null)
  assert.equal(DS.typeMoisture(filled, 'abc').moisturePct, undefined)
})

test('importing the scale file again keeps the GAC readings and typed moisture on the loads', () => {
  const earlier = DS.applyReading(load('D1', 25, null), reading('D1', 18.4))
  const fresh = { ticketNumber: 'D1', customer: 'Test Farm North', wetTons: 25.1 }
  const merged = DS.keepDeviceFields(fresh, earlier)
  assert.equal(merged.wetTons, 25.1, 'the new scale weight wins')
  assert.equal(merged.moisturePct, 18.4)
  assert.equal(merged.moistureSource, 'gac')
  assert.equal(merged.gacReadingId, 'gac_D1')
  assert.deepEqual(DS.keepDeviceFields(fresh, undefined), fresh)
})

test('the dry corn label is the Simple Track sample label with the same lines and page', () => {
  const filled = DS.applyReading(load('D1', 25, null), reading('D1', 18.44))
  const model = DS.labelModel({ ...filled, growerName: 'Test Farm' }, { facilityName: 'Sample Elevator' })
  assert.deepEqual(model, {
    facilityName: 'Sample Elevator',
    sampleId: 'D1',
    sampleDate: '10/5/2026',
    sampleTime: '2:05 PM',
    growerName: 'Test Farm',
    commodity: 'Dry Corn',
    moisture: 18.4,
    testWeight: 56.4,
    temperature: 61,
  })
  const html = DS.labelHtml(model)
  for (const text of ['<div class="st-head" data-field="company">Sample Elevator</div>', '<span class="st-k">Sample ID</span>', '<span class="st-id">D1</span>', '<span class="st-k">BU test wt</span>', '56.4 lb/bu', '18.4%', '61 °F', 'Dry Corn', '<svg ']) assert.ok(html.includes(text), text)
  const page = DS.labelPage(model, { labelWidthIn: 4, labelHeightIn: 6 })
  assert.equal(page.widthIn, 4)
  assert.match(page.html, /@page \{ size: 4in 6in; margin: 0; \}/)
  assert.equal(DS.labelPage(model, {}).widthIn, 3.15, 'the HMC label size is the default')
  assert.equal(DS.labelPage(model, {}).heightIn, 2)
  const typedModel = DS.labelModel({ ...load('D9', 20, 19), growerName: '<b>x</b>' }, {}, new Date('2026-10-05T20:00:00Z'))
  assert.equal(typedModel.testWeight, '—', 'a typed load has no test weight')
  assert.ok(DS.labelHtml(typedModel).includes('&lt;b&gt;x&lt;/b&gt;'), 'names are escaped')
})

test('the HMC label in the shipped bundle asks the CASS bundle for the same label the Dry Corn label uses', () => {
  const dist = path.join(__dirname, '../dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const main = fs.readFileSync(path.join(dist, 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  assert.match(main, /function vt\(e\)\{if\(window\.HmcCass&&window\.HmcCass\.trackLabelHtml\)return window\.HmcCass\.trackLabelHtml\(e\);/)
  const lines = (html) => [...html.matchAll(/<span class="st-k">([^<]+)<\/span>/g)].map((match) => match[1])
  assert.deepEqual(lines(DS.labelHtml(DS.labelModel(load('D1', 1, 18), {}))), ['Sample ID', 'Grower', 'Commodity', 'Moisture'], 'a reading that was not taken has no row')
  assert.deepEqual(lines(DS.labelHtml({ sampleId: 'D1', growerName: 'g', commodity: 'Dry Corn', moisture: 1, testWeight: 2, temperature: 3 })), ['Sample ID', 'Grower', 'Commodity', 'Moisture', 'BU test wt', 'Temp'])
})

test('Dry Corn uses the HMC screen for the GAC units and label printer, and keeps its per-load label', () => {
  const dist = path.join(__dirname, '../dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const main = fs.readFileSync(path.join(dist, 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const screen = main.slice(main.indexOf('function as(__p){'), main.indexOf('function os(e){'))
  for (const call of ['onGacReading', 'getGacStatus', 'restartGacBridge', 'importGacCsv', 'revealGacFolder', 'printHtmlSilent', 'Pending GAC samples', 'Print sample label']) assert.ok(screen.includes(call), call)
  const source = fs.readFileSync(path.join(__dirname, '../src/cass/dryCornSamples.jsx'), 'utf8')
  for (const call of ['printHtmlSilent', 'sampleLabelSettings', 'recordGacLabel']) assert.ok(source.includes(call), call)
  const built = fs.readFileSync(path.join(dist, 'assets/cass.js'), 'utf8')
  for (const text of ['Print label', 'More for Dry Corn', 'Change or remove a load by weight']) assert.ok(built.includes(text), text)
  assert.ok(!built.includes('Pending GAC samples for these loads'), 'no second GAC inbox')
})
