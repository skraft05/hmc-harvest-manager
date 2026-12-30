import M from './cassMath.cjs'
import Rfv from './rfvMath.cjs'
import CmeSync from './cmeSync.cjs'
import SavedFormulas from './savedFormulas.cjs'
import Track from './simpleTrack.cjs'
import Ship from './simpleTrackShipments.cjs'
import QbIif from './quickbooksIif.cjs'
import QbOnline from './quickbooksOnline.cjs'
import QbCompany from './quickbooksCompany.cjs'
import QbRecovery from './quickbooksRecovery.cjs'
import Closed from './closedSeasons.cjs'
import PaidSilage from './paidSilage.cjs'
import AssessmentRules from './assessmentRules.cjs'
import PaidHauling from './paidHauling.cjs'
import { R } from './react.js'
import { onSaveNow } from './recordGate.js'
import { normalizeHistory } from './importUndo.cjs'
import demoTrucks from '../harvest-day/demo-trucks.json' with { type: 'json' }

const { F } = M
const KEY = 'hmc-cass-v1'
const OLD_KEY = 'hmc-harvest-day-v2'

function blankHarvest() {
  return { loads: [], samples: [], holds: {}, excluded: {}, assign: {}, fileNote: '', paths: null, readings: [], moistureChoice: {}, readingLog: [], chopperSplit: {}, held: [] }
}

export function blankState() {
  const harvests = {}
  const pricing = {}
  for (const id of M.CASS_IDS) {
    harvests[id] = blankHarvest()
    pricing[id] = M.defaultPricing(id)
  }
  harvests.hmc = blankHarvest()
  return {
    version: 1,
    commodity: 'corn_silage',
    views: { pgcil: 'hmc', pricing: 'hmc', growers: 'hmc', dairy: 'all', resell: 'all', settlements: 'hmc' },
    programs: {},
    pricing,
    parts: F.normalizeParts({}),
    fields: [],
    pileScales: [],
    homeLocation: { name: '', lat: null, lng: null },
    choppers: [],
    packers: [],
    contracts: [],
    importHistory: {},
    labReview: [],
    labNames: {},
    harvests,
    sales: [],
    profileDismissals: [],
    profileFocus: null,
    nextQuoteNumber: 1001,
    nextSaleNumber: 1001,
    rfv: Rfv.defaultRfvState(),
    cmeMarket: CmeSync.defaultCmeMarket(),
    mathOverrides: {},
    mathLog: [],
    mathReports: [],
    mathReportTo: '',
    mathChecks: [],
    track: Track.blankTrack(),
    quickbooksIif: QbIif.defaultQbIifState(),
    quickbooksOnline: QbOnline.defaultQbOnlineState(),
    closedSeasons: [],
    seasonIds: {},
    seededDemo: true,
    exampleTrucksApplied: true,
  }
}

function migrateOld(state) {
  let old = null
  try {
    old = JSON.parse(localStorage.getItem(OLD_KEY) || 'null')
  } catch {
    old = null
  }
  if (!old) return state
  if (old.programs) state.programs = old.programs
  if (old.parts) state.parts = F.normalizeParts(old.parts)
  if (Array.isArray(old.fields)) state.fields = old.fields
  if (Array.isArray(old.pileScales)) state.pileScales = old.pileScales.map(normalizePlace)
  const crop = M.isCass(old.profileId) ? old.profileId : 'corn_silage'
  state.commodity = crop
  if (old.holds) state.harvests[crop].holds = old.holds
  if (old.excluded) state.harvests[crop].excluded = old.excluded
  if (old.rates && Number(old.rates.grower) > 0) state.pricing[crop].growerPerPayTon = Number(old.rates.grower)
  return state
}

