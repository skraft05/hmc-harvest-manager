/**
 * Per-commodity silage PGCIL cost programs.
 * HMC has its own legacy math; this module is intentionally separate.
 */

'use strict'

const COST_NAMES = ['packing', 'chopping', 'cover', 'inoculant', 'labour']
const RATE_BASES = ['adjusted_ton', 'straight_ton', 'acre', 'flat']
const TRUCK_MODES = ['flat_load', 'adjusted_ton_miles', 'straight_ton_miles']
const FUEL_BASES = ['none', 'percent_trucking', 'adjusted_ton', 'straight_ton', 'mile', 'flat']

function number(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function money(value) {
  return Math.round(number(value) * 100) / 100
}

function blankRate() {
  return { basis: 'adjusted_ton', rate: 0, flat: 0 }
}

function defaultSilageProgram() {
  return {
    packing: blankRate(),
    chopping: { basis: 'adjusted_ton', rate: 0 },
    trucking: {
      mode: 'flat_load',
      flatPerLoad: 0,
      adjustedTonRate: 0,
      straightTonRate: 0,
      perMile: 0,
    },
    cover: blankRate(),
    inoculant: blankRate(),
    labour: blankRate(),
    fuelSurcharge: { basis: 'none', rate: 0 },
  }
}

function normalizeProgram(input) {
  const defaults = defaultSilageProgram()
  const program = input || {}
  const normalized = { ...defaults }
  for (const name of COST_NAMES) {
    const value = { ...defaults[name], ...(program[name] || {}) }
    normalized[name] = {
      basis: RATE_BASES.includes(value.basis) ? value.basis : defaults[name].basis,
      rate: number(value.rate),
      flat: number(value.flat),
    }
  }
  const truck = { ...defaults.trucking, ...(program.trucking || {}) }
  normalized.trucking = {
    mode: TRUCK_MODES.includes(truck.mode) ? truck.mode : defaults.trucking.mode,
    flatPerLoad: number(truck.flatPerLoad),
    adjustedTonRate: number(truck.adjustedTonRate),
    straightTonRate: number(truck.straightTonRate),
    perMile: number(truck.perMile),
  }
  const fuel = { ...defaults.fuelSurcharge, ...(program.fuelSurcharge || {}) }
  normalized.fuelSurcharge = {
    basis: FUEL_BASES.includes(fuel.basis) ? fuel.basis : 'none',
    rate: number(fuel.rate),
  }
  return normalized
}

function costFromRate(rate, metrics) {
  const config = rate || {}
  switch (config.basis) {
    case 'straight_ton':
      return money(number(metrics.straightTons) * number(config.rate))
    case 'acre':
      return money(number(metrics.acres) * number(config.rate))
    case 'flat':
      return money(config.flat || config.rate)
    default:
      return money(number(metrics.adjustedTons) * number(config.rate))
  }
}

function truckingCost(config, metrics) {
  const miles = number(metrics.miles)
  if (config.mode === 'adjusted_ton_miles') {
    return money(number(metrics.adjustedTons) * number(config.adjustedTonRate) + miles * number(config.perMile))
  }
  if (config.mode === 'straight_ton_miles') {
    return money(number(metrics.straightTons) * number(config.straightTonRate) + miles * number(config.perMile))
  }
  return money(config.flatPerLoad)
}

function fuelCost(config, metrics, trucking) {
  switch (config.basis) {
    case 'percent_trucking':
      return money(number(trucking) * number(config.rate) / 100)
    case 'adjusted_ton':
      return money(number(metrics.adjustedTons) * number(config.rate))
    case 'straight_ton':
      return money(number(metrics.straightTons) * number(config.rate))
    case 'mile':
      return money(number(metrics.miles) * number(config.rate))
    case 'flat':
      return money(config.rate)
    default:
      return 0
  }
}

/**
 * @param {object} metrics adjustedTons, straightTons, acres, miles
 * @param {object} program one commodity's PGCIL program
 */
function calculatePgcil(metrics, program) {
  const config = normalizeProgram(program)
  const packing = costFromRate(config.packing, metrics)
  const chopping = costFromRate(config.chopping, metrics)
  const trucking = truckingCost(config.trucking, metrics)
  const cover = costFromRate(config.cover, metrics)
  const inoculant = costFromRate(config.inoculant, metrics)
  const labour = costFromRate(config.labour, metrics)
  const fuelSurcharge = fuelCost(config.fuelSurcharge, metrics, trucking)
  return {
    packing,
    chopping,
    trucking,
    cover,
    inoculant,
    labour,
    fuelSurcharge,
    total: money(packing + chopping + trucking + cover + inoculant + labour + fuelSurcharge),
  }
}

module.exports = {
  COST_NAMES,
  RATE_BASES,
  TRUCK_MODES,
  FUEL_BASES,
  defaultSilageProgram,
  normalizeProgram,
  calculatePgcil,
}
