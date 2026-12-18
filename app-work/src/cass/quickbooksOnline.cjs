'use strict'

const QbIif = require('./quickbooksIif.cjs')

const DEFAULT_QBO_ENVIRONMENT = 'sandbox'
const RESELL_INVOICE_PREFIX = 'SH'
const DEFAULT_RESELL_NEXT_INVOICE_NUMBER = 5001
const QBO_DOC_NUMBER_MAX_LEN = 21

const RESELL_COMMODITY_CODES = {
  corn_silage: 'CS',
  alfalfa_silage: 'AH',
  hmc: 'HMC',
  sorghum_silage: 'SS',
  small_grains_silage: 'SG',
  dry_corn: 'DC',
}

const RESELL_COMMODITY_ALIASES = {
  corn_silage: 'CS',
  cornsilage: 'CS',
  alfalfa_silage: 'AH',
  alfalfa_haylage: 'AH',
  alfalfa: 'AH',
  hmc: 'HMC',
  high_moisture_corn: 'HMC',
  sorghum_silage: 'SS',
  sorghum: 'SS',
  small_grains_silage: 'SG',
  small_grains: 'SG',
  dry_corn: 'DC',
  drycorn: 'DC',
}

function normalizeInvoiceSequence(value, fallback = DEFAULT_RESELL_NEXT_INVOICE_NUMBER) {
  const n = Math.floor(Number(value))
  if (Number.isFinite(n) && n >= 1 && n <= Number.MAX_SAFE_INTEGER) {
    return n
  }
  const fb = Math.floor(Number(fallback))
  return Number.isFinite(fb) && fb >= 1 && fb <= Number.MAX_SAFE_INTEGER
    ? fb
    : DEFAULT_RESELL_NEXT_INVOICE_NUMBER
}

/**
 * Maps a Simple Harvest commodity ID or label to a compact uppercase invoice code
 * (e.g. corn_silage -> CS, alfalfa_silage -> AH, hmc -> HMC), with a clean fallback
 * for custom commodities.
 */
function resellCommodityCode(commodity) {
  const raw = cleanText(commodity)
  if (!raw) return 'RS'
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!normalized) return 'RS'
  if (RESELL_COMMODITY_CODES[normalized]) return RESELL_COMMODITY_CODES[normalized]
  if (RESELL_COMMODITY_ALIASES[normalized]) return RESELL_COMMODITY_ALIASES[normalized]

  const words = raw
    .split(/[^a-zA-Z0-9]+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter(Boolean)
  if (!words.length) return 'RS'
  if (words.length >= 2) {
    return words
      .slice(0, 4)
      .map((w) => w[0].toUpperCase())
      .join('')
  }
  const single = words[0].toUpperCase()
  return single.length <= 4 ? single : single.slice(0, 3)
}

/**
 * Formats a Simple Harvest resell invoice number as `SH<seq>-<CODE>` (e.g. `SH5001-CS`)
 * while strictly staying within QuickBooks Online's 21-character DocNumber limit.
 */
function formatResellInvoiceNumber(sequence, commodity, options = {}) {
  const prefix = cleanText(options.prefix || RESELL_INVOICE_PREFIX)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '') || RESELL_INVOICE_PREFIX
  const maxLen = Math.max(8, Math.min(QBO_DOC_NUMBER_MAX_LEN, Number(options.maxLen) || QBO_DOC_NUMBER_MAX_LEN))
  const seq = normalizeInvoiceSequence(sequence)
  const code = resellCommodityCode(commodity)
  const full = `${prefix}${seq}-${code}`
  if (full.length <= maxLen) return full

  // Preserve prefix and -CODE suffix within QBO's 21-char DocNumber limit
  const suffix = `-${code}`
  const availableForSeq = maxLen - prefix.length - suffix.length
  if (availableForSeq >= 1) {
    const seqStr = String(seq).slice(-availableForSeq)
    return `${prefix}${seqStr}${suffix}`
  }
  return full.slice(0, maxLen)
}

/**
 * Extracts the numeric invoice sequence from a QuickBooks DocNumber such as
 * `"5000"`, `"1042"`, `"SH5001-CS"`, `"INV-2050"`, or `"2026-1042"`.
 * Returns a positive integer, or `null` when no valid sequence is present.
 */
