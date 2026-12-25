/**
 * Settled High Moisture Corn loads. Finalizing a grower's HMC settlement, or
 * marking it paid, settles the loads that are in its pay. A settled load keeps
 * its contract (the store refuses to change, remove, or re-weigh it) until
 * someone unsettles it on purpose in Settlements.
 *
 * Marks are added to the load (settled, settledAs, settledAt). A paid load also
 * keeps the pricing it was paid at (paidPricing), so a later price on the
 * contract does not change what it was paid.
 * docksApply marks a load settled with its Exhibit B docks taken; a settled load
 * without it was settled before those docks and keeps that pay.
 *
 * Pure functions. `bushelsOf(load)` is the corrected bushels of a load, the same
 * figure the Settlements screen uses to decide which loads are over the
 * contracted bushels (M.hmcLoadBushels with the main window's calculateLoad).
 */

'use strict'

const R = require('./hmcRules.cjs')
const PriceLock = require('./priceLock.cjs')

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function isSettled(load) {
  return Boolean(load && (load.settled || load.settledAt))
}

function localDateIso(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now)
  if (!Number.isFinite(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function normalizePaidDate(paidDate, now = new Date()) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(paidDate || '').trim())
  return m ? m[1] : localDateIso(now)
}

function key(ticket) {
  return String(ticket == null ? '' : ticket).trim().toLowerCase()
}

function hasMoisture(load) {
  const raw = load && load.testedMoisture
  return raw !== '' && raw != null && Number.isFinite(Number(raw)) && Number(raw) > 0
}

/**
 * Why a grower's load is not in the settlement's pay, or '' when it is. Loads
 * are walked in the order they are saved, the way the Settlements screen does:
 * once the corrected bushels delivered reach the grower's total contracted
 * bushels, the loads after that are held off the check.
 */
function pay(growerId, contracts, loads, bushelsOf) {
  const mine = (contracts || []).filter((contract) => contract && contract.growerId === growerId)
  const total = mine.reduce((sum, contract) => sum + num(contract.contractedBushels), 0)
  const out = new Map()
  let filled = 0
  for (const load of loads || []) {
    if (!load || load.growerId !== growerId) continue
    const bushels = typeof bushelsOf === 'function' ? num(bushelsOf(load)) : 0
    let held = false
    if (total > 0) {
      if (filled > 0 && filled + bushels > total) held = true
      else if (filled < total) filled += bushels
      else held = true
    }
    const contract = mine.find((item) => item.id === load.contractId) || null
    let reason = ''
    if (!contract) reason = 'no contract'
    else if (!(num(load.deliveredTons) > 0)) reason = 'no tons'
    else if (!hasMoisture(load)) reason = 'no moisture'
    else if (!R.hmcRuleContractPriced(contract)) reason = 'unpriced'
    else if (held) reason = 'held off the check'
    out.set(load, reason)
  }
  return out
}

/**
 * Finalize (as 'finalized') or mark paid (as 'paid') the grower's HMC loads
 * that are in the pay; marking paid also moves finalized loads on to paid.
 * `tickets` limits it to some loads. Returns
 * { loads, settled, skipped: [{ ticketNumber, reason }] } where `loads` is the
 * new list for the store; loads that do not qualify are left exactly as they were.
 */
function settleLoads({ growerId, contracts, loads, bushelsOf, tickets, as = 'finalized', now = new Date(), paidDate }) {
  const wanted = tickets ? new Set(tickets.map(key)) : null
  const stamp = (now instanceof Date ? now : new Date(now)).toISOString()
  const effectivePaidDate = as === 'paid' ? normalizePaidDate(paidDate, now) : ''
  const status = pay(growerId, contracts, loads, bushelsOf)
  const out = { loads: [], settled: 0, skipped: [] }
  for (const load of loads || []) {
    if (!status.has(load) || (isSettled(load) && !(as === 'paid' && load.settledAs === 'finalized')) || (wanted && !wanted.has(key(load.ticketNumber)))) {
      out.loads.push(load)
      continue
    }
    if (isSettled(load)) {
      if (as === 'paid' && load.settledAs !== 'paid') {
        const paidPricing = PriceLock.paidPricing((contracts || []).find((contract) => contract && contract.id === load.contractId))
        out.loads.push({ ...load, settled: true, settledAs: 'paid', settledAt: stamp, paidDate: effectivePaidDate, paidPricing })
        out.settled += 1
      } else {
        out.loads.push(load)
      }
      continue
    }
    const reason = status.get(load)
    if (reason) {
      out.skipped.push({ ticketNumber: load.ticketNumber, reason })
      out.loads.push(load)
      continue
    }
    const paid =
      as === 'paid'
        ? {
            paidDate: effectivePaidDate,
            paidPricing: PriceLock.paidPricing((contracts || []).find((contract) => contract && contract.id === load.contractId)),
          }
        : {}
    // A load finalized before the docks stays at that pay when it is marked paid.
    const docks = R.hmcRuleNoDocks(load) ? {} : { docksApply: true }
    out.loads.push({ ...load, ...docks, settled: true, settledAs: as === 'paid' ? 'paid' : 'finalized', settledAt: stamp, ...paid })
    out.settled += 1
  }
  return out
}

/** The explicit Unsettle action. `tickets` are ticket numbers; the loads can then change and move again. */
function unsettleLoads(loads, tickets) {
  const wanted = new Set((tickets || []).map(key))
  let count = 0
  const next = (loads || []).map((load) => {
    if (!isSettled(load) || !wanted.has(key(load.ticketNumber))) return load
    const copy = { ...load }
    delete copy.settled
    delete copy.settledAs
    delete copy.settledAt
    delete copy.paidDate
    delete copy.paidPricing
    delete copy.docksApply
    count += 1
    return copy
  })
  return { loads: next, count }
}

module.exports = { isSettled, settleLoads, unsettleLoads, pay }
