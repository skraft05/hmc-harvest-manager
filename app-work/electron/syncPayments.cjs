/**
 * Puts two versions of one QuickBooks payment record together.
 *
 * A record lists the payments made on one load or settlement. Two computers can
 * each add one, and both are money that was sent, so every payment stays. The
 * totals on the record are worked out from that list again.
 *
 * Pure functions.
 */
'use strict'

const QbOnline = require('../src/cass/quickbooksOnline.cjs')
const { same, merge } = require('./syncMerge.cjs')

const LISTS = {
  posted: { list: 'transactions', read: QbOnline.normalizePostedRecord },
  postedLoads: { list: 'payments', read: QbOnline.normalizePostedLoadRecord },
}

const billOrCheck = (payment) => payment.qboBillId || payment.qboTxnId || payment.qboBillPaymentId

function everyPayment(mine, theirs) {
  const all = new Map(theirs.map((payment) => [billOrCheck(payment), payment]))
  for (const payment of mine) {
    const known = all.get(billOrCheck(payment))
    // A bill whose payment had failed is finished in place.
    if (!known || (known.partial && !payment.partial)) all.set(billOrCheck(payment), payment)
  }
  return [...all.values()].sort((a, b) => a.postedAt.localeCompare(b.postedAt))
}

/** merge() for any shared record, with payments on one load or settlement added up instead of asked about. */
function mergeRecord(base, mine, theirs, options = {}) {
  const usual = () => merge(base, mine, theirs, options)
  const kind = LISTS[/^pay:(posted|postedLoads):/.exec(options.recordId || '')?.[1]]
  if (!kind || same(mine, theirs) || (base !== undefined && (same(mine, base) || same(theirs, base)))) return usual()
  const ours = kind.read(mine.record, mine.key)
  const shared = kind.read(theirs.record, theirs.key)
  if (!ours || !shared) return usual()
  const record = kind.read({ ...shared, [kind.list]: everyPayment(ours[kind.list], shared[kind.list]) }, theirs.key)
  return { value: { ...theirs, record }, conflicts: [], sameRows: [] }
}

module.exports = { mergeRecord }
