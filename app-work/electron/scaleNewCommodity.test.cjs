/**
 * A commodity added to the one commodity list imports with no other change.
 * It is put on the list before anything reads it, so it needs its own file.
 * node --test app-work/electron/scaleNewCommodity.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const XLSX = require('xlsx')
const { COMMODITIES } = require('../src/cass/commodities.cjs')

COMMODITIES.push({ id: 'moon_melon', label: 'Moon Melon', short: 'Melon', cass: true, asks: [{ key: 'sugarPct', label: 'Sugar', unit: '%', max: 40 }] })

const M = require('../src/cass/cassMath.cjs')
const Scale = require('../src/cass/scaleImport.cjs')
const Info = require('../src/cass/missingInfo.cjs')
const { buildMixedHarvestDays } = require('./harvestDayBuild.cjs')

const ROWS = [
  ['Ticket Time', 'Ticket Number', 'Truck', 'Hauler', 'Customer', 'Product', 'Net', 'Tons'],
  [46290.5, 1, 7, 'Comet Hauling', 'Rill Farm East', 'Moon Melon', 40000, 20],
  [46290.6, 2, 7, 'Comet Hauling', 'Rill Farm East', 'Corn Silage', 42000, 21],
]
const bytes = () => {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ROWS), 'Scale')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

test('a new commodity is sorted, saved, asked about, and paid like the others', () => {
  assert.ok(M.CASS_SCREEN_IDS.includes('moon_melon'))
  const draft = { harvests: Object.fromEntries(COMMODITIES.map(({ id }) => [id, { loads: [], assign: {}, held: [] }])), fields: [], contracts: [], pricing: {} }
  const { byCommodity, unmatched } = Scale.routeTickets(Scale.readScaleFile(XLSX, new Uint8Array(bytes())).tickets)
  assert.deepEqual(unmatched, [])
  const { results } = Scale.saveTickets(draft, byCommodity, { newId: () => 'x', whenText: () => '' })
  assert.equal(results.moon_melon.added, 1)
  assert.deepEqual(draft.harvests.moon_melon.loads.map((load) => [load.ticketNumber, load.wetTons, load.importCommodity]), [['1', 20, 'moon_melon']])
  assert.deepEqual(draft.harvests.corn_silage.loads.map((load) => load.ticketNumber), ['2'])

  const missing = Info.missingInfo(Info.savedRows(draft), {})
  assert.deepEqual(missing.haulers.map((item) => item.commodities), [{ moon_melon: 1, corn_silage: 1 }])
  const [values] = Info.missingValues(draft)
  assert.deepEqual([values.commodity, values.rows.map((row) => row.ticketNumber)], ['moon_melon', ['1']])
  assert.ok(Info.setValue(draft, 'moon_melon', '1', values.asks[0], '12'))
  assert.deepEqual([draft.harvests.moon_melon.loads[0].sugarPct, Info.missingValues(draft)], [12, []])

  const { lines } = M.presentHarvest({ commodity: 'moon_melon', harvest: draft.harvests.moon_melon, pricing: M.defaultPricing('moon_melon'), contracts: [], growers: [], fields: [] })
  assert.equal(lines.length, 1)
})

test('the CASS file import sorts a new commodity too', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'melon-')), 'scale.xlsx')
  fs.writeFileSync(file, bytes())
  try {
    assert.deepEqual(Object.keys(buildMixedHarvestDays({ scalePath: file }).commodities).sort(), ['corn_silage', 'moon_melon'])
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  }
})

test('the import screens name no commodity', () => {
  for (const name of ['scaleImport.jsx', 'missingInfo.jsx', 'openLoads.js', 'scaleImport.cjs', 'missingInfo.cjs']) {
    const code = fs.readFileSync(path.join(__dirname, '../src/cass', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const { id } of COMMODITIES) if (id !== 'hmc') assert.ok(!code.includes(`'${id}'`), `${name}: ${id}`)
  }
})
