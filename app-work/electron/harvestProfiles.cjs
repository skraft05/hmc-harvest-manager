/**
 * Harvest commodity profiles — HMC (GAC/bushels) + silage/haylage (lab/tons DM).
 * Pure data + helpers; does not change existing HMC settlement math.
 */

'use strict'

const { COMMODITIES, commodityById, scaleNamesOf, plainWords } = require('../src/cass/commodities.cjs')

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
  feedstuffMatchers: [],
}
HARVEST_PROFILES.push(DRY_CORN_PROFILE)

/** Which product names mean a commodity comes from the program's commodity list. One with no profile here reads like silage. */
function withScaleNames(profile) {
  const item = commodityById(profile.id)
  return { ...profile, scaleCommodityMatchers: item ? scaleNamesOf(item) : [] }
}

function allProfiles() {
  const known = new Set(HARVEST_PROFILES.map((profile) => profile.id))
  const added = COMMODITIES.filter((item) => !known.has(item.id)).map((item) => ({
    id: item.id,
    label: item.label,
    intakeMode: 'lab',
    unitBasis: 'tons_dm',
    defaultTargetMoisture: null,
    targetDmPct: 35,
    defaultMatchMode: 'nearest',
    feedstuffMatchers: [item.label],
  }))
  return [...HARVEST_PROFILES, ...added].map(withScaleNames)
}

const DEFAULT_PROFILE_ID = 'hmc'

/**
 * @param {string} [id]
 * @returns {HarvestProfile}
 */
function getHarvestProfile(id) {
  const key = String(id || DEFAULT_PROFILE_ID).trim().toLowerCase()
  return (
    allProfiles().find((p) => p.id === key) ||
    allProfiles().find((p) => p.id === DEFAULT_PROFILE_ID)
  )
}

/**
 * @returns {HarvestProfile[]}
 */
function listHarvestProfiles() {
  return allProfiles()
}

/**
 * @param {string} text
 * @param {string[]} matchers
 * @returns {boolean}
 */
function matchesAny(text, matchers) {
  const hay = plainWords(text)
  if (!hay) return false
  return (matchers || []).some((m) => hay.includes(plainWords(m)))
}

/**
 * Products that carry a harvest crop's name but are not that harvest, such as
 * "Triticale Hay", "Small Grain Straw", or "High Moisture Barley".
 */
const NOT_A_HARVEST_LOAD = /\b(seed|straw|hay|stalks?|stover|bedding|screenings|inoculant)\b|\bhigh[ -]?moisture (barley|wheat|milo|sorghum|earlage)\b/i

/**
 * Resolve a profile from scale commodity and/or lab feedstuff text.
 * Prefers explicit silage matches over HMC when ambiguous.
 * @param {{ commodity?: string, feedstuff?: string }} input
 * @returns {HarvestProfile | null}
 */
function resolveHarvestProfile(input) {
  const commodity = NOT_A_HARVEST_LOAD.test(input?.commodity || '') ? '' : input?.commodity || ''
  const feedstuff = input?.feedstuff || ''
  const ordered = allProfiles().sort((a, b) => Number(a.id === 'hmc') - Number(b.id === 'hmc'))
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
