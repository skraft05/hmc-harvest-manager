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
    perTonInputs: { corn_silage: { milesPerLoad: 10, tonsPerLoad: 20 } },
  }
  const corn = rfvCpht.loadedPriceForRow(rows.corn_silage, cass)
  near(corn.pgcil, 6.5)
  // $4 a pay ton plus $1 a loaded mile: 10 miles on a 20-ton load adds $0.50 a ton
  near(corn.cpht, 4.5)
  near(corn.value, rows.corn_silage.medianPrice + 11)
  assert.deepEqual(corn.skipped, [])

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
  // Defaults: 1.5 pay tons per acre (alfalfa, per cutting) and 25 tons per load.
  // chopping 7 + merging 1.5 + swathing $20/acre ÷ 1.5 + support $30/load ÷ 25 + trucking 5
  // + fuel 10% of trucking + tarp 0.25 + gate fee $40/load ÷ 25 + packer 2
  // Chopping and trucking per adjusted ton are at 30% moisture, so a 12% ton costs 88/70 of the rate.
  const work = 88 / 70
  const expected = 7 * work + 1.5 + 20 / 1.5 + 30 / 25 + 5 * work + 0.5 * work + 0.25 + 40 / 25 + 2
  near(result.cpht, expected)
  assert.deepEqual(result.skipped, ['Hourly Pack packer (per hour)'], 'only hourly pay is still left out')
  near(result.value, rows.alfalfa_1.medianPrice + 1 + expected)
  assert.ok(result.cphtParts.some((part) => /swathing/.test(part.label) && /\$20\.00\/acre ÷ 1\.5 tons\/acre \(assumption\)/.test(part.via)))

  cass.pricing.alfalfa_silage.privatePacker = false
  near(rfvCpht.loadedPriceForRow(rows.alfalfa_1, cass).cpht, expected - 2)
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
    assert.ok(csv.includes('Anchor commodity,43.3,6.5,0,Saved rates\r\n'), csv)
    assert.ok(csv.includes('Dry Corn (Grain)'))
    assert.ok(/Energy concentrate; RFV N\/A,,,,"?Priced per bushel\. PGCIL and CPHT are per ton/.test(csv))
    assert.ok(rfvScheduleHtml({ evaluated, company: {}, cass }).includes('Median + PGCIL + CPHT $/ton'))
  }
  assert.match(exportSrc, /'PGCIL \$\/ton'/)
  assert.match(exportSrc, /'CPHT \$\/ton'/)
})

/* ---------------- source choice: saved rates, last archived season, custom ---------------- */

const SEASON_LOAD = (ticket, wetTons, dm = 30, extra = {}) => ({
  ticketNumber: ticket,
  customer: 'Bernie Hoogland',
  arrivedAt: '2026-09-25T15:00:00.000Z',
  wetTons,
  dryMatterPct: dm,
  moisturePct: 100 - dm,
  ...extra,
})

/** A season archive as the Season Archive stores it: manifest + data, with the setup that was live. */
function seasonArchive({ id = 'a1', createdAt = '2026-12-01T00:00:00.000Z', kind = 'season', modules = ['cass'], commodity = 'corn_silage', loads, program, pricing } = {}) {
  const useLoads = loads || [SEASON_LOAD('1', 30), SEASON_LOAD('2', 30)]
  return {
    manifest: { id, label: `Season ${id}`, kind, modules, createdAt },
    data: {
      cass: {
        harvests: { [commodity]: { loads: useLoads, samples: [], holds: {}, excluded: {}, assign: {} } },
        programs: {
          [commodity]: program || {
            packing: { dollarsPerTon: 5 },
            labour: { dollarsPerTon: 3 },
            chopping: { basis: 'adjusted_ton', rate: 6 },
            trucking: { mode: 'flat_load', flatPerLoad: 90 },
          },
        },
        pricing: { [commodity]: pricing || {} },
        contracts: [],
        fields: [],
        choppers: [],
      },
    },
  }
}

