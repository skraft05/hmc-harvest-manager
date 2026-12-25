/**
 * node --test app-work/electron/onePayFigure.test.cjs
 *
 * What a grower is owed is one figure, and QuickBooks is only ever sent the part
 * of it that is still unpaid. Every name, ticket and price here is made up.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const core = require('../src/season/seasonCore.cjs')
const Closed = require('../src/cass/closedSeasons.cjs')

const cents = (value) => Math.round(value * 100) / 100
const total = (list) => cents(list.reduce((sum, value) => sum + value, 0))

const growers = [{ id: 'g1', name: 'Test Grower One' }]
const tranche = (percentOfTons, payoutDueDate) => ({ id: payoutDueDate, option: 'custom', label: payoutDueDate, percentOfTons, payoutDueDate })
const contract = (id, tranches, extra) => ({ id, growerId: 'g1', name: `Contract ${id}`, commodity: 'corn_silage', active: true, tranches, ...extra })
const line = (id, contractId, amount, extra) => ({
  loadId: id, ticketNumber: `T-${id}`, growerId: 'g1', contractId, arrivedAt: '2026-09-10T09:00', payTons: 20, moisturePct: 65, growerPrice: amount / 20, growerOnCheck: amount, growerNet: amount, ...extra,
})
const silage = (contracts, lines, trancheMode = 'tranche') => QbIif.collectCommodityEntries({ commodity: 'corn_silage', growers, contracts, lines, trancheMode, include: { grower: true, landowner: true } })
const pay = (config, entry, ids, extra = {}) => {
  const built = QbOnline.buildEntryFromSelectedLoads(entry, ids, config.postedLoads, 'R1', config.posted)
  const record = {
    settlementId: built.id, commodity: built.commodity, role: built.role, realmId: 'R1', entryType: 'check', qboTxnId: String(100 + Object.keys(config.posted).length),
    txnDate: '2026-12-10', postedAt: '2026-12-10T12:00:00.000Z', amount: built.net, net: built.net, loadIds: built.loads.map((load) => load.loadId), loads: built.loads, ...extra,
  }
  return { ...config, posted: QbOnline.recordPostedSettlement(config.posted, record), postedLoads: QbOnline.recordPostedLoads(config.postedLoads, record) }
}
const unpaid = { posted: {}, postedLoads: {} }
const summaryOf = (config, entry) => QbOnline.getEntryLoadSelectionSummary(entry, [], config.postedLoads, 'R1', config.posted)
const owed = (config, entries) => total(entries.map((entry) => QbOnline.buildEntryFromSelectedLoads(entry, null, config.postedLoads, 'R1', config.posted)?.net || 0))

const HALVES = [contract('c1', [tranche(0.5, '2026-12-10'), tranche(0.5, '2027-01-10')])]
const TWO_LOADS = [line('L1', 'c1', 1000), line('L2', 'c1', 500.01)]

test('after one due date is paid, the other payout mode sends only what is left', () => {
  const byDate = silage(HALVES, TWO_LOADS)
  const full = silage(HALVES, TWO_LOADS, 'full')
  assert.equal(total(byDate.map((entry) => entry.net)), 1500.01)
  const config = pay(unpaid, byDate[0], null)
  assert.equal(owed(config, full), cents(1500.01 - byDate[0].net))
  assert.equal(owed(config, byDate), byDate[1].net)

  const other = pay(unpaid, full[0], ['L1'])
  assert.equal(owed(other, byDate), 500.01, 'only the load that was not paid in full')
})

test('moving a due date after a part payment never makes a paid load look unpaid', () => {
  const [december] = silage(HALVES, TWO_LOADS)
  const old = (id, amount) => ({ loadId: `T-${id}:2026-12-10`, baseLoadId: `T-${id}`, ticketNumber: `T-${id}`, commodity: 'corn_silage', role: 'grower', settlementId: 'corn_silage:grower:g1:2026-12-10', realmId: 'R1', entryType: 'check', qboTxnId: '7', txnDate: '2026-12-10', net: amount })
  const ledgers = {
    current: pay(unpaid, december, null),
    'older version, by ticket': { posted: {}, postedLoads: Object.fromEntries(december.loads.map((load) => [`R1:corn_silage:grower:T-${load.baseLoadId}:2026-12-10`, old(load.baseLoadId, load.net)])) },
    'older version, settlement only': { posted: QbOnline.recordPostedSettlement({}, { settlementId: december.id, realmId: 'R1', entryType: 'check', qboTxnId: '8', txnDate: '2026-12-10', amount: december.net, net: december.net, commodity: 'corn_silage', role: 'grower' }), postedLoads: {} },
  }
  const left = cents(1500.01 - december.net)
  const moves = {
    'a few days later': ['2026-12-20', '2027-01-10'],
    'past the other payment': ['2027-03-10', '2027-01-10'],
    'onto the other payment': ['2027-01-10', '2027-01-10'],
    'the unpaid one onto the paid date': ['2027-02-10', '2026-12-10'],
    'cleared': ['', '2027-01-10'],
    'both': ['2027-02-10', '2027-03-10'],
  }
  for (const [name, config] of Object.entries(ledgers)) {
    for (const [move, dates] of Object.entries(moves)) {
      const contracts = [contract('c1', dates.map((date, i) => ({ ...tranche(0.5, date), id: `t${i}` })))]
      for (const mode of ['tranche', 'full']) {
        const entries = silage(contracts, TWO_LOADS, mode)
        assert.equal(owed(config, entries), left, `${name}, ${move}, ${mode}`)
        let after = config
        entries.forEach((entry, i) => {
          if (QbOnline.buildEntryFromSelectedLoads(entry, null, after.postedLoads, 'R1', after.posted)) after = pay(after, entry, null, { qboTxnId: `later-${i}` })
        })
        assert.equal(owed(after, entries), 0, `${name}, ${move}, ${mode}: settled once the rest is paid`)
      }
    }
  }

  const whole = [contract('c1', [tranche(1, '2026-12-10')])]
  const paid = pay(unpaid, silage(whole, TWO_LOADS)[0], null)
  const [moved] = silage([contract('c1', [tranche(1, '2027-01-10')])], TWO_LOADS)
  const summary = summaryOf(paid, moved)
  assert.deepEqual(summary.rows.map((row) => [row.paid, row.remaining, row.over]), [[1000, 0, 0], [500.01, 0, 0]])
  assert.deepEqual(QbOnline.loadIdsDueBy(summary, '2027-12-31'), [])
})

test('moving a due date while a bill waits for its payment never makes a second bill', () => {
  const waiting = { entryType: 'bill', partial: true, qboBillId: 'B1', qboTxnId: 'B1' }
  const one = pay(unpaid, silage([contract('c1', [tranche(1, '2026-12-10')])], TWO_LOADS)[0], null, waiting)
  const [moved] = silage([contract('c1', [tranche(1, '2027-01-10')])], TWO_LOADS)
  assert.equal(QbOnline.buildEntryFromSelectedLoads(moved, null, one.postedLoads, 'R1', one.posted).pendingBillId, 'B1', 'the same bill is finished')

  const split = pay(unpaid, silage(HALVES, TWO_LOADS)[0], null, waiting)
  const later = silage([contract('c1', [tranche(0.5, '2026-12-20'), tranche(0.5, '2027-01-10')])], TWO_LOADS)
  assert.equal(owed(split, later), 0, 'the loads wait until the bill is finished')
})

test('building an entry a second time in the main process gives the same check', () => {
  const [first, second] = silage(HALVES, TWO_LOADS)
  const config = pay(unpaid, first, null)
  const [full] = silage(HALVES, TWO_LOADS, 'full')
  const once = QbOnline.buildEntryFromSelectedLoads(full, ['L1'], config.postedLoads, 'R1', config.posted)
  const twice = QbOnline.buildEntryFromSelectedLoads(once, null, config.postedLoads, 'R1', config.posted)
  assert.deepEqual(twice, once)
  assert.equal(second.dueDate, '2027-01-10')
})

test('a payment recorded by an older version, in either mode, still counts', () => {
  const [full] = silage(HALVES, TWO_LOADS, 'full')
  const old = (loadId, net, settlementId) => ({ loadId, baseLoadId: loadId.split(':')[0], ticketNumber: 'T-L1', commodity: 'corn_silage', role: 'grower', settlementId, realmId: 'R1', entryType: 'check', qboTxnId: '7', txnDate: '2026-12-10', net })
  const byTicketAndDate = { posted: {}, postedLoads: { 'R1:corn_silage:grower:T-L1:2026-12-10': old('T-L1:2026-12-10', 500, 'corn_silage:grower:g1:2026-12-10') } }
  assert.equal(summaryOf(byTicketAndDate, full).rows[0].remaining, 500)
  const byTicket = { posted: {}, postedLoads: { 'R1:corn_silage:grower:T-L1': old('T-L1', 1000, 'corn_silage:grower:g1') } }
  assert.equal(summaryOf(byTicket, full).rows[0].remaining, 0)
  assert.equal(owed(byTicket, silage(HALVES, TWO_LOADS)), 500.01)
  const settlementOnly = QbOnline.recordPostedSettlement({}, { settlementId: 'corn_silage:grower:g1', realmId: 'R1', entryType: 'check', qboTxnId: '8', txnDate: '2026-12-10', amount: 900, net: 900, commodity: 'corn_silage', role: 'grower' })
  assert.equal(owed({ posted: settlementOnly, postedLoads: {} }, [full]), 600.01)
})

test('each due date lists only the loads of the contract that pays then', () => {
  const contracts = [contract('c1', [tranche(1, '2026-12-10')]), contract('c2', [tranche(1, '2027-01-10')])]
  const [december, january] = silage(contracts, [line('L1', 'c1', 1000), line('L2', 'c2', 700), line('L3', 'c2', 300)])
  assert.deepEqual(december.loads.map((load) => load.baseLoadId), ['L1'])
  assert.deepEqual(january.loads.map((load) => load.baseLoadId), ['L2', 'L3'])
  assert.equal(QbOnline.buildEntryFromSelectedLoads(january, [january.loads[0].loadId]).net, 700)

  const ticked = (entry, date) => QbOnline.loadIdsDueBy(summaryOf(unpaid, entry), date)
  assert.equal(ticked(december, '2026-12-10').length, 1)
  assert.deepEqual(ticked(january, '2026-12-10'), [])
  assert.equal(ticked(january, '2027-01-10').length, 2)
})

test('a paid load that changes shows the difference: less is overpaid, more is offered unticked', () => {
  const contracts = [contract('c1', [tranche(1, '2026-12-10')])]
  const config = pay(unpaid, silage(contracts, TWO_LOADS)[0], null)
  const [record] = Object.values(config.postedLoads)
  assert.deepEqual([record.payments[0].tons, record.payments[0].moisturePct, record.payments[0].rate, record.payments[0].net], [20, 65, 50, 1000])

  const lower = silage(contracts, [line('L1', 'c1', 800, { payTons: 16 }), TWO_LOADS[1]])[0]
  const down = summaryOf(config, lower)
  assert.equal(down.overpaid[0].over, 200)
  assert.equal(down.rows[0].remaining, 0)
  assert.equal(QbOnline.buildEntryFromSelectedLoads(lower, null, config.postedLoads, 'R1', config.posted), null)

  const higher = silage(contracts, [line('L1', 'c1', 1150), TWO_LOADS[1]])[0]
  const up = summaryOf(config, higher)
  assert.equal(up.rows[0].remaining, 150)
  assert.deepEqual(QbOnline.loadIdsDueBy(up, '2027-12-31'), [])
  const again = pay(config, higher, null, { qboTxnId: '200' })
  assert.equal(Object.values(again.postedLoads)[0].payments.length, 2, 'the first payment is kept')
  assert.equal(owed(again, [higher]), 0)
})

test('a bill waiting for its payment is finished for its own amount and never sent twice', () => {
  const contracts = [contract('c1', [tranche(1, '2026-12-10')])]
  const [entry] = silage(contracts, TWO_LOADS)
  const config = pay(unpaid, entry, null, { entryType: 'bill', partial: true, qboBillId: 'B1', qboTxnId: 'B1' })
  const retry = QbOnline.buildEntryFromSelectedLoads(entry, null, config.postedLoads, 'R1', config.posted)
  assert.equal(retry.pendingBillId, 'B1')
  assert.equal(retry.net, 1500.01)
  const done = pay(config, entry, null, { entryType: 'bill', partial: false, qboBillId: 'B1', qboTxnId: 'P1', qboBillPaymentId: 'P1' })
  assert.equal(owed(done, [entry]), 0)
  assert.equal(Object.values(done.postedLoads)[0].payments.length, 1)
})

test('silage payouts add up to the exact total, with odd cents on the last one', () => {
  const thirds = [contract('c1', [tranche(1 / 3, '2026-12-10'), tranche(1 / 3, '2027-01-10'), tranche(1 / 3, '2027-02-10')])]
  const [row] = M.payoutCalendar({ commodity: 'corn_silage', growers, contracts: thirds, lines: [line('L1', 'c1', 1000)] }).rows
  assert.deepEqual([row.cells['2026-12-10'], row.cells['2027-01-10'], row.cells['2027-02-10'], row.total], [333.33, 333.33, 333.34, 1000])
  assert.deepEqual(row.shareWarnings, [])
})

test('silage shares that are not 100% warn, and the total is still what is owed', () => {
  const calendar = (a, b) => M.payoutCalendar({ commodity: 'corn_silage', growers, contracts: [contract('c1', [tranche(a, '2026-12-10'), tranche(b, '2027-01-10')])], lines: [line('L1', 'c1', 1000)] }).rows[0]
  const short = calendar(0.5, 0.4)
  assert.deepEqual([short.total, short.cells.unscheduled, short.shareWarnings[0].percent], [1000, 100, 90])
  const long = calendar(0.6, 0.6)
  assert.deepEqual([long.total, long.cells['2026-12-10'], long.shareWarnings[0].percent], [1000, 500, 120])
  assert.match(M.calendarNotes(short, 'corn_silage')[0], /add up to 90%/)
})

test('a ticket paid last season does not mark the new load paid, and restoring brings the payments back', () => {
  const contracts = [contract('c1', [tranche(1, '2026-12-10')])]
  const paid = pay(unpaid, silage(contracts, [line('A', 'c1', 1000, { ticketNumber: '501' })])[0], null)
  const [next] = silage([contract('c1', [tranche(1, '2027-12-10')])], [line('B', 'c1', 900, { ticketNumber: '501', arrivedAt: '2027-09-10T09:00' })])
  assert.equal(owed(paid, [next]), 900)
  // The same record under the bare ticket number, left behind by an archive made before this change.
  const left = { posted: {}, postedLoads: { 'R1:corn_silage:grower:501': { ...Object.values(paid.postedLoads)[0], loadId: '501', baseLoadId: '501', payments: undefined } } }
  assert.equal(owed(left, [next]), 900)

  const blankCass = { harvests: {}, quickbooksOnline: { posted: {}, postedLoads: {}, postedInvoices: {} } }
  const cass = { harvests: {}, contracts: [], quickbooksOnline: { bankAccountId: '35', postedInvoices: {}, ...paid } }
  const hmc = { growers }
  const seasons = { corn_silage: Closed.closeSeason({ commodity: 'corn_silage', hmc, cass }) }
  const archive = core.buildArchive({ commodities: ['corn_silage'], seasons, hmc, cass })
  const cleared = core.planClose({ commodities: ['corn_silage'], seasons, hmc, cass, blankCass, closed: Closed }).cassPatch
  assert.deepEqual(cleared.quickbooksOnline.postedLoads, {})
  assert.equal(cleared.quickbooksOnline.bankAccountId, '35')
  const restored = core.planRestore({ archive, commodities: ['corn_silage'], hmc, cass: { ...cass, ...cleared }, blankCass, closed: Closed }).cassPatch
  assert.deepEqual(restored.quickbooksOnline.postedLoads, paid.postedLoads)
})

test('HMC payment records go with the HMC season, and clearing the other commodities keeps them', () => {
  const record = (commodity) => ({ commodity, role: 'grower', loadId: 'x' })
  const postedLoads = { 'R1:hmc:grower:h1': record('hmc'), 'R1:corn_silage:grower:s1': record('corn_silage') }
  const blankCass = { harvests: {}, quickbooksOnline: { posted: {}, postedLoads: {}, postedInvoices: {} } }
  const cass = { harvests: {}, quickbooksOnline: { posted: {}, postedInvoices: {}, postedLoads } }
  const keys = (patch) => Object.keys(patch.quickbooksOnline.postedLoads)
  const close = (commodity) => {
    const seasons = { [commodity]: Closed.closeSeason({ commodity, hmc: {}, cass }) }
    return { seasons, patch: core.planClose({ commodities: [commodity], seasons, hmc: {}, cass, blankCass, closed: Closed }).cassPatch }
  }
  assert.deepEqual(keys(close('corn_silage').patch), ['R1:hmc:grower:h1'])
  const { seasons, patch } = close('hmc')
  assert.deepEqual(keys(patch), ['R1:corn_silage:grower:s1'])
  const archive = core.buildArchive({ commodities: ['hmc'], seasons, hmc: { loads: [] }, cass })
  const restored = core.planRestore({ archive, commodities: ['hmc'], hmc: {}, cass: { ...cass, ...patch }, blankCass, closed: Closed }).cassPatch
  assert.deepEqual(keys(restored).sort(), Object.keys(postedLoads).sort())
  // An archive from the version that kept the HMC records beside the HMC data.
  const older = { manifest: { id: 'sa-old-hmc', modules: ['hmc'] }, data: { hmc: { loads: [{ id: 'h1' }], contracts: [] }, hmcLedger: { posted: {}, postedLoads: { 'R1:hmc:grower:h1': record('hmc') } } } }
  const back = core.planRestore({ archive: older, commodities: ['hmc'], hmc: {}, cass: { ...cass, ...patch }, blankCass, closed: Closed }).cassPatch
  assert.deepEqual(keys(back).sort(), Object.keys(postedLoads).sort())
})
