/**
 * Taking back one step (a delete or an import) while the app is still open.
 * Only the parts of the records that step changed go back, and only when they
 * are still as the step left them. Later work is never thrown away.
 */

'use strict'

const HMC_PARTS = ['loads', 'truckingCompanies', 'truckUnits', 'drivers']
/** Which screen or list is open is not part of a step. */
const NOT_RECORDS = new Set(['views', 'commodity', 'profileFocus'])

/** Both stores as { name: value }, with each commodity's harvest a part of its own. */
function parts({ cass, hmc }) {
  const out = {}
  for (const [key, value] of Object.entries(cass || {})) {
    if (key === 'harvests') for (const [id, harvest] of Object.entries(value || {})) out[`harvests.${id}`] = harvest
    else if (!NOT_RECORDS.has(key)) out[`cass.${key}`] = value
  }
  for (const key of HMC_PARTS) out[`hmc.${key}`] = (hmc || {})[key]
  return out
}

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b)

/**
 * What to put back, as { name: value }, or null when something the step changed
 * was changed again since.
 */
function rollback(before, after, now) {
  const [from, to, current] = [parts(before), parts(after), parts(now)]
  const out = {}
  for (const name of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (same(from[name], to[name])) continue
    if (!same(to[name], current[name])) return null
    out[name] = from[name]
  }
  return out
}

/** Put a rollback into a CASS draft; returns what goes back into the main store. */
function putBack(draft, back) {
  const hmc = {}
  for (const [name, value] of Object.entries(back)) {
    const at = name.indexOf('.')
    const [store, key] = [name.slice(0, at), name.slice(at + 1)]
    if (store === 'hmc') hmc[key] = value
    else {
      const target = store === 'harvests' ? draft.harvests : draft
      if (value === undefined) delete target[key]
      else target[key] = structuredClone(value)
    }
  }
  return hmc
}

module.exports = { rollback, putBack }
