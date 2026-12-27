'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const qbo = require('./quickbooksOnline.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const QbCompany = require('../src/cass/quickbooksCompany.cjs')
const Recovery = require('../src/cass/quickbooksRecovery.cjs')
const { createStandIn } = require('./fixtures/standInQuickBooks.cjs')

const DAY = 86400000
const day = (back) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10)
const ACCOUNTS = [
  { Id: '35', Name: 'Test Checking', FullyQualifiedName: 'Test Checking', AccountType: 'Bank', Active: true },
  { Id: '33', Name: 'Payables', FullyQualifiedName: 'Payables', AccountType: 'Accounts Payable', Active: true },
  { Id: '40', Name: 'Feed', FullyQualifiedName: 'Feed', AccountType: 'Expense', Active: true },
]
const safeStorage = { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from(text), decryptString: (data) => data.toString() }
const COMPANY = {
  Account: ACCOUNTS,
  Vendor: [{ Id: '7', DisplayName: 'Test Grower', Active: true }, { Id: '8', DisplayName: 'Test Hauler', Active: true }],
  Customer: [{ Id: '9', DisplayName: 'Test Dairy', Active: true }],
  Item: [{ Id: '70', Name: 'Silage', FullyQualifiedName: 'Silage', Type: 'Service', Active: true }],
}

function settings(more = {}) {
  return QbOnline.normalizeQbOnlineState({
    ownerRealmId: 'A',
    bankAccountId: '35',
    bankAccountName: 'Test Checking',
    apAccountId: '33',
    apAccountName: 'Payables',
    accounts: { grower: '40', hauler: '40' },
    accountNames: { grower: 'Feed', hauler: 'Feed' },
    resellProductItemId: '70',
    resellProductItemName: 'Silage',
    ...more,
  })
}

/** One computer with its own payment records, connected to a company of the stand-in. */
function computer(server, { realmId = 'A', state = settings() } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-safe-send-'))
  const it = {
    state,
    connect: (id) => qbo.saveTokens(userDataDir, { accessToken: 'test-access', refreshToken: 'test-refresh', realmId: id, environment: 'sandbox', accessTokenExpiresAt: Date.now() + 3600000 }, { safeStorage }),
    async send(entries, { save = true, entryType = 'check', ...more } = {}) {
      const result = await qbo.syncSettlements({ entries, entryType, txnDate: day(0), qboConfig: it.state, iifConfig: {}, userDataDir, safeStorage, fetchImpl: server.fetchImpl, ...more })
      if (save) it.state = Recovery.applyResult(it.state, result)
      return result
    },
    async sendInvoices(entries, { save = true } = {}) {
      const result = await qbo.syncResellInvoices({ entries, qboConfig: it.state, iifConfig: {}, userDataDir, safeStorage, fetchImpl: server.fetchImpl })
      if (save) it.state = Recovery.applyResult(it.state, result)
      return result
    },
    async look(entries, resellEntries = []) {
      const result = await qbo.findSent({ entries, resellEntries, qboConfig: it.state, userDataDir, safeStorage, fetchImpl: server.fetchImpl })
      it.state = Recovery.applyResult(it.state, result)
      return result
    },
  }
  it.connect(realmId)
  return it
}

let grower = 0
/** A new payee each time: the send remembers unanswered requests by payee. */
function growerEntry(loads = { T1: 1000, T2: 500.01 }) {
  grower += 1
  const id = `corn_silage:grower:g${grower}`
  const rows = Object.entries(loads).map(([ticket, net]) => ({ loadId: ticket, baseLoadId: ticket, ticketNumber: ticket, date: day(5), tons: 20, net }))
  const net = Math.round(rows.reduce((sum, load) => sum + load.net, 0) * 100) / 100
  return { id, settlementKey: id, role: 'grower', commodity: 'corn_silage', commodityName: 'Corn Silage', payeeKey: `grower:g${grower}`, payeeName: 'Test Grower', net, memo: 'Corn Silage grower settlement', lines: [{ accountKey: 'grower', amount: net, memo: 'Payout' }], loads: rows }
}

