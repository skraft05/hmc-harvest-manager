'use strict'

/**
 * Which state assessment a load is charged, and which one a paid load keeps.
 * Settlements, checks and closed seasons are made by the app's own code, the way
 * the screens do it.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const States = require('../src/cass/cornCheckoffStates.cjs')
const Rules = require('../src/cass/assessmentRules.cjs')
const Report = require('../src/cass/cornCheckoffReport.cjs')
const Closed = require('../src/cass/closedSeasons.cjs')
const HmcSettled = require('../src/cass/hmcSettled.cjs')
const Entry = require('../src/cass/harvestDayEntry.cjs')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const M = require('../src/cass/cassMath.cjs')
const DC = require('../src/cass/dryCorn.cjs')

const REALM = 'R1'
const BU = 35.71
const near = (actual, expected, label = '') => assert.ok(Math.abs(actual - expected) <= 0.011, `${label} ${actual} is not ${expected}`)
const copy = (value) => JSON.parse(JSON.stringify(value))

/** 15.5% moisture needs no correction, so tons x 35.71 is the bushels. */
const hmcLoad = (id, tons, extra = {}) => ({ id, ticketNumber: `H${id}`, growerId: 'g1', contractId: 'c1', date: '2026-10-01', testedMoisture: 15.5, testedBushelWeight: 56, foreignMaterial: 1, deliveredTons: tons, ...extra })
const dryLoad = (ticketNumber, tons, extra = {}) => ({ ticketNumber, customer: 'Test Farm', arrivedAt: '2026-10-05T18:00:00.000Z', wetTons: tons, netLb: tons * 2000, moisturePct: 15.5, moistureSource: 'typed', ...extra })
/** 70% moisture is the 30% dry matter silage is paid at, so pay tons equal the scale tons. */
const silageLoad = (ticketNumber, tons, extra = {}) => dryLoad(ticketNumber, tons, { moisturePct: 70, ...extra })
const contractFor = (id, commodity, extra = {}) => ({ id, growerId: 'g1', commodity, name: id, harvestYear: '2026', contractDate: '2026-01-01', payoutDueDate: '2026-12-10', active: true, live: true, ...(commodity === 'dry_corn' ? { pricePerBu: 5, contractedBushels: 0 } : {}), ...extra })

/** One company's books. The rules read the profile, the loads and the CASS book from it, as they do from the stores. */
function company(t, state, { buyerUse = {}, loads = [], dry = [], silage = [], commodity = 'corn_silage', contract = {}, dryPricing } = {}) {
  const harvests = Object.fromEntries(M.CASS_IDS.map((id) => [id, { loads: [], samples: [], holds: {}, excluded: {}, assign: {}, fileNote: '', paths: null }]))
  harvests.dry_corn = { ...harvests.dry_corn, loads: dry, assign: Object.fromEntries(dry.map((load) => [load.ticketNumber, { contractId: 'd1' }])) }
  harvests[commodity] = { ...harvests[commodity], loads: silage, assign: Object.fromEntries(silage.map((load) => [load.ticketNumber, { contractId: 's1' }])) }
  const pricing = { dry_corn: M.defaultPricing('dry_corn'), corn_silage: M.defaultPricing('corn_silage'), small_grains_silage: M.defaultPricing('small_grains_silage') }
  for (const id of ['corn_silage', 'small_grains_silage']) pricing[id].growerPerPayTon = 50
  pricing.dry_corn.dryCorn.assessment = dryPricing || States.dryCornAssessmentDefaults(state)
  const b = {
    profile: { state, buyerUse },
    hmc: { growers: [{ id: 'g1', name: 'Test Grower', active: true }], contracts: [{ id: 'c1', growerId: 'g1', name: 'HMC', active: true, contractedBushels: 9000000, contractedTons: 200000, fields: [], tranches: [{ id: 't1', option: 'opt2_dec_2026', percentOfTons: 1, payoutDueDate: '2026-12-10', cmePrice: 4, basis: 0.2, setPricePerBu: 0 }] }], loads, truckUnits: [], truckingCompanies: [], dairySettings: {} },
    cass: { harvests, contracts: [contractFor('d1', 'dry_corn'), contractFor('s1', commodity, contract)], fields: [], pricing, programs: {}, choppers: [], packers: [], pileScales: [], closedSeasons: [], seasonIds: {}, quickbooksOnline: { environment: 'production', posted: {}, postedLoads: {} } },
  }
  States.bindStateGetter(() => b.profile.state)
  Rules.bindContext(() => ({ profile: b.profile, loads: b.hmc.loads, cass: b.cass }))
  t.after(() => {
    States.bindStateGetter(null)
    Rules.bindContext(null)
    States.setActiveState('CO')
  })
  return b
}

