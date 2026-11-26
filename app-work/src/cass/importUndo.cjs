'use strict'

/*
 * Undo history for CASS contract imports.
 *
 * Each import keeps the values it replaced ("before") and the values it wrote
 * ("wrote"), per contract, newest first, at most MAX_HISTORY deep. History is
 * plain JSON so it is saved with the CASS data and survives a restart.
 *
 * Undo compares the current value of every field with what the import wrote.
 * Untouched fields go back to their "before" value. A field changed by hand
 * since the import is a conflict and is restored only when the user ticks it.
 */

const forms = require('./contractForms.cjs')

const MAX_HISTORY = 5

const LABELS = {
  name: 'Grower name',
  contactName: 'Grower contact',
  phone: 'Grower telephone',
  address: 'Grower address',
  lienHolder: 'Lien holder / lender',
  lienHolderPhone: 'Lien holder telephone',
  lienHolderAddress: 'Lien holder address',
  landownerName: 'Landowner contact',
  landownerPhone: 'Landowner telephone',
  landownerAddress: 'Landowner address',
  landownerSplit: 'Landowner split (separate checks)',
  contractDate: 'Contract date',
  pricePerPayTon: 'Price ($ / pay ton)',
  acres: 'Acres contracted',
  varieties: 'Varieties',
  yearPlanted: 'Year planted',
  crop: 'Crop planted',
  plantedSeason: 'Spring or fall planted',
  infoPremiumAddon: 'Information premium ($0.50/ton add-on)',
  cuttings: 'Cuttings',
  fields: 'Fields',
  tranches: 'Payout options',
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function same(a, b) {
  return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b)
}

function labelFor(key) {
  return LABELS[key] || key
}

function display(key, value) {
  if (value === undefined || value === null || value === '') return ''
  if (key === 'pricePerPayTon') return `$${Number(value).toFixed(2)}`
  if (key === 'fields') return (value || []).map((field) => field.name || 'Field').join('; ')
  if (key === 'tranches') return (value || []).map((row) => `${row.label || row.option} — ${Math.round((Number(row.percentOfTons) || 0) * 1000) / 10}%`).join('; ')
  if (key === 'cuttings') {
    const rows = forms.contractCuttings({ cuttings: value })
    return forms.CUTTINGS.filter((cutting) => rows[cutting.id].on).map((cutting) => cutting.label).join('; ') || 'None'
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

/* Pack the old values (null stands for "was not set") and the new ones into one JSON-safe record. */
function makeEntry(result, { contract, grower, now, id }) {
  const growerKeys = Object.keys(result.growerPatch)
  const contractKeys = Object.keys(result.contractPatch).filter((key) => key !== 'lastImport')
  const absent = { grower: [], contract: [] }
  const before = { grower: {}, contract: {} }
  const wrote = { grower: {}, contract: {} }
  for (const key of growerKeys) {
    const old = grower ? grower[key] : undefined
    if (old === undefined) absent.grower.push(key)
    before.grower[key] = old === undefined ? null : clone(old)
    wrote.grower[key] = clone(result.growerPatch[key])
  }
  for (const key of contractKeys) {
    const old = contract[key]
    if (old === undefined) absent.contract.push(key)
    before.contract[key] = old === undefined ? null : clone(old)
    wrote.contract[key] = clone(result.contractPatch[key])
  }
  return {
    id: id || `imp_${Math.random().toString(36).slice(2, 10)}`,
    at: (now || new Date()).toISOString(),
    contractId: contract.id,
    growerId: contract.growerId,
    labels: [...result.labels],
    before,
    wrote,
    absent,
  }
}

function lastImportOf(entry) {
  return entry ? { at: entry.at, changed: [...entry.labels] } : null
}

/* Newest first, bounded per contract. Returns a new history object. */
function pushEntry(history, entry, max = MAX_HISTORY) {
  const next = { ...(history || {}) }
  next[entry.contractId] = [entry, ...(next[entry.contractId] || [])].slice(0, max)
  return next
}

function removeEntry(history, contractId, entryId) {
  const next = { ...(history || {}) }
  const list = (next[contractId] || []).filter((entry) => entry.id !== entryId)
  if (list.length) next[contractId] = list
  else delete next[contractId]
  return next
}

/* Keep only well-formed entries for contracts that still exist. */
function normalizeHistory(history, contracts, max = MAX_HISTORY) {
  const out = {}
  const ids = new Set((contracts || []).map((contract) => contract.id))
  for (const [contractId, list] of Object.entries(history || {})) {
    if (!ids.has(contractId) || !Array.isArray(list)) continue
    const good = list.filter((entry) => entry && entry.id && entry.at && entry.before && entry.wrote).slice(0, max)
    if (good.length) out[contractId] = good
  }
  return out
}

/*
 * Split an import's fields into untouched ones (current value still equals
 * what the import wrote, restored without asking) and hand-edited ones.
 */
function planUndo(entry, { grower, contract }) {
  const restore = { grower: {}, contract: {} }
  const conflicts = []
  const absentOf = (scope) => new Set((entry.absent && entry.absent[scope]) || [])
  for (const scope of ['grower', 'contract']) {
    const current = scope === 'grower' ? grower || {} : contract || {}
    for (const key of Object.keys(entry.before[scope])) {
      const old = absentOf(scope).has(key) ? undefined : entry.before[scope][key]
      if (same(current[key], entry.wrote[scope][key])) {
        restore[scope][key] = clone(old)
        continue
      }
      conflicts.push({
        id: `${scope}:${key}`,
        scope,
        key,
        label: labelFor(key),
        current: display(key, current[key]),
        before: display(key, old),
        wrote: display(key, entry.wrote[scope][key]),
        beforeValue: clone(old),
      })
    }
  }
  return { restore, conflicts }
}

/* Merge the ticked conflicts into the untouched restores. */
function resolveUndo(plan, ticked) {
  const restore = { grower: { ...plan.restore.grower }, contract: { ...plan.restore.contract } }
  const kept = []
  for (const row of plan.conflicts) {
    if (ticked && ticked[row.id]) restore[row.scope][row.key] = clone(row.beforeValue)
    else kept.push(row.label)
  }
  return { restore, kept }
}

module.exports = { MAX_HISTORY, labelFor, display, makeEntry, lastImportOf, pushEntry, removeEntry, normalizeHistory, planUndo, resolveUndo }
