'use strict'

const F = require('../harvest-day/figuring.cjs')
const QbIif = require('./quickbooksIif.cjs')
const { normalizeRule } = require('./assessmentRules.cjs')

const DEFAULT_QBO_ENVIRONMENT = 'sandbox'
/** What a load was paid for, kept with each payment so a later change can be shown. */
const PAID_FACTS = ['tons', 'moisturePct', 'rate']
/** The due date at the end of a load or settlement id, in tranche mode. */
const DUE_SUFFIX = /:(\d{4}-\d{2}-\d{2}|unscheduled)$/
/** Splitting a check over its loads can move one load by a cent per due date. That is not a change in pay. */
const CENT_SLACK = 0.05
/** A payment made this long before a load was hauled was for another season's load with the same number. */
const STALE_DAYS = 30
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

/** The account, item and customer choices for one QuickBooks company. */
function defaultMapping() {
  return {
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
  }
}

function defaultQbOnlineState() {
  return {
    environment: DEFAULT_QBO_ENVIRONMENT,
    ...defaultMapping(),
    ownerRealmId: '',
    companies: {},
    posted: {},
    postedLoads: {},
    postedInvoices: {},
  }
}

function normalizeNames(raw) {
  const out = {}
  for (const [key, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    if (key && typeof value === 'string') out[key] = value.trim()
  }
  return out
}

function normalizeMapping(raw) {
  const out = defaultMapping()
  for (const [key, blank] of Object.entries(out)) {
    if (typeof blank === 'string') out[key] = typeof raw?.[key] === 'string' ? raw[key].trim() : ''
  }
  for (const group of ['accounts', 'accountNames']) {
    for (const key of Object.keys(out[group])) {
      out[group][key] = typeof raw?.[group]?.[key] === 'string' ? raw[group][key].trim() : ''
    }
  }
  out.resellCustomerOverrides = normalizeNames(raw?.resellCustomerOverrides)
  return out
}

/** One more company's choices (quickbooksCompany.cjs), with its own vendor and customer names. */
function normalizeCompany(raw) {
  return { ...normalizeMapping(raw), vendors: normalizeNames(raw?.vendors), customers: normalizeNames(raw?.customers) }
}

function normalizeLinesByAccount(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw)) {
    const key = cleanText(k)
    if (!key) continue
    const amt = money(v)
    if (Math.abs(amt) >= 0.005) out[key] = amt
  }
  return out
}

function summarizeLinesByAccount(lines = []) {
  const out = {}
  for (const line of Array.isArray(lines) ? lines : []) {
    const key = cleanText(line?.accountKey || '')
    if (!key) continue
    out[key] = money((out[key] || 0) + num(line.amount))
  }
  return normalizeLinesByAccount(out)
}

function isTransactionComplete(tx) {
  if (!tx || tx.partial) return false
  if (tx.entryType === 'bill') {
    return Boolean(tx.qboBillId && tx.qboBillPaymentId)
  }
  return Boolean(tx.qboTxnId)
}

function normalizePostedTransaction(raw, fallbackSeq = 1) {
  if (!raw || typeof raw !== 'object') return null
  const qboTxnId = cleanText(raw.qboTxnId || raw.qboBillPaymentId || raw.qboBillId || '')
  const qboBillId = cleanText(raw.qboBillId || '')
  const qboBillPaymentId = cleanText(raw.qboBillPaymentId || '')
  if (!qboTxnId && !qboBillId && !qboBillPaymentId) return null
  const seqNum = Math.floor(Number(raw.sequence))
  return {
    entryType: raw.entryType === 'bill' ? 'bill' : 'check',
    qboTxnId,
    qboBillId,
    qboBillPaymentId,
    partial: Boolean(raw.partial),
    postedAt: cleanText(raw.postedAt || ''),
    txnDate: formatQboDate(raw.txnDate || ''),
    amount: money(raw.amount !== undefined ? raw.amount : raw.net),
    linesByAccount: normalizeLinesByAccount(raw.linesByAccount),
    sequence: Number.isFinite(seqNum) && seqNum >= 1 ? seqNum : fallbackSeq,
    ...(Array.isArray(raw.loadIds) && raw.loadIds.length > 0
      ? { loadIds: raw.loadIds.map((id) => cleanText(id)).filter(Boolean) }
      : {}),
    // Set on hauler and chopper payments figured on their own tons. Without it the payment was made on the grower's tons.
    ...(num(raw.payMoisturePct) > 0 ? { payMoisturePct: num(raw.payMoisturePct) } : {}),
  }
}

function normalizePostedRecord(raw, fallbackKey = '') {
  if (!raw || typeof raw !== 'object') return null
  const settlementId = cleanText(raw.settlementId || fallbackKey)
  if (!settlementId) return null

  const transactions = []
  if (Array.isArray(raw.transactions) && raw.transactions.length > 0) {
    for (let i = 0; i < raw.transactions.length; i += 1) {
      const tx = normalizePostedTransaction(raw.transactions[i], i + 1)
      if (tx) transactions.push(tx)
    }
  } else {
    // Migrate legacy single-record v1 entry into a one-element transactions array
    const single = normalizePostedTransaction(raw, 1)
    if (single) transactions.push(single)
  }

  if (!transactions.length) return null

  const completed = transactions.filter(isTransactionComplete)
  const pendingPartial = [...transactions].reverse().find((t) => t.partial && t.qboBillId) || null
  const postedTotal = money(completed.reduce((sum, t) => sum + money(t.amount), 0))
  const latest = transactions[transactions.length - 1]

  return {
    settlementId,
    realmId: cleanText(raw.realmId || ''),
    environment: raw.environment === 'production' ? 'production' : 'sandbox',
    entryType: latest.entryType,
    qboTxnId: latest.qboTxnId,
    qboBillId: latest.qboBillId,
    qboBillPaymentId: latest.qboBillPaymentId,
    partial: Boolean(pendingPartial),
    postedAt: latest.postedAt,
    txnDate: latest.txnDate,
    net: postedTotal > 0 ? postedTotal : money(latest.amount),
    postedTotal,
    transactions,
    vendorId: cleanText(raw.vendorId || ''),
    vendorName: cleanText(raw.vendorName || ''),
    payeeName: cleanText(raw.payeeName || ''),
    commodity: cleanText(raw.commodity || ''),
    role: cleanText(raw.role || ''),
  }
}