const linesOf = (b, commodity) => Closed.commodityInput(commodity, b.hmc, b.cass).lines
const lineOf = (b, commodity, ticket) => linesOf(b, commodity).find((line) => line.ticketNumber === ticket)
/** What is held from one High Moisture Corn load, as a positive number. */
const heldHmc = (load) => -Rules.hmcAssessment({ items: [{ load, bushels: load.deliveredTons * BU }], bushels: load.deliveredTons * BU, gross: () => 0 }) || 0
const heldDry = (b, ticket) => -lineOf(b, 'dry_corn', ticket).dryCorn.assessment || 0

let checks = 0
/** Records a check for `part` of what is still owed on each entry. A payment from before rules were kept has none. */
function pay(b, commodity, date, { isOld = false } = {}) {
  for (const entry of QbIif.collectCommodityEntries({ ...Closed.commodityInput(commodity, b.hmc, b.cass), trancheMode: 'tranche' }).filter((item) => item.role === 'grower')) {
    const qbo = b.cass.quickbooksOnline
    const due = QbOnline.buildEntryFromSelectedLoads(entry, null, qbo.postedLoads, REALM, qbo.posted)
    if (!due || !(due.net > 0)) continue
    checks += 1
    const loads = due.loads.map((load) => {
      const { assessment, ...rest } = load
      return isOld ? rest : { ...rest, assessment }
    })
    const record = { settlementId: entry.id, realmId: REALM, environment: 'production', entryType: 'check', qboTxnId: `T${checks}`, postedAt: `${date}T18:00:00.000Z`, txnDate: date, amount: due.net, payeeName: entry.payeeName, commodity, role: 'grower', loadIds: loads.map((load) => load.loadId), loads }
    b.cass.quickbooksOnline = { ...qbo, posted: QbOnline.recordPostedSettlement(qbo.posted, record), postedLoads: QbOnline.recordPostedLoads(qbo.postedLoads, record) }
  }
}

function markHmcPaid(b, paidDate) {
  b.hmc.loads = HmcSettled.settleLoads({ growerId: 'g1', contracts: b.hmc.contracts, loads: b.hmc.loads, bushelsOf: (load) => load.deliveredTons * BU, as: 'paid', paidDate, now: new Date(`${paidDate}T20:00:00Z`), assessmentOf: (load) => M.hmcLoadAssessment(load, b.hmc.contracts, {}, null) }).loads
}
const markDryPaid = (b, tickets, paidDate) => Entry.settleLoads(b.cass, tickets, { as: 'paid', paidDate, now: new Date(`${paidDate}T20:00:00Z`), growers: b.hmc.growers })
const reports = (b, extra) => Report.buildReports(b.hmc.growers, b.hmc.contracts, b.hmc.loads, { cass: b.cass, ...extra })

/* ---------- Wisconsin ---------- */

test('Wisconsin holds $0.005 a bushel on corn that is resold, on High Moisture Corn and Dry Corn', (t) => {
  const b = company(t, 'WI', { buyerUse: { hmc: 'resells', dry_corn: 'resells' }, loads: [hmcLoad('1', 100)], dry: [dryLoad('501', 100)] })
  near(heldHmc(b.hmc.loads[0]), 3571 * 0.005)
  near(heldDry(b, '501'), 3571 * 0.005)
  const line = lineOf(b, 'dry_corn', '501')
  near(line.growerAmount, line.dryCorn.grossPay - 3571 * 0.005)
})