function load() {
  let saved = null
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || 'null')
  } catch {
    saved = null
  }
  const base = blankState()
  if (!saved) return migrateOld(base)
  const next = { ...base, ...saved }
  next.views = { ...base.views, ...(saved.views || {}) }
  next.parts = F.normalizeParts(saved.parts || {})
  for (const id of M.CASS_IDS) {
    const savedHarvest = (saved.harvests || {})[id] || {}
    next.harvests[id] = { ...blankHarvest(), ...savedHarvest, ...M.Moist.normalizeHarvestMoisture(savedHarvest) }
    next.pricing[id] = M.normalizePricing(id, (saved.pricing || {})[id])
  }
  next.harvests.hmc = { ...blankHarvest(), ...((saved.harvests || {}).hmc || {}) }
  next.pileScales = (saved.pileScales || []).map(normalizePlace)
  next.fields = Array.isArray(saved.fields) ? saved.fields : []
  next.homeLocation = normalizeHome(saved.homeLocation)
  next.profileDismissals = Array.isArray(saved.profileDismissals) ? saved.profileDismissals : []
  next.profileFocus = null
  next.labReview = Array.isArray(saved.labReview) ? saved.labReview : []
  next.labNames = saved.labNames && typeof saved.labNames === 'object' ? saved.labNames : {}
  next.importHistory = normalizeHistory(saved.importHistory, saved.contracts)
  next.rfv = Rfv.normalizeRfvState(saved.rfv)
  next.cmeMarket = CmeSync.normalizeCmeMarket(saved.cmeMarket)
  Object.assign(next, SavedFormulas.normalizeMathState(saved))
  next.track = Track.normalizeTrack(saved.track)
  next.quickbooksIif = QbIif.normalizeQbIifState(saved.quickbooksIif)
  next.quickbooksOnline = QbOnline.normalizeQbOnlineState(saved.quickbooksOnline)
  next.closedSeasons = Closed.normalizeClosedSeasons(saved.closedSeasons)
  next.seededDemo = !!saved.seededDemo
  next.exampleTrucksApplied = !!saved.exampleTrucksApplied
  return stampPaid(next)
}

function normalizeHome(home) {
  const row = home || {}
  const coordinate = (value) => (value === '' || value == null || !Number.isFinite(Number(value)) ? null : Number(value))
  return { name: String(row.name || ''), lat: coordinate(row.lat), lng: coordinate(row.lng) }
}

function normalizePlace(place) {
  const row = place || {}
  return {
    ...row,
    id: row.id,
    name: row.name || '',
    kind: row.kind === 'pit' ? 'pit' : 'scale',
    yard: row.yard || '',
    address: row.address || '',
    crossroads: row.crossroads || '',
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    active: row.active !== false,
  }
}

/** What paid loads keep, worked out from the payment records each time the book changes. */
function stampPaid(next) {
  return AssessmentRules.stampPaidAssessments(PaidHauling.stampPaidHauling(PaidSilage.stampPaidPrices(next)))
}

let state = load()
const listeners = new Set()
let saveTimer = 0

function persist() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(writeState, 120)
}

function writeState() {
  clearTimeout(saveTimer)
  saveTimer = 0
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch (error) {
    console.error('[cass] could not save', error)
  }
}

onSaveNow(() => {
  if (saveTimer) writeState()
})

/** Show the records the company's computers share (recordSync.js). */
export function applySyncedCassState(merged) {
  const base = blankState()
  const next = { ...base, ...merged }
  next.views = { ...base.views, ...(merged.views || {}) }
  next.parts = F.normalizeParts(merged.parts || {})
  for (const id of M.CASS_IDS) {
    const savedHarvest = (merged.harvests || {})[id] || {}
    next.harvests[id] = { ...blankHarvest(), ...savedHarvest, ...M.Moist.normalizeHarvestMoisture(savedHarvest) }
    next.pricing[id] = M.normalizePricing(id, (merged.pricing || {})[id])
  }
  next.harvests.hmc = { ...blankHarvest(), ...((merged.harvests || {}).hmc || {}) }
  next.pileScales = (merged.pileScales || []).map(normalizePlace)
  next.fields = Array.isArray(merged.fields) ? merged.fields : []
  next.homeLocation = normalizeHome(merged.homeLocation)
  next.profileDismissals = Array.isArray(merged.profileDismissals) ? merged.profileDismissals : []
  next.profileFocus = state.profileFocus
  next.commodity = state.commodity
  next.views = state.views
  next.labReview = Array.isArray(merged.labReview) ? merged.labReview : []
  next.labNames = merged.labNames && typeof merged.labNames === 'object' ? merged.labNames : {}
  next.importHistory = normalizeHistory(merged.importHistory, merged.contracts)
  next.rfv = Rfv.normalizeRfvState(merged.rfv)
  next.cmeMarket = CmeSync.normalizeCmeMarket(merged.cmeMarket)
  Object.assign(next, SavedFormulas.normalizeMathState(merged))
  next.track = Track.normalizeTrack(merged.track)
  next.quickbooksIif = QbIif.normalizeQbIifState(merged.quickbooksIif)
  next.quickbooksOnline = QbOnline.normalizeQbOnlineState(merged.quickbooksOnline)
  next.closedSeasons = Closed.normalizeClosedSeasons(merged.closedSeasons)
  next.seededDemo = !!merged.seededDemo
  next.exampleTrucksApplied = !!merged.exampleTrucksApplied
  state = stampPaid(next)
  writeState()
  for (const listener of listeners) listener()
}

