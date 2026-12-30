'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const qboMain = require('./quickbooksOnline.cjs')
const companyMove = require('./companyMove.cjs')
const { decomposeCassState, rehydrateCassState } = require('./syncDecompose.cjs')

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-qbo-test-'))
}

/** Answers the look-up of earlier payments from the given bills, and passes every other request on. */
function withBills(fakeFetch, bills = []) {
  return async (url, init) => {
    const entity = /\/query\?.*FROM[+%20]+(\w+?)[+%]/.exec(url)?.[1]
    if (!entity) return fakeFetch(url, init)
    return { ok: true, status: 200, text: async () => JSON.stringify({ QueryResponse: { [entity]: entity === 'Bill' ? bills : [] } }) }
  }
}

function makeSampleEntries() {
  return [
    {
      id: 'corn_silage:grower:g1',
      role: 'grower',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('grower', 'g1'),
      payeeName: 'River Bend Farms',
      dueDate: '2026-12-10',
      net: 12500.5,
      memo: 'Corn Silage grower settlement',
      lines: [{ accountKey: 'grower', amount: 12500.5, memo: 'Corn Silage grower payout' }],
    },
    {
      id: 'corn_silage:chopper:ch1',
      role: 'chopper',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('chopper', 'ch1'),
      payeeName: 'High Plains Chopping',
      dueDate: '',
      net: 1000,
      memo: 'Corn Silage chopping settlement',
      lines: [
        { accountKey: 'chopper', amount: 800, memo: 'Corn Silage chopping' },
        { accountKey: 'mobilization', amount: 500, memo: 'Corn Silage mobilization' },
        { accountKey: 'fuelDeduct', amount: -300, memo: 'Corn Silage fuel deduction' },
      ],
    },
  ]
}

test('matches vendors by exact DisplayName, reuses IIF vendor overrides, and reports unmatched/inactive without auto-creating', () => {
  const entries = [
    ...makeSampleEntries(),
    {
      id: 'corn_silage:landowner:g1:c1',
      role: 'landowner',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.landownerPayeeKey('Clara Miller'),
      payeeName: 'Clara Miller',
      net: 1250,
      lines: [{ accountKey: 'landowner', amount: 1250, memo: 'Landowner share' }],
    },
    {
      id: 'corn_silage:hauler:t1',
      role: 'hauler',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('hauler', 't1'),
      payeeName: 'Old Trucking LLC',
      net: 600,
      lines: [{ accountKey: 'hauler', amount: 600, memo: 'Hauling' }],
    },
  ]

  const qboVendors = [
    { Id: '101', DisplayName: 'River Bend Farms LLC', Active: true },
    // Case mismatch should NOT match exact name "High Plains Chopping"
    { Id: '102', DisplayName: 'high plains chopping', Active: true },
    // Inactive vendor should be flagged as unmatched + inactiveInQbo
    { Id: '103', DisplayName: 'Old Trucking LLC', Active: false },
  ]

  const vendorOverrides = {
    'grower:g1': 'River Bend Farms LLC',
  }

  const res = QbOnline.matchVendorsByExactName(entries, qboVendors, vendorOverrides)
  assert.deepEqual(res.matchedByPayeeKey['grower:g1'], { id: '101', displayName: 'River Bend Farms LLC' })
  assert.equal(res.matchedByPayeeKey['chopper:ch1'], undefined)
  assert.equal(res.matchedByPayeeKey['landowner:clara-miller'], undefined)
  assert.equal(res.matchedByPayeeKey['hauler:t1'], undefined)

  assert.equal(res.unmatched.length, 3)
  const byKey = Object.fromEntries(res.unmatched.map((u) => [u.payeeKey, u]))
  assert.equal(byKey['chopper:ch1'].expectedVendorName, 'High Plains Chopping')
  assert.equal(byKey['chopper:ch1'].inactiveInQbo, false)
  assert.equal(byKey['landowner:clara-miller'].expectedVendorName, 'Clara Miller')
  assert.equal(byKey['hauler:t1'].inactiveInQbo, true)
})

test('builds Purchase payload with PaymentType=Check and balanced expense lines including deductions', () => {
  const [, chopperEntry] = makeSampleEntries()
  const payload = QbOnline.buildCheckPurchasePayload({
    entry: chopperEntry,
    vendor: { id: '202', displayName: 'High Plains Chopping' },
    bankAccount: { id: '35', name: 'Operating Checking' },
    expenseAccounts: {
      chopper: { id: '501', name: 'Harvest:Chopping' },
      mobilization: { id: '502', name: 'Harvest:Mobilization' },
      fuelDeduct: { id: '503', name: 'Harvest:Fuel Offset' },
    },
    txnDate: '2026-11-15',
  })

  assert.equal(payload.PaymentType, 'Check')
  assert.deepEqual(payload.AccountRef, { value: '35', name: 'Operating Checking' })
  assert.deepEqual(payload.EntityRef, { value: '202', name: 'High Plains Chopping', type: 'Vendor' })
  assert.equal(payload.TxnDate, '2026-11-15')
  assert.equal(payload.PrintStatus, 'NeedToPrint')
  assert.ok(payload.PrivateNote.includes('[SH:corn_silage:chopper:ch1]'))
  assert.equal(payload.Line.length, 3)

  const sum = payload.Line.reduce((acc, l) => acc + l.Amount, 0)
  assert.equal(sum, 1000)
  assert.equal(payload.Line[0].DetailType, 'AccountBasedExpenseLineDetail')
  assert.equal(payload.Line[0].AccountBasedExpenseLineDetail.AccountRef.value, '501')
  assert.equal(payload.Line[2].Amount, -300)
  assert.equal(payload.Line[2].AccountBasedExpenseLineDetail.AccountRef.value, '503')
})

test('builds Bill and matching Check BillPayment payloads with LinkedTxn', () => {
  const [growerEntry] = makeSampleEntries()
  const bill = QbOnline.buildBillPayload({
    entry: growerEntry,
    vendor: { id: '101', displayName: 'River Bend Farms LLC' },
    expenseAccounts: { grower: { id: '401', name: 'Feed Purchases:Corn Silage' } },
    apAccount: { id: '33', name: 'Accounts Payable' },
    txnDate: '2026-11-15',
  })

  assert.deepEqual(bill.VendorRef, { value: '101', name: 'River Bend Farms LLC' })
  assert.equal(bill.TxnDate, '2026-11-15')
  assert.equal(bill.DueDate, '2026-12-10')
  assert.deepEqual(bill.APAccountRef, { value: '33', name: 'Accounts Payable' })
  assert.equal(bill.Line.length, 1)
  assert.equal(bill.Line[0].Amount, 12500.5)
  assert.equal(bill.Line[0].AccountBasedExpenseLineDetail.AccountRef.value, '401')

  const billPayment = QbOnline.buildBillPaymentPayload({
    entry: growerEntry,
    vendor: { id: '101', displayName: 'River Bend Farms LLC' },
    billId: '9001',
    bankAccount: { id: '35', name: 'Operating Checking' },
    txnDate: '2026-11-15',
  })

  assert.equal(billPayment.PayType, 'Check')
  assert.equal(billPayment.TotalAmt, 12500.5)
  assert.equal(billPayment.TxnDate, '2026-11-15')
  assert.deepEqual(billPayment.VendorRef, { value: '101', name: 'River Bend Farms LLC' })
  assert.deepEqual(billPayment.CheckPayment, {
    BankAccountRef: { value: '35', name: 'Operating Checking' },
    PrintStatus: 'NeedToPrint',
  })
  assert.deepEqual(billPayment.Line, [
    {
      Amount: 12500.5,
      LinkedTxn: [{ TxnId: '9001', TxnType: 'Bill' }],
    },
  ])
})

test('resolveQboAccounts falls back to exact Name / FullyQualifiedName from Desktop IIF config', () => {
  const qboAccounts = [
    { Id: '10', Name: 'Operating Checking', FullyQualifiedName: 'Operating Checking', AccountType: 'Bank', Active: true },
    { Id: '20', Name: 'Accounts Payable', FullyQualifiedName: 'Accounts Payable', AccountType: 'Accounts Payable', Active: true },
    { Id: '30', Name: 'Corn Silage', FullyQualifiedName: 'Feed Purchases:Corn Silage', AccountType: 'Expense', Active: true },
  ]
  const resolved = QbOnline.resolveQboAccounts({
    qboAccounts,
    qboConfig: {},
    iifConfig: {
      bankAccount: 'Operating Checking',
      apAccount: 'Accounts Payable',
      accounts: { grower: 'Feed Purchases:Corn Silage' },
    },
  })
  assert.equal(resolved.bankAccount.id, '10')
  assert.equal(resolved.apAccount.id, '20')
  assert.equal(resolved.expenseAccounts.grower.id, '30')
})