test('Wisconsin holds nothing on corn fed to own livestock, and each commodity has its own answer', (t) => {
  const b = company(t, 'WI', { buyerUse: { hmc: 'feeds', dry_corn: 'resells' }, loads: [hmcLoad('1', 100)], dry: [dryLoad('501', 100)] })
  assert.equal(heldHmc(b.hmc.loads[0]), 0)
  near(heldDry(b, '501'), 3571 * 0.005)
  assert.match(Rules.useNote('hmc').text, /ATCP 143\.05\(2\)\(c\)/)
  assert.equal(States.rateHint(Rules.companyConfig()), 'Not held: own feed')
  b.profile.buyerUse = { hmc: 'both', dry_corn: 'feeds' }
  near(heldHmc(b.hmc.loads[0]), 3571 * 0.005, 'both is charged in full')
  assert.equal(heldDry(b, '501'), 0)
})

test('Wisconsin keeps today’s $0.001 and shows a reminder until the question is answered', (t) => {
  const b = company(t, 'WI', { loads: [hmcLoad('1', 100)], dry: [dryLoad('501', 100)] })
  near(heldHmc(b.hmc.loads[0]), 3.57)
  near(heldDry(b, '501'), 3.57)
  assert.deepEqual(Rules.unanswered().map((item) => item.id), ['hmc', 'dry_corn'])
  const note = Rules.useNote('hmc')
  assert.equal(note.tone, 'warn')
  assert.match(note.text, /\$0\.001 \/ bu/)
  b.profile.buyerUse = { hmc: 'resells', dry_corn: 'feeds' }
  assert.deepEqual(Rules.unanswered(), [])
})

/* ---------- Iowa, Indiana, North Dakota ---------- */

test('Iowa holds nothing on own feed and the full rate on corn that is resold', (t) => {
  const b = company(t, 'IA', { buyerUse: { hmc: 'feeds', dry_corn: 'resells' }, loads: [hmcLoad('1', 100)], dry: [dryLoad('501', 100)] })
  assert.equal(heldHmc(b.hmc.loads[0]), 0)
  near(heldDry(b, '501'), 35.71)
  assert.match(Rules.useNote('hmc').text, /185C\.1\(8\)/)
})

test('Indiana holds nothing on the first 100,000 bushels of own feed a year, then $0.005 on the later ones', (t) => {
  const loads = [hmcLoad('1', 2000, { date: '2026-09-01' }), hmcLoad('2', 1000, { date: '2026-09-02' }), hmcLoad('3', 100, { date: '2026-09-03' }), hmcLoad('4', 100, { date: '2027-01-02' })]
  const b = company(t, 'IN', { buyerUse: { hmc: 'feeds', dry_corn: 'feeds' }, loads })
  assert.equal(heldHmc(loads[0]), 0)
  near(heldHmc(loads[1]), (3000 * BU - 100000) * 0.005, 'only the bushels over')
  near(heldHmc(loads[2]), 100 * BU * 0.005)
  assert.equal(heldHmc(loads[3]), 0, 'a new year starts again')
  near(Rules.ownFeedBushels(2026), 3100 * BU)
  const note = Rules.useNote('hmc').text
  assert.match(note, /exemption/i)
  assert.match(note, /15-15-12/)
  b.profile.buyerUse = { hmc: 'resells' }
  near(heldHmc(loads[0]), 2000 * BU * 0.005)
})

test('Indiana counts High Moisture Corn and Dry Corn together, and the report has only the charged bushels', (t) => {
  const b = company(t, 'IN', { buyerUse: { hmc: 'feeds', dry_corn: 'feeds' }, loads: [hmcLoad('1', 2700, { date: '2026-09-01' })], dry: [dryLoad('501', 200)] })
  const over = 2900 * BU - 100000
  near(heldDry(b, '501'), over * 0.005)
  markHmcPaid(b, '2026-12-10')
  markDryPaid(b, ['501'], '2026-12-10')
  const [report] = reports(b)
  assert.equal(report.rows.length, 1)
  near(report.totalBushels, over)
  near(report.totalAssessment, over * 0.005)
})