function normalizePostedLoadRecord(raw, fallbackKey = '') {
  if (!raw || typeof raw !== 'object') return null
  let realmId = cleanText(raw.realmId || '')
  let commodity = cleanText(raw.commodity || '')
  let role = cleanText(raw.role || '')
  let loadId = cleanText(raw.loadId || '')
  if ((!commodity || !role || !loadId) && fallbackKey) {
    const parts = cleanText(fallbackKey).split(':')
    if (parts.length >= 4) {
      if (!realmId) realmId = parts[0]
      if (!commodity) commodity = parts[1]
      if (!role) role = parts[2]
      if (!loadId) loadId = parts.slice(3).join(':')
    } else if (parts.length >= 3) {
      if (!commodity) commodity = parts[0]
      if (!role) role = parts[1]
      if (!loadId) loadId = parts.slice(2).join(':')
    }
  }
  if (!commodity || !role || !loadId) return null
  // A record written before payments were listed is one payment.
  const payments = (Array.isArray(raw.payments) && raw.payments.length ? raw.payments : [raw])
    .map((payment) => normalizeLoadPayment(payment, raw.settlementId))
    .filter(Boolean)
  if (!payments.length) return null
  const baseLoadId = cleanText(raw.baseLoadId || loadId.replace(DUE_SUFFIX, ''))
  const latest = payments[payments.length - 1]
  const paid = money(payments.filter(isTransactionComplete).reduce((sum, payment) => sum + payment.net, 0))
  return {
    loadId,
    baseLoadId,
    ticketNumber: cleanText(raw.ticketNumber || baseLoadId || loadId),
    commodity,
    role,
    realmId,
    environment: raw.environment === 'production' ? 'production' : 'sandbox',
    ...latest,
    net: paid > 0 ? paid : latest.net,
    payments,
  }
}

