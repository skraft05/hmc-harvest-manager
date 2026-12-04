/**
 * Which Dry Corn contract a new load counts toward, and how a contract's
 * payout is divided across its payout months. Pure functions; the pay itself
 * is figured in dryCorn.cjs and cassMath.cjs.
 *
 * Priority: for one grower the contract with the earlier contract date comes
 * first. A new load goes to it until the bushels already delivered to it reach
 * its Contracted bushels; the rest of that load and every later load roll to
 * the next contract by date. A load that crosses the amount is split so the
 * first contract lands exactly on its amount. Amounts are corrected bushels,
 * the same unit growerProgress already compares to Contracted bushels.
 *
 * The split is decided once, when the load is saved, and stored on the load's
 * assignment ({ contractId, split: [{ contractId, share }], auto: true }), so
 * a later change to a contract amount or to other loads never moves a load
 * that was already placed. A manual change of contract in the Load list drops
 * the split.
 *
 * Payout months: a contract's `tranches` ({ percentOfTons, payoutDueDate })
 * are its payout months and the share of each load paid in each, the same
 * shape the other crops use. A contract with none pays everything on its
 * Payout due date.
 */

'use strict'

const EPS = 1e-9
const ROOM_STEP = 1e-4

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function isoDate(value) {
  const text = String(value || '').slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

function cents(value) {
  const n = Math.round(num(value) * 100) / 100
  return n === 0 ? 0 : n
}

function isOpen(contract) {
  return Boolean(contract) && contract.commodity === 'dry_corn' && contract.active !== false && contract.live !== false
}

/** A grower's live Dry Corn contracts, earliest contract date first (no date last), then harvest year, then the order they were added. */
function rankContracts(contracts, growerId) {
  return (contracts || [])
    .map((contract, index) => ({ contract, index }))
    .filter(({ contract }) => isOpen(contract) && (growerId == null || contract.growerId === growerId))
    .sort((a, b) => {
      const da = isoDate(a.contract.contractDate)
      const db = isoDate(b.contract.contractDate)
      if (da !== db) return !da ? 1 : !db ? -1 : da < db ? -1 : 1
      const ya = String(a.contract.harvestYear || '')
      const yb = String(b.contract.harvestYear || '')
      if (ya !== yb) return ya < yb ? -1 : 1
      return a.index - b.index
    })
    .map(({ contract }) => contract)
}

/** Contracted bushels, or Infinity for a contract with no amount (it never fills). */
function capacityOf(contract) {
  const amount = num(contract && contract.contractedBushels)
  return amount > 0 ? amount : Infinity
}

/** Corrected bushels delivered to each contract, counting every load and every part of a split load. */
function filledByContract(lines) {
  const filled = new Map()
  const add = (id, bushels) => {
    if (!id) return
    filled.set(id, (filled.get(id) || 0) + num(bushels))
  }
  for (const line of lines || []) {
    if (Array.isArray(line.portions) && line.portions.length) {
      for (const part of line.portions) add(part.contractId, part.correctedBushels)
    } else if (line.contractId && line.dryCorn) {
      add(line.contractId, line.dryCorn.correctedBushels)
    }
  }
  return filled
}

function roomOf(contract, filled) {
  const cap = capacityOf(contract)
  if (cap === Infinity) return Infinity
  const room = Math.round((cap - (filled.get(contract.id) || 0)) * 1e6) / 1e6
  return room >= ROOM_STEP ? room : 0
}

/** The contract the next load goes to: the first by date with room left, else the last one. */
function openContract(ranked, filled) {
  if (!ranked.length) return null
  return ranked.find((contract) => roomOf(contract, filled) > 0) || ranked[ranked.length - 1]
}

/**
 * Where a load of `bushels` corrected bushels goes.
 * Returns { contractId, split, parts, overfilled }:
 *  - parts: [{ contractId, bushels, share }] in contract order, shares adding to exactly 1.
 *  - split: null for one contract, else [{ contractId, share }] to store on the assignment.
 *  - overfilled: every contract is already at its amount, so the load went on the last one past its amount.
 * With no known bushels (tons not entered yet) the load goes whole to the open contract,
 * provisionally: settleProvisional (harvestDayEntry.cjs) recalculates it when tons arrive.
 */
function planLoad(ranked, filled, bushels) {
  if (!ranked.length) return { contractId: '', split: null, parts: [], overfilled: false }
  const total = num(bushels)
  if (!(total > 0)) {
    const target = openContract(ranked, filled)
    const full = !ranked.some((contract) => roomOf(contract, filled) > 0)
    return { contractId: target.id, split: null, parts: [{ contractId: target.id, bushels: 0, share: 1 }], overfilled: full }
  }
  const parts = []
  let left = total
  let overfilled = false
  ranked.forEach((contract, index) => {
    if (left <= EPS) return
    const last = index === ranked.length - 1
    const room = last ? Infinity : roomOf(contract, filled)
    const take = Math.min(left, room)
    if (take <= EPS) return
    if (last && roomOf(contract, filled) < take) overfilled = true
    parts.push({ contractId: contract.id, bushels: take })
    left -= take
  })
  let shareSoFar = 0
  parts.forEach((part, index) => {
    part.share = index === parts.length - 1 ? 1 - shareSoFar : part.bushels / total
    shareSoFar += part.share
  })
  return {
    contractId: parts[0].contractId,
    split: parts.length > 1 ? parts.map(({ contractId, share }) => ({ contractId, share })) : null,
    parts,
    overfilled,
  }
}

/** The stored split of a load, or null when it is missing, stale, or not for these contracts. */
function validSplit(assigned, contracts) {
  const split = assigned && assigned.split
  if (!Array.isArray(split) || split.length < 2) return null
  if (!assigned.contractId || split[0].contractId !== assigned.contractId) return null
  const known = new Set((contracts || []).filter((contract) => contract && contract.commodity === 'dry_corn').map((contract) => contract.id))
  let sum = 0
  for (const part of split) {
    if (!part || !known.has(part.contractId) || !(num(part.share) > 0)) return null
    sum += num(part.share)
  }
  if (Math.abs(sum - 1) > 1e-6) return null
  return split.map((part) => ({ contractId: part.contractId, share: num(part.share) }))
}

/** [{ date, percent }] for one contract; percents add to 1. */
function payoutSchedule(contract) {
  const rows = ((contract && contract.tranches) || [])
    .map((tranche) => ({ date: isoDate(tranche && tranche.payoutDueDate), percent: Math.max(0, num(tranche && tranche.percentOfTons)) }))
    .filter((row) => row.percent > 0)
  if (!rows.length) return [{ date: isoDate(contract && contract.payoutDueDate), percent: 1 }]
  const total = rows.reduce((sum, row) => sum + row.percent, 0)
  return rows
    .map((row) => ({ date: row.date, percent: row.percent / total }))
    .sort((a, b) => (a.date === b.date ? 0 : !a.date ? 1 : !b.date ? -1 : a.date < b.date ? -1 : 1))
}

/** Percent rows of a contract that are typed but do not add to 100%, for the editor. Empty when fine or when there is one date. */
function scheduleProblem(contract) {
  const rows = ((contract && contract.tranches) || []).filter((tranche) => num(tranche && tranche.percentOfTons) > 0)
  if (!rows.length) return ''
  const total = rows.reduce((sum, tranche) => sum + num(tranche.percentOfTons), 0)
  if (Math.abs(total - 1) > 1e-6) return `Payout months add to ${Math.round(total * 10000) / 100}%. They should add to 100%; pay is divided in proportion until they do.`
  if (rows.some((tranche) => !isoDate(tranche.payoutDueDate))) return 'Every payout month needs a date.'
  return ''
}

/** Split an amount by percents to the cent; the last part takes what is left so the parts add to the amount. */
function splitCents(amount, percents) {
  const list = Array.isArray(percents) ? percents : []
  if (!list.length) return []
  const total = cents(amount)
  const out = []
  let running = 0
  list.forEach((percent, index) => {
    const value = index === list.length - 1 ? cents(total - running) : cents(total * num(percent))
    out.push(value)
    running = cents(running + value)
  })
  return out
}

module.exports = {
  rankContracts,
  capacityOf,
  filledByContract,
  roomOf,
  openContract,
  planLoad,
  validSplit,
  payoutSchedule,
  scheduleProblem,
  splitCents,
}