test('syncSettlements is idempotent on re-run and skips already-posted settlement IDs for the same realmId', async () => {
  const dir = tmpDir()
  qboMain.saveTokens(dir, {
    accessToken: 'tok_live_123456',
    refreshToken: 'ref_live_123456',
    realmId: '9130350000111111',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })

  const apiCalls = []
  let seq = 500
  const fakeFetch = async (url, init = {}) => {
    apiCalls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
    if (url.includes('/purchase')) {
      seq += 1
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ Purchase: { Id: String(seq) } }),
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const [growerEntry] = makeSampleEntries()
  const vendors = [{ Id: '101', DisplayName: 'River Bend Farms', Active: true }]
  const accounts = [
    { Id: '35', Name: 'Operating Checking', AccountType: 'Bank', Active: true },
    { Id: '401', Name: 'Feed Purchases', AccountType: 'Expense', Active: true },
  ]
  const qboConfig = {
    ownerRealmId: '9130350000111111',
    bankAccountId: '35',
    accounts: { grower: '401' },
    posted: {},
  }

  // First sync posts the check
  const first = await qboMain.syncSettlements({
    entries: [{ ...growerEntry, payMoisturePct: 30 }],
    entryType: 'check',
    txnDate: '2026-11-15',
    qboConfig,
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })

  assert.equal(first.ok, true)
  assert.equal(first.posted.length, 1)
  assert.equal(first.posted[0].settlementId, 'corn_silage:grower:g1')
  assert.equal(first.posted[0].qboTxnId, '501')
  assert.equal(first.skipped.length, 0)
  assert.equal(apiCalls.length, 1)
  assert.equal(apiCalls[0].body.PaymentType, 'Check')
  assert.equal(first.posted[0].payMoisturePct, 30, 'the payment says which tons it was figured on')

  // Record in ledger, then re-run
  let ledger = {}
  for (const rec of first.posted) {
    ledger = QbOnline.recordPostedSettlement(ledger, rec)
  }

  const second = await qboMain.syncSettlements({
    entries: [growerEntry],
    entryType: 'check',
    txnDate: '2026-11-15',
    qboConfig: { ...qboConfig, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })

  assert.equal(second.ok, true)
  assert.equal(second.posted.length, 0)
  assert.equal(second.skipped.length, 1)
  assert.equal(second.skipped[0].qboTxnId, '501')
  assert.equal(apiCalls.length, 1, 'Re-run must not issue duplicate POST requests')

  // Posting to a DIFFERENT realmId (e.g. switching from sandbox to production) is allowed
  qboMain.saveTokens(dir, {
    accessToken: 'tok_prod_999999',
    refreshToken: 'ref_prod_999999',
    realmId: '9999999999222222',
    environment: 'production',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })
  const sendToSecond = (companies) => qboMain.syncSettlements({
    entries: [growerEntry],
    entryType: 'check',
    txnDate: '2026-11-15',
    qboConfig: { ...qboConfig, posted: ledger, companies },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })
  // It has its own accounts: the first company's are not used.
  const unmapped = await sendToSecond({})
  assert.equal(unmapped.ok, false)
  assert.deepEqual(unmapped.missingAccounts.map((account) => account.key), ['bankAccount', 'grower'])
  assert.equal(apiCalls.length, 1)
  const prodRun = await sendToSecond({ 9999999999222222: { bankAccountId: '35', accounts: { grower: '401' } } })
  assert.equal(prodRun.ok, true)
  assert.equal(prodRun.posted.length, 1)
  assert.equal(apiCalls.length, 2)
  assert.ok(apiCalls[1].url.startsWith(qboMain.QBO_PROD_BASE))
})

test('syncSettlements in bill mode creates Bill + BillPayment and resumes cleanly without duplicating Bill on partial failure', async () => {
  const dir = tmpDir()
  qboMain.saveTokens(dir, {
    accessToken: 'tok_bill_123456',
    refreshToken: 'ref_bill_123456',
    realmId: '9130350000111111',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })

  const calls = []
  let failBillPaymentOnce = true
  const fakeFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, body })
    if (url.includes('/billpayment')) {
      if (failBillPaymentOnce) {
        failBillPaymentOnce = false
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ Fault: { Error: [{ Message: 'Temporary payment error' }] } }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ BillPayment: { Id: '8802' } }),
      }
    }
    if (url.includes('/bill')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ Bill: { Id: '7701' } }),
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const [growerEntry] = makeSampleEntries()
  const vendors = [{ Id: '101', DisplayName: 'River Bend Farms', Active: true }]
  const accounts = [
    { Id: '35', Name: 'Operating Checking', AccountType: 'Bank', Active: true },
    { Id: '33', Name: 'Accounts Payable', AccountType: 'Accounts Payable', Active: true },
    { Id: '401', Name: 'Feed Purchases', AccountType: 'Expense', Active: true },
  ]
  const qboConfig = {
    ownerRealmId: '9130350000111111',
    bankAccountId: '35',
    apAccountId: '33',
    accounts: { grower: '401' },
    posted: {},
  }

  // First attempt: Bill succeeds (7701), BillPayment fails -> partial record captured
  const attempt1 = await qboMain.syncSettlements({
    entries: [growerEntry],
    entryType: 'bill',
    txnDate: '2026-11-15',
    qboConfig,
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch, [{ Id: '7701', TotalAmt: 12500.5, Balance: 12500.5, VendorRef: { value: '101' } }]),
    vendors,
    accounts,
  })

  assert.equal(attempt1.ok, false)
  assert.equal(attempt1.failed.length, 1)
  assert.equal(attempt1.posted.length, 1)
  assert.equal(attempt1.posted[0].partial, true)
  assert.equal(attempt1.posted[0].qboBillId, '7701')
  assert.equal(attempt1.posted[0].qboBillPaymentId, '')

  let ledger = {}
  for (const rec of attempt1.posted) {
    ledger = QbOnline.recordPostedSettlement(ledger, rec)
  }

  // Retry: must NOT create a second Bill; must only POST /billpayment linked to 7701
  const attempt2 = await qboMain.syncSettlements({
    entries: [growerEntry],
    entryType: 'bill',
    txnDate: '2026-11-15',
    qboConfig: { ...qboConfig, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch, [{ Id: '7701', TotalAmt: 12500.5, Balance: 12500.5, VendorRef: { value: '101' } }]),
    vendors,
    accounts,
  })

  assert.equal(attempt2.ok, true)
  assert.equal(attempt2.posted.length, 1)
  assert.equal(attempt2.posted[0].partial, false)
  assert.equal(attempt2.posted[0].qboBillId, '7701')
  assert.equal(attempt2.posted[0].qboBillPaymentId, '8802')
  const billPosts = calls.filter((c) => c.url.includes('/bill') && !c.url.includes('/billpayment'))
  assert.equal(billPosts.length, 1, 'Retry must not duplicate the Bill')
  const lastPay = calls[calls.length - 1]
  assert.equal(lastPay.body.Line[0].LinkedTxn[0].TxnId, '7701')
})

test('stores OAuth tokens encrypted on disk (safeStorage and AES-256-GCM fallback) and never leaks secrets', async () => {
  const dir = tmpDir()
  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (str) => Buffer.from(`MOCK_KEYCHAIN:${Buffer.from(str, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8')
      assert.ok(text.startsWith('MOCK_KEYCHAIN:'))
      return Buffer.from(text.slice('MOCK_KEYCHAIN:'.length), 'base64').toString('utf8')
    },
  }

  const secretAccess = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.supersecretaccess'
  const secretRefresh = 'AB1171234567890supersecretrefresh'

  qboMain.saveTokens(
    dir,
    {
      accessToken: secretAccess,
      refreshToken: secretRefresh,
      realmId: '9130350000111111',
      environment: 'sandbox',
      companyName: 'Sandbox Dairy Co',
      accessTokenExpiresAt: Date.now() + 3600 * 1000,
    },
    { safeStorage: mockSafeStorage },
  )

  const rawOnDisk = fs.readFileSync(qboMain.tokenFilePath(dir), 'utf8')
  assert.ok(!rawOnDisk.includes(secretAccess), 'Access token must not appear in plaintext on disk')
  assert.ok(!rawOnDisk.includes(secretRefresh), 'Refresh token must not appear in plaintext on disk')

  const loaded = qboMain.loadTokens(dir, { safeStorage: mockSafeStorage })
  assert.equal(loaded.accessToken, secretAccess)
  assert.equal(loaded.refreshToken, secretRefresh)

  const status = qboMain.publicConnectionStatus(dir, {
    safeStorage: mockSafeStorage,
    env: { QBO_CLIENT_ID: 'cid_test', QBO_CLIENT_SECRET: 'csec_super_secret' },
  })
  const statusJson = JSON.stringify(status)
  assert.equal(status.connected, true)
  assert.equal(status.configured, true)
  assert.equal(status.storageMode, 'os-keychain')
  assert.ok(!statusJson.includes(secretAccess))
  assert.ok(!statusJson.includes(secretRefresh))
  assert.ok(!statusJson.includes('csec_super_secret'))

  // Also test AES-256-GCM fallback when safeStorage is unavailable
  const dir2 = tmpDir()
  qboMain.saveTokens(dir2, {
    accessToken: secretAccess,
    refreshToken: secretRefresh,
    realmId: '9130350000111111',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })
  const rawFallback = fs.readFileSync(qboMain.tokenFilePath(dir2), 'utf8')
  assert.ok(!rawFallback.includes(secretAccess))
  assert.ok(!rawFallback.includes(secretRefresh))
  const loadedFallback = qboMain.loadTokens(dir2)
  assert.equal(loadedFallback.accessToken, secretAccess)
  assert.equal(loadedFallback.refreshToken, secretRefresh)

  // Verify token auto-refresh rotates and persists refresh token
  qboMain.saveTokens(dir2, {
    accessToken: 'expired_access',
    refreshToken: 'old_refresh_token',
    realmId: '9130350000111111',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() - 1000,
  })
  const refreshed = await qboMain.getValidTokens({
    userDataDir: dir2,
    env: { QBO_CLIENT_ID: 'cid_test', QBO_CLIENT_SECRET: 'csec_test' },
    fetchImpl: async (url) => {
      assert.equal(url, qboMain.INTUIT_TOKEN_URL)
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            access_token: 'new_access_token_xyz',
            refresh_token: 'rotated_refresh_token_xyz',
            expires_in: 3600,
          }),
      }
    },
  })
  assert.equal(refreshed.accessToken, 'new_access_token_xyz')
  assert.equal(refreshed.refreshToken, 'rotated_refresh_token_xyz')
  assert.equal(qboMain.loadTokens(dir2).refreshToken, 'rotated_refresh_token_xyz')

  // Verify token file is excluded from company exports
  assert.ok(companyMove.SKIPPED_FILES.includes(qboMain.TOKEN_FILE_NAME))

  // Verify error sanitizer redacts sensitive values
  const scrubbed = qboMain.sanitizeErrorMessage('Failed with Bearer abc.def.ghi and csec_super_secret', ['csec_super_secret'])
  assert.ok(!scrubbed.includes('abc.def.ghi'))
  assert.ok(!scrubbed.includes('csec_super_secret'))
})

test('syncDecompose preserves quickbooksOnline accounts and posted ledger across multi-station sync', () => {
  const original = {
    version: 1,
    quickbooksOnline: {
      environment: 'sandbox',
      bankAccountId: '35',
      bankAccountName: 'Operating Checking',
      apAccountId: '33',
      apAccountName: 'Accounts Payable',
      accounts: { grower: '401' },
      accountNames: { grower: 'Feed Purchases' },
      posted: {
        '9130350000111111:corn_silage:grower:g1': {
          settlementId: 'corn_silage:grower:g1',
          realmId: '9130350000111111',
          environment: 'sandbox',
          entryType: 'check',
          qboTxnId: '501',
          qboBillId: '',
          qboBillPaymentId: '',
          partial: false,
          postedAt: '2026-11-15T12:00:00.000Z',
          txnDate: '2026-11-15',
          net: 12500.5,
          vendorId: '101',
          vendorName: 'River Bend Farms LLC',
          payeeName: 'River Bend Farms',
          commodity: 'corn_silage',
          role: 'grower',
        },
      },
    },
  }

  const entities = [...decomposeCassState(original).values()]
  const rehydrated = rehydrateCassState(entities, {})
  assert.deepEqual(rehydrated.quickbooksOnline, original.quickbooksOnline)
})

test('saves and clears encrypted in-app QBO credentials, enforces in-app > env precedence, and redacts secrets', async () => {
  const dir = tmpDir()
  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (str) => Buffer.from(`KEYCHAIN:${Buffer.from(str, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8')
      assert.ok(text.startsWith('KEYCHAIN:'))
      return Buffer.from(text.slice('KEYCHAIN:'.length), 'base64').toString('utf8')
    },
  }

  const envBoth = { QBO_CLIENT_ID: 'env_client_id_123', QBO_CLIENT_SECRET: 'env_secret_value_456' }
  const inAppId = 'app_client_id_789'
  const inAppSecret = 'app_secret_value_999'

  // 1. Neither saved nor env -> not configured
  const emptyStatus = qboMain.publicConnectionStatus(dir, { safeStorage: mockSafeStorage, env: {} })
  assert.equal(emptyStatus.configured, false)
  assert.equal(emptyStatus.credentialSource, 'none')
  assert.equal(emptyStatus.hasSavedCredentials, false)

  // 2. Env fallback works when no in-app credentials are saved
  const envOnly = qboMain.resolveOAuthConfig(dir, { safeStorage: mockSafeStorage, env: envBoth })
  assert.equal(envOnly.configured, true)
  assert.equal(envOnly.credentialSource, 'env')
  assert.equal(envOnly.clientId, 'env_client_id_123')
  assert.equal(envOnly.clientSecret, 'env_secret_value_456')

  // 3. Save in-app credentials (safeStorage) -> encrypted on disk, takes precedence over env
  qboMain.saveCredentials(dir, { clientId: inAppId, clientSecret: inAppSecret }, { safeStorage: mockSafeStorage })
  const rawCreds = fs.readFileSync(qboMain.credentialsFilePath(dir), 'utf8')
  assert.ok(!rawCreds.includes(inAppId), 'Client ID must not be stored in plaintext')
  assert.ok(!rawCreds.includes(inAppSecret), 'Client Secret must not be stored in plaintext')

  const resolved = qboMain.resolveOAuthConfig(dir, { safeStorage: mockSafeStorage, env: envBoth })
  assert.equal(resolved.configured, true)
  assert.equal(resolved.credentialSource, 'in-app')
  assert.equal(resolved.hasSavedCredentials, true)
  assert.equal(resolved.clientId, inAppId)
  assert.equal(resolved.clientSecret, inAppSecret)

  // publicConnectionStatus must NEVER expose clientId or clientSecret
  const pubStatus = qboMain.publicConnectionStatus(dir, { safeStorage: mockSafeStorage, env: envBoth })
  const pubJson = JSON.stringify(pubStatus)
  assert.equal(pubStatus.configured, true)
  assert.equal(pubStatus.credentialSource, 'in-app')
  assert.equal(pubStatus.hasSavedCredentials, true)
  assert.ok(!pubJson.includes(inAppId))
  assert.ok(!pubJson.includes(inAppSecret))
  assert.ok(!pubJson.includes('env_secret_value_456'))

  // 4. Clear removes saved credentials and falls back to env (or unconfigured if no env)
  qboMain.clearCredentials(dir)
  assert.equal(qboMain.loadCredentials(dir, { safeStorage: mockSafeStorage }), null)
  const afterClearWithEnv = qboMain.resolveOAuthConfig(dir, { safeStorage: mockSafeStorage, env: envBoth })
  assert.equal(afterClearWithEnv.credentialSource, 'env')
  assert.equal(afterClearWithEnv.hasSavedCredentials, false)
  const afterClearNoEnv = qboMain.publicConnectionStatus(dir, { safeStorage: mockSafeStorage, env: {} })
  assert.equal(afterClearNoEnv.configured, false)
  assert.equal(afterClearNoEnv.credentialSource, 'none')

  // 5. AES-256-GCM fallback when safeStorage is unavailable
  const dirFallback = tmpDir()
  qboMain.saveCredentials(dirFallback, { clientId: inAppId, clientSecret: inAppSecret })
  const rawFallback = fs.readFileSync(qboMain.credentialsFilePath(dirFallback), 'utf8')
  assert.ok(!rawFallback.includes(inAppId))
  assert.ok(!rawFallback.includes(inAppSecret))
  const loadedFallback = qboMain.loadCredentials(dirFallback)
  assert.equal(loadedFallback.clientId, inAppId)
  assert.equal(loadedFallback.clientSecret, inAppSecret)

  // 6. Credentials file excluded from companyMove exports
  assert.ok(companyMove.SKIPPED_FILES.includes(qboMain.CREDENTIALS_FILE_NAME))

  // 7. Error redaction scrubs in-app secret from OAuth error messages
  qboMain.saveTokens(dirFallback, {
    accessToken: 'expired_tok',
    refreshToken: 'ref_tok_123',
    realmId: '9130350000111111',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() - 1000,
  })
  await assert.rejects(
    () =>
      qboMain.getValidTokens({
        userDataDir: dirFallback,
        env: {},
        fetchImpl: async () => ({
          ok: false,
          status: 401,
          text: async () => JSON.stringify({ error_description: `Invalid client_secret ${inAppSecret}` }),
        }),
      }),
    (err) => {
      assert.ok(!err.message.includes(inAppSecret), 'Error message must redact saved client secret')
      return true
    },
  )
})

test('uses http://localhost:43821/qbo/callback as default redirect URI and accepts OAuth callback on localhost', async () => {
  assert.equal(qboMain.DEFAULT_REDIRECT_URI, 'http://localhost:43821/qbo/callback')
  const parsed = qboMain.parseRedirectUri()
  assert.equal(parsed.url, 'http://localhost:43821/qbo/callback')
  assert.equal(parsed.hostname, 'localhost')
  assert.equal(parsed.port, 43821)
  assert.equal(parsed.pathname, '/qbo/callback')

  const dir = tmpDir()
  qboMain.saveCredentials(dir, { clientId: 'cid_localhost', clientSecret: 'csec_localhost' })

  const port = 43829
  const redirectUri = `http://localhost:${port}/qbo/callback`
  const status = await qboMain.connectOAuth({
    userDataDir: dir,
    environment: 'sandbox',
    env: { QBO_REDIRECT_URI: redirectUri },
    openExternal: async (authUrl) => {
      const u = new URL(authUrl)
      assert.equal(u.searchParams.get('redirect_uri'), redirectUri)
      const state = u.searchParams.get('state')
      const res = await fetch(`${redirectUri}?code=test_auth_code&state=${encodeURIComponent(state)}&realmId=9130350000999999`)
      assert.equal(res.status, 200)
    },
    fetchImpl: async (url) => {
      if (url === qboMain.INTUIT_TOKEN_URL) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ access_token: 'acc_local', refresh_token: 'ref_local', expires_in: 3600 }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ CompanyInfo: { CompanyName: 'Localhost Sandbox Co' } }),
      }
    },
  })

  assert.equal(status.connected, true)
  assert.equal(status.realmId, '9130350000999999')
  assert.equal(status.companyName, 'Localhost Sandbox Co')
})

