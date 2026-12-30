'use strict'

/**
 * The state assessment form counts bushels in the month the money was sent.
 * Every record here is made by the app's own code: loads are settled, checks are
 * recorded and seasons are closed the way the screens do it.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const Report = require('../src/cass/cornCheckoffReport.cjs')
const States = require('../src/cass/cornCheckoffStates.cjs')
const Closed = require('../src/cass/closedSeasons.cjs')
const HmcSettled = require('../src/cass/hmcSettled.cjs')
const Entry = require('../src/cass/harvestDayEntry.cjs')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const M = require('../src/cass/cassMath.cjs')
const core = require('../src/season/seasonCore.cjs')
const { decomposeCassState } = require('./syncDecompose.cjs')

const REALM = 'R1'
const near = (actual, expected, label = '') => assert.ok(Math.abs(actual - expected) <= 0.011, `${label} ${actual} is not ${expected}`)
const copy = (value) => JSON.parse(JSON.stringify(value))

const tranche = (share, due) => ({ id: `t-${due}`, option: 'opt2_dec_2026', percentOfTons: share, payoutDueDate: due, cmePrice: 4, basis: 0.2, setPricePerBu: 0 })
const grower = (id, name, extra = {}) => ({ id, name, active: true, address: '1 Test Rd', cityStateZip: 'Testville, CO 80000', ...extra })
/** 15.5% moisture needs no correction, so tons x 35.71 is the bushels. */
const hmcLoad = (id, ticketNumber, tons, extra = {}) => ({ id, ticketNumber, growerId: 'g1', contractId: 'c1', date: '2026-10-01', testedMoisture: 15.5, testedBushelWeight: 56, foreignMaterial: 1, deliveredTons: tons, ...extra })
const BU = 35.71

function blankHarvests() {
  return Object.fromEntries(M.CASS_IDS.map((id) => [id, { loads: [], samples: [], holds: {}, excluded: {}, assign: {}, fileNote: '', paths: null }]))
}

function book({ tranches = [tranche(1, '2026-12-10')], loads = [hmcLoad('l1', '101', 100)], contract = {}, growers = [grower('g1', 'Test Grower A')] } = {}) {
  return {
    hmc: { growers, contracts: [{ id: 'c1', growerId: 'g1', name: 'HMC', active: true, contractedBushels: 90000, contractedTons: 2000, fields: [], tranches, ...contract }], loads, truckUnits: [], truckingCompanies: [], dairySettings: {} },
    cass: { harvests: blankHarvests(), contracts: [], fields: [], pricing: { dry_corn: M.defaultPricing('dry_corn') }, programs: {}, choppers: [], packers: [], pileScales: [], closedSeasons: [], seasonIds: {}, quickbooksOnline: { environment: 'production', posted: {}, postedLoads: {} } },
  }
}

function dryBook({ contracts, loads, growers = [grower('g1', 'Dry Test Farm')] } = {}) {
  const b = book({ loads: [], growers })
  b.cass.contracts = contracts || [dryContract('d1')]
  b.cass.harvests.dry_corn.loads = loads || [dryLoad('501', 20)]
  b.cass.harvests.dry_corn.assign = Object.fromEntries(b.cass.harvests.dry_corn.loads.map((load) => [load.ticketNumber, { contractId: b.cass.contracts[0].id }]))
  return b
}
const dryContract = (id, extra = {}) => ({ id, growerId: 'g1', commodity: 'dry_corn', name: id, harvestYear: '2026', contractDate: '2026-01-01', pricePerBu: 5, contractedBushels: 0, payoutDueDate: '2026-12-10', active: true, live: true, ...extra })
const dryLoad = (ticketNumber, tons) => ({ ticketNumber, customer: 'Dry Test Farm', arrivedAt: '2026-10-05T12:00:00.000Z', wetTons: tons, netLb: tons * 2000, moisturePct: 15.5, moistureSource: 'typed' })

const entriesFor = ({ hmc, cass }, commodity, trancheMode) => QbIif.collectCommodityEntries({ ...Closed.commodityInput(commodity, hmc, cass), trancheMode })

