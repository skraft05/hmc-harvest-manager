/**
 * Lab import for every commodity: files, matching, saving, and the review list.
 * Every name, ticket, and value here is made up.
 * node --test app-work/electron/labImport.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const XLSX = require('xlsx')
const M = require('../src/cass/cassMath.cjs')
const Lab = require('../src/cass/labImport.cjs')
const Scale = require('../src/cass/scaleImport.cjs')
const Held = require('../src/cass/heldLoads.cjs')
const { readSheetFile } = require('./sheetFile.cjs')
const { parseLabMoistureCsv } = require('./labMoisture.cjs')
const { decomposeCassState, rehydrateCassState } = require('./syncDecompose.cjs')

const HEADER = ['Lab Number', 'Date Sampled', 'Ticket Number', 'Feedstuff', 'Sample ID', 'Moisture (%)', 'Dry Matter (%)', 'Test Weight (lb/bu)']
const FEEDS = ['High Moisture Corn', 'Dry Corn', 'Corn Silage', 'Alfalfa Haylage', 'Sorghum Silage', 'Small Grain Silage']
const TICKETS = M.COMMODITIES.map((_, index) => String(7001 + index))
const MOISTURE = [27.4, 16.2, 64.5, 58.1, 69.3, 61.7]
const mixedRows = (date = '9/20/2026') => FEEDS.map((feed, i) => [`L${i + 1}`, date, TICKETS[i], feed, `Sample ${i + 1}`, MOISTURE[i], Math.round((100 - MOISTURE[i]) * 10) / 10, i < 2 ? 56.5 : ''])

const at = (day, hour = 12, minute = 0) => new Date(2026, 8, day, hour, minute).toISOString()
const cassLoad = (ticketNumber, extra = {}) => ({ ticketNumber, customer: 'Test Farm Home', arrivedAt: at(20), wetTons: 25, ...extra })
const hmcLoad = (ticketNumber, extra = {}) => ({ id: `h${ticketNumber}`, ticketNumber, growerId: 'g1', date: '2026-09-20', testedMoisture: 0, testedBushelWeight: 0, deliveredTons: 25, ...extra })

/** Both stores, with a load for each ticket of the mixed file. */
function stores({ commodities = M.COMMODITIES } = {}) {
  const harvests = Object.fromEntries(commodities.map((item, i) => [item.id, { loads: item.cass ? [cassLoad(String(7001 + i))] : [], samples: [], held: [], assign: {}, excluded: {} }]))
  const state = { cass: { harvests, labReview: [], labNames: {} }, hmcLoads: [hmcLoad('7001')], growers: [{ id: 'g1', name: 'Test Farm' }], commodities }
  state.updateLoad = (id, patch) => {
    state.hmcLoads = state.hmcLoads.map((load) => (load.id === id ? { ...load, ...patch } : load))
    return { ok: true }
  }
  return state
}
const planOf = (state, results = []) => Lab.planImport({ results, review: state.cass.labReview, names: state.cass.labNames, cass: state.cass, hmcLoads: state.hmcLoads, growers: state.growers, commodities: state.commodities })
const save = (state, results) => Lab.saveImport(state.cass, planOf(state, results), { updateLoad: state.updateLoad })
const readRows = (rows, commodities) => Lab.readLabSheets([{ name: 'Lab', rows }], 'lab.csv', commodities).results
const one = (cells) => readRows([Object.keys(cells), Object.values(cells)])
const statuses = (plan) => plan.rows.map((row) => row.status)
const moistureOf = (state, id, ticket) => M.matchedLoads(state.cass.harvests[id]).find((pair) => pair.load.ticketNumber === ticket).sample?.moisturePct

function bytes(rows, bookType) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Lab')
  return XLSX.write(book, { type: 'buffer', bookType })
}

