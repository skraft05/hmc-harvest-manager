/**
 * Haylage and small grains: growers are paid at 12% moisture, truckers and
 * choppers at 30%. Loads already paid on the 12% tons keep what was paid.
 *
 * node --test app-work/electron/haulMoisture.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const T = require('../src/cass/auditTrace.cjs')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const Recovery = require('../src/cass/quickbooksRecovery.cjs')
const Closed = require('../src/cass/closedSeasons.cjs')
const Paid = require('../src/cass/paidHauling.cjs')
const { settleHarvestLoad } = require('./silageSettlement.cjs')

const { F } = M
const HAY = ['alfalfa_silage', 'small_grains_silage']
const REALM = 'realm-1'
const near = (actual, expected, tolerance = 0.0005) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`)
const load = (ticket, day, extra = {}) => ({ ticketNumber: String(ticket), customer: 'Sample Farm', truckNumber: '7', wetTons: 25, moisturePct: 50, dryMatterPct: 50, arrivedAt: `2026-05-${day}T15:00:00.000Z`, ...extra })

function book(commodity, loads, { program = {}, rates, split, online, choppers } = {}) {
  const harvest = {
    loads,
    samples: [],
    assign: Object.fromEntries(loads.map((row) => [row.ticketNumber, { fieldId: 'f1', chopperId: 'chop', truckingCompanyId: 'haul' }])),
    chopperSplit: split || {},
  }
  const cass = {
    harvests: { [commodity]: harvest },
    programs: {
      [commodity]: {
        ...F.defaultSilageProgram(),
        trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 4, straightTonRate: 0, perMile: 0, flatPerLoad: 0 },
        fuelSurcharge: { basis: 'none', rate: 0 },
        ...program,
      },
    },
    pricing: { [commodity]: { ...M.defaultPricing(commodity), growerPerPayTon: 100 } },
    contracts: [{ id: 'c1', growerId: 'g1', commodity, scaleNames: 'Sample Farm', active: true }],
    fields: [{ id: 'f1', name: 'North 40', acres: 40, milesManual: 10 }],
    choppers: choppers || [{ id: 'chop', name: 'Sample Chopping', operatorType: 'custom', rates: { [commodity]: rates || { chopping: { basis: 'adjusted_ton', rate: 10 } } } }],
    quickbooksOnline: QbOnline.normalizeQbOnlineState(online || {}),
  }
  const hmc = { growers: [{ id: 'g1', name: 'Sample Farm' }], truckingCompanies: [{ id: 'haul', name: 'Sample Hauling' }], truckUnits: [] }
  return { commodity, cass, hmc }
}

const context = ({ commodity, cass, hmc }) => ({
  commodity,
  harvest: Paid.withPaidHauling(cass.harvests[commodity], cass.quickbooksOnline, commodity),
  program: F.normalizeProgram(cass.programs[commodity]),
  pricing: cass.pricing[commodity],
  contracts: cass.contracts,
  fields: cass.fields,
  choppers: cass.choppers,
  ...hmc,
})
const settle = (b, kind, id) => M.settlementFor(kind, id, M.presentHarvest(context(b)).lines, { commodity: b.commodity })
const entry = (b, role, id) =>
  QbIif.collectCommodityEntries({ commodity: b.commodity, lines: M.presentHarvest(context(b)).lines, contracts: b.cass.contracts, growers: b.hmc.growers, choppers: b.cass.choppers, truckingCompanies: b.hmc.truckingCompanies })
    .find((item) => item.id === `${b.commodity}:${role}:${id}`)

/** A payment the app recorded before truckers and choppers had their own tons, or after with `marked`. */
function pay(b, role, id, amount, { day = '10', txn = `${role}-${day}`, marked, ...extra } = {}) {
  b.cass.quickbooksOnline.posted = QbOnline.recordPostedSettlement(b.cass.quickbooksOnline.posted, {
    settlementId: `${b.commodity}:${role}:${id}`, realmId: REALM, environment: b.cass.quickbooksOnline.environment, entryType: 'check', qboTxnId: txn,
    postedAt: `2026-05-${day}T18:00:00.000Z`, txnDate: `2026-05-${day}`, amount, ...(marked ? { payMoisturePct: 30 } : {}), ...extra,
  })
}
const balance = (b, role, id) => QbOnline.computeSettlementBalance(b.cass.quickbooksOnline.posted, entry(b, role, id), REALM)

function reconciles(b) {
  const ctx = context(b)
  for (const line of M.presentHarvest(ctx).lines) {
    assert.deepEqual(T.traceCassLoad(ctx, line.ticketNumber).steps.filter((step) => !step.ok).map((step) => step.title), [], `the walkthrough of ${line.ticketNumber} reconciles`)
  }
}