test('North Dakota holds nothing on own feed and says the grower pays the state', (t) => {
  const b = company(t, 'ND', { buyerUse: { hmc: 'feeds' }, loads: [hmcLoad('1', 100)] })
  assert.equal(heldHmc(b.hmc.loads[0]), 0)
  const note = Rules.useNote('hmc')
  assert.equal(note.tone, 'warn')
  assert.match(note.text, /grower/i)
  assert.match(note.text, /4\.1-04/)
  b.profile.buyerUse = { hmc: 'resells' }
  near(heldHmc(b.hmc.loads[0]), 3571 * States.getStateConfig('ND').ratePerBu)
})

test('the states to ask keep the full rate for own feed and say to ask the board', (t) => {
  for (const state of ['IL', 'MN', 'SD', 'MI', 'CO']) {
    const b = company(t, state, { buyerUse: { hmc: 'feeds' }, loads: [hmcLoad('1', 100)] })
    const cfg = States.getStateConfig(state)
    near(heldHmc(b.hmc.loads[0]), 3571 * cfg.ratePerBu, state)
    assert.match(Rules.useNote('hmc').text, /still held\. Ask the /, state)
    assert.deepEqual(Rules.unanswered(), [], `${state} has nothing to answer`)
  }
})

/* ---------- paid loads ---------- */

test('a load marked paid before rules were kept stays at the old rate after the answer, and the filed month keeps its total', (t) => {
  const b = company(t, 'WI', { loads: [hmcLoad('1', 100), hmcLoad('2', 100)], dry: [dryLoad('501', 100), dryLoad('502', 100)], dryPricing: { enabled: true, perBu: 0.001 } })
  Object.assign(b.hmc.loads[0], { settled: true, settledAs: 'paid', settledAt: '2026-11-10T20:00:00Z', paidDate: '2026-11-10' })
  Object.assign(b.cass.harvests.dry_corn.assign['501'], { settled: true, settledAs: 'paid', settledAt: '2026-11-10T20:00:00Z', paidDate: '2026-11-10' })
  const before = reports(b)
  near(before[0].totalAssessment, 7.14)
  b.profile.buyerUse = { hmc: 'resells', dry_corn: 'resells' }
  near(heldHmc(b.hmc.loads[0]), 3.57)
  near(heldDry(b, '501'), 3.57)
  near(heldHmc(b.hmc.loads[1]), 17.86)
  near(heldDry(b, '502'), 17.86)
  assert.deepEqual(reports(b), before)
  b.profile.buyerUse = { hmc: 'feeds', dry_corn: 'feeds' }
  near(heldHmc(b.hmc.loads[0]), 3.57)
  assert.deepEqual(reports(b), before)
})

test('a payment keeps the rule and the amount it was figured with', (t) => {
  const b = company(t, 'WI', { buyerUse: { hmc: 'resells', dry_corn: 'resells' }, loads: [hmcLoad('1', 100)], dry: [dryLoad('501', 100)] })
  pay(b, 'hmc', '2026-12-10')
  pay(b, 'dry_corn', '2026-12-10')
  const kept = Object.values(b.cass.quickbooksOnline.postedLoads).map((record) => (record.payments?.[0] || record).assessment)
  assert.equal(kept.length, 2)
  for (const rule of kept) {
    assert.deepEqual([rule.state, rule.per, rule.rate, rule.units, rule.amount], ['WI', 'bu', 0.005, 3571, 17.85])
  }
  const filed = reports(b)
  near(filed[0].totalAssessment, 35.71)
  assert.equal(filed[0].rateLabel, '$0.005 / bu (1/2¢)')
  b.profile.buyerUse = { hmc: 'feeds', dry_corn: 'feeds' }
  near(heldHmc(b.hmc.loads[0]), 17.86)
  near(heldDry(b, '501'), 17.86)
  assert.deepEqual(reports(b), filed)
})

