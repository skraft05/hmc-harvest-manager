/**
 * Pay and refusal rules taken from the silage Word contracts.
 * Quality targets on the harvest profiles are separate from these pay bases.
 *
 * Corn silage (2026) and sorghum (2026): $/ton standing at 30% dry matter.
 * The form says refuse when moisture is over 68%. That cap is a harvest stop.
 * The load is still paid from the lab-adjusted tons.
 * Corn silage also deducts $.15/ton/mile after 80 miles from the buyer's yard,
 * and adds $0.50/ton when the Information Premium CS Form is returned.
 *
 * Alfalfa haylage and small grains cereal silage (2026): priced from dry hay
 * at 12% moisture (88% DM). The form says refuse when moisture is higher than
 * 66.9%. That cap is a harvest stop. The load is still paid.
 * Small grains also deduct $0.15/ton/mile after 80 miles from the buyer's yard.
 */

'use strict'

/**
 * @typedef {object} SilageContractRule
 * @property {string} profileId
 * @property {string} label
 * @property {number} contractYear
 * @property {number} maxMoisturePct   Harvest-stop flag when tested moisture is greater than this
 * @property {'standing_dm' | 'dry_hay'} pricing
 * @property {number | null} payTargetDmPct   Standing-price dry matter, percent
 * @property {number | null} hayMoisturePct   Dry-hay price moisture, percent
 * @property {number | null} includedMiles
 * @property {number | null} extraMileDeductPerTon
 */

/** @type {Record<string, SilageContractRule>} */
const SILAGE_CONTRACTS = {
  corn_silage: {
    profileId: 'corn_silage',
    label: 'Corn Silage',
    contractYear: 2026,
    maxMoisturePct: 68,
    pricing: 'standing_dm',
    payTargetDmPct: 30,
    hayMoisturePct: null,
    includedMiles: 80,
    extraMileDeductPerTon: 0.15,
  },
  small_grains_silage: {
    profileId: 'small_grains_silage',
    label: 'Small Grains Silage',
    contractYear: 2026,
    maxMoisturePct: 66.9,
    pricing: 'dry_hay',
    payTargetDmPct: null,
    hayMoisturePct: 12,
    includedMiles: 80,
    extraMileDeductPerTon: 0.15,
  },
  alfalfa_silage: {
    profileId: 'alfalfa_silage',
    label: 'Alfalfa Silage / Haylage',
    contractYear: 2026,
    maxMoisturePct: 66.9,
    pricing: 'dry_hay',
    payTargetDmPct: null,
    hayMoisturePct: 12,
    includedMiles: null,
    extraMileDeductPerTon: null,
  },
  sorghum_silage: {
    profileId: 'sorghum_silage',
    label: 'Sorghum Silage',
    contractYear: 2026,
    maxMoisturePct: 68,
    pricing: 'standing_dm',
    payTargetDmPct: 30,
    hayMoisturePct: null,
    includedMiles: null,
    extraMileDeductPerTon: null,
  },
}

/**
 * @param {string} profileId
 * @returns {SilageContractRule | null}
 */
function getSilageContract(profileId) {
  return SILAGE_CONTRACTS[String(profileId || '').trim()] || null
}

/**
 * @param {number} n
 * @returns {number}
 */
function roundCents(n) {
  return Math.round(n * 100) / 100
}

/**
 * @param {string} profileId
 * @param {number | null | undefined} moisturePct
 * @returns {{ status: 'accepted' | 'refused' | 'missing' | 'unknown', accepted: boolean | null, maxMoisturePct: number | null }}
 */
function judgeMoisture(profileId, moisturePct) {
  const rule = getSilageContract(profileId)
  if (!rule) {
    return { status: 'unknown', accepted: null, maxMoisturePct: null }
  }
  if (moisturePct == null || !Number.isFinite(Number(moisturePct))) {
    return { status: 'missing', accepted: null, maxMoisturePct: rule.maxMoisturePct }
  }
  const moisture = Number(moisturePct)
  if (moisture > rule.maxMoisturePct) {
    return { status: 'refused', accepted: false, maxMoisturePct: rule.maxMoisturePct }
  }
  return { status: 'accepted', accepted: true, maxMoisturePct: rule.maxMoisturePct }
}

/**
 * Wet tons restated at the contract standing dry-matter percent.
 * 25.7 wet tons at 40% DM, paid at 30% DM → 25.7 * 40/30.
 * @param {number} wetTons
 * @param {number} dryMatterPct
 * @param {number} [targetDmPct]
 * @returns {number | null}
 */
function tonsAtTargetDm(wetTons, dryMatterPct, targetDmPct = 30) {
  const wet = Number(wetTons)
  const dm = Number(dryMatterPct)
  const target = Number(targetDmPct)
  if (!(wet > 0) || !(dm > 0) || !(target > 0)) return null
  return wet * (dm / target)
}

/**
 * Exhibit B rounding. $70/ton dry hay at 88% DM → $0.03977/lb DM.
 * 36% DM silage → $28.63 per wet ton. 100% DM → $79.54 per dry ton.
 * @param {number} pricePerDryTon
 * @param {number} [hayDmPct]
 * @returns {number}
 */
function dryHayDollarsPerLb(pricePerDryTon, hayDmPct = 88) {
  const dmLb = 2000 * (Number(hayDmPct) / 100)
  return Math.round((Number(pricePerDryTon) / dmLb) * 100000) / 100000
}

/**
 * @param {number} pricePerDryTon  Contract dry-hay price at 12% moisture
 * @param {number} dryMatterPct    Tested silage dry matter
 * @param {number} [hayDmPct]
 * @returns {number | null}
 */
function wetTonValueFromDryHay(pricePerDryTon, dryMatterPct, hayDmPct = 88) {
  const price = Number(pricePerDryTon)
  const dm = Number(dryMatterPct)
  if (!(price > 0) || !(dm > 0) || !(hayDmPct > 0)) return null
  const perLb = dryHayDollarsPerLb(price, hayDmPct)
  const dmLb = 2000 * (dm / 100)
  return roundCents(dmLb * perLb)
}

/**
 * Dollars per delivered wet ton after the small-grains mileage deduct.
 * The deduct is $0.15 per wet ton per mile past the included radius.
 * @param {number} wetTons
 * @param {number} miles
 * @param {{ includedMiles?: number, perTonPerMile?: number }} [opts]
 * @returns {number}
 */
function mileageDeduct(wetTons, miles, opts = {}) {
  const included = opts.includedMiles == null ? 80 : Number(opts.includedMiles)
  const rate = opts.perTonPerMile == null ? 0.15 : Number(opts.perTonPerMile)
  const extra = Math.max(0, Number(miles) - included)
  const tons = Number(wetTons)
  if (!(tons > 0) || !(extra > 0) || !(rate > 0)) return 0
  return roundCents(extra * rate * tons)
}

module.exports = {
  SILAGE_CONTRACTS,
  getSilageContract,
  judgeMoisture,
  tonsAtTargetDm,
  dryHayDollarsPerLb,
  wetTonValueFromDryHay,
  mileageDeduct,
  roundCents,
}