test('Production uses only the https website address and Sandbox only an http one on this computer', () => {
  const production = 'https://simpleharvestmanager.com/api/qbo/callback'
  const grokCopy = 'https://simple-harvest.apps.grok.bot/api/qbo/callback'
  const local = { hostname: 'localhost', port: 43821, pathname: '/qbo/callback' }
  assert.equal(qboMain.PRODUCTION_REDIRECT_URI, production)
  assert.deepEqual(qboMain.parseRedirectUri('', 'production'), { url: production, ...local })
  assert.deepEqual(qboMain.parseRedirectUri(grokCopy, 'production'), { url: grokCopy, ...local })
  for (const bad of [
    qboMain.DEFAULT_REDIRECT_URI,
    'https://localhost:43821/qbo/callback',
    'http://simpleharvestmanager.com/api/qbo/callback',
    'https://simpleharvestmanager.com/',
    `${production}?next=1`,
    'https://simpleharvestmanager.com.example.com/api/qbo/callback',
    'https://user@simpleharvestmanager.com/api/qbo/callback',
    'not a url',
  ]) assert.throws(() => qboMain.parseRedirectUri(bad, 'production'), /QBO_PRODUCTION_REDIRECT_URI/, bad)

  assert.equal(qboMain.parseRedirectUri('http://127.0.0.1:5000/cb').port, 5000)
  for (const bad of [production, 'https://localhost:43821/qbo/callback', 'http://example.com/qbo/callback', 'not a url']) {
    assert.throws(() => qboMain.parseRedirectUri(bad, 'sandbox'), /QBO_REDIRECT_URI/, bad)
  }

  // A Sandbox override does not change where Production signs in.
  const status = qboMain.publicConnectionStatus(tmpDir(), { env: { QBO_REDIRECT_URI: 'http://localhost:5000/cb' } })
  assert.deepEqual(status.redirectUris, { sandbox: 'http://localhost:5000/cb', production })
})

test('the website hands sign-ins to the address the app listens on', async () => {
  const site = await import('../../site/server.mjs')
  assert.equal(site.QBO_APP_CALLBACK_URL, qboMain.DEFAULT_REDIRECT_URI)
  assert.equal(new URL(qboMain.PRODUCTION_REDIRECT_URI).pathname, site.QBO_CALLBACK_PATH)
})

/** Signs in to Production with the real site handler in between and Intuit made up. */
async function productionSignIn(dir, callback, { tokenReply } = {}) {
  const site = await import('../../site/server.mjs')
  const requests = []
  const seen = {}
  const visit = async (auth) => {
    seen.redirectUri = auth.searchParams.get('redirect_uri')
    const params = new URLSearchParams(callback(auth.searchParams.get('state')))
    const handed = await site.acceptWeb(new Request(`${seen.redirectUri}?${params}`), site.QBO_CALLBACK_PATH, site.createHandler({ storage: 'file' }))
    assert.equal(handed.status, 303)
    const res = await fetch(handed.headers.get('location'))
    seen.status = res.status
    seen.page = await res.text()
  }
  const status = qboMain.connectOAuth({
    userDataDir: dir,
    environment: 'production',
    env: {},
    openExternal: (authUrl) => {
      seen.browser = visit(new URL(authUrl))
      return seen.browser
    },
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), body: String(init?.body || '') })
      if (url === qboMain.INTUIT_TOKEN_URL) {
        return tokenReply || { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'made_up_access', refresh_token: 'made_up_refresh', expires_in: 3600 }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ CompanyInfo: { CompanyName: 'Made-up Live Co' } }) }
    },
  })
  return { status, requests, seen }
}

function productionDir() {
  const dir = tmpDir()
  qboMain.saveCredentials(dir, { clientId: 'cid_production', clientSecret: 'csec_production' })
  return dir
}

test('Production signs in through the https website callback and stores the tokens encrypted', async () => {
  const dir = productionDir()
  const run = await productionSignIn(dir, (state) => ({ code: 'made_up_code', state, realmId: '9130350000000042' }))
  const status = await run.status
  await run.seen.browser
  assert.equal(run.seen.redirectUri, qboMain.PRODUCTION_REDIRECT_URI)
  assert.equal(new URLSearchParams(run.requests[0].body).get('redirect_uri'), qboMain.PRODUCTION_REDIRECT_URI)
  assert.ok(run.requests[1].url.startsWith(`${qboMain.QBO_PROD_BASE}/9130350000000042/companyinfo/`))
  assert.equal(status.connected, true)
  assert.equal(status.environment, 'production')
  assert.equal(status.companyName, 'Made-up Live Co')
  const saved = fs.readFileSync(qboMain.tokenFilePath(dir), 'utf8')
  assert.doesNotMatch(saved, /made_up|9130350000000042/)
  assert.doesNotMatch(run.seen.page, /made_up_code/)
})

test('a Production sign-in with a wrong state, no company or a cancel is refused before any token request', async () => {
  const wrong = 'cd'.repeat(32)
  for (const [callback, message] of [
    [() => ({ code: 'made_up_code', state: wrong, realmId: '42' }), /state mismatch/],
    [() => ({ error: 'access_denied', state: wrong }), /state mismatch/],
    [(state) => ({ code: 'made_up_code', state }), /did not include code and realmId/],
    [(state) => ({ error: 'access_denied', state }), /authorization failed: access_denied/],
  ]) {
    const dir = productionDir()
    const run = await productionSignIn(dir, callback)
    await assert.rejects(run.status, (err) => message.test(err.message) && !err.message.includes('made_up_code'))
    await run.seen.browser
    assert.equal(run.seen.status, 400)
    assert.deepEqual(run.requests, [])
    assert.equal(fs.existsSync(qboMain.tokenFilePath(dir)), false)
  }
})