for (const commodity of HAY) {
  test(`${commodity}: a 25-ton load at 50% moisture pays the grower on 14.205 tons and the trucker and chopper on 17.857`, () => {
    const b = book(commodity, [load(1, '05')])
    const grower = settle(b, 'grower', 'g1')
    near(grower.totals.payTons, 14.205)
    assert.equal(grower.net, 1420.45)
    const chopper = settle(b, 'chopper', 'chop')
    near(chopper.totals.payTons, 17.857)
    assert.equal(chopper.net, 178.57)
    const hauler = settle(b, 'trucking', 'haul')
    near(hauler.totals.payTons, 17.857)
    near(hauler.trucks[0].totals.payTons, 17.857)
    assert.equal(hauler.net, 71.43)
    near(settle(b, 'truck', '7').totals.payTons, 17.857)
    assert.equal(M.workTonsNote('trucking', hauler.lines), '30% moisture')
    assert.equal(M.workTonsNote('grower', grower.lines), '')
    reconciles(b)
  })
}

test('corn and sorghum silage keep one ton for everyone', () => {
  for (const commodity of ['corn_silage', 'sorghum_silage']) {
    const b = book(commodity, [load(1, '05')])
    for (const [kind, id] of [['grower', 'g1'], ['chopper', 'chop'], ['trucking', 'haul']]) near(settle(b, kind, id).totals.payTons, 25 * (50 / 30))
    assert.equal(settle(b, 'chopper', 'chop').net, 416.67)
    assert.equal(settle(b, 'trucking', 'haul').net, 166.67)
    assert.equal(entry(b, 'hauler', 'haul').payMoisturePct, undefined)
    pay(b, 'hauler', 'haul', 100)
    assert.equal(Paid.paidOnGrowerTons(b.cass.quickbooksOnline, commodity), null)
    reconciles(b)
  }
})

test('only rates per pay ton move: wet-ton, per-mile, per-acre and per-load rates and the dairy costs do not', () => {
  const rest = { packing: { dollarsPerTon: 2 }, extras: [{ id: 'x', name: 'Tarp', method: 'adjusted_ton', rate: 1 }] }
  const line = (program, rates) => M.presentHarvest(context(book('alfalfa_silage', [load(1, '05')], { program: { ...rest, ...program }, rates }))).lines[0].pgcil
  const acre = line({ trucking: { mode: 'straight_ton_miles', straightTonRate: 2, perMile: 3 }, fuelSurcharge: { basis: 'mile', rate: 1 } }, { chopping: { basis: 'acre', rate: 20 }, swathing: { basis: 'straight_ton', rate: 1 } })
  assert.deepEqual([acre.chopping, acre.swathing, acre.trucking, acre.fuelSurcharge, acre.other], [800, 25, 80, 10, 14.2])
  assert.equal(line({ trucking: { mode: 'flat_load', flatPerLoad: 90 } }).trucking, 90)
  const tons = line({ trucking: { mode: 'adjusted_ton_miles', adjustedTonRate: 4, perMile: 3 }, fuelSurcharge: { basis: 'adjusted_ton', rate: 1 } }, { chopping: { basis: 'adjusted_ton', rate: 10 }, swathing: { basis: 'adjusted_ton', rate: 2 }, merging: { basis: 'adjusted_ton', rate: 1 } })
  assert.deepEqual([tons.chopping, tons.swathing, tons.merging, tons.trucking, tons.fuelSurcharge, tons.other], [178.57, 35.71, 17.86, 101.43, 17.86, 14.2])
  assert.equal(tons.packing, acre.packing)
})

test('loads already paid keep their amount, and loads that came later are figured at 30%', () => {
  const b = book('alfalfa_silage', [load(1, '05'), load(2, '06'), load(3, '20')])
  // What the app paid for loads 1 and 2: 2 × 14.205 tons.
  pay(b, 'chopper', 'chop', 284.1)
  const present = M.presentHarvest(context(b))
  assert.deepEqual(present.lines.map((line) => line.pgcil.chopping), [142.05, 142.05, 178.57])
  assert.deepEqual(present.lines.map((line) => line.pgcil.trucking), [71.43, 71.43, 71.43], 'the hauler was not paid, so every load refigures')
  assert.equal(M.workTonsNote('chopper', settle(b, 'chopper', 'chop').lines), '30% moisture, 2 already paid at 12%')
  reconciles(b)

  const owed = balance(b, 'chopper', 'chop')
  assert.deepEqual([owed.status, owed.toPost], ['delta', 178.57])
  pay(b, 'chopper', 'chop', owed.toPost, { day: '25', marked: true })
  assert.equal(balance(b, 'chopper', 'chop').status, 'posted')
  assert.deepEqual(M.presentHarvest(context(b)).lines.map((line) => line.pgcil.chopping), [142.05, 142.05, 178.57])
})

