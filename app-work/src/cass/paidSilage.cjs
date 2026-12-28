/**
 * The price a silage load was paid at, from the QuickBooks payment records.
 *
 * presentHarvest keeps that price on a load that was paid in full, so a price rule
 * or a contract that changes later never moves what was already paid. A load paid
 * only in part is figured at its contract's price, so the rest is owed at it.
 *
 * The answer goes on `harvest.paid` by ticket number, where every caller of
 * presentHarvest already passes the harvest. It is worked out from the records
 * each time and is never shared between computers.
 */

'use strict'

const F = require('../harvest-day/figuring.cjs')
const QbOnline = require('./quickbooksOnline.cjs')

const SILAGE = ['corn_silage', 'alfalfa_silage', 'sorghum_silage', 'small_grains_silage']

function paidByLoad(quickbooksOnline, commodity) {
  const environment = quickbooksOnline?.environment === 'production' ? 'production' : 'sandbox'
  const byLoad = new Map()
  for (const [key, raw] of Object.entries(quickbooksOnline?.postedLoads || {})) {
    const record = QbOnline.normalizePostedLoadRecord(raw, key)
    if (!record || record.commodity !== commodity || record.environment !== environment) continue
    if (record.role !== 'grower' && record.role !== 'landowner') continue
    if (!byLoad.has(record.baseLoadId)) byLoad.set(record.baseLoadId, [])
    byLoad.get(record.baseLoadId).push(...record.payments.filter(QbOnline.isTransactionComplete))
  }
  return byLoad
}

function paidPrices(quickbooksOnline, harvest, commodity) {
  const byLoad = paidByLoad(quickbooksOnline, commodity)
  const out = {}
  if (!byLoad.size) return out
  for (const load of harvest?.loads || []) {
    const ticket = String(load.ticketNumber || '')
    const payments = (byLoad.get(String(load.id || '')) || byLoad.get(ticket) || [])
      .filter((payment) => !QbOnline.isStalePayment(payment, F.localDay(load.arrivedAt || '')))
      .sort((a, b) => String(a.postedAt || a.txnDate).localeCompare(String(b.postedAt || b.txnDate)))
    const last = payments[payments.length - 1]
    if (!last || !(last.rate > 0) || !(last.tons > 0)) continue
    const net = payments.reduce((sum, payment) => sum + payment.net, 0)
    out[ticket] = { rate: last.rate, tons: last.tons, net: Math.round(net * 100) / 100 }
  }
  return out
}

/** Puts `paid` on every silage harvest of a CASS state. */
function stampPaidPrices(state) {
  for (const commodity of SILAGE) {
    const harvest = state.harvests?.[commodity]
    if (harvest) harvest.paid = paidPrices(state.quickbooksOnline, harvest, commodity)
  }
  return state
}

module.exports = { paidPrices, stampPaidPrices }