export function getCass() {
  return state
}

/** Mutate a copy, then publish it. */
export function updateCass(mutate) {
  const draft = structuredClone(state)
  mutate(draft)
  state = stampPaid(draft)
  persist()
  for (const listener of listeners) listener()
}

/** Go back to a state from before a change that could not be saved. */
export function putBackCass(before) {
  state = before
  writeState()
  for (const listener of listeners) listener()
}

export function flushCass() {
  clearTimeout(saveTimer)
  saveTimer = 0
  localStorage.setItem(KEY, JSON.stringify(state))
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCass() {
  return R.useSyncExternalStore(subscribe, getCass)
}

export function programFor(s, commodity) {
  const saved = s.programs[commodity]
  if (commodity === 'hmc') return saved || F.defaultHmcPgcil()
  return F.normalizeProgram(saved || F.defaultSilageProgram())
}

export function ensureProgram(draft, commodity) {
  if (!draft.programs[commodity]) {
    draft.programs[commodity] = commodity === 'hmc' ? F.defaultHmcPgcil() : F.defaultSilageProgram()
  }
  const program = draft.programs[commodity]
  if (!program.labourDetail) program.labourDetail = {}
  program.labourDetail.roles =
    commodity === 'hmc' ? F.ensureHmcRoles(program.labourDetail.roles) : F.silageRoles(program.labourDetail.roles)
  return program
}

let seq = Date.now() % 100000
export function newId(prefix) {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`
  }
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`
}

function truckFromExample(ticket, explicit) {
  const own = String(explicit || '').trim()
  if (own) return own
  return demoTrucks[String(ticket)] || ''
}

/**
 * A fresh install starts empty: nothing is preloaded. Older installs that were
 * seeded with the example scale download keep their data, and get the one-time
 * truck-number fill they were already due.
 */
export function settleExamples() {
  const s = state
  if (s.exampleTrucksApplied && s.seededDemo) return
  updateCass((d) => {
    d.seededDemo = true
    if (!d.exampleTrucksApplied) {
      const hv = d.harvests.corn_silage
      let filled = 0
      for (const load of hv.loads) {
        if (!String(load.truckNumber || '').trim()) {
          const truck = demoTrucks[String(load.ticketNumber)]
          if (truck) {
            load.truckNumber = truck
            filled += 1
          }
        }
        if (load.haulerName == null) load.haulerName = ''
      }
      d.exampleTrucksApplied = true
      if (filled) {
        const note = hv.fileNote || 'Corn silage example.'
        hv.fileNote = `${note} Truck numbers filled from the scale download (${filled} loads).`
      }
    }
  })
}

/** Notes a label printed from the existing GAC flows in the Simple Track catalog. */
export function recordGacLabel(entry) {
  try {
    updateCass((draft) => {
      draft.track = Track.recordGacLabel(draft.track, entry, new Date())
    })
  } catch (error) {
    console.error('[track] could not record the label', error)
  }
}

export { M, F, Track, Ship, QbIif, QbOnline, QbCompany, QbRecovery, Closed }