let checks = 0
/** Sends what is still owed on an entry and records the check, as the QuickBooks screen does. */
function sendEntry(b, entry, date) {
  const qbo = b.cass.quickbooksOnline
  const due = QbOnline.buildEntryFromSelectedLoads(entry, null, qbo.postedLoads, REALM, qbo.posted)
  assert.ok(due && due.net > 0, `nothing to pay on ${entry.id}`)
  checks += 1
  const record = { settlementId: entry.id, realmId: REALM, environment: 'production', entryType: 'check', qboTxnId: `T${checks}`, postedAt: `${date}T18:00:00.000Z`, txnDate: date, amount: due.net, payeeName: entry.payeeName, commodity: entry.commodity, role: entry.role, loadIds: due.loads.map((load) => load.loadId), loads: due.loads }
  b.cass.quickbooksOnline = { ...qbo, posted: QbOnline.recordPostedSettlement(qbo.posted, record), postedLoads: QbOnline.recordPostedLoads(qbo.postedLoads, record) }
  return due.net
}
function send(b, commodity, date, { due = '', role = 'grower', mode = 'tranche' } = {}) {
  const entries = entriesFor(b, commodity, mode).filter((entry) => entry.role === role && (!due || entry.dueDate === due))
  assert.ok(entries.length, 'an entry to send')
  return entries.map((entry) => sendEntry(b, entry, date))
}

function markHmcPaid(b, paidDate) {
  const out = HmcSettled.settleLoads({ growerId: 'g1', contracts: b.hmc.contracts, loads: b.hmc.loads, bushelsOf: (load) => load.deliveredTons * BU, as: 'paid', paidDate, now: new Date(`${paidDate}T20:00:00Z`) })
  b.hmc.loads = out.loads
  return out.settled
}
const markDryPaid = (b, tickets, paidDate) => Entry.settleLoads(b.cass, tickets, { as: 'paid', paidDate, now: new Date(`${paidDate}T20:00:00Z`), growers: b.hmc.growers })

function close(b, commodity, now = '2027-01-05T12:00:00Z', calculateLoad) {
  const seasons = { [commodity]: Closed.closeSeason({ commodity, ...b, connection: { connected: true, realmId: REALM }, calculateLoad, now: new Date(now) }) }
  const archive = copy(core.buildArchive({ commodities: [commodity], seasons, ...b, readExtra: () => null, label: 'Season 2026', kind: 'season' }))
  const blankCass = { harvests: blankHarvests() }
  const plan = core.planClose({ commodities: [commodity], seasons, ...b, blankCass, closed: Closed })
  Object.assign(b, copy(core.afterPlan(plan, b)))
  b.cass.closedSeasons = Closed.normalizeClosedSeasons(b.cass.closedSeasons)
  return { archive, blankCass }
}
const closedOwed = (b, commodity) => Closed.closedPayments({ ...b, commodities: [commodity], connection: { connected: true, realmId: REALM } }).filter((payment) => payment.left > 0)

const form = ({ hmc, cass }, extra = {}) => Report.buildReports(hmc.growers, hmc.contracts, hmc.loads, { stateCode: 'CO', cass, settings: hmc.dairySettings, ...extra })
const months = (b, extra) => Object.fromEntries(form(b, extra).map((report) => [report.monthKey, report.totalBushels]))
function same(b, expected, label) {
  const actual = months(b)
  assert.deepEqual(Object.keys(actual), Object.keys(expected), label)
  for (const [month, bushels] of Object.entries(expected)) near(actual[month], bushels, `${label || ''} ${month}`)
}

test('a paid dry corn load is on the form in the month it was paid, and an unpaid one is not', () => {
  const b = dryBook({ loads: [dryLoad('501', 20), dryLoad('502', 30)] })
  assert.deepEqual(form(b), [])
  assert.equal(markDryPaid(b, ['501'], '2027-01-20').settled, 1)
  same(b, { '2027-01': 20 * BU })
  const [row] = form(b)[0].rows
  assert.deepEqual([row.producerName, row.purchaseDate], ['Dry Test Farm', '2027-01-20'])
})

test('a dry corn load paid on two dates has its bushels in both months', () => {
  const b = dryBook({ contracts: [dryContract('d1', { tranches: [tranche(0.4, '2026-12-10'), tranche(0.6, '2027-07-15')] })] })
  send(b, 'dry_corn', '2026-12-11', { due: '2026-12-10' })
  same(b, { '2026-12': 8 * BU })
  send(b, 'dry_corn', '2027-07-16', { due: '2027-07-15' })
  same(b, { '2026-12': 8 * BU, '2027-07': 12 * BU })
})

