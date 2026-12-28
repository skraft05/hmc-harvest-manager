/**
 * node --test app-work/electron/localDates.test.cjs
 *
 * Evening work is dated that same day on the computer's clock. All loads and
 * names here are made up. Mountain time: 7:30 PM on Oct 5 is Oct 6 in UTC.
 */
'use strict'

process.env.TZ = 'America/Denver'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const F = require('../src/harvest-day/figuring.cjs')
const M = require('../src/cass/cassMath.cjs')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const Analytics = require('../src/cass/dairyAnalytics.cjs')
const PaidHauling = require('../src/cass/paidHauling.cjs')
const { buildGrowerSummary } = require('../src/cass/growerSummary.cjs')
const T = require('../src/cass/auditTrace.cjs')
const core = require('../src/season/seasonCore.cjs')

const MORNING = new Date(2026, 9, 5, 9, 0).toISOString()
const EVENING = new Date(2026, 9, 5, 19, 30).toISOString()
const CHECK_TIME = new Date(2026, 9, 31, 20, 15)

const load = (ticketNumber, arrivedAt, more = {}) => ({ ticketNumber, arrivedAt, customer: 'Test Farm', wetTons: 20, moisturePct: 65, ...more })
const present = (loads, more = {}) =>
  M.presentHarvest({
    commodity: 'corn_silage',
    harvest: { loads, samples: [], holds: {}, excluded: {}, assign: {} },
    program: F.defaultSilageProgram(),
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 50 },
    contracts: [],
    growers: [{ id: 'g1', name: 'Test Farm', active: true }],
    fields: [],
    ...more,
  })

test('localDay gives the day on this clock and leaves a plain date alone', () => {
  assert.equal(EVENING.slice(0, 10), '2026-10-06', 'the saved time is the next day in UTC')
  assert.equal(F.localDay(EVENING), '2026-10-05')
  assert.equal(F.localDay('2026-10-05'), '2026-10-05')
  assert.equal(F.localDay('2026-10-05T19:30'), '2026-10-05')
  assert.equal(F.localDay(CHECK_TIME), '2026-10-31')
  for (const empty of ['', null, 'Oct 5, 7:30 PM']) assert.equal(F.localDay(empty), '')
  assert.equal(F.localWhen(EVENING).replace(/\s/g, ' '), 'Oct 5, 2026, 7:30 PM')
  assert.equal(F.localWhen(''), '')
})

test('loads at 9:00 AM and 7:30 PM are one harvest day everywhere', () => {
  const lines = present([load('9001', MORNING), load('9002', EVENING)]).lines
  assert.equal(M.summarize(lines).days, 1)
  const statement = M.commodityStatement(lines, { asOf: '2026-10-05' })
  assert.deepEqual([statement.first, statement.last, statement.days], ['2026-10-05', '2026-10-05', 1])
  assert.equal(F.campaignFromLines(lines).actualCampaignDays, 1)
  assert.equal(F.campaignFromLines(lines).lastLoadDate, '2026-10-05')
})

test('a statement with no date is made for today here', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: CHECK_TIME })
  assert.equal(M.commodityStatement([]).asOf, '2026-10-31')
  assert.equal(buildGrowerSummary({}).asOf, '2026-10-31')
})

test('the day a load is paid for is its local day', () => {
  const { lines } = present([load('9001', MORNING, { id: 'a' }), load('9002', EVENING, { id: 'b' })])
  const entries = QbIif.collectCommodityEntries({ commodity: 'corn_silage', lines, growers: [{ id: 'g1', name: 'Test Farm' }], contracts: [], include: { grower: true } })
  const dates = entries.flatMap((entry) => entry.payeeLoads || []).map((item) => item.date)
  assert.deepEqual(dates, ['2026-10-05', '2026-10-05'])
})

test('a paid load with no ticket number keeps the id its payment is recorded under', () => {
  const { lines } = present([load('', EVENING)])
  const entries = QbIif.collectCommodityEntries({ commodity: 'corn_silage', lines: lines.map((line) => ({ ...line, loadId: '', growerId: 'g1' })), growers: [{ id: 'g1', name: 'Test Farm' }], contracts: [] })
  const [paid] = entries.flatMap((entry) => entry.payeeLoads || [])
  assert.equal(paid.baseLoadId, 'no-ticket-2026-10-06-' + paid.tons)
  assert.equal(paid.date, '2026-10-05')
})

test('a load on the evening of December 31 belongs to that year', () => {
  assert.equal(M.yearOf({ arrivedAt: new Date(2026, 11, 31, 19, 30).toISOString() }), '2026')
  assert.equal(M.yearOf({}), '')
})

test('a hauling payment made in the evening reaches loads through that day', () => {
  const posted = { 'alfalfa_silage:hauler:t1': { settlementId: 'alfalfa_silage:hauler:t1', environment: 'sandbox', entryType: 'check', qboTxnId: '1', amount: 100, net: 100, postedAt: EVENING, txnDate: '2026-10-05' } }
  assert.equal(PaidHauling.paidOnGrowerTons({ posted }, 'alfalfa_silage').hauler.t1.through, '2026-10-05')
})

test('Dairy Analytics and the load walkthrough show local dates', () => {
  const ctx = { commodity: 'corn_silage', harvest: { loads: [load('9002', EVENING)], samples: [], holds: {}, excluded: {}, assign: {} }, program: F.defaultSilageProgram(), pricing: M.defaultPricing('corn_silage'), contracts: [], growers: [], fields: [] }
  const trace = T.traceCassLoad(ctx, '9002')
  assert.match(trace.subtitle.replace(/\s/g, ' '), /Oct 5, 2026, 7:30 PM/)
  assert.doesNotMatch(JSON.stringify(trace.inputs), /T\d\d:\d\d:\d\d\.\d{3}Z/)
  const cass = { harvests: { corn_silage: ctx.harvest }, pricing: { corn_silage: ctx.pricing }, programs: { corn_silage: ctx.program }, contracts: [], fields: [] }
  assert.deepEqual(Analytics.loadsOf('corn_silage', { cass, growers: [], programFor: () => ctx.program }).map((item) => item.day), ['2026-10-05'])
})

test('a season archived in the evening is named for that day', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: CHECK_TIME })
  const { manifest } = core.buildArchive({ commodities: ['corn_silage'], seasons: { corn_silage: { season: {}, summary: { count: 0, total: 0 } } }, hmc: {}, cass: {} })
  assert.equal(manifest.label, 'Season archive 2026-10-31')
  const { exportFileName } = require('./seasonIpc.cjs')
  assert.equal(exportFileName('Test season', F.localDay(manifest.createdAt)), 'HMC-Test-season-2026-10-31.hmcseason.json')
})

test('no screen, export name or archive name takes its day from UTC', () => {
  const root = path.join(__dirname, '..')
  const files = ['src/cass', 'src/season', 'src/harvest-day'].flatMap((dir) => fs.readdirSync(path.join(root, dir)).filter((name) => /\.(cjs|jsx?)$/.test(name)).map((name) => path.join(dir, name)))
  for (const file of [...files, 'electron/main.cjs', 'electron/seasonIpc.cjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /new Date\(\)\.toISOString\(\)\)?\.slice\(0, ?(4|10)\)/, file)
  }
  const html = fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8')
  for (const name of [html.match(/assets\/(main-[\w-]+\.js)/)[1], 'cass.js', 'season.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'dist/assets', name), 'utf8'), /new Date\(?\)?\.toISOString\(\)\.slice\(0, ?10\)/, name)
  }
})