test('a load part paid before rules were kept finishes at the old rate', (t) => {
  const b = company(t, 'WI', { loads: [hmcLoad('1', 100)] })
  const [contract] = b.hmc.contracts
  const [tranche] = contract.tranches
  contract.tranches = [{ ...tranche, percentOfTons: 0.5 }, { ...tranche, id: 't2', percentOfTons: 0.5, payoutDueDate: '2027-07-15' }]
  const [first] = QbIif.collectCommodityEntries({ ...Closed.commodityInput('hmc', b.hmc, b.cass), trancheMode: 'tranche' }).sort((x, y) => x.dueDate.localeCompare(y.dueDate))
  const record = { settlementId: first.id, realmId: REALM, environment: 'production', entryType: 'check', qboTxnId: 'OLD1', postedAt: '2026-12-10T18:00:00.000Z', txnDate: '2026-12-10', amount: first.net, payeeName: first.payeeName, commodity: 'hmc', role: 'grower', loadIds: first.loads.map((load) => load.loadId), loads: first.loads.map(({ assessment: _none, ...load }) => load) }
  const qbo = b.cass.quickbooksOnline
  b.cass.quickbooksOnline = { ...qbo, posted: QbOnline.recordPostedSettlement(qbo.posted, record), postedLoads: QbOnline.recordPostedLoads(qbo.postedLoads, record) }
  b.profile.buyerUse = { hmc: 'resells' }
  near(heldHmc(b.hmc.loads[0]), 3.57)
  pay(b, 'hmc', '2027-07-15')
  const all = reports(b)
  assert.deepEqual(all.map((report) => report.totalAssessment), [1.79, 1.79])
})

test('a paid load keeps its rule after its season is closed', (t) => {
  const b = company(t, 'WI', { buyerUse: { dry_corn: 'resells' }, dry: [dryLoad('501', 100)] })
  markDryPaid(b, ['501'], '2026-12-10')
  const filed = reports(b)
  const { season } = Closed.closeSeason({ commodity: 'dry_corn', ...b, connection: { connected: true, realmId: REALM }, now: new Date('2027-01-05T12:00:00Z') })
  b.cass.closedSeasons = Closed.normalizeClosedSeasons(copy([season]))
  b.cass.harvests.dry_corn = { ...b.cass.harvests.dry_corn, loads: [], assign: {} }
  b.profile.buyerUse = { dry_corn: 'feeds' }
  assert.deepEqual(reports(b), filed)
  near(filed[0].totalAssessment, 17.86)
})

test('unsettling a load lets go of its rule', (t) => {
  const b = company(t, 'WI', { buyerUse: { hmc: 'resells', dry_corn: 'resells' }, loads: [hmcLoad('1', 100)], dry: [dryLoad('501', 100)] })
  markHmcPaid(b, '2026-12-10')
  markDryPaid(b, ['501'], '2026-12-10')
  assert.equal(b.hmc.loads[0].paidAssessment.amount, 17.85)
  assert.equal(b.cass.harvests.dry_corn.assign['501'].paidAssessment.amount, 17.85)
  b.hmc.loads = HmcSettled.unsettleLoads(b.hmc.loads, [b.hmc.loads[0].ticketNumber]).loads
  Entry.unsettleLoads(b.cass, ['501'])
  assert.equal('paidAssessment' in b.hmc.loads[0], false)
  assert.equal('paidAssessment' in b.cass.harvests.dry_corn.assign['501'], false)
  b.profile.buyerUse = { hmc: 'feeds', dry_corn: 'feeds' }
  assert.equal(heldHmc(b.hmc.loads[0]), 0)
  assert.equal(heldDry(b, '501'), 0)
})

test('finalizing a load does not lock its assessment, because nothing was paid', (t) => {
  const b = company(t, 'WI', { loads: [hmcLoad('1', 100, { settled: true, settledAs: 'finalized' })] })
  b.profile.buyerUse = { hmc: 'resells' }
  near(heldHmc(b.hmc.loads[0]), 17.86)
})

test('a company that moves to another state keeps its paid loads on the old state’s report', (t) => {
  const b = company(t, 'WI', { loads: [hmcLoad('1', 100, { settled: true, settledAs: 'paid', settledAt: '2026-11-10T20:00:00Z', paidDate: '2026-11-10' }), hmcLoad('2', 100)] })
  const legacy = Rules.legacyToKeep({ profile: b.profile, loads: b.hmc.loads, cass: b.cass })
  assert.equal(legacy.state, 'WI')
  Object.assign(b.profile, { state: 'CO', legacyAssessment: legacy })
  assert.equal(Rules.legacyToKeep({ profile: b.profile, loads: b.hmc.loads, cass: b.cass }), null, 'kept once')
  near(heldHmc(b.hmc.loads[0]), 3.57)
  near(heldHmc(b.hmc.loads[1]), 35.71)
  markHmcPaid(b, '2026-12-10')
  assert.deepEqual(reports(b).map((report) => [report.monthKey, report.stateCode, report.totalAssessment]), [['2026-11-WI', 'WI', 3.57], ['2026-12', 'CO', 35.71]])
})

