'use strict'

const QbIif = require('./quickbooksIif.cjs')

const DEFAULT_QBO_ENVIRONMENT = 'sandbox'

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function money(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Formats YYYY-MM-DD (or Date / US date string) into QuickBooks Online YYYY-MM-DD.
 */
function formatQboDate(value) {
  if (!value) return ''
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return ''
    const yyyy = value.getFullYear()
    const mm = String(value.getMonth() + 1).padStart(2, '0')
    const dd = String(value.getDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
  }
  const raw = String(value).trim()
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`
  }
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (usMatch) {
    return `${usMatch[3]}-${usMatch[1].padStart(2, '0')}-${usMatch[2].padStart(2, '0')}`
  }
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return ''
  return formatQboDate(parsed)
}

function defaultQbOnlineState() {
  return {
    environment: DEFAULT_QBO_ENVIRONMENT,
    bankAccountId: '',
    bankAccountName: '',
    apAccountId: '',
    apAccountName: '',
    accounts: {
      grower: '',
      landowner: '',
      hauler: '',
      chopper: '',
      mobilization: '',
      fuelDeduct: '',
      mileageDeduct: '',
    },
    accountNames: {
      grower: '',
      landowner: '',
      hauler: '',
      chopper: '',
      mobilization: '',
      fuelDeduct: '',
      mileageDeduct: '',
    },
    posted: {},
  }
}

function normalizePostedRecord(raw, fallbackKey = '') {
  if (!raw || typeof raw !== 'object') return null
  const settlementId = cleanText(raw.settlementId || fallbackKey)
  if (!settlementId) return null
  const qboTxnId = cleanText(raw.qboTxnId || raw.qboBillPaymentId || raw.qboBillId || '')
  const qboBillId = cleanText(raw.qboBillId || '')
  const qboBillPaymentId = cleanText(raw.qboBillPaymentId || '')
  if (!qboTxnId && !qboBillId && !qboBillPaymentId) return null
  return {
    settlementId,
    realmId: cleanText(raw.realmId || ''),
    environment: raw.environment === 'production' ? 'production' : 'sandbox',
    entryType: raw.entryType === 'bill' ? 'bill' : 'check',
    qboTxnId,
    qboBillId,
    qboBillPaymentId,
    partial: Boolean(raw.partial),
    postedAt: cleanText(raw.postedAt || ''),
    txnDate: formatQboDate(raw.txnDate || ''),
    net: money(raw.net),
    vendorId: cleanText(raw.vendorId || ''),
    vendorName: cleanText(raw.vendorName || ''),
    payeeName: cleanText(raw.payeeName || ''),
    commodity: cleanText(raw.commodity || ''),
    role: cleanText(raw.role || ''),
  }
}

function normalizeQbOnlineState(raw) {
  const base = defaultQbOnlineState()
  if (!raw || typeof raw !== 'object') return base
  const accounts = { ...base.accounts }
  const accountNames = { ...base.accountNames }
  if (raw.accounts && typeof raw.accounts === 'object') {
    for (const key of Object.keys(base.accounts)) {
      accounts[key] = typeof raw.accounts[key] === 'string' ? raw.accounts[key].trim() : ''
    }
  }
  if (raw.accountNames && typeof raw.accountNames === 'object') {
    for (const key of Object.keys(base.accountNames)) {
      accountNames[key] = typeof raw.accountNames[key] === 'string' ? raw.accountNames[key].trim() : ''
    }
  }
  const posted = {}
  if (raw.posted && typeof raw.posted === 'object') {
    for (const [k, v] of Object.entries(raw.posted)) {
      const normalized = normalizePostedRecord(v, k)
      if (normalized) posted[k] = normalized
    }
  }
  return {
    environment: raw.environment === 'production' ? 'production' : DEFAULT_QBO_ENVIRONMENT,
    bankAccountId: typeof raw.bankAccountId === 'string' ? raw.bankAccountId.trim() : '',
    bankAccountName: typeof raw.bankAccountName === 'string' ? raw.bankAccountName.trim() : '',
    apAccountId: typeof raw.apAccountId === 'string' ? raw.apAccountId.trim() : '',
    apAccountName: typeof raw.apAccountName === 'string' ? raw.apAccountName.trim() : '',
    accounts,
    accountNames,
    posted,
  }
}

/**
 * Storage key for idempotency ledger records, scoped by QBO company realmId when present
 * so sandbox test syncs do not block later production syncs for the same settlements.
 */
function postedLedgerKey(settlementId, realmId = '') {
  const sid = cleanText(settlementId)
  const rid = cleanText(realmId)
  if (!sid) return ''
  return rid ? `${rid}:${sid}` : sid
}

/**
 * Looks up whether a settlement ID was already posted for the given realmId.
 */
function findPostedRecord(postedMap, settlementId, realmId = '') {
  if (!postedMap || typeof postedMap !== 'object') return null
  const sid = cleanText(settlementId)
  const rid = cleanText(realmId)
  if (!sid) return null
  if (rid) {
    const scoped = postedMap[`${rid}:${sid}`]
    if (scoped) return scoped
    const unscoped = postedMap[sid]
    if (unscoped && (!unscoped.realmId || unscoped.realmId === rid)) return unscoped
    return null
  }
  if (postedMap[sid]) return postedMap[sid]
  return null
}

/**
 * Returns true if the settlement is completely posted (not just a partial bill without payment).
 */
function isSettlementPosted(postedMap, settlementId, realmId = '') {
  const rec = findPostedRecord(postedMap, settlementId, realmId)
  if (!rec) return false
  if (rec.partial) return false
  if (rec.entryType === 'bill') {
    return Boolean(rec.qboBillId && rec.qboBillPaymentId)
  }
  return Boolean(rec.qboTxnId)
}

/**
 * Records a posted settlement in a copy of the posted map.
 */
function recordPostedSettlement(postedMap, record) {
  const normalized = normalizePostedRecord(record)
  if (!normalized) return { ...postedMap }
  const key = postedLedgerKey(normalized.settlementId, normalized.realmId)
  return {
    ...postedMap,
    [key]: normalized,
  }
}

/**
 * Resolves the expected QuickBooks vendor DisplayName for an entry.
 * Reuses the grower-to-vendor override map from QuickBooks Desktop IIF when set,
 * otherwise falls back to the exact Simple Harvest payee name.
 */
function expectedVendorNameForEntry(entry, vendorOverrides = {}) {
  const override = vendorOverrides && entry?.payeeKey ? cleanText(vendorOverrides[entry.payeeKey]) : ''
  if (override) return override
  return cleanText(entry?.payeeName || '')
}

/**
 * Matches settlement payees to QuickBooks Online vendors by exact DisplayName.
 * Never creates vendors automatically; unmatched payees are reported for the UI.
 */
function matchVendorsByExactName(entries = [], qboVendors = [], vendorOverrides = {}) {
  const activeByExactName = new Map()
  const inactiveNames = new Set()

  for (const v of Array.isArray(qboVendors) ? qboVendors : []) {
    if (!v || typeof v !== 'object') continue
    const id = cleanText(v.Id ?? v.id ?? '')
    const displayName = cleanText(v.DisplayName ?? v.displayName ?? v.name ?? '')
    if (!id || !displayName) continue
    if (v.Active === false) {
      inactiveNames.add(displayName)
      continue
    }
    if (!activeByExactName.has(displayName)) {
      activeByExactName.set(displayName, { id, displayName })
    }
  }

  const matchedByPayeeKey = {}
  const unmatchedMap = new Map()

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !(num(entry.net) > 0)) continue
    const pKey = entry.payeeKey || QbIif.payeeKey(entry.role, entry.payeeName)
    const expectedName = expectedVendorNameForEntry(entry, vendorOverrides)
    const hit = expectedName ? activeByExactName.get(expectedName) : null

    if (hit) {
      matchedByPayeeKey[pKey] = hit
      continue
    }

    if (!unmatchedMap.has(pKey)) {
      unmatchedMap.set(pKey, {
        payeeKey: pKey,
        payeeName: cleanText(entry.payeeName || ''),
        expectedVendorName: expectedName,
        role: entry.role || 'grower',
        inactiveInQbo: Boolean(expectedName && inactiveNames.has(expectedName)),
        entryIds: [],
        total: 0,
      })
    }
    const item = unmatchedMap.get(pKey)
    item.entryIds.push(entry.id)
    item.total = money(item.total + num(entry.net))
  }

  const unmatched = [...unmatchedMap.values()].sort(
    (a, b) => a.role.localeCompare(b.role) || a.payeeName.localeCompare(b.payeeName),
  )

  return {
    matchedByPayeeKey,
    unmatched,
  }
}

/**
 * Resolves QBO Account references (id + name) from explicit QBO account IDs
 * or exact Name / FullyQualifiedName fallback from the Desktop IIF config.
 */
function resolveQboAccounts({ qboAccounts = [], qboConfig = {}, iifConfig = {} }) {
  const qboCfg = normalizeQbOnlineState(qboConfig)
  const iifCfg = QbIif.normalizeQbIifState(iifConfig)

  const byId = new Map()
  const byName = new Map()
  for (const acct of Array.isArray(qboAccounts) ? qboAccounts : []) {
    if (!acct || typeof acct !== 'object' || acct.Active === false) continue
    const id = cleanText(acct.Id ?? acct.id ?? '')
    const name = cleanText(acct.Name ?? acct.name ?? '')
    const fullName = cleanText(acct.FullyQualifiedName ?? acct.fullyQualifiedName ?? name)
    if (!id) continue
    const ref = {
      id,
      name: name || fullName,
      fullyQualifiedName: fullName || name,
      accountType: cleanText(acct.AccountType ?? acct.accountType ?? ''),
      accountSubType: cleanText(acct.AccountSubType ?? acct.accountSubType ?? ''),
    }
    byId.set(id, ref)
    if (fullName && !byName.has(fullName)) byName.set(fullName, ref)
    if (name && !byName.has(name)) byName.set(name, ref)
  }

  function resolveOne(explicitId, explicitName, iifNameFallback) {
    const id = cleanText(explicitId)
    if (id) {
      if (byId.has(id)) return byId.get(id)
      // Allow explicit ID even when account list has not been fetched yet (e.g. unit tests)
      if (!byId.size) return { id, name: cleanText(explicitName || iifNameFallback || '') }
    }
    const nameToMatch = cleanText(iifNameFallback || explicitName)
    if (nameToMatch && byName.has(nameToMatch)) {
      return byName.get(nameToMatch)
    }
    return null
  }

  const bankAccount = resolveOne(qboCfg.bankAccountId, qboCfg.bankAccountName, iifCfg.bankAccount)
  const apAccount = resolveOne(qboCfg.apAccountId, qboCfg.apAccountName, iifCfg.apAccount)
  const expenseAccounts = {}
  for (const field of QbIif.ACCOUNT_FIELDS) {
    expenseAccounts[field.key] = resolveOne(
      qboCfg.accounts[field.key],
      qboCfg.accountNames[field.key],
      iifCfg.accounts[field.key],
    )
  }

  return {
    bankAccount,
    apAccount,
    expenseAccounts,
  }
}

/**
 * Reconciles expense lines so their rounded amounts sum to entry.net exactly to the cent.
 */
function buildAccountExpenseLines(entry, expenseAccounts = {}) {
  const net = money(entry?.net)
  const fallbackMemo = cleanText(entry?.memo || `${entry?.commodityName || ''} ${entry?.role || ''} settlement`)
  const rawLines = (Array.isArray(entry?.lines) ? entry.lines : []).map((line) => {
    const acct = expenseAccounts[line.accountKey]
    return {
      accountKey: line.accountKey,
      accountId: cleanText(acct?.id || ''),
      accountName: cleanText(acct?.name || ''),
      amount: money(line.amount),
      description: cleanText(line.memo || fallbackMemo),
    }
  })

  if (!rawLines.length) return []

  const sum = money(rawLines.reduce((acc, item) => acc + item.amount, 0))
  const diff = money(net - sum)
  if (Math.abs(diff) >= 0.01) {
    rawLines[0].amount = money(rawLines[0].amount + diff)
  }

  return rawLines
    .filter((item) => Math.abs(item.amount) >= 0.005)
    .map((item) => ({
      DetailType: 'AccountBasedExpenseLineDetail',
      Amount: item.amount,
      Description: item.description,
      AccountBasedExpenseLineDetail: {
        AccountRef: {
          value: item.accountId,
          ...(item.accountName ? { name: item.accountName } : {}),
        },
      },
    }))
}

function buildPrivateNote(entry) {
  const base = cleanText(entry?.memo || `${entry?.commodityName || ''} ${entry?.role || ''} settlement`)
  const sid = cleanText(entry?.id || '')
  const tag = sid ? `[SH:${sid}]` : ''
  const combined = [base, tag].filter(Boolean).join(' ')
  return combined.slice(0, 4000)
}

/**
 * Builds a QuickBooks Online `Purchase` payload with `PaymentType: "Check"` for a direct check.
 */
function buildCheckPurchasePayload({ entry, vendor, bankAccount, expenseAccounts, txnDate }) {
  const dateStr = formatQboDate(txnDate || new Date())
  const lines = buildAccountExpenseLines(entry, expenseAccounts)
  if (!lines.length) {
    throw new Error(`Settlement ${entry?.id || ''} has no non-zero expense lines.`)
  }
  if (!vendor?.id) {
    throw new Error(`Missing QuickBooks Online vendor ID for ${entry?.payeeName || entry?.id || 'payee'}.`)
  }
  if (!bankAccount?.id) {
    throw new Error('Missing QuickBooks Online bank account ID for checks.')
  }

  return {
    PaymentType: 'Check',
    AccountRef: {
      value: cleanText(bankAccount.id),
      ...(bankAccount.name ? { name: cleanText(bankAccount.name) } : {}),
    },
    EntityRef: {
      value: cleanText(vendor.id),
      ...(vendor.displayName ? { name: cleanText(vendor.displayName) } : {}),
      type: 'Vendor',
    },
    TxnDate: dateStr,
    PrintStatus: 'NeedToPrint',
    PrivateNote: buildPrivateNote(entry),
    Line: lines,
  }
}

/**
 * Builds a QuickBooks Online `Bill` payload for a settlement.
 */
function buildBillPayload({ entry, vendor, expenseAccounts, apAccount, txnDate }) {
  const dateStr = formatQboDate(txnDate || new Date())
  const dueStr = entry?.dueDate ? formatQboDate(entry.dueDate) : ''
  const lines = buildAccountExpenseLines(entry, expenseAccounts)
  if (!lines.length) {
    throw new Error(`Settlement ${entry?.id || ''} has no non-zero expense lines.`)
  }
  if (!vendor?.id) {
    throw new Error(`Missing QuickBooks Online vendor ID for ${entry?.payeeName || entry?.id || 'payee'}.`)
  }

  const payload = {
    VendorRef: {
      value: cleanText(vendor.id),
      ...(vendor.displayName ? { name: cleanText(vendor.displayName) } : {}),
    },
    TxnDate: dateStr,
    PrivateNote: buildPrivateNote(entry),
    Line: lines,
  }

  if (dueStr) {
    payload.DueDate = dueStr
  }
  if (apAccount?.id) {
    payload.APAccountRef = {
      value: cleanText(apAccount.id),
      ...(apAccount.name ? { name: cleanText(apAccount.name) } : {}),
    }
  }

  return payload
}

/**
 * Builds a QuickBooks Online `BillPayment` payload (Check) linked to the created `Bill`.
 */
function buildBillPaymentPayload({ entry, vendor, billId, bankAccount, txnDate }) {
  const dateStr = formatQboDate(txnDate || new Date())
  const net = money(entry?.net)
  const cleanBillId = cleanText(billId)
  if (!cleanBillId) {
    throw new Error(`Missing QuickBooks Online Bill ID for settlement ${entry?.id || ''}.`)
  }
  if (!vendor?.id) {
    throw new Error(`Missing QuickBooks Online vendor ID for ${entry?.payeeName || entry?.id || 'payee'}.`)
  }
  if (!bankAccount?.id) {
    throw new Error('Missing QuickBooks Online bank account ID for BillPayment.')
  }
  if (!(net > 0)) {
    throw new Error(`Settlement ${entry?.id || ''} net amount must be positive.`)
  }

  return {
    VendorRef: {
      value: cleanText(vendor.id),
      ...(vendor.displayName ? { name: cleanText(vendor.displayName) } : {}),
    },
    PayType: 'Check',
    CheckPayment: {
      BankAccountRef: {
        value: cleanText(bankAccount.id),
        ...(bankAccount.name ? { name: cleanText(bankAccount.name) } : {}),
      },
      PrintStatus: 'NeedToPrint',
    },
    TotalAmt: net,
    TxnDate: dateStr,
    PrivateNote: buildPrivateNote(entry),
    Line: [
      {
        Amount: net,
        LinkedTxn: [
          {
            TxnId: cleanBillId,
            TxnType: 'Bill',
          },
        ],
      },
    ],
  }
}

/**
 * Prepares a batch of selected settlements for QuickBooks Online sync:
 * - Filters out already-posted settlements for this realmId (idempotency)
 * - Matches vendors by exact DisplayName (never creates vendors)
 * - Validates required QBO bank + expense accounts
 */
function prepareQboSyncPlan({
  entries = [],
  qboVendors = [],
  qboAccounts = [],
  qboConfig = {},
  iifConfig = {},
  entryType = 'check',
  txnDate = '',
  realmId = '',
}) {
  const mode = entryType === 'bill' ? 'bill' : 'check'
  const qboCfg = normalizeQbOnlineState(qboConfig)
  const iifCfg = QbIif.normalizeQbIifState(iifConfig)
  const resolvedAccounts = resolveQboAccounts({ qboAccounts, qboConfig: qboCfg, iifConfig: iifCfg })

  const skipped = []
  const pending = []

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !(num(entry.net) > 0)) continue
    if (isSettlementPosted(qboCfg.posted, entry.id, realmId)) {
      skipped.push({
        entry,
        existing: findPostedRecord(qboCfg.posted, entry.id, realmId),
      })
    } else {
      pending.push(entry)
    }
  }

  const vendorMatch = matchVendorsByExactName(pending, qboVendors, iifCfg.vendors)

  const missingAccounts = []
  const seenAccounts = new Set()
  const accountLabelByKey = Object.fromEntries(QbIif.ACCOUNT_FIELDS.map((item) => [item.key, item.label]))

  // Both direct checks (Purchase) and bills (Bill + Check BillPayment) require a bank account
  if (!resolvedAccounts.bankAccount?.id) {
    missingAccounts.push({
      key: 'bankAccount',
      label: mode === 'bill' ? 'Bank account for BillPayment checks' : 'Bank account for checks',
    })
  }

  for (const entry of pending) {
    for (const line of entry.lines || []) {
      const key = line.accountKey
      if (!key || seenAccounts.has(key)) continue
      if (!resolvedAccounts.expenseAccounts[key]?.id) {
        seenAccounts.add(key)
        missingAccounts.push({
          key,
          label: accountLabelByKey[key] || key,
        })
      }
    }
  }

  const errors = []
  for (const acct of missingAccounts) {
    errors.push(`Missing QuickBooks Online account mapping: ${acct.label}`)
  }
  for (const vend of vendorMatch.unmatched) {
    const suffix = vend.inactiveInQbo ? ' (exists in QuickBooks Online but is inactive)' : ''
    errors.push(`No exact QuickBooks Online vendor match for ${vend.role} "${vend.expectedVendorName}"${suffix}`)
  }

  const ready = []
  if (errors.length === 0) {
    for (const entry of pending) {
      const pKey = entry.payeeKey || QbIif.payeeKey(entry.role, entry.payeeName)
      const vendor = vendorMatch.matchedByPayeeKey[pKey]
      const partialExisting = findPostedRecord(qboCfg.posted, entry.id, realmId)
      ready.push({
        entry,
        vendor,
        existingBillId: partialExisting?.partial && partialExisting?.qboBillId ? partialExisting.qboBillId : '',
      })
    }
  }

  return {
    ok: errors.length === 0,
    entryType: mode,
    txnDate: formatQboDate(txnDate || new Date()),
    ready,
    skipped,
    unmatchedVendors: vendorMatch.unmatched,
    missingAccounts,
    resolvedAccounts,
    matchedByPayeeKey: vendorMatch.matchedByPayeeKey,
    errors,
  }
}

module.exports = {
  DEFAULT_QBO_ENVIRONMENT,
  ACCOUNT_FIELDS: QbIif.ACCOUNT_FIELDS,
  collectCommodityEntries: QbIif.collectCommodityEntries,
  formatQboDate,
  defaultQbOnlineState,
  normalizeQbOnlineState,
  postedLedgerKey,
  findPostedRecord,
  isSettlementPosted,
  recordPostedSettlement,
  expectedVendorNameForEntry,
  matchVendorsByExactName,
  resolveQboAccounts,
  buildAccountExpenseLines,
  buildCheckPurchasePayload,
  buildBillPayload,
  buildBillPaymentPayload,
  prepareQboSyncPlan,
}