test('a grower paid in full keeps their price, and the chopper is still figured on their own tons', () => {
  for (const commodity of HAY) {
    const b = book(commodity, [load(1, '05')])
    b.cass.contracts[0].pricePerPayTon = 120
    b.cass.harvests[commodity].paid = { 1: { rate: 90, tons: 14.2045, net: 1278.41 } }
    const amounts = () => [settle(b, 'grower', 'g1').net, settle(b, 'chopper', 'chop').net]
    assert.deepEqual(amounts(), [1278.41, 178.57])
    pay(b, 'chopper', 'chop', 142.05)
    assert.deepEqual(amounts(), [1278.41, 142.05])
    reconciles(b)
  }
})

test('a fully paid settlement stays paid with nothing more owed, fees and fuel included', () => {
  const b = book('small_grains_silage', [load(1, '05'), load(2, '06')])
  b.hmc.truckingCompanies[0].fuelUse = { small_grains_silage: { clearGallons: 10, clearPricePerGallon: 4, mobilizationFee: 150 } }
  pay(b, 'hauler', 'haul', M.money(2 * 56.82 + 150 - 40))
  assert.equal(balance(b, 'hauler', 'haul').status, 'posted')
  assert.equal(entry(b, 'hauler', 'haul').payMoisturePct, 30)
})

test('a payment covers only whole loads that arrived by the day it was made, and only in its own QuickBooks setting', () => {
  const late = book('alfalfa_silage', [load(1, '20')])
  pay(late, 'chopper', 'chop', 142.05, { day: '10' })
  assert.equal(M.presentHarvest(context(late)).lines[0].pgcil.chopping, 178.57)
  const part = book('alfalfa_silage', [load(1, '05'), load(2, '06')])
  pay(part, 'chopper', 'chop', 200)
  assert.deepEqual(M.presentHarvest(context(part)).lines.map((line) => line.pgcil.chopping), [142.05, 178.57])
  const practice = book('alfalfa_silage', [load(1, '05')])
  pay(practice, 'chopper', 'chop', 142.05, { environment: 'production' })
  practice.cass.quickbooksOnline.environment = 'sandbox'
  assert.equal(M.presentHarvest(context(practice)).lines[0].pgcil.chopping, 178.57)
})

test('a bill made before the change stays on its tons when its payment is finished after it', () => {
  const b = book('alfalfa_silage', [load(1, '05')])
  const bill = { entryType: 'bill', qboBillId: 'bill-1' }
  pay(b, 'chopper', 'chop', 142.05, { ...bill, txn: 'bill-1', partial: true })
  assert.equal(M.presentHarvest(context(b)).lines[0].pgcil.chopping, 142.05)
  pay(b, 'chopper', 'chop', 142.05, { ...bill, txn: 'bp-1', qboBillPaymentId: 'bp-1', day: '12', marked: true })
  assert.equal(balance(b, 'chopper', 'chop').status, 'posted')
  assert.equal(M.presentHarvest(context(b)).lines[0].pgcil.chopping, 142.05)
})

test('a payment read back from QuickBooks keeps the tons it was figured on', () => {
  const now = Date.now()
  const day = (back) => new Date(now - back * 86400000).toISOString()
  const found = (amount, memoOf) => {
    const b = book('alfalfa_silage', [load(1, '05', { arrivedAt: day(8) })])
    const mine = entry(b, 'chopper', 'chop')
    const Purchase = [{ Id: '901', TotalAmt: amount, TxnDate: day(3).slice(0, 10), MetaData: { CreateTime: day(3) }, PrivateNote: `${memoOf(mine)} [SH:${mine.id}]` }]
    b.cass.quickbooksOnline = Recovery.findSettlements({ entries: [mine], sent: { Purchase }, state: b.cass.quickbooksOnline, realmId: REALM, environment: 'sandbox' }).state
    return [M.presentHarvest(context(b)).lines[0].pgcil.chopping, balance(b, 'chopper', 'chop').status]
  }
  assert.deepEqual(found(178.57, (mine) => mine.memo), [178.57, 'posted'])
  assert.deepEqual(found(142.05, () => 'Alfalfa Haylage chopping settlement'), [142.05, 'posted'])
})

