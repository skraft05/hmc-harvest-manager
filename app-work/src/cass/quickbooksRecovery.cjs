/**
 * Finds payments that are in QuickBooks but not in this app's payment records.
 *
 * A reply from QuickBooks can be lost, the app can be closed while it sends, and
 * another computer can send the same payment. Every check, bill and invoice the
 * app makes carries its settlement id and ticket numbers in the memo, so what
 * was really sent can be read back and recorded before anything else is sent.
 *
 * Pure functions: the QuickBooks rows are passed in.
 */
'use strict'

const QbOnline = require('./quickbooksOnline.cjs')

const DUE_SUFFIX = /:(\d{4}-\d{2}-\d{2}|unscheduled)$/
const DAY_MS = 86400000
/** How far back to look when an entry has no load dates. */
const MAX_DAYS_BACK = 400

const list = (value) => (Array.isArray(value) ? value : [])
const text = (value) => String(value ?? '').trim()
const cents = (value) => Math.round(Number(value || 0) * 100)
const dollars = (value) => `$${(cents(value) / 100).toFixed(2)}`
const withoutDue = (id) => text(id).replace(DUE_SUFFIX, '')
const dueOf = (id) => (DUE_SUFFIX.exec(text(id)) || [])[1] || ''
const createdAt = (row) => Date.parse(row?.MetaData?.CreateTime || '') || 0
const linksTo = (row, type, id) => list(row?.Line).some((line) => list(line?.LinkedTxn).some((link) => link.TxnType === type && text(link.TxnId) === id))

/** The settlement id, payment number and tickets the app wrote in a memo, or null for a memo it did not write. */
function readMemo(note) {
  const tag = [...text(note).matchAll(/\[SH:([^\]]+)\]/g)].pop()
  if (!tag) return null
  const [, id, sequence] = /^(.*?)(?:#(\d+))?$/.exec(tag[1])
  const listed = /—\s*Tickets?:\s*#(.+?)\s*(?:\(\+(\d+) more\))?\s*$/.exec(text(note).slice(0, tag.index).trim())
  return {
    id,
    sequence: Number(sequence) || 1,
    tickets: listed ? listed[1].split(', #') : [],
    cutShort: Boolean(listed?.[2]),
  }
}

/** The moisture of the tons a hauler or chopper payment was figured on, when its memo says so (quickbooksIif.cjs). */
const memoMoisture = (note) => Number((/ (?:hauling|chopping) settlement at (\d+)% moisture/.exec(text(note)) || [])[1]) || 0

/** Every QuickBooks transaction id this app has on record for one company. */
function recordedIds({ posted = {}, postedLoads = {} } = {}, realmId) {
  const ids = new Set()
  for (const record of [...Object.values(posted), ...Object.values(postedLoads)]) {
    if (record?.realmId && record.realmId !== realmId) continue
    for (const payment of [record, ...list(record?.transactions), ...list(record?.payments)]) {
      for (const id of [payment?.qboTxnId, payment?.qboBillId, payment?.qboBillPaymentId]) if (id) ids.add(text(id))
    }
  }
  return ids
}

/** What closed seasons were paid, which is kept apart from the live records, and when each commodity last closed. */
function closedPaid(closedSeasons, realmId) {
  const ids = new Set()
  const closedAt = {}
  for (const season of list(closedSeasons)) {
    for (const id of recordedIds(season, realmId)) ids.add(id)
    if (text(season?.closedAt) > (closedAt[season?.commodity] || '')) closedAt[season.commodity] = text(season.closedAt)
  }
  return { ids: [...ids], closedAt }
}

/** The day to look back to: a payment made well before the first load was for something else. */
function lookBackTo(dates, now = Date.now()) {
  const known = dates.map((date) => Date.parse(date || ''))
  const first = known.length && known.every(Number.isFinite) ? Math.min(...known) : 0
  const from = first - QbOnline.STALE_DAYS * DAY_MS
  return new Date(Math.max(now - MAX_DAYS_BACK * DAY_MS, Math.min(from, now - QbOnline.STALE_DAYS * DAY_MS)))
}

function settlementDates(entries) {
  return entries.map((entry) => {
    const dates = [...list(entry.payeeLoads), ...list(entry.loads)].map((load) => text(load.date)).filter(Boolean).sort()
    return dates[0] || entry.firstDate || ''
  })
}

/** Split an amount over loads in the given proportions, to the cent. */
function splitAmount(amount, weights) {
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  let left = cents(amount)
  return weights.map((weight, index) => {
    const part = index === weights.length - 1 ? left : Math.round((cents(amount) * weight) / (total || 1))
    left -= part
    return part / 100
  })
}