test('the app itself refuses a missing or repeated state, and repeated codes', async () => {
  for (const query of [
    () => 'code=made_up_code&realmId=42',
    (state) => `code=made_up_code&realmId=42&state=${state}&state=${state}`,
    (state) => `code=one&code=two&realmId=42&state=${state}`,
    (state) => `code=made_up_code&realmId=not-a-number&state=${state}`,
  ]) {
    const dir = productionDir()
    await assert.rejects(qboMain.connectOAuth({
      userDataDir: dir,
      environment: 'production',
      env: {},
      openExternal: async (authUrl) => {
        const res = await fetch(`${qboMain.DEFAULT_REDIRECT_URI}?${query(new URL(authUrl).searchParams.get('state'))}`)
        assert.equal(res.status, 400)
      },
      fetchImpl: async () => assert.fail('no request may be sent'),
    }), /state mismatch|did not include/)
    assert.equal(fs.existsSync(qboMain.tokenFilePath(dir)), false)
  }
})

test('a refused token request does not repeat the sign-in code or the Client Secret', async () => {
  const run = await productionSignIn(productionDir(), (state) => ({ code: 'made_up_code', state, realmId: '42' }), {
    tokenReply: { ok: false, status: 400, text: async () => JSON.stringify({ error_description: 'bad made_up_code for csec_production' }) },
  })
  await assert.rejects(run.status, (err) => /token request failed/.test(err.message) && !/made_up_code|csec_production/.test(err.message))
})

test('syncSettlements auto-creates missing QBO Vendors with contact info, caches within batch, and blocks inactive vendors', async () => {
  const dir = tmpDir()
  qboMain.saveTokens(dir, {
    accessToken: 'tok_auto_v',
    refreshToken: 'ref_auto_v',
    realmId: '9130350000333333',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })

  const calls = []
  let seq = 1000
  const fakeFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, method: init.method || 'GET', body })
    if (url.includes('/vendor')) {
      seq += 1
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ Vendor: { Id: String(seq), DisplayName: body.DisplayName } }),
      }
    }
    if (url.includes('/purchase')) {
      seq += 1
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ Purchase: { Id: String(seq) } }),
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const entries = [
    {
      id: 'corn_silage:grower:g_new:1',
      role: 'grower',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('grower', 'g_new'),
      payeeName: 'Sunrise Dairy LLC',
      contact: {
        name: 'Sunrise Dairy LLC',
        contactName: 'Sam Miller',
        phone: '970-555-0199',
        email: 'billing@sunrisedairy.com',
        address: '4500 County Rd 42, Greeley, CO 80631',
      },
      net: 4200,
      lines: [{ accountKey: 'grower', amount: 4200, memo: 'Grower payout 1' }],
    },
    {
      id: 'corn_silage:grower:g_new:2',
      role: 'grower',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('grower', 'g_new'),
      payeeName: 'Sunrise Dairy LLC',
      contact: { name: 'Sunrise Dairy LLC' },
      net: 1800,
      lines: [{ accountKey: 'grower', amount: 1800, memo: 'Grower payout 2' }],
    },
  ]

  const accounts = [
    { Id: '35', Name: 'Operating Checking', AccountType: 'Bank', Active: true },
    { Id: '401', Name: 'Feed Purchases', AccountType: 'Expense', Active: true },
  ]
  const qboConfig = { ownerRealmId: '9130350000333333', bankAccountId: '35', accounts: { grower: '401' }, posted: {} }

  const res = await qboMain.syncSettlements({
    entries,
    entryType: 'check',
    txnDate: '2026-11-20',
    qboConfig,
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors: [],
    accounts,
  })

  assert.equal(res.ok, true)
  assert.equal(res.createdVendors.length, 1, 'Should auto-create the vendor only once for both settlements')
  assert.equal(res.createdVendors[0].DisplayName, 'Sunrise Dairy LLC')
  assert.equal(res.posted.length, 2)

  const vendorPosts = calls.filter((c) => c.url.includes('/vendor'))
  assert.equal(vendorPosts.length, 1)
  assert.equal(vendorPosts[0].body.DisplayName, 'Sunrise Dairy LLC')
  assert.equal(vendorPosts[0].body.PrimaryPhone.FreeFormNumber, '970-555-0199')
  assert.equal(vendorPosts[0].body.PrimaryEmailAddr.Address, 'billing@sunrisedairy.com')
  assert.deepEqual(vendorPosts[0].body.BillAddr, {
    Line1: '4500 County Rd 42',
    City: 'Greeley',
    CountrySubDivisionCode: 'CO',
    PostalCode: '80631',
  })

  // Inactive vendor must still block sync instead of attempting duplicate creation
  const blocked = await qboMain.syncSettlements({
    entries: [entries[0]],
    entryType: 'check',
    txnDate: '2026-11-20',
    qboConfig,
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors: [{ Id: '99', DisplayName: 'Sunrise Dairy LLC', Active: false }],
    accounts,
  })
  assert.equal(blocked.ok, false)
  assert.ok(blocked.errors.some((e) => e.includes('inactive')))
})

function makeSampleResellData() {
  const resellCustomers = [
    {
      id: 'cust1',
      name: 'Platte Valley Feeders',
      contactName: 'Dana Brooks',
      phone: '970-555-0144',
      email: 'ap@plattevalley.com',
      billingAddress: { address: '1200 Main St, Fort Morgan, CO 80701' },
      deliveryAddress: { address: '9800 Hwy 34, Brush, CO 80723' },
    },
  ]
  const sales = [
    {
      id: 'sale1',
      saleNumber: 'S-101',
      quoteNumber: 'Q-101',
      commodity: 'corn_silage',
      customerId: 'cust1',
      buyerName: 'Platte Valley Feeders',
      status: 'confirmed',
      tons: 100,
      pricePerTon: 55,
      freightMode: 'per_ton',
      freightRate: 6,
      loads: [
        { id: 'l1', bolNumber: 'BOL-1', date: '2026-10-05', ticketNumber: 'T-501', grossLb: 80000, tareLb: 30000 }, // 25.000 tons
        { id: 'l2', bolNumber: 'BOL-2', date: '2026-10-06', ticketNumber: 'T-502', grossLb: 76000, tareLb: 30000 }, // 23.000 tons
      ],
      invoices: [
        {
          id: 'inv1',
          number: 'INV-2001',
          date: '2026-10-07',
          dueDate: '2026-11-06',
          loadIds: ['l1', 'l2'],
          tons: 48,
          amount: 2928, // 48 * (55 + 6) = 2640 product + 288 freight
          paidAt: '',
        },
      ],
    },
  ]
  return { sales, resellCustomers }
}

test('syncResellInvoices auto-creates Customer, posts per-load Invoice + freight, and later posts Payment without duplicating Invoice', async () => {
  const dir = tmpDir()
  qboMain.saveTokens(dir, {
    accessToken: 'tok_resell_123456',
    refreshToken: 'ref_resell_123456',
    realmId: '9130350000444444',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })

  const calls = []
  let seq = 2000
  const fakeFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, method: init.method || 'GET', body })
    if (url.includes('/customer')) {
      seq += 1
      return { ok: true, status: 200, text: async () => JSON.stringify({ Customer: { Id: String(seq), DisplayName: body.DisplayName } }) }
    }
    if (url.includes('/invoice')) {
      seq += 1
      return { ok: true, status: 200, text: async () => JSON.stringify({ Invoice: { Id: String(seq) } }) }
    }
    if (url.includes('/payment')) {
      seq += 1
      return { ok: true, status: 200, text: async () => JSON.stringify({ Payment: { Id: String(seq) } }) }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const { sales, resellCustomers } = makeSampleResellData()
  const entries = QbOnline.collectResellInvoiceEntries({ sales, resellCustomers, commodity: 'all' })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].lines.length, 4) // 2 loads * (product + freight)

  const items = [
    { Id: '701', Name: 'Resell Silage', Type: 'Service', Active: true },
    { Id: '702', Name: 'Resell Freight', Type: 'Service', Active: true },
  ]
  const accounts = [{ Id: '35', Name: 'Operating Checking', AccountType: 'Bank', Active: true }]
  const qboConfig = {
    ownerRealmId: '9130350000444444',
    resellProductItemId: '701',
    resellProductItemName: 'Resell Silage',
    resellFreightItemId: '702',
    resellFreightItemName: 'Resell Freight',
    resellPaymentDepositAccountId: '35',
    resellPaymentDepositAccountName: 'Operating Checking',
    postedInvoices: {},
  }

  // 1. First sync (unpaid): auto-creates Customer + posts Invoice with 4 per-load lines
  const run1 = await qboMain.syncResellInvoices({
    entries,
    qboConfig,
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    customers: [],
    items,
    accounts,
  })

  assert.equal(run1.ok, true)
  assert.equal(run1.createdCustomers.length, 1)
  assert.equal(run1.createdCustomers[0].DisplayName, 'Platte Valley Feeders')
  assert.equal(run1.posted.length, 1)
  assert.equal(run1.posted[0].qboInvoiceId, '2002')
  assert.equal(run1.posted[0].qboPaymentId, '')

  const custCall = calls.find((c) => c.url.includes('/customer'))
  assert.equal(custCall.body.PrimaryEmailAddr.Address, 'ap@plattevalley.com')
  assert.equal(custCall.body.BillAddr.City, 'Fort Morgan')
  assert.equal(custCall.body.ShipAddr.City, 'Brush')

  const invCall = calls.find((c) => c.url.includes('/invoice'))
  assert.equal(invCall.body.DocNumber, 'INV-2001')
  assert.equal(invCall.body.TxnDate, '2026-10-07')
  assert.equal(invCall.body.DueDate, '2026-11-06')
  assert.ok(invCall.body.PrivateNote.includes('[SH:resell:inv1]'))
  assert.equal(invCall.body.Line.length, 4)
  assert.equal(invCall.body.Line[0].DetailType, 'SalesItemLineDetail')
  assert.equal(invCall.body.Line[0].SalesItemLineDetail.ItemRef.value, '701')
  assert.equal(invCall.body.Line[0].SalesItemLineDetail.Qty, 25)
  assert.equal(invCall.body.Line[0].Amount, 1375)
  assert.equal(invCall.body.Line[1].SalesItemLineDetail.ItemRef.value, '702')
  assert.equal(invCall.body.Line[1].Amount, 150)

  let postedInvoices = {}
  for (const rec of run1.posted) {
    postedInvoices = QbOnline.recordPostedInvoice(postedInvoices, rec)
  }
  assert.ok(postedInvoices['9130350000444444:resell:inv1'], 'Ledger key must be scoped by realmId:resell:invoiceId')

  // 2. Re-run while still unpaid -> skipped, zero new API calls
  const callsBeforeRun2 = calls.length
  const run2 = await qboMain.syncResellInvoices({
    entries,
    qboConfig: { ...qboConfig, postedInvoices },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    customers: run1.createdCustomers,
    items,
    accounts,
  })
  assert.equal(run2.ok, true)
  assert.equal(run2.skipped.length, 1)
  assert.equal(calls.length, callsBeforeRun2)

  // 3. Mark invoice paid and sync again -> posts ONLY Payment linked to Invoice 2002 (no duplicate Invoice)
  sales[0].invoices[0].paidAt = '2026-10-20'
  const paidEntries = QbOnline.collectResellInvoiceEntries({ sales, resellCustomers, commodity: 'all' })
  const run3 = await qboMain.syncResellInvoices({
    entries: paidEntries,
    qboConfig: { ...qboConfig, postedInvoices },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    customers: run1.createdCustomers,
    items,
    accounts,
  })
  assert.equal(run3.ok, true)
  assert.equal(run3.posted.length, 1)
  assert.equal(run3.posted[0].qboInvoiceId, '2002')
  assert.equal(run3.posted[0].qboPaymentId, '2003')

  const invoicePosts = calls.filter((c) => c.url.includes('/invoice'))
  const paymentPosts = calls.filter((c) => c.url.includes('/payment'))
  assert.equal(invoicePosts.length, 1, 'Must never duplicate Invoice when recording later Payment')
  assert.equal(paymentPosts.length, 1)
  assert.equal(paymentPosts[0].body.TxnDate, '2026-10-20')
  assert.equal(paymentPosts[0].body.TotalAmt, 2928)
  assert.deepEqual(paymentPosts[0].body.DepositToAccountRef, { value: '35', name: 'Operating Checking' })
  assert.deepEqual(paymentPosts[0].body.Line[0].LinkedTxn, [{ TxnId: '2002', TxnType: 'Invoice' }])
})