function haulerEntry(net) {
  return { id: `corn_silage:hauler:h${grower}`, role: 'hauler', commodity: 'corn_silage', commodityName: 'Corn Silage', payeeKey: `hauler:h${grower}`, payeeName: 'Test Hauler', net, firstDate: day(5), memo: 'Corn Silage hauling settlement', lines: [{ accountKey: 'hauler', amount: net, memo: 'Hauling' }] }
}

const pick = (entry, ids, state) => QbOnline.buildEntryFromSelectedLoads(entry, ids, state.postedLoads, 'A', state.posted)
const owed = (entry, state) => QbOnline.getEntryLoadSelectionSummary(entry, [], state.postedLoads, 'A', state.posted).rows.reduce((sum, row) => sum + row.remaining, 0)

for (const honorsRequestId of [true, false]) {
  const label = honorsRequestId ? '' : ', even if QuickBooks ignores the request id'
  for (const [entryType, on] of [['check', 'purchase'], ['bill', 'bill'], ['bill', 'billpayment']]) {
    test(`a lost reply for a ${on} is found and never sent twice${label}`, async () => {
      const server = createStandIn({ companies: { A: COMPANY }, honorsRequestId })
      const office = computer(server)
      const entry = growerEntry()
      server.faults.push({ on, how: 'lost' })
      for (let press = 0; press < 3; press += 1) await office.send([entry], { entryType })
      assert.equal(server.rows('A', 'Purchase').length, entryType === 'check' ? 1 : 0)
      assert.equal(server.rows('A', 'Bill').length, entryType === 'bill' ? 1 : 0)
      assert.equal(server.rows('A', 'BillPayment').length, entryType === 'bill' ? 1 : 0)
      assert.equal(owed(entry, office.state), 0)
    })

    test(`the app closed right after a ${on} was saved: sending again makes no second one${label}`, async () => {
      const server = createStandIn({ companies: { A: COMPANY }, honorsRequestId })
      const office = computer(server)
      const entry = growerEntry()
      if (on === 'bill') server.faults.push({ on: 'billpayment', how: 'refuse' })
      await office.send([entry], { entryType, save: false })
      const again = await office.send([entry], { entryType })
      assert.equal(again.ok, true, again.errors.join())
      assert.equal(server.rows('A', entryType === 'check' ? 'Purchase' : 'BillPayment').length, 1)
      assert.equal(server.rows('A', 'Bill').length, entryType === 'bill' ? 1 : 0)
      assert.equal(owed(entry, office.state), 0)
    })
  }

  test(`two computers sending the same payment make one check${label}`, async () => {
    const server = createStandIn({ companies: { A: COMPANY }, honorsRequestId })
    const [office, truck] = [computer(server), computer(server)]
    const entry = growerEntry()
    await office.send([entry])
    const second = await truck.send([entry])
    assert.equal(second.ok, true)
    assert.equal(second.posted[0].recovered, true)
    assert.equal(server.rows('A', 'Purchase').length, 1)
    assert.deepEqual(Object.keys(truck.state.postedLoads), Object.keys(office.state.postedLoads))
  })
}

test('the same payment sent at the same moment, on another date, still makes one check', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const entry = growerEntry()
  // The other computer's check is saved after this one looked and before it sent.
  const other = computer(server)
  let raced = false
  const fetchImpl = async (url, init) => {
    if (!raced && init.method === 'POST') {
      raced = true
      const body = JSON.parse(init.body)
      await server.fetchImpl(url, { ...init, body: JSON.stringify({ ...body, TxnDate: day(1) }) })
    }
    return server.fetchImpl(url, init)
  }
  const result = await other.send([entry], { fetchImpl })
  assert.equal(result.ok, true)
  assert.equal(server.rows('A', 'Purchase').length, 1)
})

test('an unsure send stops the batch, and the next press sends the rest once', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const entries = [growerEntry(), growerEntry(), growerEntry()]
  server.faults.push({ on: 'purchase', how: 'down' })
  const first = await office.send(entries)
  assert.equal(first.ok, false)
  assert.match(first.errors.join(' '), /did not answer.*2 more not sent/)
  assert.equal(server.rows('A', 'Purchase').length, 0)
  const second = await office.send(entries)
  assert.equal(second.ok, true)
  assert.equal(server.rows('A', 'Purchase').length, 3)
})