for (const bookType of ['csv', 'biff8', 'xlsx']) {
  test(`a mixed ${bookType} file saves every commodity on its ticket`, () => {
    const serial = 46285 // 9/20/2026, as Excel stores a date
    const read = Lab.readLabSheets(readSheetFile(XLSX, bytes([HEADER, ...mixedRows(bookType === 'csv' ? '9/20/2026' : serial)], bookType)), 'lab.csv')
    assert.deepEqual(read, Lab.readLabSheets([{ name: 'Lab', rows: [HEADER, ...mixedRows()] }], 'lab.csv'), 'the same results from each kind of file')
    assert.deepEqual(read.warnings, [])
    const state = stores()
    const out = save(state, read.results)
    assert.deepEqual(out, { saved: Object.fromEntries(M.COMMODITIES.map((item) => [item.id, 1])), already: 0, aside: 0, review: 0 })
    assert.equal(state.hmcLoads[0].testedMoisture, 27.4)
    assert.equal(state.hmcLoads[0].testedBushelWeight, 56.5)
    const dry = state.cass.harvests.dry_corn.loads[0]
    assert.deepEqual([dry.moisturePct, dry.testWeightLbsBu, dry.moistureSource], [16.2, 56.5, 'lab'])
    M.CASS_SCREEN_IDS.forEach((id) => {
      const i = M.COMMODITIES.findIndex((item) => item.id === id)
      assert.equal(moistureOf(state, id, TICKETS[i]), MOISTURE[i], id)
    })
    const before = structuredClone([state.cass, state.hmcLoads])
    assert.deepEqual(save(state, read.results), { saved: {}, already: 6, aside: 0, review: 0 })
    assert.deepEqual([state.cass, state.hmcLoads], before, 'the same file again changes nothing')
  })
}

test('a commodity added to the program is imported with no change here', () => {
  const commodities = [...M.COMMODITIES, { id: 'blue_corn_silage', label: 'Blue Corn Silage', short: 'Blue corn', cass: true }]
  const state = stores({ commodities })
  const ticket = String(7001 + commodities.length - 1)
  const results = readRows([HEADER, ['L9', '9/20/2026', ticket, 'BLUE CORN SILAGE 2026', 'x', 63, 37, '']], commodities)
  assert.equal(results[0].commodity, 'blue_corn_silage', 'not Corn Silage, whose name is inside it')
  assert.deepEqual(save(state, results).saved, { blue_corn_silage: 1 })
  assert.equal(moistureOf(state, 'blue_corn_silage', ticket), 63)
})

test('the feed lab layout reads the same as the CASS file import reads it', () => {
  const file = Buffer.from([
    'Account,Lab Number,Date Received,Date Reported,Feedstuff,Date Sampled,Sample ID,Client Name,Sample Location,Moisture AsFed,Dry Matter AsFed',
    '1,101,9/21/2026,9/22/2026,CORN SILAGE,9/20/2026,MAPLE ACRES 5:02 PM,TEST DAIRY,,64.5,35.5',
    '1,102,9/21/2026,9/22/2026,CORN SILAGE,9/20/2026,OAK FARM - 11 1:27 PM,TEST DAIRY,,61.2,38.8',
    '1,103,9/21/2026,9/22/2026,CORN SILAGE,9/20/2026,OAK FARM T15,TEST DAIRY,,66,34',
  ].join('\r\n'))
  const old = parseLabMoistureCsv(file.toString('utf8')).samples
  const { results } = Lab.readLabSheets(readSheetFile(XLSX, file), 'lab.csv')
  assert.equal(old.length, 3)
  assert.deepEqual(results.map((r) => [r.labNumber, r.sampleId, r.moisturePct, r.sampledAt]), old.map((s) => [s.labNumber, s.sampleId, s.moisturePct, s.sampledAt]))
})

test('the ticket can be in the Sample ID, and commodity and date have to agree', () => {
  const state = stores()
  const reason = (cells) => {
    const row = planOf(state, one({ 'Lab Number': 'A1', Feedstuff: 'Corn Silage', 'Date Sampled': '9/20/2026', Moisture: 64, ...cells })).rows[0]
    return row.status === 'save' ? row.load.ticketNumber : row.reason
  }
  assert.equal(reason({ 'Sample ID': '7003' }), '7003')
  assert.equal(reason({ 'Sample ID': 'HOME FIELD 7003 5:02 PM' }), '7003')
  assert.equal(reason({ 'Sample ID': 'x', Ticket: '007003' }), '7003')
  assert.match(reason({ 'Sample ID': '7005' }), /lab says Corn Silage, but the ticket is on 7005 \(Sorghum Silage\)/)
  assert.match(reason({ 'Sample ID': '7003', 'Date Sampled': '8/1/2026' }), /date does not fit/)
  assert.match(reason({ 'Sample ID': '9999' }), /No load has this ticket/)
  assert.match(reason({ 'Sample ID': '7003', Feedstuff: 'Pellets' }), /does not name one commodity/)
  assert.equal(reason({ 'Sample ID': '7003', Feedstuff: '' }), '7003', 'the date confirms it')
  assert.match(reason({ 'Sample ID': '7003', Feedstuff: '', 'Date Sampled': '' }), /no date to confirm/)
  state.cass.harvests.corn_silage.loads.push(cassLoad('7004'))
  assert.match(reason({ 'Sample ID': '7003 7004' }), /More than one load fits/)
})