function parseInvoiceSequenceNumber(docNumber) {
  const raw = cleanText(docNumber)
  if (!raw) return null

  const accept = (digits) => {
    if (!digits || digits.length > 12) return null
    const parsed = Number.parseInt(digits, 10)
    if (!Number.isSafeInteger(parsed) || parsed < 1) return null
    return parsed
  }

  if (/^\d+$/.test(raw)) {
    return accept(raw)
  }

  const shMatch = /^SH(\d+)(?:-[A-Z0-9]+)?$/i.exec(raw)
  if (shMatch) {
    return accept(shMatch[1])
  }

  const groups = raw.match(/\d+/g)
  if (!groups || !groups.length) return null
  return accept(groups[groups.length - 1])
}

/**
 * Scans QBO Invoice records (or raw DocNumber strings) and returns the highest
 * numeric invoice sequence found along with `nextInvoiceNumber = max + 1`.
 */
function computeNextInvoiceNumberFromDocNumbers(docNumbers = [], fallback = DEFAULT_RESELL_NEXT_INVOICE_NUMBER) {
  const fallbackSeq = normalizeInvoiceSequence(fallback)
  let maxSeq = 0
  let highestDocNumber = ''
  let scannedCount = 0

  for (const item of Array.isArray(docNumbers) ? docNumbers : []) {
    const docNum =
      item && typeof item === 'object'
        ? cleanText(item.DocNumber ?? item.docNumber ?? '')
        : cleanText(item)
    if (!docNum) continue
    scannedCount += 1
    const seq = parseInvoiceSequenceNumber(docNum)
    if (seq !== null && seq > maxSeq) {
      maxSeq = seq
      highestDocNumber = docNum
    }
  }

  if (maxSeq > 0) {
    return {
      found: true,
      highestSequence: maxSeq,
      highestDocNumber,
      nextInvoiceNumber: maxSeq + 1,
      scannedCount,
    }
  }

  return {
    found: false,
    highestSequence: null,
    highestDocNumber: '',
    nextInvoiceNumber: fallbackSeq,
    scannedCount,
  }
}

/**
 * Allocates the next `SH<seq>-<CODE>` resell invoice number from the main Zustand store
 * and increments `resellSettings.nextInvoiceNumber` by 1.
 */
function allocateResellInvoiceNumber(store, commodity = 'hmc') {
  if (!store || typeof store.getState !== 'function' || typeof store.setState !== 'function') {
    return formatResellInvoiceNumber(DEFAULT_RESELL_NEXT_INVOICE_NUMBER, commodity)
  }
  const state = store.getState() || {}
  const currentSettings = state.resellSettings && typeof state.resellSettings === 'object' ? state.resellSettings : {}
  const seq = normalizeInvoiceSequence(currentSettings.nextInvoiceNumber, DEFAULT_RESELL_NEXT_INVOICE_NUMBER)
  const nextSeq = seq + 1
  if (typeof state.setResellSettings === 'function') {
    state.setResellSettings({ nextInvoiceNumber: nextSeq })
  } else {
    store.setState({
      resellSettings: {
        ...currentSettings,
        nextInvoiceNumber: nextSeq,
      },
    })
  }
  return formatResellInvoiceNumber(seq, commodity)
}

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
    resellProductItemId: '',
    resellProductItemName: '',
    resellFreightItemId: '',
    resellFreightItemName: '',
    resellPaymentDepositAccountId: '',
    resellPaymentDepositAccountName: '',
    resellCustomerOverrides: {},
    posted: {},
    postedInvoices: {},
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

