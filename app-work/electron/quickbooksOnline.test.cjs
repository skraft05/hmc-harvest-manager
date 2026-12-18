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
    bankAccountId: '35',
    accounts: { grower: '401' },
    posted: {},
  }

  // First sync posts the check
  const first = await qboMain.syncSettlements({
    entries: [growerEntry],
    entryType: 'check',
    txnDate: '2026-11-15',
    qboConfig,
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: fakeFetch,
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
    fetchImpl: fakeFetch,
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
  const prodRun = await qboMain.syncSettlements({
    entries: [growerEntry],
    entryType: 'check',
    txnDate: '2026-11-15',
    qboConfig: { ...qboConfig, posted: ledger },
    iifConfig: {},
    userDataDir: dir,
    fetchImpl: fakeFetch,
    vendors,
    accounts,
  })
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
    fetchImpl: fakeFetch,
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
    fetchImpl: fakeFetch,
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