test('two different results for one load are listed, not picked', () => {
  const state = stores()
  const results = readRows([HEADER, ['A1', '9/20/2026', '7003', 'Corn Silage', 'x', 64, 36, ''], ['A2', '9/20/2026', '7003', 'Corn Silage', 'y', 66, 34, '']])
  assert.deepEqual(statuses(planOf(state, results)), ['review', 'review'])
  assert.equal(save(state, results).review, 2)
  assert.equal(moistureOf(state, 'corn_silage', '7003'), undefined)
  assert.equal(save(state, results).review, 2)
  assert.equal(state.cass.labReview.length, 2, 'importing again does not list them twice')
})

test('a waiting HMC ticket gets its moisture and bushel weight and stays waiting', () => {
  const state = stores()
  state.cass.harvests.hmc.held = [{ id: 'w1', ticketNumber: '8001', load: hmcLoad('8001', { growerId: '' }) }]
  const results = one({ Ticket: 'T-8001', Feedstuff: 'HMC', 'Date Sampled': '9/20/2026', Moisture: 28.5, 'Bushel Weight': 55 })
  assert.deepEqual(save(state, results).saved, { hmc: 1 })
  const { load } = state.cass.harvests.hmc.held[0]
  assert.deepEqual([load.testedMoisture, load.testedBushelWeight, load.deliveredTons], [28.5, 55, 25])
})

test('a value already on a load is kept until a person chooses the lab one', () => {
  const state = stores()
  state.hmcLoads[0].testedMoisture = 25
  state.cass.harvests.dry_corn.loads[0].moisturePct = 15
  const results = readRows([HEADER, ...mixedRows().slice(0, 2)])
  assert.deepEqual(statuses(planOf(state, results)), ['conflict', 'conflict'])
  save(state, results)
  assert.equal(state.hmcLoads[0].testedMoisture, 25)
  assert.equal(state.cass.harvests.dry_corn.loads[0].moisturePct, 15)
  const { loads } = planOf(state)
  const load = (ticket) => loads.find((item) => item.ticketNumber === ticket)
  assert.ok(Lab.keepLoadValues(state.cass, results[0], load('7001'), { updateLoad: state.updateLoad }).ok)
  assert.deepEqual([state.hmcLoads[0].testedMoisture, state.hmcLoads[0].testedBushelWeight], [25, 56.5], 'the blank one is filled')
  assert.ok(Lab.matchByHand(state.cass, results[1], load('7002'), { updateLoad: state.updateLoad, replace: true }).ok)
  assert.equal(state.cass.harvests.dry_corn.loads[0].moisturePct, 16.2)
  assert.deepEqual(statuses(planOf(state, results)), ['aside', 'already'], 'neither asks again')
})

test('a value typed over a lab result is not put back by importing again', () => {
  const state = stores()
  const results = readRows([HEADER, mixedRows()[1]])
  save(state, results)
  const harvest = state.cass.harvests.dry_corn
  harvest.loads = [M.DS.typeMoisture(harvest.loads[0], '14.9')]
  assert.deepEqual(statuses(planOf(state, results)), ['conflict'])
  save(state, results)
  assert.equal(harvest.loads[0].moisturePct, 14.9)
})

test('settled loads are not changed', () => {
  const state = stores()
  state.hmcLoads[0].settled = true
  state.cass.harvests.corn_silage.assign['7003'] = { settledAt: at(21) }
  const results = readRows([HEADER, mixedRows()[0], mixedRows()[2]])
  assert.deepEqual(statuses(planOf(state, results)), ['settled', 'settled'])
  assert.equal(save(state, results).review, 2)
  assert.equal(state.hmcLoads[0].testedMoisture, 0)
  assert.equal(moistureOf(state, 'corn_silage', '7003'), undefined)
})