test('syncDecompose preserves quickbooksOnline resell item mappings and postedInvoices ledger across multi-station sync', () => {
  const original = {
    version: 1,
    quickbooksOnline: {
      ...QbOnline.defaultQbOnlineState(),
      resellProductItemId: '701',
      resellProductItemName: 'Resell Silage',
      resellFreightItemId: '702',
      resellFreightItemName: 'Resell Freight',
      resellPaymentDepositAccountId: '35',
      resellPaymentDepositAccountName: 'Operating Checking',
      postedInvoices: {
        '9130350000444444:resell:inv1': {
          invoiceId: 'inv1',
          invoiceNumber: 'INV-2001',
          realmId: '9130350000444444',
          environment: 'sandbox',
          qboInvoiceId: '2002',
          qboPaymentId: '2003',
          partial: false,
          postedAt: '2026-10-20T12:00:00.000Z',
          txnDate: '2026-10-07',
          paidAt: '2026-10-20',
          amount: 2928,
          customerId: '2001',
          customerName: 'Platte Valley Feeders',
          buyerName: 'Platte Valley Feeders',
          commodity: 'corn_silage',
        },
      },
    },
  }
  const entities = [...decomposeCassState(original).values()]
  const rehydrated = rehydrateCassState(entities, {})
  assert.deepEqual(rehydrated.quickbooksOnline, original.quickbooksOnline)
})

test('resellCommodityCode maps all Simple Harvest commodities and provides clean fallbacks for custom commodities', () => {
  assert.equal(QbOnline.resellCommodityCode('corn_silage'), 'CS')
  assert.equal(QbOnline.resellCommodityCode('alfalfa_silage'), 'AH')
  assert.equal(QbOnline.resellCommodityCode('hmc'), 'HMC')
  assert.equal(QbOnline.resellCommodityCode('sorghum_silage'), 'SS')
  assert.equal(QbOnline.resellCommodityCode('small_grains_silage'), 'SG')
  assert.equal(QbOnline.resellCommodityCode('dry_corn'), 'DC')

  // Human-readable labels / aliases
  assert.equal(QbOnline.resellCommodityCode('Corn Silage'), 'CS')
  assert.equal(QbOnline.resellCommodityCode('Alfalfa Haylage'), 'AH')
  assert.equal(QbOnline.resellCommodityCode('High Moisture Corn'), 'HMC')
  assert.equal(QbOnline.resellCommodityCode('Sorghum Silage'), 'SS')
  assert.equal(QbOnline.resellCommodityCode('Small Grains Silage'), 'SG')

  // Custom commodities and empty fallback
  assert.equal(QbOnline.resellCommodityCode('Wheat Straw'), 'WS')
  assert.equal(QbOnline.resellCommodityCode('Sudan Grass Hay'), 'SGH')
  assert.equal(QbOnline.resellCommodityCode('barley'), 'BAR')
  assert.equal(QbOnline.resellCommodityCode('oats'), 'OATS')
  assert.equal(QbOnline.resellCommodityCode(''), 'RS')
  assert.equal(QbOnline.resellCommodityCode(null), 'RS')
})

test('formatResellInvoiceNumber formats SH<seq>-<CODE> and enforces QBO 21-char DocNumber limit', () => {
  assert.equal(QbOnline.formatResellInvoiceNumber(5001, 'corn_silage'), 'SH5001-CS')
  assert.equal(QbOnline.formatResellInvoiceNumber(5002, 'alfalfa_silage'), 'SH5002-AH')
  assert.equal(QbOnline.formatResellInvoiceNumber(1043, 'hmc'), 'SH1043-HMC')
  assert.equal(QbOnline.formatResellInvoiceNumber(77, 'sorghum_silage'), 'SH77-SS')
  assert.equal(QbOnline.formatResellInvoiceNumber(88, 'small_grains_silage'), 'SH88-SG')
  assert.equal(QbOnline.formatResellInvoiceNumber(99, 'dry_corn'), 'SH99-DC')
  assert.equal(QbOnline.formatResellInvoiceNumber('invalid', 'corn_silage'), 'SH5001-CS')

  // Oversized sequence must stay <= 21 chars while keeping SH prefix and commodity suffix
  const longDoc = QbOnline.formatResellInvoiceNumber(9876543210987654, 'hmc')
  assert.ok(longDoc.length <= QbOnline.QBO_DOC_NUMBER_MAX_LEN, `Expected <= 21 chars, got ${longDoc.length}: ${longDoc}`)
  assert.ok(longDoc.startsWith('SH'))
  assert.ok(longDoc.endsWith('-HMC'))
})

test('parseInvoiceSequenceNumber extracts numeric sequence from plain, SH, and prefixed QBO DocNumbers', () => {
  assert.equal(QbOnline.parseInvoiceSequenceNumber('5000'), 5000)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('1042'), 1042)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('00123'), 123)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('SH5001-CS'), 5001)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('sh5002-ah'), 5002)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('SH1043-HMC'), 1043)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('INV-2050'), 2050)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('2026-1042'), 1042)
  assert.equal(QbOnline.parseInvoiceSequenceNumber('DRAFT'), null)
  assert.equal(QbOnline.parseInvoiceSequenceNumber(''), null)
  assert.equal(QbOnline.parseInvoiceSequenceNumber(null), null)
})

test('computeNextInvoiceNumberFromDocNumbers finds highest numeric sequence across mixed QBO DocNumbers', () => {
  const res = QbOnline.computeNextInvoiceNumberFromDocNumbers([
    { Id: '1', DocNumber: '1042' },
    { Id: '2', DocNumber: '5000' },
    { Id: '3', DocNumber: 'SH5001-CS' },
    { Id: '4', DocNumber: 'DRAFT' },
    { Id: '5', DocNumber: 'INV-4999' },
  ])
  assert.equal(res.found, true)
  assert.equal(res.highestSequence, 5001)
  assert.equal(res.highestDocNumber, 'SH5001-CS')
  assert.equal(res.nextInvoiceNumber, 5002)
  assert.equal(res.scannedCount, 5)

  const empty = QbOnline.computeNextInvoiceNumberFromDocNumbers([], 6001)
  assert.equal(empty.found, false)
  assert.equal(empty.highestSequence, null)
  assert.equal(empty.nextInvoiceNumber, 6001)
})

test('allocateResellInvoiceNumber increments sequence in store and preserves existing invoice numbers', () => {
  let state = {
    resellSettings: { nextBolNumber: 1001, nextInvoiceNumber: 5001, origin: { label: 'Yard' } },
    setResellSettings(patch) {
      state = {
        ...state,
        resellSettings: { ...state.resellSettings, ...patch },
      }
    },
  }
  const fakeStore = {
    getState: () => state,
    setState: (patch) => {
      state = { ...state, ...patch }
    },
  }

  const existingInvoices = [
    { id: 'inv-old', number: '4999', amount: 1200 },
  ]

  const first = QbOnline.allocateResellInvoiceNumber(fakeStore, 'corn_silage')
  const second = QbOnline.allocateResellInvoiceNumber(fakeStore, 'alfalfa_silage')
  const third = QbOnline.allocateResellInvoiceNumber(fakeStore) // defaults to HMC

  assert.equal(first, 'SH5001-CS')
  assert.equal(second, 'SH5002-AH')
  assert.equal(third, 'SH5003-HMC')
  assert.equal(state.resellSettings.nextInvoiceNumber, 5004)
  assert.equal(state.resellSettings.origin.label, 'Yard')
  assert.equal(existingInvoices[0].number, '4999', 'Existing invoice numbers must remain untouched')
})

test('fetchNextInvoiceNumber queries QBO Invoice DocNumbers and returns max + 1', async () => {
  const dir = tmpDir()
  qboMain.saveTokens(dir, {
    accessToken: 'live-access-token',
    refreshToken: 'live-refresh-token',
    realmId: '9130350000555555',
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
    refreshTokenExpiresAt: Date.now() + 86400 * 1000,
  })

  const urls = []
  const fakeFetch = async (url) => {
    urls.push(String(url))
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          QueryResponse: {
            Invoice: [
              { Id: '301', DocNumber: '5000', TxnDate: '2026-10-01' },
              { Id: '302', DocNumber: 'SH5004-CS', TxnDate: '2026-10-05' },
              { Id: '303', DocNumber: '1042', TxnDate: '2026-09-15' },
            ],
          },
        }),
    }
  }

  const res = await qboMain.fetchNextInvoiceNumber({
    userDataDir: dir,
    fetchImpl: fakeFetch,
  })

  assert.equal(urls.length, 1)
  assert.ok(urls[0].includes('/v3/company/9130350000555555/query'))
  assert.ok(String(new URL(urls[0]).searchParams.get('query') || '').includes('FROM Invoice'))
  assert.equal(res.found, true)
  assert.equal(res.highestSequence, 5004)
  assert.equal(res.highestDocNumber, 'SH5004-CS')
  assert.equal(res.nextInvoiceNumber, 5005)
  assert.equal(res.realmId, '9130350000555555')
})

test('migrates legacy single-record posted entry (Check #145, $5,137.30) into transactions array with no data loss', () => {
  const legacyPosted = {
    '9341458937261719:hmc:grower:g1': {
      settlementId: 'hmc:grower:g1',
      realmId: '9341458937261719',
      environment: 'sandbox',
      entryType: 'check',
      qboTxnId: '145',
      qboBillId: '',
      qboBillPaymentId: '',
      partial: false,
      postedAt: '2026-12-18T22:40:00.000Z',
      txnDate: '2026-12-18',
      net: 5137.3,
      vendorId: '56',
      vendorName: 'Quick Test Book',
      payeeName: 'Quick Test Book',
      commodity: 'hmc',
      role: 'grower',
    },
  }

  const normalized = QbOnline.normalizeQbOnlineState({ posted: legacyPosted })
  const rec = normalized.posted['9341458937261719:hmc:grower:g1']
  assert.ok(rec)
  assert.equal(rec.postedTotal, 5137.3)
  assert.equal(rec.net, 5137.3)
  assert.equal(rec.qboTxnId, '145')
  assert.equal(rec.transactions.length, 1)
  assert.equal(rec.transactions[0].qboTxnId, '145')
  assert.equal(rec.transactions[0].amount, 5137.3)
  assert.equal(rec.transactions[0].sequence, 1)

  // With unchanged $5,137.30 total, Check #145 is fully posted (remaining = 0) and must not re-post
  const unchangedEntry = {
    id: 'hmc:grower:g1',
    role: 'grower',
    commodity: 'hmc',
    commodityName: 'High Moisture Corn',
    payeeKey: QbIif.payeeKey('grower', 'g1'),
    payeeName: 'Quick Test Book',
    net: 5137.3,
    memo: 'High Moisture Corn grower settlement',
    lines: [{ accountKey: 'grower', amount: 5137.3, memo: 'High Moisture Corn grower payout' }],
  }
  const bal = QbOnline.computeSettlementBalance(normalized.posted, unchangedEntry, '9341458937261719')
  assert.equal(bal.status, 'posted')
  assert.equal(bal.remaining, 0)
  assert.equal(bal.toPost, 0)
  assert.equal(bal.canPost, false)
})