const liveCass = (extra = {}) => ({
  programs: { corn_silage: SILAGE_PROGRAM },
  pricing: {},
  choppers: [],
  packers: [],
  ...extra,
})

test('saved rates are used before any season is archived, and the source is named', () => {
  const rows = rowsAt460()
  const none = rfvCpht.latestArchivedActuals([])
  assert.deepEqual(none, {})
  const auto = rfvCpht.loadedPriceForRow(rows.corn_silage, liveCass(), none)
  assert.equal(auto.source, 'saved')
  assert.equal(auto.sourceLabel, 'Saved rates')
  assert.equal(auto.mode, 'auto')
  near(auto.value, rows.corn_silage.medianPrice + 6.5)
  assert.match(auto.hover, /Source: Saved rates/)
  assert.match(auto.hover, /Ballpark/)
  const backupOnly = rfvCpht.latestArchivedActuals([seasonArchive({ kind: 'auto-backup' })])
  assert.deepEqual(backupOnly, {}, 'an auto-backup is not a full season archive')
  const noCass = rfvCpht.latestArchivedActuals([seasonArchive({ modules: ['hmc'] })])
  assert.deepEqual(noCass, {}, 'a season archive without CASS has no CASS loads')
})

test('after a full season is archived, automatic uses the actual PGCIL and CPHT cost per pay ton from its loads', () => {
  const rows = rowsAt460()
  const actuals = rfvCpht.latestArchivedActuals([seasonArchive()])
  const corn = actuals.corn_silage
  assert.equal(corn.loads, 2)
  near(corn.payTons, 60)
  near(corn.pgcil, 8)
  // chopping $6 a ton plus a $90 flat load charge on 30 pay tons ($3 a ton) that saved rates cannot turn into a per-ton rate
  near(corn.cpht, 9)
  const row = rfvCpht.loadedPriceForRow(rows.corn_silage, liveCass(), actuals)
  assert.equal(row.source, 'archive')
  assert.equal(row.sourceLabel, 'Last archived season')
  near(row.pgcil, 8)
  near(row.cpht, 9)
  near(row.value, rows.corn_silage.medianPrice + 17)
  assert.match(row.hover, /Source: Last archived season\. Season a1: 2 Corn Silage loads, 60\.0 pay tons/)
  assert.equal(actuals.alfalfa_silage, undefined)
  const alfalfa = rfvCpht.loadedPriceForRow(rows.alfalfa_1, liveCass({ programs: { alfalfa_silage: { labour: { dollarsPerTon: 2 } } } }), actuals)
  assert.equal(alfalfa.source, 'saved', 'a commodity with no archived season keeps using saved rates')
})

test('the latest full season archive for a commodity wins; archives with no costed pay tons are passed over', () => {
  const older = seasonArchive({ id: 'old', createdAt: '2025-12-01T00:00:00.000Z', program: { packing: { dollarsPerTon: 1 } } })
  const newer = seasonArchive({ id: 'new', createdAt: '2026-12-01T00:00:00.000Z', program: { packing: { dollarsPerTon: 2 } } })
  near(rfvCpht.latestArchivedActuals([older, newer]).corn_silage.pgcil, 2)
  const freeSeason = seasonArchive({ id: 'free', createdAt: '2027-12-01T00:00:00.000Z', program: {} })
  const found = rfvCpht.latestArchivedActuals([older, newer, freeSeason]).corn_silage
  assert.equal(found.archiveId, 'new', 'the newest archive has no PGCIL or CPHT cost, so the next newest season is used')
  const noLoads = seasonArchive({ loads: [] })
  assert.deepEqual(rfvCpht.latestArchivedActuals([noLoads]), {})
  const noTons = seasonArchive({ loads: [SEASON_LOAD('9', 20, null)] })
  assert.deepEqual(rfvCpht.latestArchivedActuals([noTons]), {})
})