test('a result waiting for its load is saved once the load is there', () => {
  const state = stores()
  const results = one({ Ticket: '7100', Feedstuff: 'Sorghum Silage', 'Date Sampled': '9/20/2026', Moisture: 70 })
  save(state, results)
  assert.equal(state.cass.labReview.length, 1)
  state.cass.harvests.sorghum_silage.loads.push(cassLoad('7100'))
  assert.deepEqual(save(state).saved, { sorghum_silage: 1 })
  assert.equal(state.cass.labReview.length, 0)
  assert.equal(moistureOf(state, 'sorghum_silage', '7100'), 70)
})

test('importing the scale file again keeps the lab result on the load', () => {
  const state = stores()
  for (const id of ['dry_corn', 'corn_silage']) for (const load of state.cass.harvests[id].loads) load.importCommodity = id
  save(state, readRows([HEADER, ...mixedRows()]))
  Scale.mergeLoads(state.cass.harvests.dry_corn, [{ ticketNumber: '7002', customer: 'Test Farm Home', wetTons: 26 }])
  Scale.mergeLoads(state.cass.harvests.corn_silage, [{ ticketNumber: '7003', customer: 'Test Farm Home', wetTons: 26 }])
  const dry = state.cass.harvests.dry_corn.loads[0]
  assert.deepEqual([dry.wetTons, dry.moisturePct, dry.labNumber], [26, 16.2, 'L2'])
  assert.equal(moistureOf(state, 'corn_silage', '7003'), 64.5)
})

test('a scale ticket waiting on Harvest Day takes its moisture and bushel weight from the lab file', () => {
  const state = stores()
  const ticket = { ticketNumber: '8800', commodity: 'hmc', customer: 'Test Farm Home', arrivedAt: at(20), tons: 24, netLb: 48000 }
  Scale.importHmc(state.cass, [ticket], { hmcLoads: state.hmcLoads, growers: state.growers, newId: (kind) => `${kind}-1` })
  const waiting = () => state.cass.harvests.hmc.held.find((entry) => entry.ticketNumber === '8800')
  assert.deepEqual(Held.missingTests(waiting()), ['moisture', 'bushel weight'])
  save(state, readRows([HEADER, ['L88', '9/20/2026', '8800', 'High Moisture Corn', '', 28.4, '', 55]]))
  assert.deepEqual(Held.missingTests(waiting()), [])
  assert.deepEqual([waiting().load.testedMoisture, waiting().load.testedBushelWeight, waiting().load.deliveredTons], [28.4, 55, 24])
})

/** Field name and time, as a feed lab writes it. */
const FIELD_HEADER = ['Lab Number', 'Feedstuff', 'Date Sampled', 'Sample ID', 'Moisture (%)', 'Dry Matter (%)']
const fieldRow = (number, id, moisture, day = '9/20/26') => [number, 'CORN SILAGE', day, id, moisture, 100 - moisture]
function fieldStores() {
  const state = stores()
  state.cass.harvests.corn_silage.loads = [
    cassLoad('1', { customer: 'Oak Farm North', arrivedAt: at(20, 8, 5) }),
    cassLoad('2', { customer: 'Oak Farm North', arrivedAt: at(20, 8, 40) }),
    cassLoad('3', { customer: 'Oak Farm North', arrivedAt: at(20, 11) }),
    cassLoad('4', { customer: 'Oak Farm South', arrivedAt: at(20, 8) }),
    cassLoad('5', { customer: 'Elmwood Home', arrivedAt: at(20, 8) }),
  ]
  return state
}
const moistures = (state) => state.cass.harvests.corn_silage.loads.map((load) => moistureOf(state, 'corn_silage', load.ticketNumber))

test('a field name and time goes to the nearest loads of that field', () => {
  const state = fieldStores()
  const results = readRows([FIELD_HEADER, fieldRow('F1', 'OAK FARM NORTH 8:00 AM', 62), fieldRow('F2', 'OAK FARM NORTH - 10:30 AM', 66)])
  const plan = planOf(state, results)
  assert.deepEqual(plan.rows.map((row) => [row.status, row.customer, row.covers]), [['save', 'Oak Farm North', 2], ['save', 'Oak Farm North', 1]])
  save(state, results)
  assert.deepEqual(moistures(state), [62, 62, 66, undefined, undefined])
  assert.deepEqual(save(state, results), { saved: {}, already: 2, aside: 0, review: 0 })
  assert.equal(state.cass.harvests.corn_silage.samples.length, 2)
})