test('choppers who split a field by percentage: the paid one keeps their amount, the other is figured at 30%', () => {
  const card = (id, rate) => ({ id, name: `Chopper ${id}`, operatorType: 'custom', rates: { alfalfa_silage: { chopping: { basis: 'adjusted_ton', rate } } } })
  const plain = book('alfalfa_silage', [load(1, '05'), load(2, '06'), load(3, '20')], { choppers: [card('chop', 10), card('b', 8)] })
  const key = M.presentHarvest(context(plain)).chopperFields[0].key
  const split = { [key]: { mode: 'percent', shares: [{ chopperId: 'chop', percent: 60 }, { chopperId: 'b', percent: 40 }] } }
  const b = book('alfalfa_silage', plain.cass.harvests.alfalfa_silage.loads, { choppers: plain.cass.choppers, split })
  assert.deepEqual([settle(b, 'chopper', 'chop').net, settle(b, 'chopper', 'b').net], [321.43, 171.43])
  near(settle(b, 'chopper', 'chop').totals.payTons, 3 * 17.857 * 0.6, 0.002)
  reconciles(b)
  pay(b, 'chopper', 'chop', 170.46)
  const chop = settle(b, 'chopper', 'chop')
  assert.deepEqual(chop.lines.map((line) => line.pgcil.chopping), [85.23, 85.23, 107.15])
  assert.equal(settle(b, 'chopper', 'b').net, 171.43)
  reconciles(b)
})

test('closing a season freezes the paid and the new amounts, and restoring it keeps them', () => {
  const b = book('alfalfa_silage', [load(1, '05'), load(2, '20')])
  pay(b, 'chopper', 'chop', 142.05)
  const { season } = Closed.closeSeason({ commodity: b.commodity, hmc: b.hmc, cass: b.cass, connection: { connected: true, realmId: REALM } })
  const payment = season.payments.find((item) => item.role === 'chopper')
  assert.equal(payment.net, 178.57)
  assert.equal(payment.payMoisturePct, 30)
  const closed = Closed.markPaid({ ...b.cass.quickbooksOnline, posted: {} }, payment, { connection: { connected: true, realmId: REALM }, now: new Date('2026-06-01T12:00:00Z') })
  b.cass.quickbooksOnline = Closed.reopenLedger(closed, { commodity: b.commodity, seasonId: season.id, closedSeason: season })
  assert.equal(balance(b, 'chopper', 'chop').status, 'posted', 'putting the season back keeps both payments as they were')
  assert.deepEqual(M.presentHarvest(context(b)).lines.map((line) => line.pgcil.chopping), [142.05, 178.57])
})

test('the marks are put on each harvest, and are taken off again when there is no payment', () => {
  const b = book('alfalfa_silage', [load(1, '05')])
  pay(b, 'hauler', 'haul', 56.82)
  Paid.stampPaidHauling(b.cass)
  assert.deepEqual(b.cass.harvests.alfalfa_silage.paidHauling, { hauler: { haul: { amount: 56.82, through: '2026-05-10' } } })
  b.cass.quickbooksOnline.posted = {}
  Paid.stampPaidHauling(b.cass)
  assert.equal('paidHauling' in b.cass.harvests.alfalfa_silage, false)
})

test('settlement and load sheets name the moisture of the tons they pay on', async () => {
  const { settlementSheet, loadSheet } = await import('../src/cass/docs.js')
  const b = book('alfalfa_silage', [load(1, '05'), load(2, '20')])
  pay(b, 'hauler', 'haul', 56.82)
  const ctx = context(b)
  const sheet = (kind, id) => settlementSheet({ kind, commodity: b.commodity, settlement: settle(b, kind, id), party: { name: 'Sample' }, company: {}, program: ctx.program, pricing: ctx.pricing, fields: ctx.fields })
  assert.match(sheet('chopper', 'chop'), /Adjusted \(pay\) tons \(30% moisture\)/)
  assert.match(sheet('trucking', 'haul'), /30% moisture, 1 already paid at 12%/)
  assert.doesNotMatch(sheet('grower', 'g1'), /30% moisture/)
  const loads = loadSheet({ kind: 'trucking', commodity: b.commodity, settlement: settle(b, 'trucking', 'haul'), party: { name: 'Sample' } })
  assert.match(loads, /17\.86/)
  assert.match(loads, /12% tons/)
})

test('the Harvest Day load settlement uses the same tons', () => {
  const row = settleHarvestLoad({ profileId: 'alfalfa_silage', matched: true, wetTons: 25, moisturePct: 50, dryMatterPct: 50, growerPerTon: 100, truckPerTon: 4, choppingPerTon: 10 })
  near(row.payTons, 14.205)
  assert.deepEqual([row.growerAmount, row.truckAmount, row.choppingAmount], [1420.45, 71.43, 178.57])
})