/** The loads a found payment covers, with its amount split over them. Empty when the memo does not say. */
function loadsPaid(entry, memo, amount, state, realmId) {
  if (!QbOnline.isPerLoadEntry(entry) || memo.cutShort) return []
  const wanted = new Set(memo.tickets)
  const named = (load) => wanted.has(text(load.ticketNumber || load.baseLoadId || load.loadId).replace(/^#/, ''))
  if (entry.sourceId) {
    const loads = entry.loads.filter(named)
    return loads.map((load, index) => ({ ...load, net: splitAmount(amount, loads.map((item) => item.net))[index] }))
  }
  const due = dueOf(memo.id)
  const { byLoad } = QbOnline.computeLoadBalances(entry, state, realmId)
  const states = [...byLoad.values()].filter(({ load }) => named(load))
  const sumOf = (field) => states.map(({ dues }) => dues.filter((item) => !due || item.key === due).reduce((sum, item) => sum + item[field], 0))
  const owed = sumOf('remaining')
  const nets = splitAmount(amount, owed.some((value) => value > 0) ? owed : sumOf('amount'))
  return states.map(({ load }, index) => ({
    loadId: due ? `${load.baseLoadId}:${due}` : load.baseLoadId,
    baseLoadId: load.baseLoadId,
    ticketNumber: load.ticketNumber,
    tons: load.tons,
    moisturePct: load.moisturePct,
    rate: load.rate,
    ...(load.assessment ? { assessment: load.assessment } : {}),
    net: nets[index],
  }))
}

/** The entry a found payment belongs to, or null when it was for another season or cannot be told. */
function entryFor(entries, memo, row, closedAt) {
  const key = withoutDue(memo.id)
  const exact = entries.find((entry) => entry.id === memo.id)
  const same = exact || entries.find((entry) => !entry.sourceId && withoutDue(entry.settlementKey || entry.id) === key)
  const madeAt = createdAt(row)
  if (same) {
    if (same.sourceId || !madeAt) return same
    const closed = Date.parse(closedAt?.[same.commodity] || '') || 0
    if (madeAt > closed && !QbOnline.isStalePayment({ txnDate: text(row.TxnDate), postedAt: '' }, settlementDates([same])[0])) {
      // A memo that lists only tickets this payee does not have was for other loads.
      const known = new Set([...list(same.payeeLoads), ...list(same.loads)].map((load) => text(load.ticketNumber || load.baseLoadId || load.loadId).replace(/^#/, '')))
      if (!memo.tickets.length || !known.size || memo.tickets.some((ticket) => known.has(ticket)) || cents(row.TotalAmt) === cents(same.net)) return same
    }
  }
  // Sent while the season was open, and closed before it was recorded.
  return entries.find((entry) => entry.sourceId && withoutDue(entry.sourceId) === key && madeAt <= (Date.parse(entry.closedAt || '') || 0)
    && (!memo.tickets.length || list(entry.tickets).some((ticket) => memo.tickets.includes(text(ticket).replace(/^#/, ''))))) || null
}

/** Take a bill that is no longer in QuickBooks off the records, so its loads can be paid again. */
function dropBill(quickbooksOnline, realmId, billId) {
  const waiting = (item) => item.partial && item.qboBillId === billId
  const prune = (map, field, normalize) => Object.fromEntries(Object.entries(map || {}).flatMap(([key, raw]) => {
    const record = normalize(raw, key)
    if (!record || (record.realmId && record.realmId !== realmId) || !record[field].some(waiting)) return [[key, raw]]
    const left = record[field].filter((item) => !waiting(item))
    return left.length ? [[key, normalize({ ...record, net: undefined, [field]: left }, key)]] : []
  }))
  return {
    ...quickbooksOnline,
    posted: prune(quickbooksOnline.posted, 'transactions', QbOnline.normalizePostedRecord),
    postedLoads: prune(quickbooksOnline.postedLoads, 'payments', QbOnline.normalizePostedLoadRecord),
  }
}

/** Put the result of a send or a look-up on record. */
function applyResult(quickbooksOnline, result) {
  let next = quickbooksOnline
  for (const billId of list(result?.cancelledBills)) next = dropBill(next, result.realmId, billId)
  for (const record of list(result?.posted)) {
    next = record.invoiceId
      ? { ...next, postedInvoices: QbOnline.recordPostedInvoice(next.postedInvoices, record) }
      : { ...next, posted: QbOnline.recordPostedSettlement(next.posted, record), postedLoads: QbOnline.recordPostedLoads(next.postedLoads, record) }
  }
  return next
}

/** The bills these entries still wait on, by QuickBooks id. */
function waitingBills(entries, state, realmId) {
  return [...new Set(entries.flatMap((entry) => list(QbOnline.findPostedRecord(state.posted, entry.id, realmId)?.transactions))
    .filter((tx) => tx.partial && tx.qboBillId).map((tx) => tx.qboBillId))]
}

/** The payment a bill or invoice has in QuickBooks, or '' while the whole amount is open. */
function paymentOf(row, type, payments) {
  const linked = payments.find((payment) => cents(payment.TotalAmt) > 0 && linksTo(payment, type, text(row.Id)))
  if (row.Balance == null || cents(row.Balance) !== 0) return ''
  return text(linked?.Id || list(row.LinkedTxn)[0]?.TxnId || row.Id)
}

/**
 * Compare QuickBooks with the payment records of these settlements.
 *
 * - `posted`: payments to put on record, oldest first
 * - `cancelledBills`: bills on record that are no longer in QuickBooks
 * - `held`: settlements that must not be sent now, by entry id, with the reason
 * - `found`: settlements with a payment that was not on record. What is left on
 *   them, if anything, is not the amount the person agreed to send.
 */
function findSettlements({ entries = [], sent = {}, state, realmId, environment, closed = {}, keepWaiting = false }) {
  const result = { realmId, posted: [], cancelledBills: [], held: {}, found: {} }
  let ledger = state
  const known = new Set([...recordedIds(state, realmId), ...list(closed.ids)])
  const bills = new Map(list(sent.Bill).map((bill) => [text(bill.Id), bill]))
  const billPayments = list(sent.BillPayment)

  const put = (entry, row, kind, { id, sequence, loads, paymentId = '' }) => {
    const party = row.EntityRef || row.VendorRef || {}
    const payMoisturePct = memoMoisture(row.PrivateNote)
    const record = {
      settlementId: id,
      realmId,
      environment,
      entryType: kind === 'Bill' ? 'bill' : 'check',
      qboTxnId: kind === 'Bill' ? paymentId || text(row.Id) : text(row.Id),
      qboBillId: kind === 'Bill' ? text(row.Id) : '',
      qboBillPaymentId: paymentId,
      partial: kind === 'Bill' && !paymentId,
      postedAt: createdAt(row) ? new Date(createdAt(row)).toISOString() : new Date().toISOString(),
      txnDate: text(row.TxnDate),
      amount: Number(row.TotalAmt),
      net: Number(row.TotalAmt),
      sequence,
      ...(cents(row.TotalAmt) === cents(entry.net) ? { linesByAccount: QbOnline.summarizeLinesByAccount(entry.lines) } : {}),
      ...(loads.length ? { loads, loadIds: loads.map((load) => load.loadId) } : {}),
      vendorId: text(party.value),
      vendorName: text(party.name),
      payeeName: entry.payeeName,
      commodity: entry.commodity,
      role: entry.role,
      ...(payMoisturePct ? { payMoisturePct } : {}),
      recovered: true,
    }
    result.posted.push(record)
    ledger = applyResult(ledger, { realmId, posted: [record] })
  }

  const partlyPaid = (entry, bill) => {
    if (cents(bill.Balance) === 0 || bill.Balance == null || cents(bill.Balance) === cents(bill.TotalAmt)) return false
    result.held[entry.id] = `Bill #${bill.Id} in QuickBooks has ${dollars(bill.Balance)} left of ${dollars(bill.TotalAmt)}. Finish or delete it in QuickBooks, then press Send again.`
    return true
  }

  for (const entry of entries) {
    const record = QbOnline.findPostedRecord(ledger.posted, entry.id, realmId)
    for (const waiting of list(record?.transactions).filter((tx) => tx.partial && tx.qboBillId)) {
      const bill = bills.get(waiting.qboBillId)
      if (!bill || !(cents(bill.TotalAmt) > 0)) {
        if (keepWaiting) continue
        result.cancelledBills.push(waiting.qboBillId)
        ledger = dropBill(ledger, realmId, waiting.qboBillId)
        continue
      }
      if (partlyPaid(entry, bill)) continue
      if (cents(bill.TotalAmt) !== cents(waiting.amount)) {
        result.held[entry.id] = `Bill #${bill.Id} was changed in QuickBooks from ${dollars(waiting.amount)} to ${dollars(bill.TotalAmt)}. Pay or delete it in QuickBooks, then press Send again.`
      }
      const paymentId = paymentOf(bill, 'Bill', billPayments)
      if (!paymentId) continue
      const own = QbOnline.isPerLoadEntry(entry) && waiting.loadIds ? QbOnline.buildEntryFromSelectedLoads(entry, waiting.loadIds, ledger.postedLoads, realmId, ledger.posted) : null
      put(entry, bill, 'Bill', { id: entry.id, sequence: waiting.sequence, loads: own?.pendingBillId === waiting.qboBillId ? own.loads : [], paymentId })
      delete result.held[entry.id]
    }
  }

  const rows = [...list(sent.Purchase).map((row) => ({ row, kind: 'Purchase' })), ...list(sent.Bill).map((row) => ({ row, kind: 'Bill' }))]
    .filter(({ row }) => !known.has(text(row.Id)) && cents(row.TotalAmt) > 0)
    .sort((a, b) => createdAt(a.row) - createdAt(b.row) || Number(a.row.Id) - Number(b.row.Id))
  for (const { row, kind } of rows) {
    const memo = readMemo(row.PrivateNote)
    const entry = memo && entryFor(entries, memo, row, closed.closedAt)
    if (!entry) continue
    const what = `${kind === 'Bill' ? 'Bill' : 'Check'} #${row.Id} for ${dollars(row.TotalAmt)}`
    const isClosed = Boolean(entry.sourceId) && entry.id !== memo.id
    if (isClosed && entry.sourceId !== memo.id) {
      result.held[entry.id] = `${what} was sent before this season closed. Check it in QuickBooks, then mark this payment paid.`
      continue
    }
    if (kind === 'Bill' && partlyPaid(entry, row)) continue
    const paymentId = kind === 'Bill' ? paymentOf(row, 'Bill', billPayments) : ''
    const id = isClosed ? entry.id : memo.id
    put(entry, row, kind, { id, sequence: memo.sequence, loads: loadsPaid(entry, memo, Number(row.TotalAmt), ledger, realmId), paymentId })
    if (kind === 'Bill' && !paymentId) {
      if (id !== entry.id) result.held[entry.id] = `${what} is in QuickBooks and not paid. Switch the payout mode back to finish it.`
    } else {
      result.found[entry.id] = `${what} was already in QuickBooks and is now on record. Look over what is left, then press Send again.`
    }
  }
  return { ...result, state: ledger, bills }
}

/** The same for resell invoices and their payments. */
function findInvoices({ entries = [], sent = {}, state, realmId, environment }) {
  const result = { realmId, posted: [], cancelledBills: [], held: {} }
  const payments = list(sent.Payment)
  for (const entry of entries) {
    const existing = QbOnline.findPostedInvoiceRecord(state.postedInvoices, entry.id, realmId)
    if (existing?.qboPaymentId) continue
    const invoice = list(sent.Invoice).find((row) => cents(row.TotalAmt) > 0
      && (existing?.qboInvoiceId ? text(row.Id) === existing.qboInvoiceId : readMemo(row.PrivateNote)?.id === `resell:${entry.id}`))
    if (!invoice) continue
    const paymentId = paymentOf(invoice, 'Invoice', payments)
    if (invoice.Balance != null && !paymentId && cents(invoice.Balance) !== cents(invoice.TotalAmt) && entry.paidAt) {
      result.held[entry.id] = `Invoice ${entry.invoiceNumber} has ${dollars(invoice.Balance)} left of ${dollars(invoice.TotalAmt)} in QuickBooks. Record the rest of its payment there.`
    }
    if (existing && !paymentId) continue
    const payment = payments.find((row) => text(row.Id) === paymentId)
    result.posted.push({
      invoiceId: entry.id,
      invoiceNumber: entry.invoiceNumber,
      realmId,
      environment,
      qboInvoiceId: text(invoice.Id),
      qboPaymentId: paymentId,
      partial: false,
      postedAt: createdAt(invoice) ? new Date(createdAt(invoice)).toISOString() : new Date().toISOString(),
      txnDate: text(invoice.TxnDate),
      paidAt: paymentId ? text(payment?.TxnDate) || entry.paidAt : '',
      amount: Number(invoice.TotalAmt),
      customerId: text(invoice.CustomerRef?.value),
      customerName: text(invoice.CustomerRef?.name),
      buyerName: entry.customerName,
      commodity: entry.commodity,
      recovered: true,
    })
  }
  return { ...result, state: applyResult(state, result) }
}

module.exports = { readMemo, recordedIds, closedPaid, lookBackTo, settlementDates, dropBill, applyResult, waitingBills, findSettlements, findInvoices }