test('posts only the unposted delta ($5,898.79) after Check #145, skips at zero, blocks when overposted, and handles a 3rd load', async () => {
  const dir = tmpDir()
  const realmId = '9341458937261719'
  qboMain.saveTokens(dir, {
    accessToken: 'tok_delta_123456',
    refreshToken: 'ref_delta_123456',
    realmId,
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })

  const vendors = [{ Id: '56', DisplayName: 'Quick Test Book', Active: true }]
  const accounts = [
    { Id: '35', Name: 'Checking', AccountType: 'Bank', Active: true },
    { Id: '401', Name: 'Feed Purchases', AccountType: 'Expense', Active: true },
  ]

  // Start with legacy Check #145 ($5,137.30) already in ledger
  let ledger = QbOnline.normalizeQbOnlineState({
    posted: {
      [`${realmId}:hmc:grower:g1`]: {
        settlementId: 'hmc:grower:g1',
        realmId,
        environment: 'sandbox',
        entryType: 'check',
        qboTxnId: '145',
        partial: false,
        postedAt: '2026-12-18T22:40:00.000Z',
        txnDate: '2026-12-18',
        net: 5137.3,
        vendorId: '56',
        vendorName: 'Quick Test Book',
        payeeName: 'Quick Test Book',
        commodity: 'hmc',
        role: 'grower',
      },
    },
  }).posted

  const apiCalls = []
  let seq = 145
  const fakeFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    apiCalls.push({ url, method: init.method || 'GET', body })
    if (url.includes('/purchase')) {
      seq += 1
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ Purchase: { Id: String(seq) } }),
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const makeEntry = (net) => ({
    id: 'hmc:grower:g1',
    role: 'grower',
    commodity: 'hmc',
    commodityName: 'High Moisture Corn',
    payeeKey: QbIif.payeeKey('grower', 'g1'),
    payeeName: 'Quick Test Book',
    net,
    memo: 'High Moisture Corn grower settlement',
    lines: [{ accountKey: 'grower', amount: net, memo: 'High Moisture Corn grower payout' }],
  })

  // 1. Second load raises total to $11,036.09 -> remaining is $5,898.79
  const entry2 = makeEntry(11036.09)
  const bal2 = QbOnline.computeSettlementBalance(ledger, entry2, realmId)
  assert.equal(bal2.status, 'delta')
  assert.equal(bal2.postedTotal, 5137.3)
  assert.equal(bal2.remaining, 5898.79)
  assert.equal(bal2.toPost, 5898.79)
  assert.equal(bal2.canPost, true)

  const sync2 = await qboMain.syncSettlements({
    entries: [entry2],
    entryType: 'check',
    txnDate: '2026-12-18',
    qboConfig: { ownerRealmId: '9341458937261719', bankAccountId: '35', accounts: { grower: '401' }, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })
  assert.equal(sync2.ok, true)
  assert.equal(sync2.posted.length, 1)
  assert.equal(sync2.posted[0].amount, 5898.79)
  assert.equal(sync2.posted[0].qboTxnId, '146')
  assert.equal(apiCalls.length, 1)
  assert.equal(apiCalls[0].body.Line[0].Amount, 5898.79)
  assert.match(apiCalls[0].body.PrivateNote, /additional payout/i)
  assert.ok(apiCalls[0].body.PrivateNote.includes('[SH:hmc:grower:g1#2]'))

  for (const rec of sync2.posted) {
    ledger = QbOnline.recordPostedSettlement(ledger, rec)
  }
  const recAfter2 = QbOnline.findPostedRecord(ledger, 'hmc:grower:g1', realmId)
  assert.equal(recAfter2.postedTotal, 11036.09)
  assert.equal(recAfter2.transactions.length, 2)
  assert.equal(recAfter2.transactions[0].qboTxnId, '145')
  assert.equal(recAfter2.transactions[1].qboTxnId, '146')

  // 2. Re-run with same $11,036.09 -> zero remaining, skipped with no API call
  const syncZero = await qboMain.syncSettlements({
    entries: [entry2],
    entryType: 'check',
    txnDate: '2026-12-18',
    qboConfig: { ownerRealmId: '9341458937261719', bankAccountId: '35', accounts: { grower: '401' }, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })
  assert.equal(syncZero.ok, true)
  assert.equal(syncZero.posted.length, 0)
  assert.equal(syncZero.skipped.length, 1)
  assert.equal(apiCalls.length, 1)

  // 3. Negative remaining (load edited/deleted down to $9,500.00) -> blocked with overposted warning
  const entryLower = makeEntry(9500)
  const balOver = QbOnline.computeSettlementBalance(ledger, entryLower, realmId)
  assert.equal(balOver.status, 'overposted')
  assert.equal(balOver.overpostedBy, 1536.09)
  assert.equal(balOver.canPost, false)

  const syncOver = await qboMain.syncSettlements({
    entries: [entryLower],
    entryType: 'check',
    txnDate: '2026-12-18',
    qboConfig: { ownerRealmId: '9341458937261719', bankAccountId: '35', accounts: { grower: '401' }, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })
  assert.equal(syncOver.ok, false)
  assert.equal(syncOver.posted.length, 0)
  assert.ok(syncOver.errors.some((e) => e.includes('Overposted by $1536.09')))
  assert.equal(apiCalls.length, 1, 'Overposted settlement must not issue any POST request')

  // 4. Third load raises total to $14,250.50 -> posts $3,214.41 with #3 tag
  const entry3 = makeEntry(14250.5)
  const sync3 = await qboMain.syncSettlements({
    entries: [entry3],
    entryType: 'check',
    txnDate: '2026-12-19',
    qboConfig: { ownerRealmId: '9341458937261719', bankAccountId: '35', accounts: { grower: '401' }, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })
  assert.equal(sync3.ok, true)
  assert.equal(sync3.posted.length, 1)
  assert.equal(sync3.posted[0].amount, 3214.41)
  assert.equal(apiCalls.length, 2)
  assert.equal(apiCalls[1].body.Line[0].Amount, 3214.41)
  assert.ok(apiCalls[1].body.PrivateNote.includes('[SH:hmc:grower:g1#3]'))

  for (const rec of sync3.posted) {
    ledger = QbOnline.recordPostedSettlement(ledger, rec)
  }
  const recAfter3 = QbOnline.findPostedRecord(ledger, 'hmc:grower:g1', realmId)
  assert.equal(recAfter3.postedTotal, 14250.5)
  assert.equal(recAfter3.transactions.length, 3)
})

test('preserves partial-Bill retry behavior on a delta transaction without duplicating the Bill or prior Check #145', async () => {
  const dir = tmpDir()
  const realmId = '9341458937261719'
  qboMain.saveTokens(dir, {
    accessToken: 'tok_delta_bill_123',
    refreshToken: 'ref_delta_bill_123',
    realmId,
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })

  const vendors = [{ Id: '56', DisplayName: 'Quick Test Book', Active: true }]
  const accounts = [
    { Id: '35', Name: 'Checking', AccountType: 'Bank', Active: true },
    { Id: '33', Name: 'Accounts Payable', AccountType: 'Accounts Payable', Active: true },
    { Id: '401', Name: 'Feed Purchases', AccountType: 'Expense', Active: true },
  ]

  let ledger = QbOnline.recordPostedSettlement(
    {},
    {
      settlementId: 'hmc:grower:g1',
      realmId,
      environment: 'sandbox',
      entryType: 'check',
      qboTxnId: '145',
      partial: false,
      postedAt: '2026-12-18T22:40:00.000Z',
      txnDate: '2026-12-18',
      amount: 5137.3,
      net: 5137.3,
      vendorId: '56',
      vendorName: 'Quick Test Book',
      payeeName: 'Quick Test Book',
      commodity: 'hmc',
      role: 'grower',
    },
  )

  const calls = []
  let failPaymentOnce = true
  const fakeFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, body })
    if (url.includes('/billpayment')) {
      if (failPaymentOnce) {
        failPaymentOnce = false
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ Fault: { Error: [{ Message: 'Transient payment error' }] } }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ BillPayment: { Id: '8802' } }),
      }
    }
    if (url.includes('/bill')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ Bill: { Id: '7701' } }),
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const entry2 = {
    id: 'hmc:grower:g1',
    role: 'grower',
    commodity: 'hmc',
    commodityName: 'High Moisture Corn',
    payeeKey: QbIif.payeeKey('grower', 'g1'),
    payeeName: 'Quick Test Book',
    net: 11036.09,
    memo: 'High Moisture Corn grower settlement',
    lines: [{ accountKey: 'grower', amount: 11036.09, memo: 'High Moisture Corn grower payout' }],
  }

  // Attempt 1: Bill #7701 succeeds for $5,898.79, BillPayment fails
  const attempt1 = await qboMain.syncSettlements({
    entries: [entry2],
    entryType: 'bill',
    txnDate: '2026-12-18',
    qboConfig: { ownerRealmId: '9341458937261719', bankAccountId: '35', apAccountId: '33', accounts: { grower: '401' }, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch, [{ Id: '7701', TotalAmt: 5898.79, Balance: 5898.79, VendorRef: { value: '101' } }]),
    vendors,
    accounts,
  })
  assert.equal(attempt1.ok, false)
  assert.equal(attempt1.posted.length, 1)
  assert.equal(attempt1.posted[0].partial, true)
  assert.equal(attempt1.posted[0].qboBillId, '7701')
  assert.equal(attempt1.posted[0].amount, 5898.79)

  for (const rec of attempt1.posted) {
    ledger = QbOnline.recordPostedSettlement(ledger, rec)
  }

  // Prior Check #145 stays intact, postedTotal is still $5,137.30, status is 'partial'
  const balPartial = QbOnline.computeSettlementBalance(ledger, entry2, realmId)
  assert.equal(balPartial.status, 'partial')
  assert.equal(balPartial.postedTotal, 5137.3)
  assert.equal(balPartial.toPost, 5898.79)
  assert.equal(balPartial.pendingPartial.qboBillId, '7701')

  // Attempt 2: retry posts ONLY BillPayment #8802 linked to Bill #7701 for $5,898.79
  const attempt2 = await qboMain.syncSettlements({
    entries: [entry2],
    entryType: 'bill',
    txnDate: '2026-12-18',
    qboConfig: { ownerRealmId: '9341458937261719', bankAccountId: '35', apAccountId: '33', accounts: { grower: '401' }, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch, [{ Id: '7701', TotalAmt: 5898.79, Balance: 5898.79, VendorRef: { value: '101' } }]),
    vendors,
    accounts,
  })
  assert.equal(attempt2.ok, true)
  assert.equal(attempt2.posted.length, 1)
  assert.equal(attempt2.posted[0].partial, false)
  assert.equal(attempt2.posted[0].qboBillId, '7701')
  assert.equal(attempt2.posted[0].qboBillPaymentId, '8802')

  const billCalls = calls.filter((c) => c.url.includes('/bill') && !c.url.includes('/billpayment'))
  assert.equal(billCalls.length, 1, 'Delta retry must not duplicate the Bill')
  assert.equal(billCalls[0].body.Line[0].Amount, 5898.79)
  assert.equal(calls[calls.length - 1].body.TotalAmt, 5898.79)
  assert.equal(calls[calls.length - 1].body.Line[0].LinkedTxn[0].TxnId, '7701')

  for (const rec of attempt2.posted) {
    ledger = QbOnline.recordPostedSettlement(ledger, rec)
  }
  const finalRec = QbOnline.findPostedRecord(ledger, 'hmc:grower:g1', realmId)
  assert.equal(finalRec.partial, false)
  assert.equal(finalRec.postedTotal, 11036.09)
  assert.equal(finalRec.transactions.length, 2)
  assert.equal(finalRec.transactions[0].qboTxnId, '145')
  assert.equal(finalRec.transactions[1].qboBillId, '7701')
  assert.equal(finalRec.transactions[1].qboBillPaymentId, '8802')
})

