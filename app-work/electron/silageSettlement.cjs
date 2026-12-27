/**
 * Ton adjustment and payouts for a silage load.
 * Every matched load is paid from its lab-adjusted tons. A moisture reading
 * over the contract cap is a harvest stop, not a reason to hold the check.
 * Holding the grower off the check is a separate switch and does not change
 * the tons used for trucking, chopping, or the other PGCIL lines.
 */

'use strict'

const { getSilageContract, judgeMoisture, tonsAtTargetDm, roundCents } = require('./silageContract.cjs')
const { haulTonsFor } = require('../src/harvest-day/figuring.cjs')

/**
 * @param {number | null} tons
 * @param {number | null | undefined} rate
 * @returns {number | null}
 */
function dollars(tons, rate) {
  const price = Number(rate)
  if (tons == null || !Number.isFinite(tons) || !(price > 0)) return null
  return roundCents(tons * price)
}

/**
 * Tons the contract actually prices.
 * Standing contracts (corn, sorghum) restate wet tons at the pay dry-matter.
 * Dry-hay contracts (alfalfa, small grains) restate wet tons as hay at 12%
 * moisture (88% DM), which is what the contract price is per ton of.
 * @param {number | null | undefined} wetTons
 * @param {number | null | undefined} dryMatterPct
 * @param {string} profileId
 * @returns {number | null}
 */
function payTonsFor(wetTons, dryMatterPct, profileId) {
  const wet = Number(wetTons)
  const dm = Number(dryMatterPct)
  const rule = getSilageContract(profileId)
  if (!(wet > 0) || !(dm > 0) || !rule) return null
  if (rule.pricing === 'standing_dm') {
    return tonsAtTargetDm(wet, dm, rule.payTargetDmPct)
  }
  return tonsAtTargetDm(wet, dm, 100 - rule.hayMoisturePct)
}

/**
 * @param {object} input
 * @returns {object}
 */
function settleHarvestLoad(input) {
  const profileId = input?.profileId || 'corn_silage'
  const matched = Boolean(input?.matched)
  const moisturePct = numberOrNull(input?.moisturePct)
  const dryMatterPct = numberOrNull(input?.dryMatterPct)
  let contractStatus = 'unmatched'
  if (matched) {
    const judgment = judgeMoisture(profileId, moisturePct)
    contractStatus =
      judgment.status === 'accepted' || judgment.status === 'refused'
        ? judgment.status
        : 'missing'
  }
  const overCap = contractStatus === 'refused'
  const holdGrower = Boolean(input?.holdGrower)
  const payTons = matched ? payTonsFor(input?.wetTons, dryMatterPct, profileId) : null
  const growerAmount = dollars(payTons, input?.growerPerTon)
  // Truckers and choppers of haylage and small grains are paid at 30% moisture, not on the grower's tons.
  const haulTons = payTons == null ? null : haulTonsFor(input?.wetTons, dryMatterPct, profileId) ?? payTons
  const truckAmount = dollars(haulTons, input?.truckPerTon)
  const choppingAmount = dollars(haulTons, input?.choppingPerTon)
  const includeGrower = matched && !holdGrower && growerAmount != null
  const rule = getSilageContract(profileId)

  return {
    ticketNumber: String(input?.ticketNumber || ''),
    customer: String(input?.customer || ''),
    arrivedAt: input?.arrivedAt || null,
    wetTons: numberOrNull(input?.wetTons),
    moisturePct,
    dryMatterPct,
    sampleId: input?.sampleId || null,
    gapMinutes: input?.gapMinutes ?? null,
    profileId,
    payBasis: rule ? rule.pricing : null,
    payTargetDmPct: rule ? rule.payTargetDmPct : null,
    maxMoisturePct: rule ? rule.maxMoisturePct : null,
    matched,
    contractStatus,
    overCap,
    stopReason: overCap
      ? `Moisture is over the ${rule ? rule.maxMoisturePct : ''}% contract cap. That is a harvest stop. The load is still paid.`
      : '',
    holdGrower,
    includeGrower,
    payTons,
    haulTons,
    growerAmount,
    growerOnCheck: includeGrower ? growerAmount : null,
    growerHeld: holdGrower ? growerAmount : null,
    truckAmount,
    choppingAmount,
  }
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function numberOrNull(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * @param {object[]} lines
 * @returns {object}
 */
function summarizeSettlement(lines) {
  const rows = Array.isArray(lines) ? lines : []
  const sum = (pick) =>
    roundCents(
      rows.reduce((total, row) => {
        const value = pick(row)
        return value == null ? total : total + value
      }, 0),
    )
  return {
    loads: rows.length,
    accepted: rows.filter((row) => row.contractStatus === 'accepted').length,
    refused: rows.filter((row) => row.contractStatus === 'refused').length,
    overCap: rows.filter((row) => row.overCap || row.contractStatus === 'refused').length,
    held: rows.filter((row) => row.holdGrower).length,
    unmatched: rows.filter((row) => row.contractStatus === 'unmatched').length,
    payTons: sum((row) => row.payTons),
    growerOnCheck: sum((row) => row.growerOnCheck),
    growerHeld: sum((row) => row.growerHeld),
    truck: sum((row) => row.truckAmount),
    chopping: sum((row) => row.choppingAmount),
  }
}

module.exports = {
  payTonsFor,
  settleHarvestLoad,
  summarizeSettlement,
}
