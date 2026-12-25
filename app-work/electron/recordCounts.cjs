/**
 * What a saved store holds. Pure, so the main process and the app window
 * (src/cass/recordGate.js) judge "blank" the same way.
 */
'use strict'

const CASS_STORE_KEY = 'hmc-cass-v1'
const HMC_STORE_KEY = 'hmc-harvest-manager-v1'

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Unwraps Zustand persist envelope `{ state, version }` if present.
 */
function unwrapHmcStore(raw) {
  if (!isPlainObject(raw)) return { state: null, version: 20, wrapped: false }
  if (isPlainObject(raw.state)) {
    return { state: raw.state, version: raw.version ?? 20, wrapped: true }
  }
  return { state: raw, version: 20, wrapped: false }
}

/** How many growers, contracts, loads, fields and sales a saved store holds. 0 is a blank company. */
function countCore(storeKey, raw) {
  const size = (list) => (Array.isArray(list) ? list.length : 0)
  if (storeKey === HMC_STORE_KEY) {
    const state = unwrapHmcStore(raw).state || {}
    return { growers: size(state.growers), contracts: size(state.contracts), loads: size(state.loads), other: 0 }
  }
  const state = isPlainObject(raw) ? raw : {}
  const harvests = Object.values(isPlainObject(state.harvests) ? state.harvests : {}).filter(isPlainObject)
  return {
    growers: 0,
    contracts: size(state.contracts),
    loads: harvests.reduce((sum, hv) => sum + size(hv.loads) + size(hv.held), 0),
    other: size(state.fields) + size(state.sales),
  }
}

const totalCore = (counts) => counts.growers + counts.contracts + counts.loads + counts.other

/** The saved text as a store, or null when it can't be what the app saved. */
function readStore(key, raw) {
  try {
    const parsed = JSON.parse(raw)
    if (!isPlainObject(parsed) || (key === HMC_STORE_KEY && !isPlainObject(parsed.state))) return null
    return parsed
  } catch {
    return null
  }
}

module.exports = { CASS_STORE_KEY, HMC_STORE_KEY, countCore, isPlainObject, readStore, totalCore, unwrapHmcStore }
