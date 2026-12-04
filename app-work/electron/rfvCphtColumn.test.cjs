const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const rfvMath = require('../src/cass/rfvMath.cjs')
const rfvCpht = require('../src/cass/rfvCpht.cjs')
const M = require('../src/cass/cassMath.cjs')

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`)

function rowsAt460() {
  const evaluated = rfvMath.evaluateRfv(rfvMath.defaultRfvState({ workbookExample: true }))
  return Object.fromEntries(evaluated.rows.map((row) => [row.id, row]))
}

const SILAGE_PROGRAM = {
  packing: { dollarsPerTon: 2 },
  plastic: { dollarsPerTon: 1 },
  inoculant: { dollarsPerTon: 0.5 },
  labour: { dollarsPerTon: 3 },
}

test('PGCIL per ton is packing + cover + inoculant + labour from the commodity program', () => {
  const cass = { programs: { corn_silage: SILAGE_PROGRAM }, pricing: {}, choppers: [], packers: [] }
  const rates = rfvCpht.perTonRatesFor('corn_silage', cass)
  near(rates.pgcil, 6.5)
  near(rates.cpht, 0)
  const programRates = M.F.calculateHmcPgcil(M.F.normalizeProgram(SILAGE_PROGRAM))
  near(rates.pgcil, programRates.packingPerTon + programRates.coveringPerTon + programRates.inoculantPerTon + programRates.labourPerTon)
})

test('PGCIL per ton matches what CASS charges per pay ton on a one-ton load', () => {
  const costs = M.F.calculateSilagePgcil({ adjustedTons: 1, straightTons: 1, acres: 0, miles: 0 }, M.F.normalizeProgram(SILAGE_PROGRAM))
  const cass = { programs: { corn_silage: SILAGE_PROGRAM }, pricing: {}, choppers: [], packers: [] }
  near(rfvCpht.perTonRatesFor('corn_silage', cass).pgcil, costs.packing + costs.cover + costs.inoculant + costs.labour)
})

test('new column is Median $/ton + PGCIL + CPHT per ton, and each commodity uses its own program', () => {
  const rows = rowsAt460()
  const cass = {
    programs: {
      corn_silage: { ...SILAGE_PROGRAM, trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 4, perMile: 1 } },
      alfalfa_silage: { labour: { dollarsPerTon: 10 } },
    },
    pricing: {},
    choppers: [],
    packers: [],
  }
  const corn = rfvCpht.loadedPriceForRow(rows.corn_silage, cass)
  near(corn.pgcil, 6.5)
  near(corn.cpht, 4)
  near(corn.value, rows.corn_silage.medianPrice + 10.5)
  assert.ok(corn.skipped.some((item) => /Trucking \(per mile\)/.test(item)))

  const alfalfa = rfvCpht.loadedPriceForRow(rows.alfalfa_2, cass)
  near(alfalfa.pgcil, 10)
  near(alfalfa.value, rows.alfalfa_2.medianPrice + 10)
})

test('chopper company rates, packers and trucking only count when they are priced per ton', () => {
  const rows = rowsAt460()
  const cass = {
    programs: {
      alfalfa_silage: {
        labour: { dollarsPerTon: 1 },
        fuelSurcharge: { basis: 'percent_trucking', rate: 10 },
        trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 5, perMile: 0 },
        extras: [
          { id: 'x1', name: 'Tarp', method: 'adjusted_ton', rate: 0.25 },
          { id: 'x2', name: 'Gate fee', method: 'flat_load', rate: 40 },
        ],
      },
    },
    pricing: { alfalfa_silage: { defaultChopperId: 'ch1', privatePacker: true } },
    choppers: [
      {
        id: 'ch1',
        name: 'Rocky Chop',
        operatorType: 'custom',
        rates: {
          alfalfa_silage: {
            chopping: { basis: 'adjusted_ton', rate: 7 },
            swathing: { basis: 'acre', rate: 20 },
            merging: { basis: 'straight_ton', rate: 1.5 },
            support: { rate: 30 },
          },
        },
      },
    ],
    packers: [
      { id: 'p1', name: 'Pack Co', service: { alfalfa_silage: { payBasis: 'ton', rate: 2 } } },
      { id: 'p2', name: 'Hourly Pack', service: { alfalfa_silage: { payBasis: 'hour', rate: 90, hours: 10 } } },
      { id: 'p3', name: 'Off Pack', privatePacker: false, service: { alfalfa_silage: { payBasis: 'ton', rate: 9 } } },
    ],
  }
  const result = rfvCpht.loadedPriceForRow(rows.alfalfa_1, cass)
  near(result.pgcil, 1)
  near(result.cpht, 7 + 1.5 + 5 + 0.5 + 0.25 + 2)
  for (const part of ['Rocky Chop swathing (per acre)', 'Rocky Chop support vehicles (flat per load)', 'Gate fee (flat per load)', 'Hourly Pack packer (per hour)']) {
    assert.ok(result.skipped.includes(part), `${part} listed as skipped: ${result.skipped.join(' | ')}`)
  }
  near(result.value, rows.alfalfa_1.medianPrice + 17.25)

  cass.pricing.alfalfa_silage.privatePacker = false
  near(rfvCpht.loadedPriceForRow(rows.alfalfa_1, cass).cpht, 7 + 1.5 + 5 + 0.5 + 0.25)
})

test('a commodity with no PGCIL or CPHT rate, dry corn, custom rows and unpriced rows show a dash', () => {
  const rows = rowsAt460()
  const empty = { programs: {}, pricing: {}, choppers: [], packers: [] }
  assert.equal(rfvCpht.loadedPriceForRow(rows.corn_silage, empty).value, null)
  assert.equal(rfvCpht.loadedPriceForRow(rows.dry_corn, { programs: { corn_silage: SILAGE_PROGRAM } }).value, null)
  const custom = { ...rows.corn_silage, id: 'custom_1', cassCommodity: null }
  assert.equal(rfvCpht.loadedPriceForRow(custom, { programs: { corn_silage: SILAGE_PROGRAM } }).value, null)
  const unpriced = rfvMath.evaluateRfv(rfvMath.defaultRfvState()).rows.find((row) => row.id === 'corn_silage')
  const cass = { programs: { corn_silage: SILAGE_PROGRAM }, pricing: {}, choppers: [], packers: [] }
  if (!unpriced.priced) assert.equal(rfvCpht.loadedPriceForRow(unpriced, cass).value, null)
  assert.equal(rfvCpht.loadedPriceForRow(null, cass).value, null)
})

test('the column does not change the Median price or the grower rate pushed to CASS pricing', () => {
  const state = rfvMath.defaultRfvState({ workbookExample: true })
  const before = JSON.stringify(rfvMath.evaluateRfv(state))
  const cass = { programs: { corn_silage: SILAGE_PROGRAM }, pricing: {}, choppers: [], packers: [] }
  for (const row of rfvMath.evaluateRfv(state).rows) rfvCpht.loadedPriceForRow(row, cass)
  assert.equal(JSON.stringify(rfvMath.evaluateRfv(state)), before)
  const patch = rfvMath.buildCassPricingPatch(rfvMath.evaluateRfv(state), {})
  near(patch.corn_silage.growerPerPayTon, 36.8)
})

test('RFV pricing table puts the new column right after Median Price $/ton, and exports carry it', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/cass/rfvPricing.jsx'), 'utf8')
  const head = src.indexOf('Median Price $/ton</th>')
  const loadedHead = src.indexOf('Median + PGCIL + CPHT $/ton', head)
  const cpHead = src.indexOf('$/lb CP AF</th>', head)
  assert.ok(head > 0 && loadedHead > head && loadedHead < cpHead)
  const body = src.indexOf('<LoadedPriceCell row={row}')
  const cpCell = src.indexOf('data-rfv-cp-af', body)
  assert.ok(body > 0 && cpCell > body)

  const exportSrc = fs.readFileSync(path.join(__dirname, '../src/cass/rfvExport.js'), 'utf8')
  assert.ok(exportSrc.indexOf('Median + PGCIL + CPHT $/ton') > exportSrc.indexOf('Median Price'))
  const { rfvScheduleCsv, rfvScheduleHtml } = await import('../src/cass/rfvExport.js')
  {
    const cass = { programs: { corn_silage: SILAGE_PROGRAM }, pricing: {}, choppers: [], packers: [] }
    const evaluated = rfvMath.evaluateRfv(rfvMath.defaultRfvState({ workbookExample: true }))
    const csv = rfvScheduleCsv({ evaluated, company: {}, cass })
    assert.ok(csv.includes('Notes,Median + PGCIL + CPHT $/ton,PGCIL $/ton,CPHT $/ton'))
    assert.ok(csv.includes('Anchor commodity,43.3,6.5,0\r\n'), csv)
    assert.ok(csv.includes('Dry Corn (Grain)'))
    assert.ok(/Energy concentrate; RFV N\/A,,,\r\n/.test(csv))
    assert.ok(rfvScheduleHtml({ evaluated, company: {}, cass }).includes('Median + PGCIL + CPHT $/ton'))
  }
  assert.match(exportSrc, /'PGCIL \$\/ton'/)
  assert.match(exportSrc, /'CPHT \$\/ton'/)
})