test('one dry corn load on two contracts counts once, with each landowner paid on his own day', () => {
  const owner = (name) => ({ landownerSplit: true, landownerSplitPercent: 50, landownerName: name })
  const b = dryBook({
    contracts: [dryContract('d1', { contractedBushels: 500, ...owner('Owner One') }), dryContract('d2', { contractDate: '2026-02-01', contractedBushels: 9000, ...owner('Owner Two') })],
  })
  b.cass.harvests.dry_corn.assign = { 501: { contractId: 'd1', auto: true, split: [{ contractId: 'd1', share: 0.35 }, { contractId: 'd2', share: 0.65 }] } }
  const [line] = Closed.commodityInput('dry_corn', b.hmc, b.cass).lines
  assert.equal(line.portions.length, 2)
  send(b, 'dry_corn', '2026-12-10')
  same(b, { '2026-12': 10 * BU })
  const [one, two] = entriesFor(b, 'dry_corn', 'tranche').filter((entry) => entry.role === 'landowner')
  sendEntry(b, one, '2027-01-10')
  sendEntry(b, two, '2027-02-10')
  same(b, { '2026-12': 10 * BU, '2027-01': 3.5 * BU, '2027-02': 6.5 * BU })
})

test('a later payment for a price change leaves the bushels where they were paid', () => {
  const b = book()
  send(b, 'hmc', '2026-12-10')
  b.hmc.contracts[0].tranches[0].cmePrice = 4.01
  const [extra] = send(b, 'hmc', '2027-02-03')
  assert.ok(extra > 0 && extra < 50, `${extra} is a small payment`)
  same(b, { '2026-12': 100 * BU })
})

test('a state that charges a percent of value counts the later money in its own month with no bushels', (t) => {
  States.setActiveState('KY')
  t.after(() => States.setActiveState('CO'))
  const b = book()
  send(b, 'hmc', '2026-12-10')
  b.hmc.contracts[0].tranches[0].cmePrice = 4.5
  send(b, 'hmc', '2027-02-03')
  const reports = form(b, { stateCode: 'KY' })
  assert.deepEqual(reports.map((report) => report.monthKey), ['2026-12', '2027-02'])
  assert.equal(reports[1].totalBushels, 0)
  near(reports[0].totalGrossValue + reports[1].totalGrossValue, form({ ...b, cass: { ...b.cass, quickbooksOnline: {} }, hmc: { ...b.hmc, loads: [hmcLoad('l1', '101', 100, { settledAs: 'paid', paidDate: '2026-12-10' })] } }, { stateCode: 'KY' })[0].totalGrossValue)
})

test('tons corrected after a payment add only the new bushels, when they are paid', () => {
  const b = book()
  send(b, 'hmc', '2026-12-10')
  b.hmc.loads[0].deliveredTons = 104
  same(b, { '2026-12': 100 * BU }, 'nothing moves before the difference is paid')
  send(b, 'hmc', '2027-02-03')
  same(b, { '2026-12': 100 * BU, '2027-02': 4 * BU })
})

test('half paid through QuickBooks and the rest marked paid later are both counted', () => {
  const b = book({ tranches: [tranche(0.5, '2026-12-10'), tranche(0.5, '2027-07-15')] })
  send(b, 'hmc', '2026-12-10', { due: '2026-12-10' })
  assert.equal(markHmcPaid(b, '2027-07-20'), 1)
  same(b, { '2026-12': 50 * BU, '2027-07': 50 * BU })
})

test('a load fully paid through QuickBooks and also marked paid is counted once', () => {
  const b = book()
  send(b, 'hmc', '2026-12-10')
  markHmcPaid(b, '2027-01-15')
  same(b, { '2026-12': 100 * BU })
})

test('a landowner paid in another month takes his part of the bushels with him', () => {
  const b = book({ contract: { landownerSplit: true, landownerSplitPercent: 25, landownerName: 'Test Owner' } })
  send(b, 'hmc', '2026-12-10')
  send(b, 'hmc', '2027-01-08', { role: 'landowner' })
  same(b, { '2026-12': 75 * BU, '2027-01': 25 * BU })
})