test('manual choices: saved rates, last archived season and Est. all-in override Automatic', () => {
  const rows = rowsAt460()
  const row = rows.corn_silage
  const actuals = rfvCpht.latestArchivedActuals([seasonArchive()])
  const pick = (rfvSource) => rfvCpht.loadedPriceForRow(row, liveCass({ rfvSource }), actuals)

  const saved = pick({ corn_silage: { mode: 'saved' } })
  assert.equal(saved.source, 'saved')
  near(saved.value, row.medianPrice + 6.5)

  const archive = pick({ corn_silage: { mode: 'archive' } })
  assert.equal(archive.source, 'archive')
  near(archive.value, row.medianPrice + 17)

  const custom = pick({ corn_silage: { mode: 'custom', customPerTon: 12.5 } })
  assert.equal(custom.source, 'custom')
  assert.equal(custom.sourceLabel, 'Est. all-in')
  near(custom.value, row.medianPrice + 12.5)
  assert.match(custom.hover, /Source: Est\. all-in/)
  assert.doesNotMatch(custom.hover, /Custom \$\/ton/)

  const noCustom = pick({ corn_silage: { mode: 'custom' } })
  assert.equal(noCustom.value, null)
  assert.equal(noCustom.caption, 'No est. all-in $/ton entered')

  assert.equal(pick({ corn_silage: { mode: 'nonsense' } }).source, 'archive', 'an unknown mode falls back to Automatic')
  assert.equal(pick({}).mode, 'auto')

  const noArchive = rfvCpht.loadedPriceForRow(row, liveCass({ rfvSource: { corn_silage: { mode: 'archive' } } }), {})
  assert.equal(noArchive.value, null)
  assert.equal(noArchive.caption, 'No archived season with Corn Silage loads')

  const noSaved = rfvCpht.loadedPriceForRow(row, { programs: {}, pricing: {}, rfvSource: { corn_silage: { mode: 'saved' } } }, actuals)
  assert.equal(noSaved.value, null)
  assert.match(noSaved.reason, /No Corn Silage PGCIL program saved and no CPHT rates saved/)
})

test('choices are kept per RFV row, so the two sorghum rows can differ', () => {
  const rows = rowsAt460()
  const cass = liveCass({
    programs: { sorghum_silage: SILAGE_PROGRAM },
    rfvSource: { grain_sorghum_silage: { mode: 'custom', customPerTon: 20 } },
  })
  const grain = rfvCpht.loadedPriceForRow(rows.grain_sorghum_silage, cass, {})
  const forage = rfvCpht.loadedPriceForRow(rows.forage_sorghum_silage, cass, {})
  assert.equal(grain.source, 'custom')
  near(grain.value, rows.grain_sorghum_silage.medianPrice + 20)
  assert.equal(forage.source, 'saved')
  near(forage.value, rows.forage_sorghum_silage.medianPrice + 6.5)
})

test('with neither source holding data the column is a dash, and every dash says why', () => {
  const rows = rowsAt460()
  const empty = { programs: { corn_silage: SILAGE_PROGRAM }, pricing: {}, choppers: [], packers: [] }

  const sorghum = rfvCpht.loadedPriceForRow(rows.grain_sorghum_silage, empty, {})
  assert.equal(sorghum.value, null)
  assert.equal(sorghum.caption, 'No Sorghum Silage PGCIL program or CPHT rates saved')
  assert.match(sorghum.reason, /No Sorghum Silage PGCIL program saved and no CPHT rates saved\./)
  assert.match(sorghum.reason, /No archived season has Sorghum Silage loads either\./)

  const zeroed = rfvCpht.loadedPriceForRow(rows.alfalfa_1, { programs: { alfalfa_silage: { labour: { dollarsPerTon: 0 } } }, pricing: {}, choppers: [] }, {})
  assert.equal(zeroed.value, null)
  assert.equal(zeroed.caption, 'Saved rates are all $0.00')

  const dry = rfvCpht.loadedPriceForRow(rows.dry_corn, empty, {})
  assert.equal(dry.value, null)
  assert.equal(dry.caption, 'Priced per bushel')
  assert.match(dry.reason, /Priced per bushel/)

  const custom = rfvCpht.loadedPriceForRow({ ...rows.corn_silage, id: 'c1', cassCommodity: null }, empty, {})
  assert.equal(custom.caption, 'Not linked to a CASS commodity')

  const unpriced = rfvMath.evaluateRfv(rfvMath.defaultRfvState()).rows.find((item) => item.id === 'corn_silage')
  if (!unpriced.priced) assert.equal(rfvCpht.loadedPriceForRow(unpriced, empty, {}).caption, 'No Median price yet')

  for (const result of [sorghum, zeroed, dry, custom]) {
    assert.ok(result.caption && result.reason, 'every dash carries a caption and a hover reason')
  }
  const filled = rfvCpht.loadedPriceForRow(rows.corn_silage, empty, {})
  assert.equal(filled.reason, '')
  assert.equal(filled.caption, '')
})

