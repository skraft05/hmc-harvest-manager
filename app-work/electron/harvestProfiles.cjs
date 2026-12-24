/**
 * Harvest commodity profiles — HMC (GAC/bushels) + silage/haylage (lab/tons DM).
 * Pure data + helpers; does not change existing HMC settlement math.
 */

'use strict'

/** @typedef {'gac' | 'lab' | 'manual'} IntakeMode */
/** @typedef {'bushels' | 'tons_dm'} UnitBasis */
/** @typedef {'nearest' | 'previous' | 'interpolate'} MatchMode */

/**
 * @typedef {object} HarvestProfile
 * @property {string} id
 * @property {string} label
 * @property {IntakeMode} intakeMode
 * @property {UnitBasis} unitBasis
 * @property {number | null} defaultTargetMoisture  HMC-style target moisture %
 * @property {number | null} targetDmPct            Silage target dry-matter %
 * @property {MatchMode} defaultMatchMode
 * @property {string[]} scaleCommodityMatchers      Case-insensitive substrings for scale tickets
 * @property {string[]} feedstuffMatchers           Case-insensitive substrings for lab Feedstuff
 */

/** @type {HarvestProfile[]} */
const HARVEST_PROFILES = [
  {
    id: 'hmc',
    label: 'High Moisture Corn (HMC)',
    intakeMode: 'gac',
    unitBasis: 'bushels',
    defaultTargetMoisture: 15.5,
    targetDmPct: null,
    defaultMatchMode: 'nearest',
    scaleCommodityMatchers: [
      'HMC',
      'HIGH MOISTURE CORN',
      'HIGH-MOISTURE CORN',
      'HM CORN',
      'HIGH MOISTURE',
      'HI MOISTURE',
      'MOISTURE CORN',
    ],
    feedstuffMatchers: ['HIGH MOISTURE CORN', 'HMC'],
  },
  {
    id: 'corn_silage',
    label: 'Corn Silage',
    intakeMode: 'lab',
    unitBasis: 'tons_dm',
    defaultTargetMoisture: null,
    targetDmPct: 35,
    defaultMatchMode: 'nearest',
    scaleCommodityMatchers: ['CORN SILAGE', 'CORN SIL', 'CSILAGE', 'SILAGE CORN'],
    feedstuffMatchers: ['CORN SILAGE'],
  },
  {
    id: 'small_grains_silage',
    label: 'Small Grains Silage',
    intakeMode: 'lab',
    unitBasis: 'tons_dm',
    defaultTargetMoisture: null,
    targetDmPct: 35,
    defaultMatchMode: 'nearest',
    scaleCommodityMatchers: [
      'SMALL GRAIN',
      'SMALL GRAINS',
      'WHEAT SILAGE',
      'BARLEY SILAGE',
      'TRITICALE',
      'OAT SILAGE',
      'RYE SILAGE',
      'CEREAL SILAGE',
      'SG SILAGE',
    ],
    feedstuffMatchers: [
      'SMALL GRAIN',
      'SMALL GRAINS',
      'WHEAT SILAGE',
      'BARLEY SILAGE',
      'TRITICALE',
      'OAT SILAGE',
    ],
  },
  {
    id: 'alfalfa_silage',
    label: 'Alfalfa Silage / Haylage',
    intakeMode: 'lab',
    unitBasis: 'tons_dm',
    defaultTargetMoisture: null,
    targetDmPct: 40,
    defaultMatchMode: 'nearest',
    scaleCommodityMatchers: [
      'ALFALFA SILAGE',
      'ALFALFA HAYLAGE',
      'HAYLAGE',
      'ALF SILAGE',
      'SILAGE ALFALFA',
    ],
    feedstuffMatchers: [
      'ALFALFA SILAGE',
      'ALFALFA HAYLAGE',
      'HAYLAGE',
      'ALFALFA',
    ],
  },
  {
    id: 'sorghum_silage',
    label: 'Sorghum Silage',
    intakeMode: 'lab',
    unitBasis: 'tons_dm',
    defaultTargetMoisture: null,
    targetDmPct: 35,
    defaultMatchMode: 'nearest',
    scaleCommodityMatchers: [
      'SORGHUM SIL',
      'SILAGE SORGHUM',
      'FORAGE SORGHUM',
      'SORGHUM SUDAN',
      'SUDAN SILAGE',
    ],
    feedstuffMatchers: [
      'SORGHUM SILAGE',
      'FORAGE SORGHUM',
      'SORGHUM',
      'SUDAN',
    ],
  },
]

const DRY_CORN_PROFILE = {
  id: 'dry_corn',
  label: 'Dry Corn',
  intakeMode: 'gac',
  unitBasis: 'bushels',
  defaultTargetMoisture: 15.5,
  targetDmPct: null,
  defaultMatchMode: 'nearest',
  scaleCommodityMatchers: ['DRY CORN', 'DRY GRAIN CORN', 'SHELLED CORN'],
  feedstuffMatchers: [],
}
HARVEST_PROFILES.push(DRY_CORN_PROFILE)

const DEFAULT_PROFILE_ID = 'hmc'

/**
 * @param {string} [id]
 * @returns {HarvestProfile}
 */
function getHarvestProfile(id) {
  const key = String(id || DEFAULT_PROFILE_ID).trim().toLowerCase()
  return (
    HARVEST_PROFILES.find((p) => p.id === key) ||
    HARVEST_PROFILES.find((p) => p.id === DEFAULT_PROFILE_ID)
  )
}

/**
 * @returns {HarvestProfile[]}
 */
function listHarvestProfiles() {
  return HARVEST_PROFILES.slice()
}

/**
 * @param {string} text
 * @param {string[]} matchers
 * @returns {boolean}
 */
function matchesAny(text, matchers) {
  // "Corn-Silage" and "Corn, High Moisture" read like "Corn Silage" and "Corn High Moisture".
  const plain = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
  const hay = plain(text)
  if (!hay) return false
  return (matchers || []).some((m) => hay.includes(plain(m)))
}

/**
 * Resolve a profile from scale commodity and/or lab feedstuff text.
 * Prefers explicit silage matches over HMC when ambiguous.
 * @param {{ commodity?: string, feedstuff?: string }} input
 * @returns {HarvestProfile | null}
 */
function resolveHarvestProfile(input) {
  const commodity = input?.commodity || ''
  const feedstuff = input?.feedstuff || ''
  const ordered = HARVEST_PROFILES.filter((p) => p.id !== 'hmc').concat(
    HARVEST_PROFILES.filter((p) => p.id === 'hmc'),
  )
  for (const profile of ordered) {
    if (
      matchesAny(commodity, profile.scaleCommodityMatchers) ||
      matchesAny(feedstuff, profile.feedstuffMatchers)
    ) {
      return profile
    }
  }
  return null
}

module.exports = {
  HARVEST_PROFILES,
  DEFAULT_PROFILE_ID,
  getHarvestProfile,
  listHarvestProfiles,
  resolveHarvestProfile,
  matchesAny,
}