test('a due date moved after it was paid does not move or repeat its bushels', () => {
  const b = book({ tranches: [tranche(0.5, '2026-12-10'), tranche(0.5, '2027-07-15')] })
  send(b, 'hmc', '2026-12-10', { due: '2026-12-10' })
  b.hmc.contracts[0].tranches[0].payoutDueDate = '2026-12-20'
  same(b, { '2026-12': 50 * BU })
  send(b, 'hmc', '2027-07-15', { due: '2027-07-15' })
  same(b, { '2026-12': 50 * BU, '2027-07': 50 * BU })
})

test('a load rejected for heat is never on the form', () => {
  const heat = { heatDamage: 3, heatDecision: 'reject', docksApply: true }
  const b = book({ loads: [hmcLoad('l1', '101', 100), hmcLoad('l2', '102', 50, { ...heat, settled: true, settledAs: 'paid', settledAt: '2026-12-10T18:00:00Z', paidDate: '2026-12-10' })] })
  assert.deepEqual(form(b), [])
  markHmcPaid(b, '2026-12-10')
  same(b, { '2026-12': 100 * BU })
  close(b, 'hmc')
  same(b, { '2026-12': 100 * BU }, 'after closing')
})

test('a bill that waits for its payment, a finalized load and a trial payment are not paid', () => {
  const b = book({ loads: [hmcLoad('l1', '101', 100), hmcLoad('l2', '102', 50)] })
  const [entry] = entriesFor(b, 'hmc', 'tranche')
  const bill = { settlementId: entry.id, realmId: REALM, environment: 'production', entryType: 'bill', qboTxnId: 'B1', qboBillId: 'B1', partial: true, postedAt: '2026-12-10T18:00:00Z', txnDate: '2026-12-10', commodity: 'hmc', role: 'grower', loads: entry.loads.slice(0, 1) }
  b.cass.quickbooksOnline.postedLoads = QbOnline.recordPostedLoads({}, bill)
  b.hmc.loads = HmcSettled.settleLoads({ growerId: 'g1', contracts: b.hmc.contracts, loads: b.hmc.loads, bushelsOf: () => 1000, as: 'finalized' }).loads
  assert.deepEqual(form(b), [])
  b.cass.quickbooksOnline.postedLoads = QbOnline.recordPostedLoads({}, { ...bill, entryType: 'check', partial: false, realmId: 'trial', environment: 'sandbox' })
  assert.deepEqual(form(b), [])
  b.cass.quickbooksOnline.postedLoads = QbOnline.recordPostedLoads(QbOnline.recordPostedLoads({}, bill), { ...bill, partial: false, qboBillPaymentId: 'P1', txnDate: '2027-01-04' })
  same(b, { '2027-01': 100 * BU })
})

test('paid loads of a closed HMC season stay on the form, and so do payments made after it closed', () => {
  const b = book({ tranches: [tranche(0.5, '2026-12-10'), tranche(0.5, '2027-07-15')], loads: [hmcLoad('l1', '101', 100), hmcLoad('l2', '102', 60)] })
  send(b, 'hmc', '2026-12-10', { due: '2026-12-10' })
  same(b, { '2026-12': 80 * BU })
  close(b, 'hmc')
  assert.equal(b.hmc.loads.length, 0)
  same(b, { '2026-12': 80 * BU }, 'closed')

  const [owed] = closedOwed(b, 'hmc')
  b.cass.quickbooksOnline = Closed.markPaid(b.cass.quickbooksOnline, owed, { connection: { connected: true, realmId: REALM }, now: new Date(2027, 6, 14, 12) })
  same(b, { '2026-12': 80 * BU, '2027-07': 80 * BU }, 'paid by hand after closing')
  b.cass.quickbooksOnline = Closed.undoMarkPaid(b.cass.quickbooksOnline, owed)
  same(b, { '2026-12': 80 * BU }, 'taken back')
  sendEntry(b, closedOwed(b, 'hmc')[0], '2027-08-02')
  same(b, { '2026-12': 80 * BU, '2027-08': 80 * BU }, 'paid through QuickBooks after closing')
})

test('a season paid only by hand is kept when it closes, for HMC and dry corn', () => {
  const b = book()
  markHmcPaid(b, '2026-12-12')
  close(b, 'hmc')
  assert.equal(b.cass.closedSeasons.length, 1)
  assert.equal(b.cass.closedSeasons[0].payments.length, 0)
  same(b, { '2026-12': 100 * BU })

  const dry = dryBook({ loads: [dryLoad('501', 20), dryLoad('502', 30)] })
  markDryPaid(dry, ['501'], '2027-01-04')
  close(dry, 'dry_corn')
  same(dry, { '2027-01': 20 * BU })
  sendEntry(dry, closedOwed(dry, 'dry_corn')[0], '2027-02-10')
  same(dry, { '2027-01': 20 * BU, '2027-02': 30 * BU })
})