test('after no answer, a different set of loads for the same payee waits', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const entry = growerEntry()
  server.faults.push({ on: 'purchase', how: 'down' })
  await office.send([pick(entry, ['T1'], office.state)])
  const changed = await office.send([entry])
  assert.match(changed.errors[0], /has not answered/)
  assert.equal(server.rows('A', 'Purchase').length, 0)
})

test('nothing is sent when QuickBooks cannot be asked what it already has', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const fetchImpl = (url, init) => (/FROM(\+|%20)Purchase/.test(url) ? Promise.reject(new TypeError('fetch failed')) : server.fetchImpl(url, init))
  const result = await office.send([growerEntry()], { fetchImpl })
  assert.equal(result.ok, false)
  assert.match(result.errors[0], /nothing was sent/)
  assert.equal(server.posts().length, 0)
})

test('a payment refused by QuickBooks can be sent once it is fixed', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const entry = growerEntry()
  server.faults.push({ on: 'purchase', how: 'refuse' })
  assert.equal((await office.send([entry])).ok, false)
  assert.equal((await office.send([entry])).ok, true)
  assert.equal(server.rows('A', 'Purchase').length, 1)
  const [refused, sent] = server.posts('purchase').map((post) => new URL(post.url).searchParams.get('requestid'))
  assert.notEqual(refused, sent)
  assert.ok(sent.length <= 50)
})

test('found loads are recorded by ticket, and new loads wait for a second press', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const entry = growerEntry({ T1: 1000, T2: 500.01, T3: 250 })
  await office.send([pick(entry, ['T1', 'T2'], office.state)], { save: false })
  const found = await office.send([entry])
  assert.equal(found.ok, false)
  assert.match(found.errors[0], /already in QuickBooks/)
  assert.equal(server.rows('A', 'Purchase').length, 1)
  assert.equal(owed(entry, office.state), 250)
  assert.equal((await office.send([entry])).ok, true)
  assert.deepEqual(server.rows('A', 'Purchase').map((row) => row.TotalAmt), [1500.01, 250])
})

test('a payment cut off in one payout mode counts in the other', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const whole = growerEntry({ T1: 1000 })
  whole.payeeLoads = [{ baseLoadId: 'T1', ticketNumber: 'T1', date: day(5), dues: [{ key: '2026-12-10', amount: 500 }, { key: '2027-01-10', amount: 500 }] }]
  const part = { ...whole, id: `${whole.id}:2026-12-10`, net: 500, lines: [{ accountKey: 'grower', amount: 500, memo: 'Payout' }], loads: [{ ...whole.loads[0], loadId: 'T1:2026-12-10', net: 500 }] }
  await office.send([part], { save: false })
  await office.send([whole])
  assert.equal(owed(part, office.state), 0)
  assert.equal(owed(whole, office.state), 500)
  assert.equal(server.rows('A', 'Purchase').length, 1)
})

test('a memo too long to list every ticket still counts for the whole payment', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const entry = growerEntry(Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`TICKET-${1000 + index}`, 10])))
  await office.send([entry], { save: false })
  assert.match(server.rows('A', 'Purchase')[0].PrivateNote, /more\)/)
  assert.equal((await office.send([entry])).ok, true)
  assert.equal(server.rows('A', 'Purchase').length, 1)
  assert.equal(owed(entry, office.state), 0)
})

test('a hauler payment that was cut off counts toward the total', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  growerEntry()
  await office.send([haulerEntry(800)], { save: false })
  assert.equal((await office.send([haulerEntry(900)])).ok, false)
  assert.equal((await office.send([haulerEntry(900)])).ok, true)
  assert.deepEqual(server.rows('A', 'Purchase').map((row) => row.TotalAmt), [800, 100])
})

test('a check deleted in QuickBooks before it was recorded can be sent again', async () => {
  let clock = Date.now() - 10 * 60000
  const server = createStandIn({ companies: { A: COMPANY }, now: () => new Date(clock) })
  const office = computer(server)
  const entry = growerEntry()
  await office.send([entry], { save: false })
  server.remove('A', 'Purchase', server.rows('A', 'Purchase')[0].Id)
  clock = Date.now()
  const again = await office.send([entry])
  assert.equal(again.ok, true, again.errors.join())
  assert.deepEqual(server.rows('A', 'Purchase').map((row) => row.Id), [again.posted[0].qboTxnId])
})

