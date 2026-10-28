/**
 * Ton adjustment and payouts for a silage load.
 * A contract refusal does not drop the lab sample. Pay tons always come from
 * the sample. Truck and chopping are paid on those tons either way.
 * The grower amount is calculated either way and stays off the check until
 * the load is inside the moisture cap or someone overrides the refusal.
 */

'use strict'

const { getSilageContract, judgeMoisture, tonsAtTargetDm, roundCents } = require('./silageContract.cjs')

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
 * Dry-hay contracts (alfalfa, small grains) use dry tons.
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
  return wet * (dm / 100)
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
  const refused = contractStatus === 'refused'
  const override = refused && Boolean(input?.overrideRefused)
  const includeGrower = contractStatus === 'accepted' || override
  const payTons = matched ? payTonsFor(input?.wetTons, dryMatterPct, profileId) : null
  const growerAmount = dollars(payTons, input?.growerPerTon)
  const truckAmount = dollars(payTons, input?.truckPerTon)
  const choppingAmount = dollars(payTons, input?.choppingPerTon)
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
    override,
    includeGrower,
    payTons,
    growerAmount,
    growerOnCheck: includeGrower ? growerAmount : null,
    growerHeld: includeGrower ? null : growerAmount,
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
    refused: rows.filter((row) => row.contractStatus === 'refused' && !row.override).length,
    overridden: rows.filter((row) => row.override).length,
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