test('a season with nothing paid and nothing owed leaves no record behind', () => {
  const b = book({ tranches: [] })
  close(b, 'hmc')
  assert.deepEqual(b.cass.closedSeasons, [])
})

test('restoring a closed season counts its loads once', () => {
  const b = book({ loads: [hmcLoad('l1', '101', 100), hmcLoad('l2', '102', 60)] })
  send(b, 'hmc', '2026-12-10')
  const { archive, blankCass } = close(b, 'hmc')
  const plan = core.planRestore({ archive, commodities: ['hmc'], pricing: false, ...b, blankCass, closed: Closed })
  Object.assign(b, copy(core.afterPlan(plan, b)))
  assert.equal(b.hmc.loads.length, 2)
  assert.deepEqual(b.cass.closedSeasons, [])
  same(b, { '2026-12': 160 * BU })
})

test('a ticket used again next season is not mixed up with the closed one', () => {
  const b = dryBook()
  send(b, 'dry_corn', '2026-12-10')
  close(b, 'dry_corn')
  const next = dryBook({ loads: [{ ...dryLoad('501', 40), arrivedAt: '2027-10-05T12:00:00.000Z' }] })
  Object.assign(b.cass, { contracts: next.cass.contracts, harvests: next.cass.harvests })
  same(b, { '2026-12': 20 * BU })
  send(b, 'dry_corn', '2027-12-10')
  same(b, { '2026-12': 20 * BU, '2027-12': 40 * BU })
})

test('a grower or a load removed later stays on the form for what was paid', () => {
  const b = book()
  send(b, 'hmc', '2026-12-10')
  b.hmc.loads = []
  same(b, { '2026-12': 100 * BU }, 'load removed')
  b.hmc.growers = []
  assert.equal(form(b)[0].rows[0].producerName, 'Test Grower A')

  const closed = book()
  markHmcPaid(closed, '2026-12-12')
  close(closed, 'hmc')
  closed.hmc.growers = []
  const [row] = form(closed)[0].rows
  assert.deepEqual([row.producerName, row.producerAddress], ['Test Grower A', '1 Test Rd, Testville, CO 80000'])
})

test('a closed season’s bushels reach the other computers with its record', () => {
  const b = book({ tranches: [tranche(0.5, '2026-12-10'), tranche(0.5, '2027-07-15')] })
  send(b, 'hmc', '2026-12-10', { due: '2026-12-10' })
  close(b, 'hmc')
  const season = b.cass.closedSeasons[0]
  const shared = [...decomposeCassState(b.cass).values()].find((item) => item.payload?.id === season.id)
  assert.deepEqual(shared.payload.corn, season.corn)
})

/** The load math in the main window. */
async function shippedMath() {
  if (!globalThis.document) globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) }
  const dist = path.join(__dirname, '../dist')
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  const main = fs.readFileSync(path.join(dist, 'assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  const imports = main.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1].split(',').map((pair) => pair.trim().split(' as '))
  const name = main.match(/checkoff\.buildReports\(e,t,n,\{calculateLoad:(\w+),/)[1]
  const chunk = await import(pathToFileURL(path.join(dist, 'assets', main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1])).href)
  return chunk[imports.find(([, local]) => local === name)[0]]
}

test('with the load math the app ships, closing changes no figure on the form', async () => {
  const calculateLoad = await shippedMath()
  const b = book({ loads: [hmcLoad('l1', '101', 100, { testedMoisture: 28 }), hmcLoad('l2', '102', 60, { testedMoisture: 31 })] })
  markHmcPaid(b, '2026-12-12')
  const before = form(b, { calculateLoad })
  near(before[0].totalBushels, b.hmc.loads.reduce((sum, load) => sum + M.hmcLoadBushels(load, calculateLoad), 0))
  close(b, 'hmc', undefined, calculateLoad)
  assert.deepEqual(form(b, { calculateLoad }).map((report) => report.rows), before.map((report) => report.rows))
})