test('a half-finished bill is finished as a bill when direct checks are chosen, and nothing else goes with it', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const entry = growerEntry({ T1: 1000, T2: 500 })
  server.faults.push({ on: 'billpayment', how: 'refuse' })
  assert.equal((await office.send([pick(entry, ['T1'], office.state)], { entryType: 'bill' })).ok, false)

  const summary = QbOnline.getEntryLoadSelectionSummary(entry, [], office.state.postedLoads, 'A', office.state.posted)
  assert.ok(summary.waitingBill)
  assert.deepEqual(summary.unpostedLoadIds, ['T1'], 'the other load cannot be ticked')
  assert.deepEqual(QbOnline.loadIdsDueBy(summary, '2099-01-01'), ['T1'])

  const finished = await office.send([entry], { entryType: 'check' })
  assert.equal(finished.ok, true, finished.errors.join())
  assert.equal(server.rows('A', 'Purchase').length, 0)
  assert.deepEqual(server.rows('A', 'Bill').map((row) => [row.TotalAmt, row.Balance]), [[1000, 0]])
  assert.equal(owed(entry, office.state), 500)
})

test('a waiting bill that was paid in QuickBooks is recorded, and one deleted there frees its loads', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const [paid, gone] = [growerEntry(), growerEntry()]
  for (const entry of [paid, gone]) {
    server.faults.push({ on: 'billpayment', how: 'refuse' })
    await office.send([entry], { entryType: 'bill' })
  }
  const [paidBill, goneBill] = server.rows('A', 'Bill')
  server.add('A', 'BillPayment', { TotalAmt: paidBill.TotalAmt, Line: [{ Amount: paidBill.TotalAmt, LinkedTxn: [{ TxnId: paidBill.Id, TxnType: 'Bill' }] }] })
  server.remove('A', 'Bill', goneBill.Id)
  const result = await office.look([paid, gone])
  assert.deepEqual(result.cancelledBills, [goneBill.Id])
  assert.equal(owed(paid, office.state), 0)
  assert.equal(owed(gone, office.state), 1500.01)
  assert.equal(server.posts('billpayment').length, 2, 'looking sends nothing')
})

test('a partly paid bill is left for the office', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const entry = growerEntry()
  server.faults.push({ on: 'billpayment', how: 'refuse' })
  await office.send([entry], { entryType: 'bill' })
  const [bill] = server.rows('A', 'Bill')
  server.add('A', 'BillPayment', { TotalAmt: 100, Line: [{ Amount: 100, LinkedTxn: [{ TxnId: bill.Id, TxnType: 'Bill' }] }] })
  const result = await office.send([entry])
  assert.match(result.errors[0], /\$1400\.01 left of \$1500\.01/)
  assert.equal(server.rows('A', 'BillPayment').length, 1)
})

test('a payment from a closed season is not taken for this season', async () => {
  const server = createStandIn({ companies: { A: COMPANY } })
  const office = computer(server)
  const last = growerEntry()
  await office.send([last], { save: false })
  const closedAt = new Date(Date.now() + 1000).toISOString()
  const live = { ...last, loads: last.loads.map((load) => ({ ...load })) }
  const closedEntry = { ...last, id: `closed:season-1:${last.id}`, settlementKey: `closed:season-1:${last.id}`, sourceId: last.id, closedAt, tickets: ['T1', 'T2'], loads: last.loads.map((load) => ({ ...load, loadId: `season-1~${load.loadId}`, baseLoadId: `season-1~${load.loadId}` })) }
  const closed = { ids: [], closedAt: { corn_silage: closedAt } }
  const result = await office.send([closedEntry], { closed })
  assert.equal(result.ok, true)
  assert.equal(server.rows('A', 'Purchase').length, 1, 'the closed payment was already sent')

  const lastId = server.rows('A', 'Purchase')[0].Id
  assert.equal((await office.send([live], { closed })).posted[0].recovered, undefined)
  assert.equal(server.rows('A', 'Purchase').length, 2, 'the new season is a payment of its own')
  assert.deepEqual(Recovery.closedPaid([{ commodity: 'corn_silage', closedAt, posted: office.state.posted, postedLoads: {} }], 'A').ids.includes(lastId), true)
})