test('choosing a source or reading archives changes neither the Median price nor any pay math', () => {
  const state = rfvMath.defaultRfvState({ workbookExample: true })
  const evaluatedBefore = JSON.stringify(rfvMath.evaluateRfv(state))
  const archive = seasonArchive()
  const archiveBefore = JSON.stringify(archive)
  const harvest = { loads: [SEASON_LOAD('1', 30), SEASON_LOAD('2', 25, 28)], samples: [], holds: {}, excluded: {}, assign: {} }
  const ctx = { commodity: 'corn_silage', harvest, program: M.F.normalizeProgram(SILAGE_PROGRAM), pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 40 } }
  const payBefore = JSON.stringify(M.presentHarvest(ctx).lines)
  const cass = liveCass({ rfvSource: { corn_silage: { mode: 'archive' } } })
  const cassBefore = JSON.stringify(cass)
  const actuals = rfvCpht.latestArchivedActuals([archive])
  for (const row of rfvMath.evaluateRfv(state).rows) rfvCpht.loadedPriceForRow(row, cass, actuals)
  assert.equal(JSON.stringify(archive), archiveBefore)
  assert.equal(JSON.stringify(cass), cassBefore)
  assert.equal(JSON.stringify(rfvMath.evaluateRfv(state)), evaluatedBefore)
  assert.equal(JSON.stringify(M.presentHarvest(ctx).lines), payBefore)
  near(rfvMath.buildCassPricingPatch(rfvMath.evaluateRfv(state), {}).corn_silage.growerPerPayTon, 36.8)
})

test('the table names the source on every row and offers the three choices; the export names it too', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/cass/rfvPricing.jsx'), 'utf8')
  for (const text of ['data-rfv-source={row.id}', 'data-rfv-loaded-source={row.id}', 'data-rfv-loaded-why={row.id}', 'data-rfv-custom={row.id}', "['saved', 'Saved rates']", "['archive', 'Last archived season']", "['custom', 'Est. all-in']", "['auto', 'Automatic']"]) {
    assert.ok(src.includes(text), text)
  }
  const { rfvScheduleCsv, rfvScheduleHtml } = await import('../src/cass/rfvExport.js')
  const evaluated = rfvMath.evaluateRfv(rfvMath.defaultRfvState({ workbookExample: true }))
  const actuals = rfvCpht.latestArchivedActuals([seasonArchive()])
  const csv = rfvScheduleCsv({ evaluated, company: {}, cass: liveCass(), actuals })
  assert.ok(csv.includes('PGCIL/CPHT source or reason for no figure'))
  assert.ok(csv.includes('Last archived season'))
  assert.ok(csv.includes('Priced per bushel'))
  assert.ok(csv.includes('No Sorghum Silage PGCIL program saved and no CPHT rates saved.'))
  const html = rfvScheduleHtml({ evaluated, company: {}, cass: liveCass(), actuals })
  assert.ok(html.includes('Last archived season') && html.includes('Priced per bushel'))
})