test('per-load selection: single-load and multi-load selection posts ONE combined check with ticket numbers in memo, while haulers/choppers stay settlement-level', async () => {
  const dir = tmpDir()
  const realmId = '9130350000991111'
  qboMain.saveTokens(dir, {
    accessToken: 'tok_live_perload',
    refreshToken: 'ref_live_perload',
    realmId,
    environment: 'sandbox',
    accessTokenExpiresAt: Date.now() + 3600 * 1000,
  })

  const growerEntry = {
    id: 'corn_silage:grower:g1',
    role: 'grower',
    commodity: 'corn_silage',
    commodityName: 'Corn Silage',
    payeeKey: QbIif.payeeKey('grower', 'g1'),
    payeeName: 'River Bend Farms',
    dueDate: '2026-12-10',
    net: 4500,
    memo: 'Corn Silage grower settlement',
    lines: [{ accountKey: 'grower', amount: 4500, memo: 'Corn Silage grower payout' }],
    loads: [
      { loadId: 'T101', baseLoadId: 'T101', ticketNumber: 'T101', date: '2026-10-01', tons: 20, net: 1000, mileageDeduct: 0 },
      { loadId: 'T102', baseLoadId: 'T102', ticketNumber: 'T102', date: '2026-10-02', tons: 30, net: 1500, mileageDeduct: 0 },
      { loadId: 'T103', baseLoadId: 'T103', ticketNumber: 'T103', date: '2026-10-03', tons: 40, net: 2000, mileageDeduct: 0 },
    ],
  }
  const haulerEntry = {
    id: 'corn_silage:hauler:h1',
    role: 'hauler',
    commodity: 'corn_silage',
    commodityName: 'Corn Silage',
    payeeKey: QbIif.payeeKey('hauler', 'h1'),
    payeeName: 'Valley Hauling Co',
    dueDate: '',
    net: 800,
    memo: 'Corn Silage hauling settlement',
    lines: [{ accountKey: 'hauler', amount: 800, memo: 'Corn Silage hauling' }],
  }

  assert.equal(QbOnline.isPerLoadEntry(growerEntry), true)
  assert.equal(QbOnline.isPerLoadEntry(haulerEntry), false)

  const vendors = [
    { Id: '101', DisplayName: 'River Bend Farms', Active: true },
    { Id: '201', DisplayName: 'Valley Hauling Co', Active: true },
  ]
  const accounts = [
    { Id: '35', Name: 'Operating Checking', FullyQualifiedName: 'Operating Checking', AccountType: 'Bank', Active: true },
    { Id: '401', Name: 'Feed:Grower', FullyQualifiedName: 'Feed:Grower', AccountType: 'Expense', Active: true },
    { Id: '402', Name: 'Harvest:Hauling', FullyQualifiedName: 'Harvest:Hauling', AccountType: 'Expense', Active: true },
  ]

  const calls = []
  let seqId = 600
  const fakeFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, body })
    seqId += 1
    return { ok: true, status: 200, text: async () => JSON.stringify({ Purchase: { Id: String(seqId) } }) }
  }

  // Step 1: Select a single load (T101 -> $1,000)
  const singleEntry = QbOnline.buildEntryFromSelectedLoads(growerEntry, ['T101'], {}, realmId)
  assert.equal(singleEntry.net, 1000)
  assert.equal(singleEntry.loads.length, 1)
  assert.equal(singleEntry.memo, 'Corn Silage grower settlement — Ticket: #T101')

  const res1 = await qboMain.syncSettlements({
    entries: [singleEntry],
    entryType: 'check',
    txnDate: '2026-12-18',
    qboConfig: { ownerRealmId: '9130350000991111', bankAccountId: '35', accounts: { grower: '401', hauler: '402' }, posted: {}, postedLoads: {} },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })
  assert.equal(res1.ok, true)
  assert.equal(res1.posted.length, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.Line[0].Amount, 1000)
  assert.ok(calls[0].body.PrivateNote.includes('Ticket: #T101'))

  let posted = {}
  let postedLoads = {}
  for (const rec of res1.posted) {
    posted = QbOnline.recordPostedSettlement(posted, rec)
    postedLoads = QbOnline.recordPostedLoads(postedLoads, rec)
  }

  // Verify ledger key format: <realmId>:<commodity>:<role>:<loadId>
  const keyT101 = QbOnline.postedLoadLedgerKey('corn_silage', 'grower', 'T101', realmId)
  assert.equal(keyT101, `${realmId}:corn_silage:grower:T101`)
  assert.ok(postedLoads[keyT101])
  assert.equal(postedLoads[keyT101].qboTxnId, '601')
  assert.equal(postedLoads[keyT101].net, 1000)

  // Step 2: Select multiple loads (T102 + T103 -> ONE combined check for $3,500)
  const multiEntry = QbOnline.buildEntryFromSelectedLoads(growerEntry, ['T102', 'T103'], postedLoads, realmId)
  assert.equal(multiEntry.net, 3500)
  assert.equal(multiEntry.loads.length, 2)
  assert.equal(multiEntry.memo, 'Corn Silage grower settlement — Tickets: #T102, #T103')

  const res2 = await qboMain.syncSettlements({
    entries: [multiEntry],
    entryType: 'check',
    txnDate: '2026-12-19',
    qboConfig: { ownerRealmId: '9130350000991111', bankAccountId: '35', accounts: { grower: '401', hauler: '402' }, posted, postedLoads },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: withBills(fakeFetch),
    vendors,
    accounts,
  })
  assert.equal(res2.ok, true)
  assert.equal(res2.posted.length, 1, 'Multi-load selection must post as ONE combined check')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.Line[0].Amount, 3500)
  assert.ok(calls[1].body.PrivateNote.includes('Tickets: #T102, #T103'))
  assert.ok(calls[1].body.PrivateNote.includes('[SH:corn_silage:grower:g1#2]'))

  for (const rec of res2.posted) {
    posted = QbOnline.recordPostedSettlement(posted, rec)
    postedLoads = QbOnline.recordPostedLoads(postedLoads, rec)
  }

  // Settlement ledger tracks both transactions and total $4,500
  const recG1 = QbOnline.findPostedRecord(posted, 'corn_silage:grower:g1', realmId)
  assert.equal(recG1.postedTotal, 4500)
  assert.equal(recG1.transactions.length, 2)
  assert.deepEqual(recG1.transactions[0].loadIds, ['T101'])
  assert.deepEqual(recG1.transactions[1].loadIds, ['T102', 'T103'])
})