test('a field name the scale spells another way is picked once and remembered', () => {
  const state = fieldStores()
  const results = readRows([FIELD_HEADER, fieldRow('F1', 'ELMWD HM 8:00 AM', 62), fieldRow('F2', 'OAK FARM 8:00 AM', 61), fieldRow('F3', 'ELMWOOD HOME 8:00 AM', 60, '9/10/26')])
  const plan = planOf(state, results)
  assert.deepEqual(plan.rows.map((row) => [row.status, row.field || '']), [['review', 'ELMWD HM'], ['review', 'OAK FARM'], ['review', '']])
  assert.match(plan.rows[1].reason, /fits more than one scale customer/)
  assert.match(plan.rows[2].reason, /within 24 hours/)
  assert.equal(save(state, results).review, 3)
  Lab.nameField(state.cass, results[0], 'Elmwood Home')
  assert.deepEqual(save(state).saved, { corn_silage: 1 })
  assert.equal(state.cass.labReview.length, 2)
  assert.equal(moistures(state)[4], 62)
  const next = readRows([FIELD_HEADER, fieldRow('F9', 'ELMWD HM 9:00 AM', 63)])
  assert.equal(planOf(state, next).rows[0].status, 'save')
})

test('a field result leaves settled loads and loads with their own moisture as they are', () => {
  const state = fieldStores()
  const harvest = state.cass.harvests.corn_silage
  harvest.loads[0] = { ...harvest.loads[0], moisturePct: 59 }
  harvest.loads[4] = { ...harvest.loads[4], moisturePct: 58 }
  save(state, readRows([FIELD_HEADER, fieldRow('F1', 'OAK FARM NORTH 8:30 AM', 62)]))
  assert.deepEqual(moistures(state), [59, 62, 62, undefined, 58])
  harvest.assign['3'] = { settled: true }
  const results = readRows([FIELD_HEADER, fieldRow('F2', 'OAK FARM NORTH 10:55 AM', 66), fieldRow('F3', 'OAK FARM NORTH 8:41 AM', 64)])
  assert.equal(planOf(state, results).changed, 1, 'the preview says how many loads take a nearer result')
  save(state, results)
  assert.deepEqual(moistures(state), [59, 64, 62, undefined, 58])
})

test('a corrected lab value for a field is asked about', () => {
  const state = fieldStores()
  save(state, readRows([FIELD_HEADER, fieldRow('F1', 'OAK FARM NORTH 8:00 AM', 62)]))
  const results = readRows([FIELD_HEADER, fieldRow('F1', 'OAK FARM NORTH 8:00 AM', 65)])
  assert.deepEqual(statuses(planOf(state, results)), ['conflict'])
  save(state, results)
  assert.equal(moistures(state)[0], 62)
  Lab.replaceFieldResult(state.cass, results[0], 'Oak Farm North')
  assert.equal(moistures(state)[0], 65)
  assert.equal(state.cass.harvests.corn_silage.samples.length, 1)
})

test('HMC and Dry Corn results with only a field name are listed', () => {
  const results = readRows([['Feedstuff', 'Date Sampled', 'Sample ID', 'Moisture'], ['HMC', '9/20/2026', 'TEST FARM 8:00 AM', 27], ['Dry Corn', '9/20/2026', 'TEST FARM 8:00 AM', 16]])
  assert.deepEqual(statuses(planOf(stores(), results)), ['review', 'review'])
})

test('rows that cannot be read are named, and percent cells read as percents', () => {
  const read = Lab.readLabSheets([{ name: 'Lab', rows: [['My Lab'], ['Ticket #', 'Crop', 'Moisture'], ['7003', 'Corn Silage', 0.645], ['7004', 'Alfalfa Haylage', 'pending']] }, { name: 'Notes', rows: [['hello']] }], 'a.xlsx')
  assert.deepEqual(read.results.map((r) => [r.ticket, r.moisturePct, r.dryMatterPct]), [['7003', 64.5, 35.5]])
  assert.match(read.warnings.join(' '), /7004/)
  assert.match(read.warnings.join(' '), /"Notes"/)
})

