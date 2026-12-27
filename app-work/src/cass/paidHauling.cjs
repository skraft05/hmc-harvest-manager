/**
 * What truckers and choppers of haylage and small grains were already paid on
 * the grower's 12% moisture tons.
 *
 * They are now paid on their own 30% moisture tons. A payment made before that
 * must not move, and the QuickBooks Online ledger is the only record of one: a
 * total per company, not a list of loads. Payments made on the 30% tons carry
 * `payMoisturePct`, so an unmarked one was made on the 12% tons.
 */

'use strict'

const F = require('../harvest-day/figuring.cjs')
const QbOnline = require('./quickbooksOnline.cjs')

const ROLES = ['hauler', 'chopper']

const paidOnOwnTons = (commodity) => Boolean(F.contractRule(commodity)?.haulTargetDmPct)

/** A bill QuickBooks already holds is a fixed amount even while its payment is missing. */
const isFixed = (tx) => QbOnline.isTransactionComplete(tx) || Boolean(tx.partial && tx.qboBillId)

const latestDay = (transactions) =>
  transactions
    .flatMap((tx) => [String(tx.postedAt || '').slice(0, 10), String(tx.txnDate || '').slice(0, 10)])
    .sort()
    .pop() || ''

/** { hauler: { id: { amount, through } }, chopper: {...} } for one commodity, or null when nothing was paid that way. */
function paidOnGrowerTons(quickbooksOnline, commodity) {
  if (!paidOnOwnTons(commodity)) return null
  const environment = quickbooksOnline?.environment === 'production' ? 'production' : 'sandbox'
  const records = new Map()
  for (const [key, raw] of Object.entries(quickbooksOnline?.posted || {})) {
    const record = QbOnline.normalizePostedRecord(raw, key)
    if (!record || record.environment !== environment) continue
    // The same settlement can be listed twice, once per QuickBooks company. It was paid once.
    const seen = records.get(record.settlementId)
    if (!seen || String(record.postedAt) > String(seen.postedAt)) records.set(record.settlementId, record)
  }
  const out = {}
  for (const [settlementId, record] of records) {
    const role = ROLES.find((item) => settlementId.startsWith(`${commodity}:${item}:`))
    if (!role) continue
    const transactions = record.transactions.filter((tx) => !tx.payMoisturePct && isFixed(tx))
    const amount = Math.round(transactions.reduce((sum, tx) => sum + tx.amount, 0) * 100) / 100
    if (!(amount > 0)) continue
    out[role] = { ...out[role], [settlementId.slice(`${commodity}:${role}:`.length)]: { amount, through: latestDay(transactions) } }
  }
  return Object.keys(out).length ? out : null
}

/** The harvest with those payments on it, for presentHarvest. */
function withPaidHauling(harvest, quickbooksOnline, commodity) {
  if (!harvest || !paidOnOwnTons(commodity)) return harvest
  const { paidHauling, ...rest } = harvest
  const payments = paidOnGrowerTons(quickbooksOnline, commodity)
  if (!payments) return paidHauling === undefined ? harvest : rest
  return { ...rest, paidHauling: payments }
}

/** Put them on every harvest of a state that is being built. */
function stampPaidHauling(state) {
  for (const commodity of Object.keys(state.harvests || {})) {
    state.harvests[commodity] = withPaidHauling(state.harvests[commodity], state.quickbooksOnline, commodity)
  }
  return state
}

module.exports = { paidOnGrowerTons, withPaidHauling, stampPaidHauling }