test('posted-load filter: blocks double-payment in UI helpers and prepareQboSyncPlan, and keeps legacy records working', () => {
  const realmId = '9130350000992222'
  const entry = {
    id: 'corn_silage:grower:g1',
    role: 'grower',
    commodity: 'corn_silage',
    commodityName: 'Corn Silage',
    payeeKey: QbIif.payeeKey('grower', 'g1'),
    payeeName: 'River Bend Farms',
    net: 3000,
    memo: 'Corn Silage grower settlement',
    lines: [{ accountKey: 'grower', amount: 3000, memo: 'Corn Silage grower payout' }],
    loads: [
      { loadId: 'T101', baseLoadId: 'T101', ticketNumber: 'T101', date: '2026-10-01', tons: 20, net: 1000, mileageDeduct: 0 },
      { loadId: 'T102', baseLoadId: 'T102', ticketNumber: 'T102', date: '2026-10-02', tons: 40, net: 2000, mileageDeduct: 0 },
    ],
  }

  const postedLoads = QbOnline.recordPostedLoads({}, {
    settlementId: entry.id,
    commodity: 'corn_silage',
    role: 'grower',
    realmId,
    environment: 'sandbox',
    entryType: 'check',
    qboTxnId: '701',
    postedAt: '2026-12-18T12:00:00.000Z',
    txnDate: '2026-12-18',
    loads: [{ loadId: 'T101', baseLoadId: 'T101', ticketNumber: 'T101', net: 1000 }],
  })

  // UI helper filters out T101 even if caller passes both IDs
  const built = QbOnline.buildEntryFromSelectedLoads(entry, ['T101', 'T102'], postedLoads, realmId)
  assert.equal(built.net, 2000)
  assert.deepEqual(built.selectedLoadIds, ['T102'])
  assert.ok(built.memo.includes('Ticket: #T102'))
  assert.ok(!built.memo.includes('#T101'))

  // Passing only already-posted T101 returns null
  assert.equal(QbOnline.buildEntryFromSelectedLoads(entry, ['T101'], postedLoads, realmId), null)

  // prepareQboSyncPlan filters out T101 even if the full entry is passed directly
  const plan = QbOnline.prepareQboSyncPlan({
    entries: [entry],
    qboVendors: [{ Id: '101', DisplayName: 'River Bend Farms', Active: true }],
    qboAccounts: [
      { Id: '35', Name: 'Checking', AccountType: 'Bank', Active: true },
      { Id: '401', Name: 'Grower Exp', AccountType: 'Expense', Active: true },
    ],
    qboConfig: { bankAccountId: '35', accounts: { grower: '401' }, postedLoads },
    entryType: 'check',
    txnDate: '2026-12-18',
    realmId,
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.ready.length, 1)
  assert.equal(plan.ready[0].entry.net, 2000)
  assert.deepEqual(plan.ready[0].entry.selectedLoadIds, ['T102'])

  // If both loads are posted, prepareQboSyncPlan skips the entry completely
  const bothPosted = QbOnline.recordPostedLoads(postedLoads, {
    settlementId: entry.id,
    commodity: 'corn_silage',
    role: 'grower',
    realmId,
    environment: 'sandbox',
    entryType: 'check',
    qboTxnId: '702',
    postedAt: '2026-12-19T12:00:00.000Z',
    txnDate: '2026-12-19',
    loads: [{ loadId: 'T102', baseLoadId: 'T102', ticketNumber: 'T102', net: 2000 }],
  })
  const skipPlan = QbOnline.prepareQboSyncPlan({
    entries: [entry],
    qboVendors: [{ Id: '101', DisplayName: 'River Bend Farms', Active: true }],
    qboAccounts: [
      { Id: '35', Name: 'Checking', AccountType: 'Bank', Active: true },
      { Id: '401', Name: 'Grower Exp', AccountType: 'Expense', Active: true },
    ],
    qboConfig: { bankAccountId: '35', accounts: { grower: '401' }, postedLoads: bothPosted },
    entryType: 'check',
    txnDate: '2026-12-19',
    realmId,
  })
  assert.equal(skipPlan.ready.length, 0)
  assert.equal(skipPlan.skipped.length, 1)

  // Different realmId is NOT blocked by sandbox postedLoads
  const prodPlan = QbOnline.prepareQboSyncPlan({
    entries: [entry],
    qboVendors: [{ Id: '101', DisplayName: 'River Bend Farms', Active: true }],
    qboAccounts: [
      { Id: '35', Name: 'Checking', AccountType: 'Bank', Active: true },
      { Id: '401', Name: 'Grower Exp', AccountType: 'Expense', Active: true },
    ],
    qboConfig: { bankAccountId: '35', accounts: { grower: '401' }, postedLoads: bothPosted },
    entryType: 'check',
    txnDate: '2026-12-19',
    realmId: '9130350000PROD99',
  })
  assert.equal(prodPlan.ready.length, 1)
  assert.equal(prodPlan.ready[0].entry.net, 3000)

  // Legacy record (posted in `posted` before `postedLoads` existed) is still respected and skipped
  const legacyPosted = {
    [`${realmId}:${entry.id}`]: {
      settlementId: entry.id,
      realmId,
      environment: 'sandbox',
      entryType: 'check',
      qboTxnId: '145',
      partial: false,
      postedAt: '2026-12-01T10:00:00.000Z',
      txnDate: '2026-12-01',
      net: 3000,
    },
  }
  const legacyPlan = QbOnline.prepareQboSyncPlan({
    entries: [entry],
    qboVendors: [{ Id: '101', DisplayName: 'River Bend Farms', Active: true }],
    qboAccounts: [
      { Id: '35', Name: 'Checking', AccountType: 'Bank', Active: true },
      { Id: '401', Name: 'Grower Exp', AccountType: 'Expense', Active: true },
    ],
    qboConfig: { bankAccountId: '35', accounts: { grower: '401' }, posted: legacyPosted, postedLoads: {} },
    entryType: 'check',
    txnDate: '2026-12-19',
    realmId,
  })
  assert.equal(legacyPlan.ready.length, 0)
  assert.equal(legacyPlan.skipped.length, 1)
})

test('tranche toggle: Mode A pays 100% of selected loads now, Mode B keeps multi-tranche due-date splits, and switching is undoable', () => {
  const growers = [{ id: 'g1', name: 'Sunset Grain', landownerSplit: false }]
  const contracts = [
    {
      id: 'c1',
      growerId: 'g1',
      name: '2026 HMC Split',
      active: true,
      tranches: [
        { option: 'opt1', label: 'Tranche 1', percentOfTons: 0.5, cmePrice: 4.5, basis: 0.5, payoutDueDate: '2026-12-10' },
        { option: 'opt2', label: 'Tranche 2', percentOfTons: 0.5, cmePrice: 4.5, basis: 0.5, payoutDueDate: '2027-01-15' },
      ],
    },
  ]
  const loads = [
    { id: 'L1', ticketNumber: '1001', growerId: 'g1', contractId: 'c1', deliveredTons: 25, testedMoisture: 25, date: '2026-10-05' },
    { id: 'L2', ticketNumber: '1002', growerId: 'g1', contractId: 'c1', deliveredTons: 30, testedMoisture: 26, date: '2026-10-06' },
  ]
  const settings = { fees: {} }

  // Mode B: multi-tranche due-date splits
  const modeB = QbIif.collectCommodityEntries({
    commodity: 'hmc',
    growers,
    contracts,
    loads,
    settings,
    trancheMode: 'tranche',
  })
  assert.equal(modeB.length, 2, 'Mode B must keep separate entries for each scheduled tranche due date')
  assert.equal(modeB[0].dueDate, '2026-12-10')
  assert.equal(modeB[1].dueDate, '2027-01-15')
  assert.equal(modeB[0].loads.length, 2)
  assert.equal(modeB[0].loads[0].loadId, 'L1:2026-12-10')
  assert.equal(modeB[1].loads[0].loadId, 'L1:2027-01-15')

  // Mode A: 100% of selected loads paid now (single combined entry)
  const modeA = QbIif.collectCommodityEntries({
    commodity: 'hmc',
    growers,
    contracts,
    loads,
    settings,
    trancheMode: 'full',
  })
  assert.equal(modeA.length, 1, 'Mode A must collapse multi-tranche due dates into one 100% pay-now entry')
  assert.equal(modeA[0].dueDate, '')
  assert.equal(modeA[0].loads.length, 2)
  assert.equal(modeA[0].loads[0].loadId, 'L1')
  assert.equal(modeA[0].loads[1].loadId, 'L2')
  const modeBTotal = Math.round((modeB[0].net + modeB[1].net) * 100) / 100
  assert.equal(modeA[0].net, modeBTotal)

  // Undoable toggle: switching back to Mode B returns the exact same split entries
  const modeBAgain = QbIif.collectCommodityEntries({
    commodity: 'hmc',
    growers,
    contracts,
    loads,
    settings,
    trancheMode: 'tranche',
  })
  assert.deepEqual(modeBAgain, modeB)

  // Cross-mode protection: if L1 is posted 100% in Mode A, switching to Mode B marks L1 posted on BOTH tranches
  const postedLoads = QbOnline.recordPostedLoads({}, {
    settlementId: modeA[0].id,
    commodity: 'hmc',
    role: 'grower',
    realmId: 'R1',
    entryType: 'check',
    qboTxnId: '801',
    loads: [modeA[0].loads[0]],
  })
  for (const entry of modeB) {
    const { rows } = QbOnline.getEntryLoadSelectionSummary(entry, [], postedLoads, 'R1')
    assert.equal(rows[0].remaining, 0, 'L1 is fully paid on every due date')
    assert.equal(rows[1].remaining, rows[1].figured, 'L2 is not paid')
  }
})

test('load selection state supports partial indeterminate summary and undo of single-load and all-loads changes', () => {
  const entry = {
    id: 'corn_silage:grower:g1',
    role: 'grower',
    commodity: 'corn_silage',
    commodityName: 'Corn Silage',
    payeeName: 'River Bend Farms',
    net: 4500,
    loads: [
      { loadId: 'T101', baseLoadId: 'T101', ticketNumber: 'T101', date: '2026-10-01', tons: 20, net: 1000 },
      { loadId: 'T102', baseLoadId: 'T102', ticketNumber: 'T102', date: '2026-10-02', tons: 30, net: 1500 },
      { loadId: 'T103', baseLoadId: 'T103', ticketNumber: 'T103', date: '2026-10-03', tons: 40, net: 2000 },
    ],
  }

  // Start with all 3 loads selected
  let sel = QbOnline.createLoadSelectionState({ [entry.id]: ['T101', 'T102', 'T103'] })
  let summary = QbOnline.getEntryLoadSelectionSummary(entry, sel.selectedByEntry[entry.id], {}, 'R1')
  assert.equal(summary.selectedCount, 3)
  assert.equal(summary.totalCount, 3)
  assert.equal(summary.allUnpostedSelected, true)
  assert.equal(summary.indeterminate, false)
  assert.equal(summary.selectedNet, 4500)

  // Uncheck one load -> partial / indeterminate state
  sel = QbOnline.toggleSingleLoadSelection(sel, entry.id, 'T102')
  summary = QbOnline.getEntryLoadSelectionSummary(entry, sel.selectedByEntry[entry.id], {}, 'R1')
  assert.equal(summary.selectedCount, 2)
  assert.equal(summary.allUnpostedSelected, false)
  assert.equal(summary.indeterminate, true)
  assert.equal(summary.selectedNet, 3000)

  // Clear all loads for grower
  sel = QbOnline.toggleAllLoadsSelection(sel, entry.id, ['T101', 'T102', 'T103'], false)
  summary = QbOnline.getEntryLoadSelectionSummary(entry, sel.selectedByEntry[entry.id], {}, 'R1')
  assert.equal(summary.selectedCount, 0)
  assert.equal(summary.indeterminate, false)
  assert.equal(summary.selectedNet, 0)

  // Undo restores the 2-load partial selection
  sel = QbOnline.undoLoadSelection(sel)
  assert.deepEqual(sel.selectedByEntry[entry.id], ['T101', 'T103'])

  // Undo again restores the initial all-3 selection
  sel = QbOnline.undoLoadSelection(sel)
  assert.deepEqual(sel.selectedByEntry[entry.id], ['T101', 'T102', 'T103'])
  assert.equal(sel.history.length, 0)
})

test('syncDecompose preserves quickbooksOnline postedLoads ledger across multi-station sync', () => {
  const original = {
    quickbooksOnline: {
      ...QbOnline.defaultQbOnlineState(),
      bankAccountId: '35',
      postedLoads: {
        '9130350000991111:corn_silage:grower:T101': {
          loadId: 'T101',
          baseLoadId: 'T101',
          ticketNumber: 'T101',
          commodity: 'corn_silage',
          role: 'grower',
          settlementId: 'corn_silage:grower:g1',
          realmId: '9130350000991111',
          environment: 'sandbox',
          entryType: 'check',
          qboTxnId: '601',
          qboBillId: '',
          qboBillPaymentId: '',
          partial: false,
          postedAt: '2026-12-18T12:00:00.000Z',
          txnDate: '2026-12-18',
          net: 1000,
        },
      },
    },
  }
  const entities = [...decomposeCassState(original).values()]
  const rehydrated = rehydrateCassState(entities, {})
  assert.deepEqual(rehydrated.quickbooksOnline.postedLoads, original.quickbooksOnline.postedLoads)
})

test('QuickBooks Online and Desktop (.IIF) panels include setup steps, copyable redirect URI, and key-mixing warning', () => {
  const qboPanel = fs.readFileSync(path.join(__dirname, '..', 'src', 'cass', 'quickbooksOnlinePanel.jsx'), 'utf8')
  const iifPanel = fs.readFileSync(path.join(__dirname, '..', 'src', 'cass', 'quickbooksIifPanel.jsx'), 'utf8')
  assert.match(qboPanel, /data-qbo-copy-redirect="1"/)
  assert.match(qboPanel, /data-qbo-setup-guide="1"/)
  assert.match(qboPanel, /https:\/\/simpleharvestmanager\.com\/api\/qbo\/callback/)
  assert.match(qboPanel, /Do not use Development\/Sandbox keys for Production/)
  assert.match(qboPanel, /never asks for or stores your QuickBooks password/)
  assert.match(iifPanel, /data-qb-iif-setup-guide="1"/)
  assert.match(iifPanel, /Back Up Company/)
  assert.match(iifPanel, /Import → IIF Files/)
})