test('a resell invoice and its payment are each made once', async () => {
  const invoice = { id: 'inv-1', invoiceNumber: 'SH1-CS', customerKey: 'customer:c1', customerName: 'Test Dairy', date: day(3), amount: 400, commodity: 'corn_silage', paidAt: day(0), lines: [{ kind: 'product', qty: 10, unitPrice: 40, amount: 400 }] }
  for (const on of ['invoice', 'payment']) {
    const server = createStandIn({ companies: { A: COMPANY }, honorsRequestId: false })
    const office = computer(server)
    server.faults.push({ on, how: 'lost' })
    const entry = { ...invoice, id: `inv-${on}` }
    for (let press = 0; press < 3; press += 1) await office.sendInvoices([entry], { save: press > 0 })
    assert.equal(server.rows('A', 'Invoice').length, 1)
    assert.equal(server.rows('A', 'Payment').length, 1)
    assert.equal(QbOnline.isResellInvoiceSynced(office.state.postedInvoices, entry.id, 'A', entry.paidAt), true)
  }
})

test('a second company never gets the first company\'s accounts or vendors', async () => {
  const other = { ...COMPANY, Account: ACCOUNTS.map((account) => ({ ...account, Name: `Other ${account.Name}`, FullyQualifiedName: `Other ${account.Name}` })) }
  const server = createStandIn({ companies: { A: COMPANY, B: other } })
  const office = computer(server)
  const iifConfig = { vendors: { 'grower:g1': 'Vendor picked in A' }, bankAccount: 'Test Checking', accounts: { grower: 'Feed' } }
  office.connect('B')
  const entry = growerEntry()
  const blocked = await office.send([entry], { iifConfig })
  assert.deepEqual(blocked.missingAccounts.map((account) => account.key), ['bankAccount', 'grower'])
  assert.equal(server.posts().length, 0)

  office.state = QbCompany.changeChoices(office.state, iifConfig, 'B', { accounts: other.Account }, (own) => {
    Object.assign(own, { bankAccountId: '35', bankAccountName: 'Other Test Checking' })
    own.accounts.grower = '40'
    own.accountNames.grower = 'Other Feed'
  })
  assert.equal(office.state.bankAccountName, 'Test Checking', 'the first company keeps its own')
  assert.equal((await office.send([entry], { iifConfig })).ok, true)
  assert.equal(server.rows('B', 'Purchase')[0].AccountRef.name, 'Other Test Checking')
  assert.deepEqual(QbCompany.forCompany(office.state, iifConfig, 'B').iifConfig.vendors, {})
  assert.equal(QbCompany.forCompany(office.state, iifConfig, 'A').iifConfig.vendors['grower:g1'], 'Vendor picked in A')
})

test('choices saved before companies were told apart stay with the company they fit', () => {
  const { ownerRealmId: _owner, ...old } = settings()
  const paid = (realmId, postedAt) => ({ settlementId: 's1', realmId, qboTxnId: '1', postedAt, net: 1 })
  const used = { ...old, posted: { 'A:s1': paid('A', '2026-10-01') } }
  assert.equal(QbCompany.claimChoices(used, {}, 'A', { accounts: ACCOUNTS, items: COMPANY.Item }).ownerRealmId, 'A')
  assert.equal(QbCompany.claimChoices(used, {}, 'B', { accounts: ACCOUNTS, items: COMPANY.Item }).ownerRealmId, undefined)
  assert.equal(QbCompany.forCompany(used, {}, 'B', { accounts: ACCOUNTS, items: COMPANY.Item }).qboConfig.bankAccountId, '')

  const moved = ACCOUNTS.map((account) => (account.Id === '40' ? { ...account, Name: 'Rent', FullyQualifiedName: 'Rent' } : account))
  const { qboConfig } = QbCompany.forCompany(used, {}, 'A', { accounts: moved, items: COMPANY.Item })
  assert.equal(qboConfig.bankAccountId, '35')
  assert.equal(qboConfig.accounts.grower, '', 'the same number under another name is another account')
})

test('a send for a company that is no longer connected is refused', async () => {
  const server = createStandIn({ companies: { A: COMPANY, B: COMPANY } })
  const office = computer(server, { realmId: 'B' })
  await assert.rejects(office.send([growerEntry()], { realmId: 'A' }), /Another QuickBooks company/)
  assert.equal(server.requests.length, 0)
})