test('the review list and remembered names reach the other stations', () => {
  const state = stores()
  save(state, one({ Ticket: '9999', Feedstuff: 'HMC', Moisture: 27 }))
  state.cass.labNames = { 'corn_silage|A': 'B' }
  const back = rehydrateCassState([...decomposeCassState(state.cass).values()], {})
  assert.deepEqual([back.labReview, back.labNames], [state.cass.labReview, state.cass.labNames])
})

const FEED_LAB = ['Account', 'Lab Number', 'Date Received', 'Date Reported', 'Feedstuff', 'Date Sampled', 'Sample ID', 'Client Name', 'Basis', 'Moisture (%)', 'Dry Matter (%)', 'Bushel Weight (lb/bu)']
const feedRow = (lab, feed, sampleId, moisture, weight = '', basis = 'AsFed') => ['1', lab, '9/21/2026', '9/22/2026', feed, '9/20/2026', sampleId, 'Test Dairy', basis, moisture, moisture === '' ? '' : 100 - moisture, weight]

test('a lab that lists each sample as fed and dry gives one result, with its bushel weight', () => {
  const rows = [FEED_LAB, feedRow('A1', 'HIGH MOISTURE CORN', 'TEST FARM 7001 26%', 27, 54), feedRow('A1', 'HIGH MOISTURE CORN', 'TEST FARM 7001 26%', '', '', 'Dry'), feedRow('A2', 'HIGH MOISTURE CORN', 'TEST FARM 7002', '')]
  const read = Lab.readLabSheets([{ name: 'Lab', rows }], 'lab.csv')
  assert.equal(read.results.length, 1)
  assert.equal(read.warnings.length, 1)
  assert.match(read.warnings[0], /1 row has .*TEST FARM 7002\.$/, 'only the sample with no values at all is reported')
  const state = stores()
  save(state, read.results)
  assert.deepEqual([state.hmcLoads[0].testedMoisture, state.hmcLoads[0].testedBushelWeight], [27, 54])
})

test('a ticket from one grower with another grower in the Sample ID is listed, not saved', () => {
  const state = stores()
  state.growers.push({ id: 'g2', name: 'Maple Acres' })
  state.hmcLoads.push(hmcLoad('7050', { growerId: 'g2' }))
  const results = readRows([FEED_LAB, feedRow('A1', 'HIGH MOISTURE CORN', 'MAPLE 7001', 27, 54), feedRow('A2', 'HIGH MOISTURE CORN', 'MAPLE 7050', 26, 55)])
  const plan = planOf(state, results)
  assert.deepEqual(statuses(plan), ['review', 'save'])
  assert.match(plan.rows[0].reason, /ticket 7001 is from Test Farm/)
  assert.deepEqual(statuses(planOf(state, readRows([FEED_LAB, feedRow('A3', 'HIGH MOISTURE CORN', 'NOBODY KNOWN 7001', 27)]))), ['save'], 'a name no grower has does not block the ticket')
})

test('several files at once save a repeated result once and ask for a name once', () => {
  const state = stores()
  const file = (name, rows) => Lab.readLabSheets([{ name: 'Lab', rows: [FEED_LAB, ...rows] }], name).results
  const shared = feedRow('B1', 'CORN SILAGE', 'TST FRM 9:00 AM', 60)
  const results = Lab.combineResults([file('one.csv', [shared]), file('two.csv', [shared, feedRow('B2', 'CORN SILAGE', 'TST FRM 1:00 PM', 66), feedRow('B3', 'SORGHUM SILAGE', 'TST FRM 1:00 PM', 70)])])
  assert.equal(results.length, 3)
  const plan = planOf(state, results)
  assert.deepEqual(plan.rows.map((row) => row.field), ['TST FRM', 'TST FRM', 'TST FRM'])
  Lab.nameField(state.cass, plan.rows[0].result, 'Test Farm Home')
  assert.deepEqual(save(state, results), { saved: { corn_silage: 2, sorghum_silage: 1 }, already: 0, aside: 0, review: 0 })
})

