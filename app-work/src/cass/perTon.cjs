/**
 * Per-ton equivalents of charges entered per acre, per loaded mile, or flat per load.
 *
 * Read-only restatement for estimates (the RFV pricing column and the "= $x.xx / ton" notes on the
 * setup screens). It never changes a rate and no pay math uses it; CASS still charges per acre, per
 * mile and per load exactly as before.
 *
 *   per acre       rate ÷ pay tons per acre
 *   per load       rate ÷ tons per load
 *   per loaded mile  rate × miles per load ÷ tons per load
 *
 * The three inputs are per commodity. Each resolves, in order, from
 *   1. a value typed on Pricing Rules (`perTonInputs[commodity]`),
 *   2. this season's loads (tons per load and loaded miles per load, from at least MIN_SEASON_LOADS
 *      loads that carry the figure),
 *   3. a default that is only an assumption and is always labeled as one.
 * The app stores no field or grower yield, so tons per acre is a typed value or the assumption.
 */
'use strict'

const F = require('../harvest-day/figuring.cjs')

const MIN_SEASON_LOADS = 3

const INPUTS = [
  { key: 'tonsPerAcre', label: 'Pay tons per acre', unit: 'tons/acre', short: 'tons per acre' },
  { key: 'milesPerLoad', label: 'Average loaded miles per load', unit: 'miles', short: 'miles per load' },
  { key: 'tonsPerLoad', label: 'Average tons per load', unit: 'tons/load', short: 'tons per load' },
]

/** Pay tons per acre by commodity. Alfalfa is per cutting. Assumptions, not app data. */
const DEFAULT_TONS_PER_ACRE = {
  corn_silage: 25,
  sorghum_silage: 20,
  small_grains_silage: 12,
  alfalfa_silage: 1.5,
}
const FALLBACK_TONS_PER_ACRE = 20
const DEFAULT_MILES_PER_LOAD = 15
const DEFAULT_TONS_PER_LOAD = 25

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)

function defaultFor(key, commodity) {
  if (key === 'tonsPerAcre') return DEFAULT_TONS_PER_ACRE[commodity] || FALLBACK_TONS_PER_ACRE
  if (key === 'milesPerLoad') return DEFAULT_MILES_PER_LOAD
  return DEFAULT_TONS_PER_LOAD
}

function typedValue(cass, commodity, key) {
  const row = cass && cass.perTonInputs && cass.perTonInputs[commodity]
  const raw = row ? row[key] : null
  if (raw === '' || raw == null) return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

function yearOf(load) {
  const dated = String(load && load.arrivedAt ? load.arrivedAt : '')
  return /^\d{4}/.test(dated) ? dated.slice(0, 4) : ''
}

/** Averages from this season's loads; null until enough loads carry the figure. */
function seasonAverages(commodity, cass) {
  const harvest = cass && cass.harvests && cass.harvests[commodity]
  const loads = harvest && Array.isArray(harvest.loads) ? harvest.loads : []
  const tons = loads.map((load) => num(load.wetTons)).filter((value) => value > 0)
  const miles = []
  for (const load of loads) {
    const read = F.mileageForLoad(load, (cass && cass.fields) || [], yearOf(load))
    if (read && read.miles != null && Number.isFinite(Number(read.miles)) && Number(read.miles) > 0) miles.push(Number(read.miles))
  }
  const mean = (list) => (list.length >= MIN_SEASON_LOADS ? list.reduce((sum, value) => sum + value, 0) / list.length : null)
  return {
    tonsPerLoad: mean(tons) == null ? null : { value: mean(tons), loads: tons.length },
    milesPerLoad: mean(miles) == null ? null : { value: mean(miles), loads: miles.length },
  }
}

/**
 * The three conversion inputs for one commodity, each with the value, where it came from
 * ('typed', 'season' or 'assumption'), and a short label saying so.
 * A typed value of zero or less is kept as typed and counts as missing, so the dash says why.
 */
function resolveInputs(commodity, cass) {
  const season = seasonAverages(commodity, cass)
  const out = {}
  for (const input of INPUTS) {
    const typed = typedValue(cass, commodity, input.key)
    const fromSeason = season[input.key]
    let value
    let source
    let note
    if (typed != null) {
      value = typed
      source = 'typed'
      note = 'typed on Pricing Rules'
    } else if (fromSeason) {
      value = fromSeason.value
      source = 'season'
      note = `this season's ${fromSeason.loads} loads`
    } else {
      value = defaultFor(input.key, commodity)
      source = 'assumption'
      note = 'assumption, not app data'
    }
    out[input.key] = { key: input.key, label: input.label, unit: input.unit, short: input.short, value, source, note, ok: value > 0 }
  }
  return out
}

function fmt(value) {
  const n = Number(value)
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100)
}

/**
 * One charge as dollars per ton.
 * @param {'acre'|'mile'|'load'} kind  how the rate is charged
 * @param {number} rate                the rate as entered
 * @param {object} inputs              resolveInputs() result
 * @returns {{ perTon: number|null, reason: string, formula: string, needs: string[] }}
 *   perTon is null (a dash) when an input the conversion needs is missing; reason says which.
 */
function toPerTon(kind, rate, inputs) {
  const amount = num(rate)
  const need = kind === 'acre' ? ['tonsPerAcre'] : kind === 'mile' ? ['milesPerLoad', 'tonsPerLoad'] : ['tonsPerLoad']
  const missing = need.filter((key) => !inputs || !inputs[key] || !inputs[key].ok)
  if (missing.length) {
    const names = missing.map((key) => INPUTS.find((input) => input.key === key).short)
    return { perTon: null, reason: `needs ${names.join(' and ')}`, formula: '', needs: missing }
  }
  const acre = inputs.tonsPerAcre
  const miles = inputs.milesPerLoad
  const tons = inputs.tonsPerLoad
  const tag = (input) => `${fmt(input.value)} ${input.unit}${input.source === 'assumption' ? ' (assumption)' : input.source === 'season' ? ' (this season)' : ''}`
  if (kind === 'acre') {
    return { perTon: amount / acre.value, reason: '', formula: `$${amount.toFixed(2)}/acre ÷ ${tag(acre)}`, needs: [] }
  }
  if (kind === 'mile') {
    return {
      perTon: (amount * miles.value) / tons.value,
      reason: '',
      formula: `$${amount.toFixed(2)}/mile × ${tag(miles)} ÷ ${tag(tons)}`,
      needs: [],
    }
  }
  return { perTon: amount / tons.value, reason: '', formula: `$${amount.toFixed(2)}/load ÷ ${tag(tons)}`, needs: [] }
}

module.exports = {
  INPUTS,
  MIN_SEASON_LOADS,
  DEFAULT_TONS_PER_ACRE,
  FALLBACK_TONS_PER_ACRE,
  DEFAULT_MILES_PER_LOAD,
  DEFAULT_TONS_PER_LOAD,
  resolveInputs,
  toPerTon,
}
