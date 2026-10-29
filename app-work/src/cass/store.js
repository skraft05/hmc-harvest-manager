import M from './cassMath.cjs'
import { R } from './react.js'

const { F } = M
const KEY = 'hmc-cass-v1'
const OLD_KEY = 'hmc-harvest-day-v2'

function blankHarvest() {
  return { loads: [], samples: [], holds: {}, excluded: {}, assign: {}, fileNote: '', paths: null }
}

function blankState() {
  const harvests = {}
  const pricing = {}
  for (const id of M.CASS_IDS) {
    harvests[id] = blankHarvest()
    pricing[id] = M.defaultPricing(id)
  }
  return {
    version: 1,
    commodity: 'corn_silage',
    views: { pgcil: 'hmc', pricing: 'hmc', growers: 'hmc', dairy: 'all', resell: 'all', settlements: 'hmc' },
    programs: {},
    pricing,
    parts: F.normalizeParts({}),
    fields: [],
    pileScales: [],
    choppers: [],
    contracts: [],
    harvests,
    sales: [],
    nextQuoteNumber: 1001,
    nextSaleNumber: 1001,
    seededDemo: false,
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
  if (Array.isArray(old.pileScales)) state.pileScales = old.pileScales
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
    next.harvests[id] = { ...blankHarvest(), ...((saved.harvests || {})[id] || {}) }
    next.pricing[id] = M.normalizePricing(id, (saved.pricing || {})[id])
  }
  return next
}

let state = load()
const listeners = new Set()
let saveTimer = 0

function persist() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state))
    } catch (error) {
      console.error('[cass] could not save', error)
    }
  }, 120)
}

export function getCass() {
  return state
}

/** Mutate a copy, then publish it. */
export function updateCass(mutate) {
  const draft = structuredClone(state)
  mutate(draft)
  state = draft
  persist()
  for (const listener of listeners) listener()
}

export function flushCass() {
  clearTimeout(saveTimer)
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
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`
}

export function seedDemo(demo) {
  if (state.seededDemo || !demo || !Array.isArray(demo.lines)) return
  if (state.harvests.corn_silage.loads.length) {
    updateCass((d) => {
      d.seededDemo = true
    })
    return
  }
  updateCass((d) => {
    d.seededDemo = true
    d.harvests.corn_silage.loads = demo.lines.map((line) => ({
      ticketNumber: line.ticketNumber,
      customer: line.customer,
      arrivedAt: line.arrivedAt,
      arrivedWall: line.arrivedWall || '',
      wetTons: line.wetTons,
      truckNumber: line.truckNumber || '',
      moisturePct: line.moisturePct,
      dryMatterPct: line.dryMatterPct,
      sampleId: line.sampleId,
      labNumber: line.labNumber || '',
      gapMinutes: line.gapMinutes,
    }))
    d.harvests.corn_silage.fileNote = demo.note || 'Badger corn silage download.'
  })
}

export { M, F }