test('a whole file can be set aside before or after saving, and put back', () => {
  const state = stores()
  const results = readRows([FEED_LAB, feedRow('C1', 'CORN SILAGE', 'TST FRM 9:00 AM', 60), feedRow('C2', 'CORN SILAGE', 'SAMPLE 7003', 64)])
  Lab.setAside(state.cass, results)
  assert.deepEqual(statuses(planOf(state, results)), ['aside', 'aside'], 'also a result that had its load')
  assert.deepEqual(save(state, results), { saved: {}, already: 0, aside: 2, review: 0 })
  assert.deepEqual(planOf(state).rows, [], 'nothing is asked again')
  Lab.setAside(state.cass, results, false)
  assert.deepEqual(save(state), { saved: { corn_silage: 1 }, already: 0, aside: 0, review: 1 })
  Lab.setAside(state.cass, [state.cass.labReview[0].result])
  assert.deepEqual(statuses(planOf(state, results)), ['aside', 'already'], 'the same file again does not ask either')
})

test('a misspelled field name gets suggestions and is never matched by them', () => {
  const customers = ['Pat Maple Lakeview Town', 'Pat Maple Creekside', 'Pat Maple Orchard', 'Lee Birchwood East', 'Lee Birchwood Hill', 'Cedar South Harber', 'Cedar Middle Harber', 'Joe Home']
  assert.deepEqual(Lab.suggestCustomers('MAPLE LAKEVEIW', customers), ['Pat Maple Lakeview Town'])
  assert.deepEqual(Lab.suggestCustomers('BIRCHWOOD XYZ', customers), ['Lee Birchwood East', 'Lee Birchwood Hill'], 'both that fit are offered')
  assert.deepEqual(Lab.suggestCustomers('S HARBOR', customers), ['Cedar South Harber'])
  assert.deepEqual(Lab.suggestCustomers('ZZ FARMS 22', customers), [])
  assert.deepEqual(Lab.suggestCustomers('QQQQ HOME', customers), [], 'a common word alone says nothing')
  const state = stores()
  state.cass.harvests.corn_silage.loads.push(cassLoad('7060', { customer: 'Pat Maple Lakeview Town' }))
  const plan = planOf(state, readRows([FEED_LAB, feedRow('D1', 'CORN SILAGE', 'MAPLE LEKEVEIW 9:00 AM', 60)]))
  assert.deepEqual([plan.rows[0].status, plan.rows[0].customer], ['review', undefined])
})

test('a Sample ID gives the name and ticket, and never takes the moisture for a ticket', () => {
  const parts = (id) => {
    const { name, tickets } = Lab.sampleIdParts(id)
    return [name, ...tickets]
  }
  for (const id of ['MAPLE 70512 28.4%', 'MAPLE 70512 28.4', 'MAPLE 70512 28 %', 'MAPLE 70512 28.%', 'MAPLE 70512 28.4.%', 'MAPLE 70512 28', 'MAPLE 70512 (28.4%)', 'MAPLE-70512-28.4%', 'MAPLE 70512, 28.4% 9:15 AM', '70512 MAPLE 28.4%', 'MAPLE #70512']) assert.deepEqual(parts(id), ['MAPLE', '70512'], id)
  assert.deepEqual(parts('MAPLE 812 28.4%'), ['MAPLE', '812'], 'a short ticket has the moisture after it')
  assert.deepEqual(parts('MAPLE 22'), ['MAPLE 22'], 'a field number stays part of the name')
  assert.deepEqual(parts('MAPLE 28.4%'), ['MAPLE'])
  assert.deepEqual(parts('23.9% 42.8 LB/BU'), ['23 9'], 'no name and no ticket')
})

/** HMC tickets as Scale Import leaves them: waiting, with the scale's customer and no grower. */
function waitingHmc(rows) {
  const state = stores()
  state.hmcLoads = []
  state.growers = []
  state.cass.harvests.hmc.held = rows.map(([ticketNumber, scaleCustomer, day = 20]) => ({ id: `w${ticketNumber}`, ticketNumber, growerId: '', fromScale: true, load: { id: `l${ticketNumber}`, ticketNumber, growerId: '', date: `2026-09-${day}`, timeArrived: '12:00', testedMoisture: null, testedBushelWeight: null, scaleCustomer } }))
  return state
}
const hmcPlan = (state, ...ids) => planOf(state, readRows([FEED_LAB, ...ids.map((id, i) => feedRow(`E${i + 1}`, 'HIGH MOISTURE CORN', id, 27 + i, 54))]))
const offered = (row) => (row.suggested || []).map((load) => load.ticketNumber)

