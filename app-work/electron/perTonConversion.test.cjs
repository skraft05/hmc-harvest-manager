const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const perTon = require('../src/cass/perTon.cjs')
const rfvMath = require('../src/cass/rfvMath.cjs')
const rfvCpht = require('../src/cass/rfvCpht.cjs')
const M = require('../src/cass/cassMath.cjs')

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`)
const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'cass', file), 'utf8')

const typedInputs = (typed, commodity = 'corn_silage') => perTon.resolveInputs(commodity, { perTonInputs: { [commodity]: typed } })

test('per acre = rate ÷ pay tons per acre', () => {
  const out = perTon.toPerTon('acre', 20, typedInputs({ tonsPerAcre: 25 }))
  near(out.perTon, 0.8)
  assert.equal(out.formula, '$20.00/acre ÷ 25 tons/acre')
})

test('flat per load = rate ÷ tons per load', () => {
  const out = perTon.toPerTon('load', 90, typedInputs({ tonsPerLoad: 30 }))
  near(out.perTon, 3)
  assert.equal(out.formula, '$90.00/load ÷ 30 tons/load')
})

test('per loaded mile = rate × miles per load ÷ tons per load', () => {
  const out = perTon.toPerTon('mile', 3, typedInputs({ milesPerLoad: 12, tonsPerLoad: 24 }))
  near(out.perTon, 1.5)
  assert.equal(out.formula, '$3.00/mile × 12 miles ÷ 24 tons/load')
})

test('a rate of zero converts to zero', () => {
  near(perTon.toPerTon('acre', 0, typedInputs({ tonsPerAcre: 25 })).perTon, 0)
})

test('defaults are assumptions, labeled as such, per commodity', () => {
  const corn = perTon.resolveInputs('corn_silage', {})
  const alfalfa = perTon.resolveInputs('alfalfa_silage', {})
  const sorghum = perTon.resolveInputs('sorghum_silage', {})
  const grains = perTon.resolveInputs('small_grains_silage', {})
  assert.deepEqual([corn.tonsPerAcre.value, sorghum.tonsPerAcre.value, grains.tonsPerAcre.value, alfalfa.tonsPerAcre.value], [25, 20, 12, 1.5])
  for (const set of [corn, alfalfa, sorghum, grains]) {
    assert.equal(set.tonsPerAcre.source, 'assumption')
    assert.equal(set.milesPerLoad.value, 15)
    assert.equal(set.tonsPerLoad.value, 25)
    for (const input of Object.values(set)) {
      assert.equal(input.source, 'assumption')
      assert.match(input.note, /assumption/)
    }
  }
  assert.match(perTon.toPerTon('acre', 25, corn).formula, /25 tons\/acre \(assumption\)/)
  assert.equal(perTon.resolveInputs('hmc', {}).tonsPerAcre.value, perTon.FALLBACK_TONS_PER_ACRE)
})

test('typed values beat this season, and this season beats the assumption', () => {
  const fields = [{ id: 'f1', name: 'Hoogland 3T', acres: 40, year: '2026', milesManual: 8, active: true }]
  const loads = [30, 20, 28, 22].map((tons, i) => ({ ticketNumber: String(i), customer: 'Hoogland 3T', arrivedAt: '2026-09-25T15:00:00.000Z', wetTons: tons }))
  const cass = { fields, harvests: { corn_silage: { loads } } }
  const season = perTon.resolveInputs('corn_silage', cass)
  assert.equal(season.tonsPerLoad.source, 'season')
  near(season.tonsPerLoad.value, 25)
  assert.equal(season.milesPerLoad.source, 'season')
  near(season.milesPerLoad.value, 8)
  assert.match(season.tonsPerLoad.note, /4 loads/)
  assert.equal(season.tonsPerAcre.source, 'assumption', 'the app stores no yield, so tons per acre is never taken from the season')

  const typed = perTon.resolveInputs('corn_silage', { ...cass, perTonInputs: { corn_silage: { tonsPerLoad: 20, milesPerLoad: '' } } })
  assert.equal(typed.tonsPerLoad.source, 'typed')
  near(typed.tonsPerLoad.value, 20)
  assert.equal(typed.milesPerLoad.source, 'season', 'an empty box falls back to the season')

  const fewLoads = perTon.resolveInputs('corn_silage', { fields, harvests: { corn_silage: { loads: loads.slice(0, 2) } } })
  assert.equal(fewLoads.tonsPerLoad.source, 'assumption', `fewer than ${perTon.MIN_SEASON_LOADS} loads is too few to average`)
  assert.equal(fewLoads.milesPerLoad.source, 'assumption')
})

test('a typed zero counts as missing and the conversion is a dash with the reason', () => {
  const none = typedInputs({ tonsPerAcre: 0, tonsPerLoad: 0 })
  assert.equal(perTon.toPerTon('acre', 20, none).perTon, null)
  assert.equal(perTon.toPerTon('acre', 20, none).reason, 'needs tons per acre')
  assert.equal(perTon.toPerTon('load', 90, none).reason, 'needs tons per load')
  const both = typedInputs({ milesPerLoad: 0, tonsPerLoad: 0 })
  assert.equal(perTon.toPerTon('mile', 3, both).perTon, null)
  assert.equal(perTon.toPerTon('mile', 3, both).reason, 'needs miles per load and tons per load')
  assert.equal(perTon.toPerTon('mile', 3, null).perTon, null)
})

/* ------------- the conversions inside the RFV estimate ------------- */

function rowFor(id) {
  return rfvMath.evaluateRfv(rfvMath.defaultRfvState({ workbookExample: true })).rows.find((row) => row.id === id)
}

test('saved rates convert acre, mile and flat-load charges for chopper, trucking, fuel, support and other charges', () => {
  const cass = {
    programs: {
      alfalfa_silage: {
        labour: { dollarsPerTon: 1 },
        trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 2, perMile: 0.5 },
        fuelSurcharge: { basis: 'mile', rate: 0.2 },
        extras: [
          { id: 'a', name: 'Raking', method: 'acre', rate: 15 },
          { id: 'b', name: 'Scale fee', method: 'flat_load', rate: 25 },
          { id: 'c', name: 'Pilot car', method: 'mile', rate: 1 },
          { id: 'd', name: 'Wait', method: 'straight_ton_miles', rate: 0.1, perMile: 0.3 },
        ],
      },
    },
    pricing: { alfalfa_silage: { defaultChopperId: 'ch1' } },
    choppers: [
      {
        id: 'ch1',
        name: 'Rocky',
        operatorType: 'custom',
        rates: { alfalfa_silage: { chopping: { basis: 'acre', rate: 30 }, swathing: { basis: 'adjusted_ton', rate: 2 }, merging: { basis: 'acre', rate: 6 }, support: { rate: 50 } } },
      },
    ],
    packers: [],
    perTonInputs: { alfalfa_silage: { tonsPerAcre: 2, milesPerLoad: 10, tonsPerLoad: 20 } },
  }
  const rates = rfvCpht.perTonRatesFor('alfalfa_silage', cass)
  const byLabel = Object.fromEntries(rates.cphtParts.map((part) => [part.label, part.perTon]))
  near(byLabel['Rocky chopping'], 15) // $30/acre ÷ 2
  const work = 88 / 70 // choppers and truckers are paid at 30% moisture, the estimate is per ton at 12%
  near(byLabel['Rocky swathing'], 2 * work)
  near(byLabel['Rocky merging'], 3) // $6/acre ÷ 2
  near(byLabel['Rocky support vehicles'], 2.5) // $50/load ÷ 20
  near(byLabel.Trucking, 2 * work)
  near(byLabel['Trucking miles'], 0.25) // $0.50/mile × 10 ÷ 20
  near(byLabel['Fuel surcharge'], 0.1) // $0.20/mile × 10 ÷ 20
  near(byLabel.Raking, 7.5) // $15/acre ÷ 2
  near(byLabel['Scale fee'], 1.25) // $25/load ÷ 20
  near(byLabel['Pilot car'], 0.5) // $1/mile × 10 ÷ 20
  near(byLabel.Wait, 0.1)
  near(byLabel['Wait miles'], 0.15) // $0.30/mile × 10 ÷ 20
  assert.deepEqual(rates.skipped, [])
  near(rates.cpht, 15 + 2 * work + 3 + 2.5 + 2 * work + 0.25 + 0.1 + 7.5 + 1.25 + 0.5 + 0.1 + 0.15)

  const row = rfvCpht.loadedPriceForRow(rowFor('alfalfa_1'), cass, {})
  assert.equal(row.source, 'saved')
  near(row.value, rowFor('alfalfa_1').medianPrice + 1 + rates.cpht)
  assert.match(row.hover, /Rocky chopping: \$15\.00 = \$30\.00\/acre ÷ 2 tons\/acre/)
})

test('percent-of-trucking charges follow the converted trucking per ton', () => {
  const cass = {
    programs: { corn_silage: { trucking: { mode: 'flat_load', flatPerLoad: 100 }, fuelSurcharge: { basis: 'percent_trucking', rate: 10 } } },
    pricing: {},
    perTonInputs: { corn_silage: { tonsPerLoad: 25 } },
  }
  const rates = rfvCpht.perTonRatesFor('corn_silage', cass)
  near(rates.cphtParts.find((part) => part.label === 'Trucking').perTon, 4)
  near(rates.cphtParts.find((part) => part.label === 'Fuel surcharge').perTon, 0.4)
})

test('a missing conversion input skips that charge with the reason, and the rest still counts', () => {
  const cass = {
    programs: { corn_silage: { labour: { dollarsPerTon: 2 }, trucking: { mode: 'flat_load', flatPerLoad: 100 }, extras: [{ id: 'a', name: 'Raking', method: 'acre', rate: 10 }] } },
    pricing: {},
    perTonInputs: { corn_silage: { tonsPerLoad: 0, tonsPerAcre: 25 } },
  }
  const rates = rfvCpht.perTonRatesFor('corn_silage', cass)
  assert.deepEqual(rates.skipped, ['Trucking (per load: needs tons per load)'])
  near(rates.cpht, 0.4)
  const row = rfvCpht.loadedPriceForRow(rowFor('corn_silage'), cass, {})
  assert.match(row.hover, /Not in the per-ton figure: Trucking \(per load: needs tons per load\)\./)
})

test('saved-rate and archived-season figures agree when the inputs match the season', () => {
  const field = { id: 'f1', name: 'Hoogland 3T', acres: 10, year: '2026', milesManual: 12, active: true }
  const loads = Array.from({ length: 10 }, (_, i) => ({ ticketNumber: String(i + 1), customer: 'Hoogland 3T', arrivedAt: '2026-09-25T15:00:00.000Z', wetTons: 25, dryMatterPct: 30, moisturePct: 70 }))
  const program = {
    labour: { dollarsPerTon: 2 },
    chopping: { basis: 'acre', rate: 25 },
    trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 1, perMile: 0.5 },
    fuelSurcharge: { basis: 'flat', rate: 20 },
  }
  const archive = {
    manifest: { id: 'a', label: '2026', kind: 'season', modules: ['cass'], createdAt: '2026-12-01T00:00:00.000Z' },
    data: { cass: { harvests: { corn_silage: { loads, samples: [], holds: {}, excluded: {}, assign: {} } }, programs: { corn_silage: program }, pricing: {}, contracts: [], fields: [field], choppers: [] } },
  }
  const actual = rfvCpht.latestArchivedActuals([archive]).corn_silage
  // 250 pay tons over 10 acres is 25 tons an acre, 25 tons a load, 12 loaded miles a load
  const cass = { programs: { corn_silage: program }, pricing: {}, choppers: [], perTonInputs: { corn_silage: { tonsPerAcre: 25, tonsPerLoad: 25, milesPerLoad: 12 } } }
  const saved = rfvCpht.perTonRatesFor('corn_silage', cass)
  near(actual.pgcil, saved.pgcil, 0.02)
  near(actual.cpht, saved.cpht, 0.02)
  // $25/acre ÷ 25 + $1 + $0.50 × 12 ÷ 25 + $20 ÷ 25
  near(saved.cpht, 1 + 1 + 0.24 + 0.8)
})

test('Est. all-in replaces Custom $/ton in the selector, the row label, the hover and the exports', async () => {
  const row = rowFor('corn_silage')
  const cass = { programs: {}, pricing: {}, rfvSource: { corn_silage: { mode: 'custom', customPerTon: 14 } } }
  const out = rfvCpht.loadedPriceForRow(row, cass, {})
  assert.equal(rfvCpht.SOURCE_LABELS.custom, 'Est. all-in')
  assert.equal(out.sourceLabel, 'Est. all-in')
  near(out.value, row.medianPrice + 14)
  assert.match(out.hover, /Source: Est\. all-in\./)
  assert.match(out.hover, /est\. all-in PGCIL and CPHT \$14\.00 per ton/)
  const empty = rfvCpht.loadedPriceForRow(row, { ...cass, rfvSource: { corn_silage: { mode: 'custom' } } }, {})
  assert.equal(empty.caption, 'No est. all-in $/ton entered')

  const { rfvScheduleCsv, rfvScheduleHtml } = await import('../src/cass/rfvExport.js')
  const evaluated = rfvMath.evaluateRfv(rfvMath.defaultRfvState({ workbookExample: true }))
  const csv = rfvScheduleCsv({ evaluated, company: {}, cass, actuals: {} })
  assert.ok(csv.includes('Est. all-in'))
  assert.ok(!/custom \$\/ton/i.test(csv))
  assert.ok(rfvScheduleHtml({ evaluated, company: {}, cass, actuals: {} }).includes('Est. all-in'))

  const ui = read('rfvPricing.jsx')
  assert.ok(ui.includes("['custom', 'Est. all-in']"))
  assert.ok(!/Custom \$\/ton/.test(ui))
  assert.ok(ui.includes('est. all-in PGCIL + CPHT'))
  for (const file of ['rfvCpht.cjs', 'rfvExport.js', 'rfvPricing.jsx']) assert.ok(!/Custom \$\/ton/.test(read(file)), file)
})

/* ------------- setup screens ------------- */

test('every per-acre, per-mile and flat-load rate on the setup screens shows its per-ton equivalent', () => {
  const pgcil = read('pgcil.jsx')
  for (const snippet of [
    '<PerTonField commodity={commodity} kind="load" rate={t.flatPerLoad} />',
    '<PerTonField commodity={commodity} kind="mile" rate={t.perMile} />',
    "kind={program.fuelSurcharge.basis === 'mile' ? 'mile' : 'load'}",
    "kind={method === 'acre' ? 'acre' : method === 'mile' ? 'mile' : 'load'}",
    '<PerTonField commodity={commodity} kind="mile" rate={row.perMile} />',
    '<PerTonInputs commodity={commodity} />',
  ]) {
    assert.ok(pgcil.includes(snippet), snippet)
  }
  const operators = read('operators.jsx')
  assert.ok(operators.includes('<PerTonField commodity={commodity} kind="acre" rate={service?.rate} />'))
  assert.ok(operators.includes('<PerTonField commodity={commodity} kind="load" rate={rates.support?.rate} />'))
  assert.equal((operators.match(/<(BasisRate|AcreRate) commodity=\{commodity\}/g) || []).length, 3)
  const ui = read('perTonUi.jsx')
  assert.ok(ui.includes('= {fmtMoney(out.perTon)} / ton'))
  assert.ok(ui.includes('= — {out.reason}'), 'a dash with the reason when an input is missing')
  assert.ok(ui.includes('(ASSUMPTION, not app data)'))
})

test('the per-ton conversion changes no pay math', () => {
  const harvest = { loads: [{ ticketNumber: '1', customer: 'Bernie', arrivedAt: '2026-09-25T15:00:00.000Z', wetTons: 30, dryMatterPct: 30, moisturePct: 70 }], samples: [], holds: {}, excluded: {}, assign: {} }
  const program = M.F.normalizeProgram({ chopping: { basis: 'acre', rate: 25 }, trucking: { mode: 'flat_load', flatPerLoad: 90 } })
  const ctx = { commodity: 'corn_silage', harvest, program, pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 40 }, fields: [{ id: 'f1', name: 'Bernie', acres: 10, year: '2026', milesManual: 9 }] }
  const before = JSON.stringify(M.presentHarvest(ctx).lines)
  const cass = { programs: { corn_silage: program }, pricing: {}, perTonInputs: { corn_silage: { tonsPerAcre: 25 } }, harvests: { corn_silage: harvest }, fields: ctx.fields }
  const cassBefore = JSON.stringify(cass)
  perTon.resolveInputs('corn_silage', cass)
  rfvCpht.perTonRatesFor('corn_silage', cass)
  assert.equal(JSON.stringify(cass), cassBefore)
  assert.equal(JSON.stringify(M.presentHarvest(ctx).lines), before)
  const line = M.presentHarvest(ctx).lines[0]
  assert.equal(line.pgcil.trucking, 90, 'a flat load is still charged flat per load')
  assert.equal(line.pgcil.chopping, 250, 'an acre rate is still charged per acre on the field')
})