/* ---------- Texas silage ---------- */

test('Texas holds $0.148 a delivered ton on corn silage, fed or not, and it stays a cost of the feed', (t) => {
  const b = company(t, 'TX', { buyerUse: { hmc: 'feeds' }, silage: [silageLoad('701', 40, { moisturePct: 75 })] })
  const line = lineOf(b, 'corn_silage', '701')
  assert.ok(line.payTons < 40, 'paid on fewer tons than it weighed')
  assert.equal(line.silageAssessment, 5.92)
  near(line.growerAmount, line.growerGross - 5.92)
  const totals = M.summarize([line])
  near(totals.allIn, line.growerGross + totals.pgcil)
  const sheet = M.settlementFor('grower', 'g1', [line], { commodity: 'corn_silage' })
  assert.equal(sheet.silageAssessment, 5.92)
  near(sheet.net, line.growerGross - 5.92)
})

test('Texas corn silage has a monthly report of its own, in tons', (t) => {
  const b = company(t, 'TX', { loads: [hmcLoad('1', 100)], silage: [silageLoad('701', 40), silageLoad('702', 60)] })
  pay(b, 'corn_silage', '2026-12-10')
  pay(b, 'hmc', '2026-12-10')
  const [corn, silage] = reports(b)
  assert.deepEqual([corn.monthKey, corn.units, corn.totalAssessment], ['2026-12', 'bu', 71.42])
  assert.deepEqual([silage.monthKey, silage.units, silage.totalBushels, silage.totalAssessment], ['2026-12-corn-silage', 'ton', 100, 14.8])
  const html = Report.renderReportHtml(silage, { name: 'Test Dairy' })
  assert.match(html, /TEXAS CORN SILAGE ASSESSMENT REPORT/)
  assert.match(html, /# Tons Purchased/)
  assert.match(html, /\$0\.148 \/ ton/)
  assert.doesNotMatch(html, /Bushels/)
  assert.doesNotMatch(Report.renderReportHtml(corn, {}), /# Tons/)
})

test('Texas silage paid before the change keeps its amount and is not on a report', (t) => {
  const b = company(t, 'TX', { silage: [silageLoad('701', 40), silageLoad('702', 60)] })
  const state = b.profile.state
  b.profile.state = 'AZ'
  const gross = lineOf(b, 'corn_silage', '701').growerAmount
  b.cass.harvests.corn_silage.loads.pop()
  pay(b, 'corn_silage', '2026-12-10', { isOld: true })
  b.profile.state = state
  b.cass.harvests.corn_silage.loads.push(silageLoad('702', 60))
  assert.equal(lineOf(b, 'corn_silage', '701').growerAmount, gross)
  assert.equal(lineOf(b, 'corn_silage', '702').silageAssessment, 8.88)
  assert.deepEqual(reports(b), [])
})

test('Texas silage hauled before the assessment began is not charged', (t) => {
  const b = company(t, 'TX', { silage: [silageLoad('701', 40, { arrivedAt: '2024-05-31T18:00:00.000Z' })] })
  assert.equal(lineOf(b, 'corn_silage', '701').silageAssessment, undefined)
})

test('Texas holds $0.16 a ton on wheat silage since April 1, 2026, and on no other small grain', (t) => {
  const charged = (crop, arrivedAt = '2026-04-15T18:00:00.000Z') => {
    const b = company(t, 'TX', { commodity: 'small_grains_silage', contract: { crop }, silage: [silageLoad('801', 50, { arrivedAt })] })
    return [lineOf(b, 'small_grains_silage', '801').silageAssessment, b]
  }
  assert.equal(charged('Wheat')[0], 8)
  assert.equal(charged('Wheat', '2026-03-31T18:00:00.000Z')[0], undefined)
  for (const crop of ['Triticale', 'Rye', 'Barley', 'Wheat / triticale', '']) assert.equal(charged(crop)[0], undefined, crop)
  const again = charged('Winter wheat')[1]
  pay(again, 'small_grains_silage', '2026-05-10')
  const [report] = reports(again)
  assert.deepEqual([report.monthKey, report.totalAssessment], ['2026-05-small-grains-silage', 8])
  assert.match(Report.renderReportHtml(report, {}), /Texas Wheat Producers Board/)
})

test('no other state charges silage, and sorghum silage is only noted', (t) => {
  for (const state of ['WI', 'CO', 'KS', 'AZ']) {
    const b = company(t, state, { silage: [silageLoad('701', 40)] })
    assert.equal(lineOf(b, 'corn_silage', '701').silageAssessment, undefined, state)
  }
  assert.match(Rules.SORGHUM_NOTE, /not held/)
})

/* ---------- Dry Corn settings ---------- */

test('a Dry Corn rate that equals the old state default follows the state, and a typed one is left alone', (t) => {
  const answered = { buyerUse: { dry_corn: 'resells' }, dry: [dryLoad('501', 100)] }
  near(heldDry(company(t, 'WI', { ...answered, dryPricing: { enabled: true, perBu: 0.001 } }), '501'), 17.86)
  assert.equal(Rules.customRateNote({ enabled: true, perBu: 0.001 }, 'WI'), '')
  near(heldDry(company(t, 'WI', { ...answered, dryPricing: { enabled: true, perBu: 0.003 } }), '501'), 10.71)
  assert.match(Rules.customRateNote({ enabled: true, perBu: 0.003 }, 'WI'), /set by hand, so it was not changed\. The Wisconsin rate on file is \$0\.005/)
  near(heldDry(company(t, 'WI', { ...answered, dryPricing: { enabled: true, perBu: 0.005, source: 'custom' }, buyerUse: { dry_corn: 'feeds' } }), '501'), 17.86, 'typed wins over the answer')
  assert.equal(heldDry(company(t, 'WI', { ...answered, dryPricing: { enabled: false, perBu: 0.001 } }), '501'), 0)
  assert.match(Rules.customRateNote({ enabled: false, perBu: 0.001 }, 'WI'), /turned off/)
})

test('Dry Corn settings keep whether the rate is the state’s or typed', () => {
  assert.equal(DC.normalizeSettings({ assessment: { enabled: true, perBu: 0.005, source: 'state' } }).assessment.source, 'state')
  assert.equal('source' in DC.normalizeSettings({ assessment: { enabled: true, perBu: 0.005 } }).assessment, false)
})

test('a saved paid Dry Corn load opened on Harvest Day shows what it was paid at', (t) => {
  const b = company(t, 'WI', { dry: [dryLoad('501', 100)] })
  markDryPaid(b, ['501'], '2026-12-10')
  b.profile.buyerUse = { dry_corn: 'resells' }
  const settings = M.normalizePricing('dry_corn', b.cass.pricing.dry_corn).dryCorn
  const input = { testedMoisture: 15.5, deliveredTons: 100, contractPricePerBu: 5 }
  near(Entry.calculate(input, settings).coloradoCornAssessment, -17.86)
  near(Entry.calculate(input, settings, null, lineOf(b, 'dry_corn', '501')).coloradoCornAssessment, -3.57)
})

/* ---------- labels and sources ---------- */

test('labels: Kentucky is on the net price, and no text outside Colorado says Colorado', (t) => {
  assert.match(States.getStateConfig('KY').rateLabel + States.getStateConfig('KY').appliesTo, /net/i)
  assert.doesNotMatch(States.getStateConfig('KY').rateLabel, /gross/i)
  const b = company(t, 'WI', { buyerUse: { dry_corn: 'resells' }, dry: [dryLoad('501', 100)] })
  const pricing = M.normalizePricing('dry_corn', b.cass.pricing.dry_corn)
  const words = JSON.stringify(M.dryCornCalcForLine(lineOf(b, 'dry_corn', '501'), pricing).steps)
  assert.doesNotMatch(words, /Colorado|CCA/)
  assert.doesNotMatch(DC.validateSettings({ ...DC.defaultSettings(), assessment: { enabled: true, perBu: 'x' } }).errors.join(' '), /Colorado/)
})

test('the Colorado form takes its cent from the rate on file', (t) => {
  const b = company(t, 'CO', { loads: [hmcLoad('1', 100)] })
  markHmcPaid(b, '2026-12-10')
  const html = Report.renderReportHtml(reports(b)[0], {})
  assert.equal(html.split('one cent per bushel').length - 1, 2)
  assert.equal(States.centsPerBushelText(0.01), 'one cent per bushel')
  assert.notEqual(States.centsPerBushelText(0.02), 'one cent per bushel')
})

test('every state without an assessment has a source or says it is not confirmed', () => {
  const none = States.listStates().filter((state) => state.code !== 'NONE' && !state.hasAssessment)
  assert.ok(none.length > 20)
  for (const state of none) {
    assert.ok(['official', 'not_confirmed'].includes(state.sourceStatus), state.code)
    if (state.sourceStatus === 'not_confirmed') assert.match(state.notes, /Not confirmed by an official source/, state.code)
  }
})

test('every own-feed rule has a citation, a link and a note', () => {
  for (const code of ['WI', 'IA', 'IN', 'ND', 'IL', 'MN', 'SD', 'MI', 'CO']) {
    const { ownFeed } = States.getStateConfig(code)
    assert.ok(ownFeed.citation && ownFeed.note, code)
    assert.match(ownFeed.url, /^https:\/\//, code)
  }
})

/* ---------- the shipped main bundle ---------- */

test('the shipped High Moisture Corn math charges each load its own rule', async (t) => {
  if (!globalThis.document) globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) }
  const assets = path.join(__dirname, '../dist/assets')
  const main = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)[1]
  const text = fs.readFileSync(path.join(assets, main), 'utf8')
  const chunk = text.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  assert.doesNotMatch(text, /\$0\.01\/bu|\$0\.01 \/ corrected bu/)
  const api = await import(pathToFileURL(path.join(assets, chunk)).href)
  const name = text.match(/checkoff\.buildReports\(e,t,n,\{calculateLoad:(\w+),/)[1]
  const imports = text.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1].split(',').map((pair) => pair.trim().split(' as '))
  const calculateLoad = api[imports.find(([, local]) => local === name)[0]]
  const b = company(t, 'WI', { buyerUse: { hmc: 'resells' }, loads: [hmcLoad('1', 100, { settledAs: 'paid', settled: true, paidDate: '2026-11-10' }), hmcLoad('2', 100)] })
  const was = globalThis.HmcCass
  globalThis.HmcCass = { checkoff: { ...States, getActiveConfig: Rules.companyConfig, hmcAssessment: Rules.hmcAssessment } }
  t.after(() => { globalThis.HmcCass = was })
  const held = (load) => M.hmcLoadAssessment(load, b.hmc.contracts, {}, calculateLoad).amount
  assert.deepEqual(b.hmc.loads.map(held), [3.57, 17.85])
  const figured = (load) => calculateLoad({ testedBushelWeight: 56, testedMoisture: 15.5, foreignMaterial: 1, deliveredTons: 100, tranches: b.hmc.contracts[0].tranches, contractPricePerBu: 4.2, assessmentLoad: load }).coloradoCornAssessment
  near(figured(b.hmc.loads[0]), -3.57)
  near(figured(b.hmc.loads[1]), -17.86)
  near(figured(undefined), -17.86, 'a load being typed in')
})

test('the main window names no state’s assessment in texts every state sees', () => {
  const assets = path.join(__dirname, '../dist/assets')
  const main = fs.readFileSync(path.join(assets, fs.readFileSync(path.join(assets, '../index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
  for (const text of ['and monthly Colorado Corn Assessment (CARF) forms', 'sent to the Colorado Corn Promotion Council. It is not your cost', '`CCA purchaser information', '[`CCA `,q(V.cca)', '$0.01/bu)', '−$0.01 / corrected bu']) assert.ok(!main.includes(text), text)
})