test('short grower names agree with the scale customer of a waiting load', () => {
  const state = waitingHmc([['70512', 'HMC R&T Harper Farms LLC'], ['70513', 'HMC Dana & Lee Harper'], ['70514', 'HMC Pat Birchwood'], ['70515', 'HMC Cedarholm Acres']])
  assert.deepEqual(statuses(hmcPlan(state, 'RT HARPER 70512 28.4%', 'DL HARPER 70513 27%', 'BIRCH 70514 26.5', 'CEDARHLM 70515 25%')), ['save', 'save', 'save', 'save'], 'initials, a cut-short name, and a missing letter')
  const wrong = hmcPlan(state, 'RT HARPER 70513 28.4%', 'BIRCHWOOD 70512 27%', 'HARPER 70513 27%', 'NOBODY 70514 27%')
  assert.deepEqual(statuses(wrong), ['review', 'review', 'save', 'save'], 'only a name that is clearly another grower blocks the ticket')
  assert.match(wrong.rows[0].reason, /ticket 70513 is from HMC Dana & Lee Harper/)
})

test('a mistyped ticket offers the grower\'s own untested load, and saves only when confirmed', () => {
  const state = waitingHmc([['70512', 'HMC Maple Acres'], ['70522', 'HMC Pat Birchwood'], ['70592', 'HMC Maple Acres', 10], ['70600', 'HMC Maple Acres']])
  const plan = hmcPlan(state, 'MAPLE 70522 28.4%', 'MAPLE 79512 27%')
  assert.deepEqual(plan.rows.map(offered), [['70512'], ['70512']], 'not a load ten days off, and not a far number')
  Lab.saveImport(state.cass, plan, {})
  assert.ok(state.cass.harvests.hmc.held.every((entry) => entry.load.testedMoisture == null), 'nothing is saved by a suggestion')
  assert.equal(Lab.matchByHand(state.cass, plan.rows[0].result, plan.rows[0].suggested[0], { replace: true }).ok, true)
  assert.deepEqual(state.cass.harvests.hmc.held.map((entry) => entry.load.testedMoisture), [27, null, null, null])
  const after = planOf(state)
  assert.deepEqual([after.rows.length, offered(after.rows[0])], [1, []], 'a load with a test is not offered again')
})

test('swapped tickets offer each other, and two results on one ticket offer the free one too', () => {
  const state = waitingHmc([['70512', 'HMC Maple Acres'], ['70987', 'HMC Pat Birchwood'], ['70513', 'HMC Maple Acres'], ['70700', 'HMC Oak Farm'], ['70701', 'HMC Oak Farm']])
  const swap = hmcPlan(state, 'MAPLE 70987 28%', 'BIRCHWOOD 70512 27%')
  assert.deepEqual(swap.rows.map(offered), [['70512'], ['70987']])
  const half = { ...state, cass: structuredClone(state.cass) }
  Lab.saveImport(half.cass, swap, {})
  Lab.matchByHand(half.cass, swap.rows[1].result, swap.rows[1].suggested[0], { replace: true })
  assert.deepEqual(planOf(half).rows.map(offered), [['70512']], 'the other half is still offered after one is confirmed')
  assert.deepEqual(hmcPlan(state, 'OAK 70700 28%', 'OAK 70700 27%').rows.map(offered), [['70700', '70701'], ['70700', '70701']])
  assert.deepEqual(hmcPlan(state, '23.9% 42.8 LB/BU').rows.map(offered), [[]], 'no name, no suggestion')
})

test('a field name one letter off matches by itself only when one customer fits', () => {
  const state = stores()
  state.cass.harvests.corn_silage.loads = ['Pat Birchwood', 'Cedar South Harber', 'Cedar Middle Harber'].map((customer, i) => cassLoad(String(7100 + i), { customer }))
  const go = (id) => planOf(state, readRows([FEED_LAB, feedRow('F1', 'CORN SILAGE', `${id} 12:00 PM`, 60)])).rows[0]
  assert.equal(go('BIRCHWOD').customer, 'Pat Birchwood')
  assert.equal(go('MIDDLE HARBR').customer, 'Cedar Middle Harber')
  assert.equal(go('HARBR').status, 'review', 'two customers fit')
  assert.equal(go('NORTH HARBER').status, 'review', 'neither is the north field')
  assert.equal(go('BIRCHWOOD 64.2%').customer, 'Pat Birchwood', 'the moisture is not part of the name')
})