function normalizePostedInvoiceRecord(raw, fallbackKey = '') {
  if (!raw || typeof raw !== 'object') return null
  let invoiceId = cleanText(raw.invoiceId || '')
  if (!invoiceId && fallbackKey) {
    const cleaned = cleanText(fallbackKey)
    const idx = cleaned.lastIndexOf(':resell:')
    if (idx >= 0) invoiceId = cleaned.slice(idx + ':resell:'.length)
    else if (cleaned.startsWith('resell:')) invoiceId = cleaned.slice('resell:'.length)
    else invoiceId = cleaned
  }
  if (!invoiceId) return null
  const qboInvoiceId = cleanText(raw.qboInvoiceId || '')
  const qboPaymentId = cleanText(raw.qboPaymentId || '')
  if (!qboInvoiceId && !qboPaymentId) return null
  return {
    invoiceId,
    invoiceNumber: cleanText(raw.invoiceNumber || ''),
    realmId: cleanText(raw.realmId || ''),
    environment: raw.environment === 'production' ? 'production' : 'sandbox',
    qboInvoiceId,
    qboPaymentId,
    partial: Boolean(raw.partial),
    postedAt: cleanText(raw.postedAt || ''),
    txnDate: formatQboDate(raw.txnDate || ''),
    paidAt: formatQboDate(raw.paidAt || ''),
    amount: money(raw.amount),
    customerId: cleanText(raw.customerId || ''),
    customerName: cleanText(raw.customerName || ''),
    buyerName: cleanText(raw.buyerName || ''),
    commodity: cleanText(raw.commodity || ''),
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
  const resellCustomerOverrides = {}
  if (raw.resellCustomerOverrides && typeof raw.resellCustomerOverrides === 'object') {
    for (const [k, v] of Object.entries(raw.resellCustomerOverrides)) {
      if (typeof k === 'string' && k && typeof v === 'string') {
        resellCustomerOverrides[k] = v.trim()
      }
    }
  }
  const posted = {}
  if (raw.posted && typeof raw.posted === 'object') {
    for (const [k, v] of Object.entries(raw.posted)) {
      const normalized = normalizePostedRecord(v, k)
      if (normalized) posted[k] = normalized
    }
  }
  const postedInvoices = {}
  if (raw.postedInvoices && typeof raw.postedInvoices === 'object') {
    for (const [k, v] of Object.entries(raw.postedInvoices)) {
      const normalized = normalizePostedInvoiceRecord(v, k)
      if (normalized) postedInvoices[k] = normalized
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
    resellProductItemId: typeof raw.resellProductItemId === 'string' ? raw.resellProductItemId.trim() : '',
    resellProductItemName: typeof raw.resellProductItemName === 'string' ? raw.resellProductItemName.trim() : '',
    resellFreightItemId: typeof raw.resellFreightItemId === 'string' ? raw.resellFreightItemId.trim() : '',
    resellFreightItemName: typeof raw.resellFreightItemName === 'string' ? raw.resellFreightItemName.trim() : '',
    resellPaymentDepositAccountId: typeof raw.resellPaymentDepositAccountId === 'string' ? raw.resellPaymentDepositAccountId.trim() : '',
    resellPaymentDepositAccountName: typeof raw.resellPaymentDepositAccountName === 'string' ? raw.resellPaymentDepositAccountName.trim() : '',
    resellCustomerOverrides,
    posted,
    postedInvoices,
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
 * Storage key for resell invoice idempotency ledger records: `${realmId}:resell:${invoiceId}`.
 */
function postedInvoiceLedgerKey(invoiceId, realmId = '') {
  const iid = cleanText(invoiceId)
  const rid = cleanText(realmId)
  if (!iid) return ''
  return rid ? `${rid}:resell:${iid}` : `resell:${iid}`
}

function findPostedInvoiceRecord(postedInvoicesMap, invoiceId, realmId = '') {
  if (!postedInvoicesMap || typeof postedInvoicesMap !== 'object') return null
  const iid = cleanText(invoiceId)
  const rid = cleanText(realmId)
  if (!iid) return null
  if (rid) {
    const scoped = postedInvoicesMap[`${rid}:resell:${iid}`]
    if (scoped) return scoped
    const unscoped = postedInvoicesMap[`resell:${iid}`] || postedInvoicesMap[iid]
    if (unscoped && (!unscoped.realmId || unscoped.realmId === rid)) return unscoped
    return null
  }
  return postedInvoicesMap[`resell:${iid}`] || postedInvoicesMap[iid] || null
}

/**
 * Returns true if a resell invoice is completely synced for its current paid state.
 * If the invoice was posted unpaid and later marked paid (`paidAt` is set),
 * returns false so a follow-up sync can record the linked Payment without duplicating the Invoice.
 */
function isResellInvoiceSynced(postedInvoicesMap, invoiceId, realmId = '', paidAt = '') {
  const rec = findPostedInvoiceRecord(postedInvoicesMap, invoiceId, realmId)
  if (!rec || !rec.qboInvoiceId) return false
  if (rec.partial) return false
  if (cleanText(paidAt) && !rec.qboPaymentId) return false
  return true
}

function recordPostedInvoice(postedInvoicesMap, record) {
  const normalized = normalizePostedInvoiceRecord(record)
  if (!normalized) return { ...postedInvoicesMap }
  const key = postedInvoiceLedgerKey(normalized.invoiceId, normalized.realmId)
  return {
    ...postedInvoicesMap,
    [key]: normalized,
  }
}

function parseQboAddress(addressStr) {
  const raw = String(addressStr || '').trim()
  if (!raw) return null
  const lines = raw
    .split(/[\r\n]+/)
    .map((s) => cleanText(s))
    .filter(Boolean)
  const full = lines.join(', ')
  // Match trailing "City, ST 12345" or "City, ST 12345-6789"
  const usTail = /^(.+?),\s*([^,]+),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i.exec(full)
  if (usTail) {
    return {
      Line1: cleanText(usTail[1]).slice(0, 500),
      City: cleanText(usTail[2]).slice(0, 255),
      CountrySubDivisionCode: cleanText(usTail[3]).toUpperCase().slice(0, 255),
      PostalCode: cleanText(usTail[4]).slice(0, 30),
    }
  }
  const addr = { Line1: (lines[0] || cleanText(raw)).slice(0, 500) }
  if (lines[1]) addr.Line2 = lines[1].slice(0, 500)
  if (lines[2]) addr.Line3 = lines[2].slice(0, 500)
  return addr
}

/**
 * Builds a QuickBooks Online `Vendor` creation payload (`POST /vendor`) from Simple Harvest contact metadata.
 */
function buildVendorCreatePayload(displayName, contact = {}) {
  const name = cleanText(displayName || contact?.name || '')
  if (!name) {
    throw new Error('Vendor DisplayName is required to create a QuickBooks Online vendor.')
  }
  const payload = {
    DisplayName: name.slice(0, 500),
    CompanyName: name.slice(0, 100),
  }
  const phone = cleanText(contact?.phone || '')
  if (phone) {
    payload.PrimaryPhone = { FreeFormNumber: phone.slice(0, 30) }
  }
  const email = cleanText(contact?.email || '')
  if (email && email.includes('@')) {
    payload.PrimaryEmailAddr = { Address: email.slice(0, 100) }
  }
  const billAddr = parseQboAddress(contact?.address || contact?.billingAddress || '')
  if (billAddr) {
    payload.BillAddr = billAddr
  }
  const contactName = cleanText(contact?.contactName || '')
  if (contactName && contactName !== name) {
    const parts = contactName.split(/\s+/)
    if (parts[0]) payload.GivenName = parts[0].slice(0, 100)
    if (parts.length > 1) payload.FamilyName = parts.slice(1).join(' ').slice(0, 100)
  }
  return payload
}

/**
 * Builds a QuickBooks Online `Customer` creation payload (`POST /customer`) from Simple Harvest buyer/contact metadata.
 */
function buildCustomerCreatePayload(displayName, contact = {}) {
  const name = cleanText(displayName || contact?.name || '')
  if (!name) {
    throw new Error('Customer DisplayName is required to create a QuickBooks Online customer.')
  }
  const payload = {
    DisplayName: name.slice(0, 500),
    CompanyName: name.slice(0, 100),
  }
  const phone = cleanText(contact?.phone || '')
  if (phone) {
    payload.PrimaryPhone = { FreeFormNumber: phone.slice(0, 30) }
  }
  const email = cleanText(contact?.email || '')
  if (email && email.includes('@')) {
    payload.PrimaryEmailAddr = { Address: email.slice(0, 100) }
  }
  const billAddr = parseQboAddress(contact?.billingAddress || contact?.address || '')
  if (billAddr) {
    payload.BillAddr = billAddr
  }
  const shipAddr = parseQboAddress(contact?.deliveryAddress || '')
  if (shipAddr) {
    payload.ShipAddr = shipAddr
  }
  const contactName = cleanText(contact?.contactName || '')
  if (contactName && contactName !== name) {
    const parts = contactName.split(/\s+/)
    if (parts[0]) payload.GivenName = parts[0].slice(0, 100)
    if (parts.length > 1) payload.FamilyName = parts.slice(1).join(' ').slice(0, 100)
  }
  return payload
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
        contact: entry.contact || null,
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
 * - Matches vendors by exact DisplayName; marks missing active vendors for auto-creation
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
  autoCreateVendors = true,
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

  const vendorsToCreate = []
  for (const vend of vendorMatch.unmatched) {
    if (vend.inactiveInQbo) {
      errors.push(`QuickBooks Online vendor "${vend.expectedVendorName}" (${vend.role}) is inactive — reactivate it in QuickBooks Online before syncing`)
    } else if (!autoCreateVendors || !vend.expectedVendorName) {
      errors.push(`No exact QuickBooks Online vendor match for ${vend.role} "${vend.expectedVendorName}"`)
    } else {
      vendorsToCreate.push(vend)
    }
  }

  const ready = []
  if (errors.length === 0) {
    for (const entry of pending) {
      const pKey = entry.payeeKey || QbIif.payeeKey(entry.role, entry.payeeName)
      const vendor = vendorMatch.matchedByPayeeKey[pKey] || null
      const expectedVendorName = expectedVendorNameForEntry(entry, iifCfg.vendors)
      const partialExisting = findPostedRecord(qboCfg.posted, entry.id, realmId)
      ready.push({
        entry,
        vendor,
        expectedVendorName,
        needsCreateVendor: !vendor,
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
    vendorsToCreate,
    missingAccounts,
    resolvedAccounts,
    matchedByPayeeKey: vendorMatch.matchedByPayeeKey,
    errors,
  }
}

/**
 * Resolves expected QuickBooks Online Customer DisplayName for a resell invoice entry.
 */
function expectedCustomerNameForEntry(entry, customerOverrides = {}) {
  const override = customerOverrides && entry?.customerKey ? cleanText(customerOverrides[entry.customerKey]) : ''
  if (override) return override
  return cleanText(entry?.customerName || '')
}

/**
 * Matches resell invoice buyers to QuickBooks Online customers by exact DisplayName.
 */
function matchCustomersByExactName(entries = [], qboCustomers = [], customerOverrides = {}) {
  const activeByExactName = new Map()
  const inactiveNames = new Set()

  for (const c of Array.isArray(qboCustomers) ? qboCustomers : []) {
    if (!c || typeof c !== 'object') continue
    const id = cleanText(c.Id ?? c.id ?? '')
    const displayName = cleanText(c.DisplayName ?? c.displayName ?? c.name ?? '')
    if (!id || !displayName) continue
    if (c.Active === false) {
      inactiveNames.add(displayName)
      continue
    }
    if (!activeByExactName.has(displayName)) {
      activeByExactName.set(displayName, { id, displayName })
    }
  }

  const matchedByCustomerKey = {}
  const unmatchedMap = new Map()

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !(num(entry.amount) > 0)) continue
    const cKey = entry.customerKey || QbIif.customerKey(entry.customerId, entry.customerName)
    const expectedName = expectedCustomerNameForEntry(entry, customerOverrides)
    const hit = expectedName ? activeByExactName.get(expectedName) : null

    if (hit) {
      matchedByCustomerKey[cKey] = hit
      continue
    }

    if (!unmatchedMap.has(cKey)) {
      unmatchedMap.set(cKey, {
        customerKey: cKey,
        customerName: cleanText(entry.customerName || ''),
        expectedCustomerName: expectedName,
        inactiveInQbo: Boolean(expectedName && inactiveNames.has(expectedName)),
        contact: entry.contact || null,
        invoiceIds: [],
        total: 0,
      })
    }
    const item = unmatchedMap.get(cKey)
    item.invoiceIds.push(entry.id)
    item.total = money(item.total + num(entry.amount))
  }

  const unmatched = [...unmatchedMap.values()].sort((a, b) => a.customerName.localeCompare(b.customerName))

  return {
    matchedByCustomerKey,
    unmatched,
  }
}

/**
 * Resolves QBO Product/Service Items and optional Payment deposit account for resell billing.
 */
function resolveQboResellConfig({ qboItems = [], qboAccounts = [], qboConfig = {}, iifConfig = {} }) {
  const qboCfg = normalizeQbOnlineState(qboConfig)
  const iifCfg = QbIif.normalizeQbIifState(iifConfig)

  const itemById = new Map()
  const itemByName = new Map()
  for (const it of Array.isArray(qboItems) ? qboItems : []) {
    if (!it || typeof it !== 'object' || it.Active === false) continue
    const id = cleanText(it.Id ?? it.id ?? '')
    const name = cleanText(it.Name ?? it.name ?? '')
    const fullName = cleanText(it.FullyQualifiedName ?? it.fullyQualifiedName ?? name)
    if (!id) continue
    const ref = {
      id,
      name: name || fullName,
      fullyQualifiedName: fullName || name,
      type: cleanText(it.Type ?? it.type ?? ''),
    }
    itemById.set(id, ref)
    if (fullName && !itemByName.has(fullName)) itemByName.set(fullName, ref)
    if (name && !itemByName.has(name)) itemByName.set(name, ref)
  }

  function resolveItem(explicitId, explicitName, iifNameFallback) {
    const id = cleanText(explicitId)
    if (id) {
      if (itemById.has(id)) return itemById.get(id)
      if (!itemById.size) return { id, name: cleanText(explicitName || iifNameFallback || '') }
    }
    const nameToMatch = cleanText(iifNameFallback || explicitName)
    if (nameToMatch && itemByName.has(nameToMatch)) {
      return itemByName.get(nameToMatch)
    }
    return null
  }

  const acctById = new Map()
  for (const acct of Array.isArray(qboAccounts) ? qboAccounts : []) {
    if (!acct || typeof acct !== 'object' || acct.Active === false) continue
    const id = cleanText(acct.Id ?? acct.id ?? '')
    const name = cleanText(acct.Name ?? acct.name ?? '')
    const fullName = cleanText(acct.FullyQualifiedName ?? acct.fullyQualifiedName ?? name)
    if (!id) continue
    acctById.set(id, { id, name: name || fullName, fullyQualifiedName: fullName || name })
  }

  let depositAccount = null
  const depId = cleanText(qboCfg.resellPaymentDepositAccountId)
  if (depId) {
    depositAccount = acctById.get(depId) || (!acctById.size ? { id: depId, name: cleanText(qboCfg.resellPaymentDepositAccountName) } : null)
  }

  return {
    productItem: resolveItem(qboCfg.resellProductItemId, qboCfg.resellProductItemName, iifCfg.resellProductItem),
    freightItem: resolveItem(qboCfg.resellFreightItemId, qboCfg.resellFreightItemName, iifCfg.resellFreightItem),
    depositAccount,
  }
}

function buildResellPrivateNote(entry) {
  const base = cleanText(entry?.memo || `Resell invoice ${entry?.invoiceNumber || ''}`)
  const iid = cleanText(entry?.id || '')
  const tag = iid ? `[SH:resell:${iid}]` : ''
  return [base, tag].filter(Boolean).join(' ').slice(0, 4000)
}

/**
 * Builds per-load SalesItemLineDetail lines (product + freight when > 0) for a QBO Invoice.
 */
function buildResellInvoiceLines(entry, { productItem, freightItem } = {}) {
  const totalAmount = money(entry?.amount)
  const rawLines = (Array.isArray(entry?.lines) ? entry.lines : [])
    .filter((l) => Math.abs(money(l.amount)) >= 0.005)
    .map((line) => {
      const isFreight = line.kind === 'freight'
      const item = isFreight ? freightItem : productItem
      return {
        kind: line.kind || 'product',
        itemId: cleanText(item?.id || ''),
        itemName: cleanText(item?.name || ''),
        qty: num(line.qty) > 0 ? num(line.qty) : 1,
        unitPrice: num(line.unitPrice),
        amount: money(line.amount),
        description: cleanText(line.description || entry?.memo || ''),
        serviceDate: formatQboDate(line.date || ''),
      }
    })

  if (!rawLines.length) return []

  const sum = money(rawLines.reduce((acc, l) => acc + l.amount, 0))
  const diff = money(totalAmount - sum)
  if (Math.abs(diff) >= 0.01) {
    rawLines[0].amount = money(rawLines[0].amount + diff)
  }

  return rawLines.map((item) => {
    const detail = {
      ItemRef: {
        value: item.itemId,
        ...(item.itemName ? { name: item.itemName } : {}),
      },
      Qty: item.qty,
      UnitPrice: item.unitPrice > 0 ? item.unitPrice : item.amount,
    }
    if (item.serviceDate) {
      detail.ServiceDate = item.serviceDate
    }
    return {
      DetailType: 'SalesItemLineDetail',
      Amount: item.amount,
      Description: item.description,
      SalesItemLineDetail: detail,
    }
  })
}

/**
 * Builds a QuickBooks Online `Invoice` payload (`POST /invoice`) for a resell invoice.
 */
function buildInvoicePayload({ entry, customer, productItem, freightItem }) {
  if (!customer?.id) {
    throw new Error(`Missing QuickBooks Online customer ID for ${entry?.customerName || entry?.id || 'buyer'}.`)
  }
  const lines = buildResellInvoiceLines(entry, { productItem, freightItem })
  if (!lines.length) {
    throw new Error(`Resell invoice ${entry?.invoiceNumber || entry?.id || ''} has no non-zero line items.`)
  }
  for (const l of lines) {
    if (!l.SalesItemLineDetail?.ItemRef?.value) {
      throw new Error(`Missing QuickBooks Online Product/Service Item mapping for resell invoice ${entry?.invoiceNumber || entry?.id || ''}.`)
    }
  }

  const payload = {
    CustomerRef: {
      value: cleanText(customer.id),
      ...(customer.displayName ? { name: cleanText(customer.displayName) } : {}),
    },
    TxnDate: formatQboDate(entry?.date || new Date()),
    PrivateNote: buildResellPrivateNote(entry),
    Line: lines,
  }

  const docNum = cleanText(entry?.invoiceNumber || '')
  if (docNum) {
    payload.DocNumber = docNum.slice(0, 21)
  }
  const dueStr = entry?.dueDate ? formatQboDate(entry.dueDate) : ''
  if (dueStr) {
    payload.DueDate = dueStr
  }

  return payload
}

/**
 * Builds a QuickBooks Online `Payment` payload (`POST /payment`) linked to a created `Invoice`.
 */
function buildInvoicePaymentPayload({ entry, customer, invoiceId, depositAccount }) {
  const cleanInvoiceId = cleanText(invoiceId)
  const amount = money(entry?.amount)
  if (!cleanInvoiceId) {
    throw new Error(`Missing QuickBooks Online Invoice ID for resell invoice ${entry?.invoiceNumber || entry?.id || ''}.`)
  }
  if (!customer?.id) {
    throw new Error(`Missing QuickBooks Online customer ID for ${entry?.customerName || entry?.id || 'buyer'}.`)
  }
  if (!(amount > 0)) {
    throw new Error(`Resell invoice ${entry?.invoiceNumber || entry?.id || ''} amount must be positive.`)
  }

  const payload = {
    CustomerRef: {
      value: cleanText(customer.id),
      ...(customer.displayName ? { name: cleanText(customer.displayName) } : {}),
    },
    TotalAmt: amount,
    TxnDate: formatQboDate(entry?.paidAt || entry?.date || new Date()),
    PrivateNote: buildResellPrivateNote(entry),
    Line: [
      {
        Amount: amount,
        LinkedTxn: [
          {
            TxnId: cleanInvoiceId,
            TxnType: 'Invoice',
          },
        ],
      },
    ],
  }

  if (depositAccount?.id) {
    payload.DepositToAccountRef = {
      value: cleanText(depositAccount.id),
      ...(depositAccount.name ? { name: cleanText(depositAccount.name) } : {}),
    }
  }

  return payload
}

/**
 * Prepares a batch of selected resell invoices for QuickBooks Online sync:
 * - Filters out invoices already fully synced for this realmId (idempotency)
 * - Detects invoices posted unpaid that are now marked paid (posts Payment only, no duplicate Invoice)
 * - Matches customers by exact DisplayName; marks missing active customers for auto-creation
 * - Validates required QBO Product/Service Item mappings
 */
function prepareQboResellSyncPlan({
  entries = [],
  qboCustomers = [],
  qboItems = [],
  qboAccounts = [],
  qboConfig = {},
  iifConfig = {},
  realmId = '',
  autoCreateCustomers = true,
}) {
  const qboCfg = normalizeQbOnlineState(qboConfig)
  const iifCfg = QbIif.normalizeQbIifState(iifConfig)
  const resolvedResell = resolveQboResellConfig({ qboItems, qboAccounts, qboConfig: qboCfg, iifConfig: iifCfg })
  const mergedOverrides = { ...iifCfg.customers, ...qboCfg.resellCustomerOverrides }

  const skipped = []
  const pending = []

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !(num(entry.amount) > 0)) continue
    if (isResellInvoiceSynced(qboCfg.postedInvoices, entry.id, realmId, entry.paidAt)) {
      skipped.push({
        entry,
        existing: findPostedInvoiceRecord(qboCfg.postedInvoices, entry.id, realmId),
      })
    } else {
      pending.push(entry)
    }
  }

  const customerMatch = matchCustomersByExactName(pending, qboCustomers, mergedOverrides)

  const missingItems = []
  const needsInvoiceEntries = pending.filter((e) => {
    const existing = findPostedInvoiceRecord(qboCfg.postedInvoices, e.id, realmId)
    return !existing?.qboInvoiceId
  })

  if (needsInvoiceEntries.length > 0 && !resolvedResell.productItem?.id) {
    missingItems.push({ key: 'resellProductItem', label: 'Resell product item (QBO Product/Service)' })
  }
  const needsFreight = needsInvoiceEntries.some((e) => (e.lines || []).some((l) => l.kind === 'freight' && num(l.amount) > 0))
  if (needsFreight && !resolvedResell.freightItem?.id) {
    missingItems.push({ key: 'resellFreightItem', label: 'Resell freight item (QBO Product/Service)' })
  }

  const errors = []
  for (const item of missingItems) {
    errors.push(`Missing QuickBooks Online item mapping: ${item.label}`)
  }

  const customersToCreate = []
  for (const cust of customerMatch.unmatched) {
    if (cust.inactiveInQbo) {
      errors.push(`QuickBooks Online customer "${cust.expectedCustomerName}" is inactive — reactivate it in QuickBooks Online before syncing`)
    } else if (!autoCreateCustomers || !cust.expectedCustomerName) {
      errors.push(`No exact QuickBooks Online customer match for "${cust.expectedCustomerName}"`)
    } else {
      customersToCreate.push(cust)
    }
  }

  const ready = []
  if (errors.length === 0) {
    for (const entry of pending) {
      const cKey = entry.customerKey || QbIif.customerKey(entry.customerId, entry.customerName)
      const customer = customerMatch.matchedByCustomerKey[cKey] || null
      const expectedCustomerName = expectedCustomerNameForEntry(entry, mergedOverrides)
      const existing = findPostedInvoiceRecord(qboCfg.postedInvoices, entry.id, realmId)
      const existingInvoiceId = existing?.qboInvoiceId || ''
      const action = existingInvoiceId
        ? 'payment-only'
        : (cleanText(entry.paidAt) ? 'invoice-and-payment' : 'invoice-only')
      ready.push({
        entry,
        customer,
        expectedCustomerName,
        needsCreateCustomer: !customer,
        existingInvoiceId,
        action,
      })
    }
  }

  return {
    ok: errors.length === 0,
    ready,
    skipped,
    unmatchedCustomers: customerMatch.unmatched,
    customersToCreate,
    missingItems,
    resolvedResell,
    matchedByCustomerKey: customerMatch.matchedByCustomerKey,
    errors,
  }
}

module.exports = {
  DEFAULT_QBO_ENVIRONMENT,
  RESELL_INVOICE_PREFIX,
  DEFAULT_RESELL_NEXT_INVOICE_NUMBER,
  QBO_DOC_NUMBER_MAX_LEN,
  RESELL_COMMODITY_CODES,
  ACCOUNT_FIELDS: QbIif.ACCOUNT_FIELDS,
  collectCommodityEntries: QbIif.collectCommodityEntries,
  collectResellInvoiceEntries: QbIif.collectResellInvoiceEntries,
  normalizeInvoiceSequence,
  resellCommodityCode,
  formatResellInvoiceNumber,
  parseInvoiceSequenceNumber,
  computeNextInvoiceNumberFromDocNumbers,
  allocateResellInvoiceNumber,
  formatQboDate,
  defaultQbOnlineState,
  normalizeQbOnlineState,
  postedLedgerKey,
  findPostedRecord,
  isSettlementPosted,
  recordPostedSettlement,
  postedInvoiceLedgerKey,
  findPostedInvoiceRecord,
  isResellInvoiceSynced,
  recordPostedInvoice,
  parseQboAddress,
  buildVendorCreatePayload,
  buildCustomerCreatePayload,
  expectedVendorNameForEntry,
  matchVendorsByExactName,
  expectedCustomerNameForEntry,
  matchCustomersByExactName,
  resolveQboAccounts,
  resolveQboResellConfig,
  buildAccountExpenseLines,
  buildCheckPurchasePayload,
  buildBillPayload,
  buildBillPaymentPayload,
  buildResellInvoiceLines,
  buildInvoicePayload,
  buildInvoicePaymentPayload,
  prepareQboSyncPlan,
  prepareQboResellSyncPlan,
}
