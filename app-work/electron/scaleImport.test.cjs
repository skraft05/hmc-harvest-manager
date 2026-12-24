/**
 * Scale import for every commodity: columns, sorting, and what each load list keeps.
 * node --test app-work/electron/scaleImport.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const XLSX = require('xlsx')
const M = require('../src/cass/cassMath.cjs')
const Scale = require('../src/cass/scaleImport.cjs')
const { columnMap, readSheets, scaleTimeToIso } = require('./scaleRows.cjs')
const { parseScaleXls } = require('./scaleTickets.cjs')
const { buildHarvestDay, buildMixedHarvestDays } = require('./harvestDayBuild.cjs')

const HEADER = ['Ticket Time', 'Ticket Number', 'Truck', 'Hauler', 'Customer/Grower', 'Product', 'Gross', 'Tare', 'Net', 'Tons']
const PRODUCTS = [
  ['hmc', 'High Moisture Corn'],
  ['dry_corn', 'Dry Corn'],
  ['corn_silage', 'Corn Silage'],
  ['alfalfa_silage', 'Alfalfa Haylage'],
  ['sorghum_silage', 'Sorghum Silage'],
  ['small_grains_silage', 'Small Grain Silage'],
]
const row = (ticket, product, net = 50000) => [46290.5, ticket, 57, 'High Plains Trucking', 'Bath Home', product, net + 28000, 28000, net, net / 2000]
const MIXED = PRODUCTS.map(([, product], index) => row(1001 + index, product, 40000 + index * 2000))

function workbook(rows, bookType = 'xlsx') {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Scale')
  return XLSX.write(book, { type: 'buffer', bookType })
}
const read = (rows) => Scale.readScaleSheets([{ name: 'Scale', rows }])
const harvest = (extra) => ({ loads: [], assign: {}, held: [], ...extra })
const book = () => ({ harvests: Object.fromEntries(['hmc', ...M.CASS_IDS].map((id) => [id, harvest()])) })
const local = (...parts) => new Date(...parts).toISOString()

function withFile(rows, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scale-import-'))
  const file = path.join(dir, 'scale.xlsx')
  fs.writeFileSync(file, workbook(rows))
  try {
    return run(file)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

for (const type of ['xlsx', 'biff8']) {
  test(`a mixed ${type} file keeps every commodity with every column`, () => {
    const file = Scale.readScaleFile(XLSX, new Uint8Array(workbook([HEADER, ...MIXED], type)))
    assert.deepEqual(file.warnings, [])
    const { byCommodity, unmatched } = Scale.routeTickets(file.tickets)
    assert.deepEqual(unmatched, [])
    assert.deepEqual(Object.keys(byCommodity), M.COMMODITIES.map((item) => item.id))
    PRODUCTS.forEach(([id, product], index) => {
      const net = 40000 + index * 2000
      assert.equal(byCommodity[id].length, 1, id)
      const { ticketNumber, arrivedAt, truckNumber, haulerName, customer, product: named, grossLb, tareLb, netLb, tons } = byCommodity[id][0]
      assert.deepEqual(
        { ticketNumber, arrivedAt, truckNumber, haulerName, customer, named, grossLb, tareLb, netLb, tons },
        { ticketNumber: String(1001 + index), arrivedAt: local(2026, 8, 25, 12, 0), truckNumber: '57', haulerName: 'High Plains Trucking', customer: 'Bath Home', named: product, grossLb: net + 28000, tareLb: 28000, netLb: net, tons: net / 2000 },
      )
    })
  })
}

test('importing puts each load on its own list and leaves HMC to Harvest Day', () => {
  const { byCommodity } = Scale.routeTickets(read([HEADER, ...MIXED]).tickets)
  const draft = book()
  const results = Scale.importCass(draft, byCommodity, { whenText: () => 'Sep 25', fileName: 'scale.xls' })
  assert.deepEqual(Object.keys(results).sort(), [...M.CASS_IDS].sort())
  for (const [index, [id]] of PRODUCTS.entries()) {
    if (id === 'hmc') continue
    assert.deepEqual(draft.harvests[id].loads.map((load) => [load.ticketNumber, load.wetTons, load.customer, load.haulerName, load.importCommodity]), [[String(1001 + index), 20 + index, 'Bath Home', 'High Plains Trucking', id]])
    assert.match(draft.harvests[id].fileNote, /1 added, 0 updated/)
  }
  assert.deepEqual(draft.harvests.hmc.loads, [], 'an HMC load needs its moisture and bushel weight first')
  assert.deepEqual(Scale.hmcTonRows(byCommodity.hmc), [{ ticketNumber: '1001', deliveredTons: 20, tonsConvertedFromLb: undefined }])

  const again = Scale.importCass(draft, byCommodity, { whenText: () => 'Sep 25' })
  assert.equal(again.corn_silage.added, 0)
  assert.equal(again.corn_silage.updated, 1)
  assert.equal(draft.harvests.corn_silage.loads.length, 1, 'the same file twice adds nothing')
})

test('a large file keeps every load', () => {
  const rows = Array.from({ length: 6000 }, (_, index) => row(20000 + index, PRODUCTS[index % PRODUCTS.length][1]))
  const { byCommodity } = Scale.routeTickets(read([HEADER, ...rows]).tickets)
  for (const [id] of PRODUCTS) assert.equal(byCommodity[id].length, 1000, id)
})

test('product names as scales write them', () => {
  const names = {
    hmc: ['HMC', 'High-Moisture Corn', 'Corn, High Moisture', 'HM Corn', 'High Moisture'],
    dry_corn: ['Dry Corn', 'DRY CORN #2', 'Shelled Corn'],
    corn_silage: ['CORN SILAGE', 'Corn-Silage', 'Silage - Corn'],
    alfalfa_silage: ['Haylage', 'Alfalfa Silage', 'Alfalfa Haylage'],
    sorghum_silage: ['Sorghum Silage', 'Forage Sorghum', 'Sorghum-Sudan', 'Silage, Sorghum'],
    small_grains_silage: ['Small Grain Silage', 'Small Grains', 'Wheat Silage', 'Triticale', 'Rye Silage'],
    '': ['Silage', 'Milk', 'Soybean Meal', 'Corn', '', null],
  }
  for (const [id, list] of Object.entries(names)) for (const name of list) assert.equal(Scale.commodityOf(name), id, String(name))
})

test('a product that names no commodity is listed, and goes where it is sent', () => {
  const file = read([HEADER, row(1, 'Silage'), row(2, 'silage'), row(3, 'Milk'), row(4, ''), row(5, 'Corn Silage')])
  const first = Scale.routeTickets(file.tickets)
  assert.deepEqual(first.unmatched.map((item) => [item.product, item.count, item.commodity]), [['Silage', 2, ''], ['Milk', 1, ''], [Scale.NO_PRODUCT, 1, '']])
  assert.deepEqual(Object.keys(first.byCommodity), ['corn_silage'])
  const chosen = Scale.routeTickets(file.tickets, { silage: 'sorghum_silage', milk: 'nonsense' })
  assert.deepEqual(chosen.byCommodity.sorghum_silage.map((ticket) => ticket.ticketNumber), ['1', '2'])
  assert.deepEqual(Object.keys(chosen.byCommodity), ['corn_silage', 'sorghum_silage'])
})

test('columns are found by name in any order', () => {
  assert.deepEqual(Object.keys(columnMap(HEADER)).sort(), ['arrived', 'customer', 'gross', 'hauler', 'net', 'product', 'tare', 'ticket', 'tons', 'truck'])
  const reversed = [...HEADER].reverse()
  const { tickets } = read([['Quail scale report'], [], reversed, ...MIXED.map((cells) => [...cells].reverse())])
  assert.deepEqual(tickets.map((ticket) => ticket.ticketNumber), ['1001', '1002', '1003', '1004', '1005', '1006'])
  assert.ok(tickets.every((ticket) => ticket.haulerName === 'High Plains Trucking' && ticket.customer === 'Bath Home' && ticket.arrivedAt))

  const other = columnMap(['Date', 'Time', 'Ticket #', 'Truck #', 'Trucking Company', 'Driver', 'Grower', 'Commodity', 'Gross (lb)', 'Tare Wt', 'Net Lbs', 'Net Tons'])
  assert.deepEqual(other, { date: 0, arrived: 1, ticket: 2, truck: 3, hauler: 4, driver: 5, grower: 6, product: 7, gross: 8, tare: 9, net: 10, tons: 11 })
  assert.equal(columnMap(['Ticket', 'Ticket No.', 'Product']).ticket, 1)
  assert.equal(columnMap(['Ticket Date', 'Ticket Time', 'Ticket Number']).ticket, 2)
  assert.equal(columnMap(['Customer Number', 'Customer', 'Ticket']).customer, 1)
  assert.equal(columnMap(['Truck Driver', 'Truck', 'Ticket']).truck, 1)
})

test('a blank customer falls back to the grower column', () => {
  const { tickets } = readSheets([{ name: 'S', rows: [['Ticket', 'Customer', 'Grower', 'Product', 'Net'], [1, '', 'Kraft', 'HMC', 50000], [2, 'Bath', 'Kraft', 'HMC', 50000]] }])
  assert.deepEqual(tickets.map((ticket) => ticket.customer), ['Kraft', 'Bath'])
})

test('ticket time is read as a date number, text, or a time beside a date column', () => {
  const noon = local(2026, 8, 25, 14, 5)
  for (const value of [46290 + 845 / 1440, String(46290 + 845 / 1440), '9/25/2026 2:05 PM', '09/25/26 14:05', '2026-09-25 14:05:00', '2026-09-25T14:05', new Date(2026, 8, 25, 14, 5)]) {
    assert.equal(scaleTimeToIso(value), noon, String(value))
  }
  assert.equal(scaleTimeToIso('9/25/2026 12:21 AM'), local(2026, 8, 25, 0, 21))
  assert.equal(scaleTimeToIso('2:05 PM', '9/25/2026'), noon)
  assert.equal(scaleTimeToIso(845 / 1440, 46290), noon)
  for (const value of ['', null, undefined, 'soon', '99/99/2026']) assert.equal(scaleTimeToIso(value), null)
})

test('tons come from tons, quantity, net, then gross less tare', () => {
  const header = ['Ticket', 'Product', 'Gross', 'Tare', 'Net', 'Quantity', 'Units', 'Tons']
  const { tickets } = read([
    header,
    [101, 'HMC', '', '', 50000, '', '', 24.9],
    [102, 'HMC', '', '', 50000, 25.1, 'Tons', ''],
    [103, 'HMC', '', '', '50,000 lb', 50000, 'LB', ''],
    [104, 'HMC', 78000, 28000, '', '', '', ''],
    [105, 'Corn Silage', '', '', '', '', '', 50000],
  ])
  assert.deepEqual(tickets.map((ticket) => ticket.tons), [24.9, 25.1, 25, 25, 25])
  assert.equal(tickets[3].netLb, 50000)
  assert.equal(tickets[4].tonsConvertedFromLb, 50000)
})

test('rows that cannot be used are counted, not hidden', () => {
  const file = read([HEADER, row(1, 'HMC'), row('', 'Corn Silage'), [46290, 2, '', '', 'Bath', 'Corn Silage', '', '', '', ''], ['', 'Total 2', '', '', '', 'All', '', '', 100000, 50], row(3, 'HMC', 500000)])
  assert.deepEqual(file.tickets.map((ticket) => ticket.ticketNumber), ['1', '3'])
  const notes = file.warnings.join(' ')
  assert.match(notes, /1 ticket had no weight/)
  assert.match(notes, /1 row had a weight but no ticket number/)
  assert.match(notes, /More than one truck can carry on ticket 3/)
})

test('files with no header or no product column still read, with a note', () => {
  const bare = read(MIXED)
  assert.equal(Object.keys(Scale.routeTickets(bare.tickets).byCommodity).length, PRODUCTS.length)
  assert.match(bare.warnings.join(' '), /no header row/)
  const short = read([[4001, 'Sorghum Silage', 50000, 25]])
  assert.equal(short.tickets[0].commodity, 'sorghum_silage')
  const plain = read([['Ticket', 'Net'], [4001, 50000]])
  assert.equal(plain.tickets[0].commodity, 'hmc')
  assert.match(plain.warnings.join(' '), /no product column/)
})

test('importing again keeps moisture and leaves settled loads alone', () => {
  const load = (ticketNumber, wetTons) => ({ ticketNumber, wetTons, customer: 'Bath Home', truckNumber: '9' })
  const hv = harvest({
    loads: [{ ...load('1', 0), moisturePct: 17.2, moistureSource: 'gac' }, load('2', 24)],
    assign: { 1: { contractId: 'c1' }, 2: { contractId: 'c1', settledAt: '2026-10-01' } },
  })
  const out = Scale.mergeLoads(hv, [{ ...load('1', 25), truckNumber: '' }, load('2', 30), load('3', 26)])
  assert.deepEqual([out.added, out.updated, out.settled], [1, 1, 1])
  assert.deepEqual(hv.loads.map((item) => [item.ticketNumber, item.wetTons]), [['1', 25], ['2', 24], ['3', 26]])
  assert.equal(hv.loads[0].moisturePct, 17.2)
  assert.equal(hv.loads[0].truckNumber, '9', 'a blank in the file does not erase what is there')
  assert.deepEqual(hv.assign[1], { contractId: 'c1' })
})

test('a load waiting for a grower joins the list once the scale names its customer', () => {
  const held = (ticketNumber) => ({ id: `h${ticketNumber}`, ticketNumber, row: { ticketNumber, customer: '', moisturePct: 16 }, assign: { contractId: '', truckingCompanyId: 't1' } })
  const hv = harvest({ held: [held('1'), held('2')] })
  Scale.mergeLoads(hv, [{ ticketNumber: '1', customer: 'Bath Home', wetTons: 25 }, { ticketNumber: '2', customer: '', wetTons: 26 }])
  assert.deepEqual(hv.loads.map((item) => [item.ticketNumber, item.moisturePct, item.wetTons]), [['1', 16, 25]])
  assert.deepEqual(hv.assign[1], { truckingCompanyId: 't1' }, 'the contract can still be matched from the name')
  assert.deepEqual(hv.held.map((item) => [item.ticketNumber, item.row.wetTons]), [['2', 26]])
})

test('the CASS file readers sort the same columns', () => {
  withFile([HEADER, ...MIXED], (scalePath) => {
    const parsed = parseScaleXls(scalePath)
    assert.equal(parsed.tickets.length, 6)
    assert.ok(parsed.tickets.every((ticket) => ticket.customer === 'Bath Home' && ticket.truckNumber === '57' && ticket.tons >= 20))
    const mixed = buildMixedHarvestDays({ scalePath })
    assert.deepEqual(Object.keys(mixed.commodities).sort(), [...M.CASS_IDS].sort())
    assert.deepEqual(mixed.hmcTickets.map((ticket) => [ticket.ticketNumber, ticket.tons]), [['1001', 20]])
    assert.deepEqual(mixed.warnings, [])
    const one = buildHarvestDay({ scalePath, profileId: 'sorghum_silage' })
    assert.deepEqual(one.loads.map((load) => load.ticketNumber), ['1005'])
    assert.equal(one.warnings.length, 5, 'every other commodity, HMC too, is reported')
  })
})

test('the shipped window draws the all-commodity Scale Import', () => {
  const dist = path.join(__dirname, '../dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const main = fs.readFileSync(path.join(dist, 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  assert.ok(main.includes('__cass.ScaleImport,{xlsx:{read:_S,utils:LS}}'))
  assert.ok(!main.includes('The app keeps High Moisture Corn / HMC rows'))
  const cass = fs.readFileSync(path.join(dist, 'assets/cass.js'), 'utf8')
  assert.ok(cass.includes('Products that do not name a commodity'))
})