/** One payment on a load, with the tons, moisture, rate and amount it was figured from. */
function normalizeLoadPayment(raw, fallbackSettlementId = '') {
  if (!raw || typeof raw !== 'object') return null
  const qboTxnId = cleanText(raw.qboTxnId || raw.qboBillPaymentId || raw.qboBillId || '')
  const qboBillId = cleanText(raw.qboBillId || '')
  const qboBillPaymentId = cleanText(raw.qboBillPaymentId || '')
  if (!qboTxnId && !qboBillId && !qboBillPaymentId) return null
  const out = {
    settlementId: cleanText(raw.settlementId || fallbackSettlementId || ''),
    entryType: raw.entryType === 'bill' ? 'bill' : 'check',
    qboTxnId,
    qboBillId,
    qboBillPaymentId,
    partial: Boolean(raw.partial),
    postedAt: cleanText(raw.postedAt || ''),
    txnDate: formatQboDate(raw.txnDate || ''),
    net: money(raw.net !== undefined ? raw.net : raw.amount),
  }
  for (const key of PAID_FACTS) {
    if (raw[key] != null && raw[key] !== '' && Number.isFinite(Number(raw[key]))) out[key] = Number(raw[key])
  }
  // The state assessment the load was charged stays with the payment.
  const assessment = normalizeRule(raw.assessment)
  if (assessment) out.assessment = assessment
  return out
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
  const companies = {}
  for (const [realmId, company] of Object.entries(raw.companies && typeof raw.companies === 'object' ? raw.companies : {})) {
    if (realmId && company && typeof company === 'object') companies[realmId] = normalizeCompany(company)
  }
  const posted = {}
  if (raw.posted && typeof raw.posted === 'object') {
    for (const [k, v] of Object.entries(raw.posted)) {
      const normalized = normalizePostedRecord(v, k)
      if (normalized) posted[k] = normalized
    }
  }
  const postedLoads = {}
  if (raw.postedLoads && typeof raw.postedLoads === 'object') {
    for (const [k, v] of Object.entries(raw.postedLoads)) {
      const normalized = normalizePostedLoadRecord(v, k)
      if (normalized) postedLoads[k] = normalized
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
    ...normalizeMapping(raw),
    ownerRealmId: cleanText(raw.ownerRealmId || ''),
    companies,
    posted,
    postedLoads,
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
 * Computes the posted vs. remaining balance for a settlement against the ledger.
 * Handles initial posts, incremental deltas when new loads are added, partial
 * Bill-without-BillPayment retries, and overposted warnings if loads are reduced.
 */
function computeSettlementBalance(postedMap, entry, realmId = '') {
  const currentNet = money(entry?.net)
  const record = entry?.id ? findPostedRecord(postedMap, entry.id, realmId) : null
  const normalized = record ? normalizePostedRecord(record, entry?.id) : null
  const transactions = normalized ? normalized.transactions : []
  const completed = transactions.filter(isTransactionComplete)
  const pendingPartial = [...transactions].reverse().find((t) => t.partial && t.qboBillId) || null
  const postedTotal = normalized ? money(normalized.postedTotal) : 0
  const remaining = money(currentNet - postedTotal)
  const nextSequence = completed.length + 1

  if (pendingPartial) {
    const partialAmount = money(pendingPartial.amount > 0 ? pendingPartial.amount : remaining)
    return {
      currentNet,
      postedTotal,
      remaining,
      toPost: partialAmount > 0 ? partialAmount : 0,
      overpostedBy: remaining < -0.005 ? money(-remaining) : 0,
      status: 'partial',
      canPost: partialAmount > 0,
      isDelta: completed.length > 0,
      pendingPartial,
      record: normalized,
      nextSequence: pendingPartial.sequence || nextSequence,
    }
  }

  if (remaining < -0.005) {
    return {
      currentNet,
      postedTotal,
      remaining,
      toPost: 0,
      overpostedBy: money(-remaining),
      status: 'overposted',
      canPost: false,
      isDelta: false,
      pendingPartial: null,
      record: normalized,
      nextSequence,
    }
  }

  if (Math.abs(remaining) < 0.005) {
    return {
      currentNet,
      postedTotal,
      remaining: 0,
      toPost: 0,
      overpostedBy: 0,
      status: postedTotal > 0 ? 'posted' : 'zero',
      canPost: false,
      isDelta: false,
      pendingPartial: null,
      record: normalized,
      nextSequence,
    }
  }

  return {
    currentNet,
    postedTotal,
    remaining,
    toPost: remaining,
    overpostedBy: 0,
    status: postedTotal > 0 ? 'delta' : 'unposted',
    canPost: true,
    isDelta: postedTotal > 0,
    pendingPartial: null,
    record: normalized,
    nextSequence,
  }
}

/**
 * Returns true if the settlement is completely posted (not partial, and when
 * currentNet is supplied, no positive remaining balance left to post).
 */
function isSettlementPosted(postedMap, settlementId, realmId = '', currentNet = null) {
  const rec = findPostedRecord(postedMap, settlementId, realmId)
  if (!rec) return false
  const normalized = normalizePostedRecord(rec, settlementId)
  if (!normalized) return false
  if (normalized.partial) return false
  const hasComplete = normalized.transactions.some(isTransactionComplete)
  if (!hasComplete) return false
  if (currentNet !== null && currentNet !== undefined && Number.isFinite(Number(currentNet))) {
    const remaining = money(num(currentNet) - normalized.postedTotal)
    return remaining < 0.005
  }
  return true
}

/**
 * Records a posted settlement transaction in a copy of the posted map.
 * Appends new delta transactions to `transactions`, or completes an existing
 * partial Bill record in place when `qboBillId` matches.
 */
function recordPostedSettlement(postedMap, record) {
  if (!record || typeof record !== 'object') return { ...postedMap }
  const settlementId = cleanText(record.settlementId || '')
  if (!settlementId) return { ...postedMap }
  const realmId = cleanText(record.realmId || '')
  const key = postedLedgerKey(settlementId, realmId)

  const existingRaw = findPostedRecord(postedMap, settlementId, realmId)
  const existing = existingRaw ? normalizePostedRecord(existingRaw, settlementId) : null

  if (Array.isArray(record.transactions) && record.transactions.length > 0 && !existing) {
    const normalizedFull = normalizePostedRecord(record, settlementId)
    if (!normalizedFull) return { ...postedMap }
    return { ...postedMap, [key]: normalizedFull }
  }

  const nextTx = normalizePostedTransaction(
    record,
    existing ? existing.transactions.filter(isTransactionComplete).length + 1 : 1,
  )
  if (!nextTx) return { ...postedMap }

  const transactions = existing ? existing.transactions.map((t) => ({ ...t })) : []
  let replaced = false

  if (nextTx.qboBillId) {
    const partialIdx = transactions.findIndex((t) => t.partial && t.qboBillId === nextTx.qboBillId)
    if (partialIdx >= 0) {
      const partial = transactions[partialIdx]
      transactions[partialIdx] = {
        ...partial,
        ...nextTx,
        sequence: partial.sequence || nextTx.sequence,
      }
      // The bill was figured when it was made. Paying it later does not change the tons it was figured on.
      if (!partial.payMoisturePct) delete transactions[partialIdx].payMoisturePct
      replaced = true
    }
  }

  if (!replaced) {
    const sameIdx = transactions.findIndex(
      (t) =>
        t.qboTxnId === nextTx.qboTxnId &&
        t.qboBillId === nextTx.qboBillId &&
        t.qboBillPaymentId === nextTx.qboBillPaymentId,
    )
    if (sameIdx >= 0) {
      transactions[sameIdx] = { ...transactions[sameIdx], ...nextTx }
    } else {
      transactions.push(nextTx)
    }
  }

  const merged = normalizePostedRecord(
    {
      ...existing,
      ...record,
      settlementId,
      realmId,
      transactions,
    },
    settlementId,
  )
  if (!merged) return { ...postedMap }

  return {
    ...postedMap,
    [key]: merged,
  }
}

/**
 * Builds the effective settlement entry to send to QuickBooks Online:
 * - Initial post: returns the original entry unchanged (sequence 1).
 * - Additional / delta post: builds a delta entry for `balance.toPost` only,
 *   computing per-account line deltas when prior line totals are tracked, and
 *   tagging the memo as an additional payout with sequence `n`.
 */
function buildDeltaEntry(entry, balance) {
  if (!entry || !balance) return entry
  if (!balance.isDelta && balance.status !== 'partial') {
    return {
      ...entry,
      sequence: 1,
    }
  }

  const deltaNet = money(balance.toPost)
  const completedTxns = (balance.record?.transactions || []).filter(isTransactionComplete)
  const hasTrackedLines = completedTxns.length > 0 && completedTxns.every((t) => Object.keys(t.linesByAccount || {}).length > 0)

  let deltaLines = []
  const rawLines = Array.isArray(entry.lines) ? entry.lines : []

  if (hasTrackedLines && rawLines.length > 0) {
    const postedByAccount = {}
    for (const tx of completedTxns) {
      for (const [k, v] of Object.entries(tx.linesByAccount || {})) {
        postedByAccount[k] = money((postedByAccount[k] || 0) + num(v))
      }
    }
    const currentByAccount = new Map()
    for (const line of rawLines) {
      const key = cleanText(line.accountKey || '')
      if (!key) continue
      const existingLine = currentByAccount.get(key)
      if (existingLine) {
        existingLine.amount = money(existingLine.amount + num(line.amount))
      } else {
        currentByAccount.set(key, {
          accountKey: key,
          amount: money(line.amount),
          memo: cleanText(line.memo || ''),
        })
      }
    }
    for (const [key, item] of currentByAccount.entries()) {
      const prevAmt = postedByAccount[key] || 0
      const diff = money(item.amount - prevAmt)
      if (Math.abs(diff) >= 0.005) {
        deltaLines.push({
          accountKey: key,
          amount: diff,
          memo: item.memo ? `${item.memo} (additional payout)` : 'Additional payout',
        })
      }
    }
  }

  if (!deltaLines.length && rawLines.length > 0) {
    const primary = rawLines.find((l) => num(l.amount) > 0) || rawLines[0]
    deltaLines = [
      {
        accountKey: primary.accountKey,
        amount: deltaNet,
        memo: primary.memo ? `${cleanText(primary.memo)} (additional payout)` : 'Additional payout',
      },
    ]
  }

  if (deltaLines.length > 0) {
    const sum = money(deltaLines.reduce((acc, l) => acc + money(l.amount), 0))
    const diff = money(deltaNet - sum)
    if (Math.abs(diff) >= 0.01) {
      deltaLines[0].amount = money(deltaLines[0].amount + diff)
    }
  }

  const baseMemo = cleanText(entry.memo || `${entry.commodityName || ''} ${entry.role || ''} settlement`)
  const deltaMemo = /additional payout/i.test(baseMemo) ? baseMemo : `${baseMemo} (additional payout)`

  return {
    ...entry,
    net: deltaNet,
    memo: deltaMemo,
    lines: deltaLines,
    sequence: balance.nextSequence || 2,
  }
}

/**
 * Storage key for per-load idempotency ledger records: `<realmId>:<commodity>:<role>:<loadId>`.
 */
function postedLoadLedgerKey(commodity, role, loadId, realmId = '') {
  const comm = cleanText(commodity)
  const r = cleanText(role)
  const lid = cleanText(loadId)
  const rid = cleanText(realmId)
  if (!comm || !r || !lid) return ''
  return rid ? `${rid}:${comm}:${r}:${lid}` : `${comm}:${r}:${lid}`
}

/**
 * Records all loads from a posted settlement result into a copy of `postedLoadsMap`.
 * A payment is added to the ones the load already has. Only the retry of a
 * pending bill, or the same transaction again, updates one in place.
 */
function recordPostedLoads(postedLoadsMap, record) {
  const next = { ...(postedLoadsMap || {}) }
  if (!record || typeof record !== 'object') return next
  const commodity = cleanText(record.commodity || '')
  const role = cleanText(record.role || '')
  const realmId = cleanText(record.realmId || '')
  if (!commodity || !role) return next

  for (const item of Array.isArray(record.loads) ? record.loads : []) {
    const loadId = cleanText(item?.loadId || '')
    if (!loadId) continue
    const key = postedLoadLedgerKey(commodity, role, loadId, realmId)
    const payment = normalizeLoadPayment({ ...record, ...item, net: item.net })
    if (!payment) continue
    const existing = normalizePostedLoadRecord(next[key], key)
    const payments = existing ? [...existing.payments] : []
    const same = payments.findIndex((paid) =>
      (paid.partial && paid.qboBillId && paid.qboBillId === payment.qboBillId) ||
      (paid.qboTxnId === payment.qboTxnId && paid.qboBillId === payment.qboBillId && paid.qboBillPaymentId === payment.qboBillPaymentId))
    if (same >= 0) payments[same] = payment
    else payments.push(payment)
    next[key] = normalizePostedLoadRecord(
      { loadId, baseLoadId: item.baseLoadId, ticketNumber: item.ticketNumber, commodity, role, realmId, environment: record.environment, payments },
      key,
    )
  }
  return next
}

const loadIndexes = new WeakMap()

/** The load payment records of a ledger, by commodity and role, then by load and by payee. */
function loadIndexFor(postedLoadsMap) {
  if (!postedLoadsMap || typeof postedLoadsMap !== 'object') return new Map()
  if (loadIndexes.has(postedLoadsMap)) return loadIndexes.get(postedLoadsMap)
  const index = new Map()
  const add = (map, key, record) => map.set(key, [...(map.get(key) || []), record])
  for (const [key, raw] of Object.entries(postedLoadsMap)) {
    const record = normalizePostedLoadRecord(raw, key)
    if (!record) continue
    const group = `${record.commodity}:${record.role}`
    if (!index.has(group)) index.set(group, { byLoad: new Map(), byPayee: new Map() })
    const { byLoad, byPayee } = index.get(group)
    add(byLoad, record.baseLoadId, record)
    for (const payee of new Set(record.payments.map((payment) => payment.settlementId.replace(DUE_SUFFIX, '')))) add(byPayee, payee, record)
  }
  loadIndexes.set(postedLoadsMap, index)
  return index
}

/** The grower a settlement id belongs to: `<commodity>:<role>:<grower>`. */
function payeeOf(settlementId) {
  return cleanText(settlementId).split(':').slice(0, 3).join(':')
}

/** True when a payment was made well before the load was hauled, so it cannot be for this load. */
function isStalePayment(payment, loadDate) {
  const paidOn = Date.parse(payment.txnDate || F.localDay(payment.postedAt))
  const hauledOn = Date.parse(loadDate || '')
  return Number.isFinite(paidOn) && Number.isFinite(hauledOn) && hauledOn - paidOn > STALE_DAYS * 86400000
}

/**
 * What each of a payee's loads has been paid and what is left, whichever payout
 * mode or due date it was paid in.
 *
 * A payment made on a due date counts toward that date. A payment on the whole
 * load, or on a date the contract no longer has, counts toward the dates in
 * order. A payment recorded on the settlement alone, from before loads were
 * tracked, counts toward the oldest loads first. When a date was paid more than
 * it now figures to, the difference comes off the load's later payments.
 */
function computeLoadBalances(entry, { posted = {}, postedLoads = {} } = {}, realmId = '') {
  const rid = cleanText(realmId)
  const settlementKey = cleanText(entry.settlementKey || String(entry.id || '').replace(DUE_SUFFIX, ''))
  const payee = payeeOf(settlementKey)
  const inRealm = (record) => (rid ? !record.realmId || record.realmId === rid : !record.realmId)
  const index = loadIndexFor(postedLoads).get(`${entry.commodity}:${entry.role}`) || { byLoad: new Map(), byPayee: new Map() }
  const loads = Array.isArray(entry.payeeLoads) && entry.payeeLoads.length ? entry.payeeLoads : entry.loads.map(asPayeeLoad)
  const claimed = new Set()

  const states = loads.map((load) => ({
    load,
    dues: load.dues.map((due) => ({ key: due.key, amount: money(due.amount), paid: 0, credit: 0, over: 0, remaining: 0 })),
    payments: [],
    pending: null,
    paidTotal: 0,
  }))

  const claim = (state, id) => {
    for (const record of index.byLoad.get(id) || []) {
      if (claimed.has(record) || !inRealm(record)) continue
      const mine = record.payments.filter((payment) =>
        (!payment.settlementId || !payee || payeeOf(payment.settlementId) === payee) && !isStalePayment(payment, state.load.date))
      if (!mine.length) continue
      claimed.add(record)
      const due = (DUE_SUFFIX.exec(record.loadId) || [])[1] || ''
      for (const payment of mine) {
        if (isTransactionComplete(payment)) state.payments.push({ ...payment, due })
        else if (payment.partial) state.pending = { ...payment, loadId: record.loadId }
      }
    }
  }
  for (const state of states) claim(state, state.load.baseLoadId)
  for (const state of states) if (state.load.ticketKey && state.load.ticketKey !== state.load.baseLoadId) claim(state, state.load.ticketKey)

  /** Puts money on the due dates that still need it, in order. Returns what is left over. */
  const spend = (state, amount, only) => {
    let left = amount
    for (const due of state.dues) {
      if (only && due.key !== only) continue
      const take = Math.min(left, Math.max(0, money(due.amount - due.paid)))
      due.paid = money(due.paid + take)
      left = money(left - take)
    }
    return left
  }
  for (const state of states) {
    let loose = 0
    for (const payment of state.payments) {
      state.paidTotal = money(state.paidTotal + payment.net)
      const due = state.dues.find((item) => item.key === payment.due)
      if (due) due.paid = money(due.paid + payment.net)
      else loose = money(loose + payment.net)
    }
    const left = spend(state, loose)
    if (left > 0) state.dues[state.dues.length - 1].paid = money(state.dues[state.dues.length - 1].paid + left)
  }

  // Payments from before loads were tracked are on the settlement only.
  let unmatched = 0
  const byDate = [...states].sort((a, b) => String(a.load.date).localeCompare(String(b.load.date)))
  for (const { due, payment } of settlementOnlyPayments(posted, settlementKey, inRealm)) {
    const eligible = byDate.filter((state) => !isStalePayment(payment, state.load.date))
    if (!eligible.length) continue
    let left = payment.amount
    for (const only of due ? [due, ''] : ['']) {
      for (const state of eligible) {
        const after = spend(state, left, only)
        if (after === left) continue
        state.paidTotal = money(state.paidTotal + left - after)
        state.payments.push({ ...payment, net: money(left - after), due: only })
        left = after
      }
    }
    unmatched = money(unmatched + left)
  }

  for (const state of states) {
    for (const due of state.dues) {
      const over = money(due.paid - due.amount)
      due.over = over > CENT_SLACK ? over : 0
    }
    // Rounding cents count here, so they are not paid again on a later date.
    let credit = money(state.dues.reduce((sum, due) => sum + Math.max(0, money(due.paid - due.amount)), 0))
    for (const due of state.dues) {
      const open = money(due.amount - due.paid)
      if (due.paid > 0 ? open <= CENT_SLACK : open <= 0) continue
      due.credit = Math.min(credit, open)
      credit = money(credit - due.credit)
      due.remaining = money(open - due.credit)
    }
    state.overpaid = credit > CENT_SLACK ? credit : 0
    state.figured = money(state.dues.reduce((sum, due) => sum + due.amount, 0))
  }

  // A load that was paid and has since been held, deleted or moved to another grower.
  const firstDate = byDate[0]?.load.date || ''
  const gone = entry.role !== 'grower' ? [] : (index.byPayee.get(settlementKey) || [])
    .filter((record) => !claimed.has(record) && inRealm(record))
    .map((record) => ({
      loadId: record.loadId,
      ticketNumber: record.ticketNumber,
      paid: money(record.payments
        .filter((payment) => isTransactionComplete(payment) && payment.settlementId.replace(DUE_SUFFIX, '') === settlementKey && !isStalePayment(payment, firstDate))
        .reduce((sum, payment) => sum + payment.net, 0)),
    }))
    .filter((load) => load.paid > CENT_SLACK)

  return { settlementKey, byLoad: new Map(states.map((state) => [state.load.baseLoadId, state])), unmatched: unmatched > CENT_SLACK ? unmatched : 0, gone }
}

function settlementOnlyPayments(posted, settlementKey, inRealm) {
  const out = []
  for (const [key, raw] of Object.entries(posted || {})) {
    if (!key.includes(settlementKey)) continue
    const record = normalizePostedRecord(raw, key)
    if (!record || !inRealm(record) || record.settlementId.replace(DUE_SUFFIX, '') !== settlementKey) continue
    const due = (DUE_SUFFIX.exec(record.settlementId) || [])[1] || ''
    for (const payment of record.transactions) {
      if (isTransactionComplete(payment) && !payment.loadIds) out.push({ due, payment })
    }
  }
  return out.sort((a, b) => a.payment.txnDate.localeCompare(b.payment.txnDate))
}

function asPayeeLoad(load) {
  const key = (DUE_SUFFIX.exec(load.loadId) || [])[1] || ''
  return {
    ...load,
    baseLoadId: cleanText(load.baseLoadId) || load.loadId.replace(DUE_SUFFIX, ''),
    dues: [{ key, amount: load.figured ?? load.net }],
  }
}

/**
 * One line of an entry's load list: what this check covers for the load, what
 * was paid on it and what is left to send.
 */
function loadRow(entry, load, balances) {
  const state = balances.byLoad.get(asPayeeLoad(load).baseLoadId)
  const key = (DUE_SUFFIX.exec(load.loadId) || [])[1] || ''
  const dues = state.dues.filter((due) => !key || due.key === key)
  const total = (field) => money(dues.reduce((sum, due) => sum + due[field], 0))
  const row = {
    load,
    dues,
    figured: total('amount'),
    paid: total('paid'),
    over: total('over'),
    credit: total('credit'),
    remaining: total('remaining'),
    // More is owed on something already paid. The office decides whether to send it.
    increase: dues.some((due) => due.paid > 0 && due.remaining > 0),
    payments: state.payments.filter((payment) => !key || payment.due === key || !state.dues.some((due) => due.key === payment.due)),
    pending: state.pending,
  }
  if (state.pending) {
    // The bill is in QuickBooks. Only the check it was made for can finish it.
    const own = state.pending.settlementId === entry.id && state.pending.loadId === load.loadId
    row.remaining = own ? state.pending.net : 0
    row.increase = false
  }
  return row
}

/**
 * True when an entry supports per-load payout selection (growers & landowner splits with loads).
 */
function isPerLoadEntry(entry) {
  return Boolean(
    entry &&
      (entry.role === 'grower' || entry.role === 'landowner') &&
      Array.isArray(entry.loads) &&
      entry.loads.length > 0,
  )
}

/**
 * Appends selected ticket numbers to a settlement memo cleanly, e.g.
 * `Corn Silage grower settlement — Tickets: #101, #102`.
 */
function formatTicketsMemo(baseMemo, loads = []) {
  const base = cleanText(baseMemo || '')
  const tickets = []
  const seen = new Set()
  for (const item of Array.isArray(loads) ? loads : []) {
    const t = cleanText(typeof item === 'string' ? item : item?.ticketNumber || item?.baseLoadId || item?.loadId || '')
    if (!t || seen.has(t)) continue
    seen.add(t)
    tickets.push(t.startsWith('#') ? t : `#${t}`)
  }
  if (!tickets.length) return base
  // Avoid duplicating ticket suffix if already appended
  const stripped = base.replace(/\s*—\s*Tickets?:\s*.*$/i, '').trim()
  const label = tickets.length === 1 ? 'Ticket' : 'Tickets'
  const joined = tickets.join(', ')
  const full = stripped ? `${stripped} — ${label}: ${joined}` : `${label}: ${joined}`
  if (full.length <= 3800) return full
  // Truncate gracefully when extremely long
  let acc = stripped ? `${stripped} — ${label}: ` : `${label}: `
  let included = 0
  for (const t of tickets) {
    const piece = included === 0 ? t : `, ${t}`
    if (acc.length + piece.length + 24 > 3800) break
    acc += piece
    included += 1
  }
  const remaining = tickets.length - included
  return remaining > 0 ? `${acc} (+${remaining} more)` : acc
}

/**
 * Builds a single combined check/bill entry for one grower or landowner from the
 * selected loads, paying only what is still owed on each. Returns `null` when
 * nothing is owed. Building an already built entry again gives the same entry.
 */
function buildEntryFromSelectedLoads(entry, selectedLoadIds, postedLoadsMap = {}, realmId = '', posted = {}) {
  if (!isPerLoadEntry(entry)) return entry
  const allowSet = selectedLoadIds == null ? null : new Set([...selectedLoadIds].map((id) => cleanText(id)))
  const balances = computeLoadBalances(entry, { posted, postedLoads: postedLoadsMap }, realmId)
  let rows = entry.loads.map((load) => loadRow(entry, load, balances)).filter((row) => row.remaining > 0 && (!allowSet || allowSet.has(row.load.loadId)))
  // A bill waiting for its payment is finished on its own, for the amount it was made for.
  const pendingBillId = rows.find((row) => row.pending)?.pending.qboBillId || ''
  if (pendingBillId) rows = rows.filter((row) => row.pending?.qboBillId === pendingBillId)
  if (!rows.length) return null

  const chosen = rows.map(({ load, remaining }) => {
    const figured = load.figured ?? load.net
    const figuredDeduct = num(load.figuredDeduct ?? load.mileageDeduct)
    return { ...load, figured, figuredDeduct, net: remaining, mileageDeduct: figured > 0 ? money((figuredDeduct * remaining) / figured) : 0 }
  })
  const pendingBill = pendingBillId
    ? findPostedRecord(posted, entry.id, realmId)?.transactions?.find((tx) => tx.partial && tx.qboBillId === pendingBillId)
    : null
  const net = money(pendingBill ? pendingBill.amount : chosen.reduce((sum, load) => sum + load.net, 0))

  const commodityName = entry.commodityName || ''
  const primaryMemo = cleanText(entry.lines?.find((line) => line.accountKey !== 'mileageDeduct')?.memo || `${commodityName} ${entry.role === 'landowner' ? 'landowner share' : 'grower payout'}`)
  const deduct = entry.role === 'landowner' ? 0 : money(chosen.reduce((sum, load) => sum + load.mileageDeduct, 0))
  const lines = deduct > 0
    ? [
        { accountKey: 'grower', amount: money(net + deduct), memo: `${commodityName} grower gross payout` },
        { accountKey: 'mileageDeduct', amount: money(-deduct), memo: `${commodityName} mileage deduction` },
      ]
    : [{ accountKey: entry.role, amount: net, memo: primaryMemo }]

  return {
    ...entry,
    net,
    memo: formatTicketsMemo(entry.memo, chosen),
    lines,
    loads: chosen,
    selectedLoadIds: chosen.map((load) => load.loadId),
    loadSelectionMode: true,
    pendingBillId,
  }
}

const MAX_SELECTION_HISTORY = 50

function cloneSelectedByEntry(map = {}) {
  const out = {}
  for (const [k, v] of Object.entries(map || {})) {
    if (Array.isArray(v)) out[k] = [...v]
  }
  return out
}

function createLoadSelectionState(initialSelectedByEntry = {}) {
  return {
    selectedByEntry: cloneSelectedByEntry(initialSelectedByEntry),
    history: [],
  }
}

function applyLoadSelectionChange(state, nextSelectedByEntry) {
  const prev = state || createLoadSelectionState()
  const history = [...(prev.history || []), cloneSelectedByEntry(prev.selectedByEntry)]
  if (history.length > MAX_SELECTION_HISTORY) {
    history.splice(0, history.length - MAX_SELECTION_HISTORY)
  }
  return {
    selectedByEntry: cloneSelectedByEntry(nextSelectedByEntry),
    history,
  }
}

function undoLoadSelection(state) {
  const prev = state || createLoadSelectionState()
  const history = Array.isArray(prev.history) ? [...prev.history] : []
  if (!history.length) return prev
  const restored = history.pop()
  return {
    selectedByEntry: cloneSelectedByEntry(restored),
    history,
  }
}

function toggleSingleLoadSelection(state, entryId, loadId) {
  const prev = state || createLoadSelectionState()
  const eid = cleanText(entryId)
  const lid = cleanText(loadId)
  if (!eid || !lid) return prev
  const current = Array.isArray(prev.selectedByEntry?.[eid]) ? [...prev.selectedByEntry[eid]] : []
  const idx = current.indexOf(lid)
  if (idx >= 0) current.splice(idx, 1)
  else current.push(lid)
  return applyLoadSelectionChange(prev, {
    ...prev.selectedByEntry,
    [eid]: current,
  })
}

function toggleAllLoadsSelection(state, entryId, unpostedLoadIds = [], checked = true) {
  const prev = state || createLoadSelectionState()
  const eid = cleanText(entryId)
  if (!eid) return prev
  const nextIds = checked ? unpostedLoadIds.map((id) => cleanText(id)).filter(Boolean) : []
  return applyLoadSelectionChange(prev, {
    ...prev.selectedByEntry,
    [eid]: nextIds,
  })
}

function getEntryLoadSelectionSummary(entry, selectedLoadIdsForEntry = [], postedLoadsMap = {}, realmId = '', posted = {}) {
  if (!isPerLoadEntry(entry)) return null
  const balances = computeLoadBalances(entry, { posted, postedLoads: postedLoadsMap }, realmId)
  const rows = entry.loads.map((load) => loadRow(entry, load, balances))
  // A bill that waits for its payment goes first and alone, so nothing else can be ticked with it.
  const waitingBill = rows.find((row) => row.pending && row.remaining > 0)?.pending.qboBillId || ''
  if (waitingBill) for (const row of rows) if (row.pending?.qboBillId !== waitingBill && row.remaining > 0) row.waitsForBill = waitingBill
  const selectedSet = new Set(selectedLoadIdsForEntry)
  const open = rows.filter((row) => row.remaining > 0 && !row.waitsForBill)
  const selected = open.filter((row) => selectedSet.has(row.load.loadId))
  const sum = (list, field) => money(list.reduce((acc, row) => acc + row[field], 0))

  const overpaid = []
  for (const { load, over, credit, dues, payments } of rows) {
    const state = balances.byLoad.get(asPayeeLoad(load).baseLoadId)
    if (!(over > 0)) continue
    overpaid.push({
      loadId: load.loadId,
      ticketNumber: load.ticketNumber,
      paid: sum(dues.filter((due) => due.paid > 0), 'paid'),
      figured: sum(dues.filter((due) => due.paid > 0), 'amount'),
      over,
      // The part a later payment on the same load takes back.
      offset: money(Math.min(over, Math.max(credit, state.dues.reduce((acc, due) => acc + due.credit, 0)))),
      payments,
    })
  }
  for (const load of balances.gone) overpaid.push({ ...load, figured: 0, over: load.paid, offset: 0, gone: true, payments: [] })

  return {
    rows,
    totalCount: rows.length,
    postedCount: rows.filter((row) => row.paid > 0 && !(row.remaining > 0)).length,
    unpostedCount: open.length,
    selectedCount: selected.length,
    allUnpostedSelected: open.length > 0 && selected.length === open.length,
    indeterminate: selected.length > 0 && selected.length < open.length,
    waitingBill,
    totalNet: sum(rows, 'figured'),
    postedNet: sum(rows, 'paid'),
    selectedNet: sum(selected, 'remaining'),
    unpostedLoadIds: open.map((row) => row.load.loadId),
    overpaid,
    unmatched: balances.unmatched,
  }
}

/**
 * The loads that start out ticked: everything still owed on them is due by the
 * check date, and none of it is more money on a load that was already paid.
 * Money with no due date is left for the office to tick.
 */
function loadIdsDueBy(summary, checkDate) {
  return summary.rows
    .filter((row) => row.remaining > 0 && !row.waitsForBill && !row.increase && (row.pending || row.dues.every((due) => !(due.remaining > 0) || isDueBy(due.key || row.load.dueDate, checkDate))))
    .map((row) => row.load.loadId)
}

function isDueBy(due, checkDate) {
  return /^\d{4}-\d{2}-\d{2}$/.test(due || '') && due <= checkDate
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
  const seq = Math.floor(Number(entry?.sequence))
  const tag = sid ? (Number.isFinite(seq) && seq > 1 ? `[SH:${sid}#${seq}]` : `[SH:${sid}]`) : ''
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
  const overposted = []
  const pendingItems = []

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !(num(entry.net) > 0)) continue
    const balance = computeSettlementBalance(qboCfg.posted, entry, realmId)

    // A bill from before loads were tracked is finished as a whole settlement.
    const pendingWithoutLoads = Boolean(balance.pendingPartial && !balance.pendingPartial.loadIds)
    if (isPerLoadEntry(entry) && !pendingWithoutLoads) {
      const built = buildEntryFromSelectedLoads(entry, null, qboCfg.postedLoads, realmId, qboCfg.posted)
      if (!built) {
        skipped.push({ entry, existing: balance.record, balance })
        continue
      }
      const sent = balance.record?.transactions.length || 0
      pendingItems.push({
        sourceEntry: entry,
        deltaEntry: { ...built, sequence: built.pendingBillId ? balance.nextSequence : sent + 1 },
        balance,
        existingBillId: built.pendingBillId,
      })
      continue
    }

    if (balance.status === 'posted') {
      skipped.push({
        entry,
        existing: balance.record,
        balance,
      })
    } else if (balance.status === 'overposted') {
      overposted.push({
        entry,
        existing: balance.record,
        balance,
      })
    } else if (balance.canPost) {
      pendingItems.push({
        sourceEntry: entry,
        deltaEntry: { ...buildDeltaEntry(entry, balance), loads: undefined },
        balance,
        existingBillId: balance.pendingPartial?.qboBillId || '',
      })
    }
  }

  const pending = pendingItems.map((item) => item.deltaEntry)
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

  const errors = QbIif.missingPayeeErrors(pending)
  for (const item of overposted) {
    errors.push(
      `${item.entry.payeeName}: Overposted by $${item.balance.overpostedBy.toFixed(2)}. Adjust or void in QuickBooks Online.`,
    )
  }
  for (const acct of missingAccounts) {
    errors.push(`Missing QuickBooks Online account mapping: ${acct.label}`)
  }

  const missingPayeeKeys = new Set(pending.filter((entry) => entry.missingPayee).map((entry) => entry.payeeKey))
  const vendorsToCreate = []
  for (const vend of vendorMatch.unmatched) {
    if (missingPayeeKeys.has(vend.payeeKey)) continue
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
    for (const item of pendingItems) {
      const { deltaEntry, sourceEntry, balance, existingBillId } = item
      const pKey = deltaEntry.payeeKey || QbIif.payeeKey(deltaEntry.role, deltaEntry.payeeName)
      const vendor = vendorMatch.matchedByPayeeKey[pKey] || null
      const expectedVendorName = expectedVendorNameForEntry(deltaEntry, iifCfg.vendors)
      ready.push({
        entry: deltaEntry,
        sourceEntry,
        balance,
        vendor,
        expectedVendorName,
        needsCreateVendor: !vendor,
        existingBillId,
        sequence: deltaEntry.sequence || balance.nextSequence || 1,
      })
    }
  }

  return {
    ok: errors.length === 0,
    entryType: mode,
    txnDate: formatQboDate(txnDate || new Date()),
    ready,
    skipped,
    overposted,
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
  normalizeMapping,
  normalizeCompany,
  isTransactionComplete,
  isStalePayment,
  asPayeeLoad,
  STALE_DAYS,
  normalizePostedRecord,
  normalizePostedLoadRecord,
  normalizeQbOnlineState,
  summarizeLinesByAccount,
  postedLedgerKey,
  findPostedRecord,
  computeSettlementBalance,
  buildDeltaEntry,
  isSettlementPosted,
  recordPostedSettlement,
  postedLoadLedgerKey,
  computeLoadBalances,
  recordPostedLoads,
  loadIdsDueBy,
  isPerLoadEntry,
  formatTicketsMemo,
  buildEntryFromSelectedLoads,
  createLoadSelectionState,
  applyLoadSelectionChange,
  undoLoadSelection,
  toggleSingleLoadSelection,
  toggleAllLoadsSelection,
  getEntryLoadSelectionSummary,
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
