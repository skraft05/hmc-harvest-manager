/**
 * Loads entered without a grower (or field) on Harvest Day.
 *
 * A scale-house agent can key a load before the grower is set up. That load is
 * parked in its commodity's `held` list, flagged "Needs grower / field", and is
 * not part of the real loads yet. Because it is not in `loads`, no settlement,
 * export, dashboard, Audit all, or Math Check ever sees it. Dairy Analytics
 * counts its tons, with no dollars, and says it is waiting (dairyAnalytics.cjs).
 * The office assigns a grower (and field) later; assigning moves the load into the
 * real loads exactly as if it had been entered with them.
 *
 * Pure functions on one commodity's harvest object (a store draft). CASS
 * commodities park the hand-entered row; HMC parks the whole main-store load,
 * kept in `harvests.hmc` of the CASS book so a new season clears it too.
 */

'use strict'

const FLAG_TEXT = 'Needs grower / field'

function text(value) {
  return String(value == null ? '' : value).trim()
}

function heldList(harvest) {
  return Array.isArray(harvest && harvest.held) ? harvest.held : []
}

function heldCount(harvest) {
  return heldList(harvest).length
}

function findHeld(harvest, id) {
  return heldList(harvest).find((entry) => entry.id === id) || null
}

function hasTicket(harvest, ticket) {
  const want = text(ticket)
  if (!want) return false
  return heldList(harvest).some((entry) => text(entry.ticketNumber) === want)
}

/** What is still missing on a parked load, for the flag. */
function missingParts(entry) {
  const parts = []
  if (!text(entry && entry.growerId)) parts.push('grower')
  if (!text(entry && entry.fieldId)) parts.push('field')
  return [...parts, ...missingTests(entry)]
}

/**
 * The tests a waiting HMC ticket still needs. A ticket from the scale file has
 * tons but no moisture or bushel weight, and those are never guessed.
 */
function missingTests(entry) {
  const load = entry && entry.load
  if (!load) return []
  const parts = []
  if (!(Number(load.testedMoisture) > 0)) parts.push('moisture')
  if (!(Number(load.testedBushelWeight) > 0)) parts.push('bushel weight')
  return parts
}

/** "Needs moisture and bushel weight", or '' when both are entered. */
function testFlagText(entry) {
  const parts = missingTests(entry)
  return parts.length ? `Needs ${parts.join(' and ')}` : ''
}

/** What the scale already gave a waiting HMC ticket, under a load typed for the same ticket. */
function withScale(entry, load) {
  const scale = (entry && entry.load) || {}
  const typed = Object.fromEntries(Object.entries(load || {}).filter(([, value]) => value != null && value !== '' && value !== 0))
  return { ...scale, ...typed }
}

/** Park a load from the HMC form. A ticket the scale already brought in keeps what the form left blank. */
function holdTyped(harvest, load, newId) {
  const entry = heldList(harvest).find((item) => text(item.ticketNumber) === text(load.ticketNumber))
  const growerId = text(load.growerId) || text(entry && entry.growerId)
  return holdLoad(
    harvest,
    {
      ticketNumber: load.ticketNumber,
      growerId,
      contractId: load.contractId || '',
      fieldId: load.fieldId || '',
      ...(entry && entry.fromScale ? { fromScale: true } : {}),
      typed: true,
      load: { ...withScale(entry, load), growerId },
    },
    newId,
  )
}

/** What a saved HMC load is missing that its scale ticket has. */
function scaleBlanks(entry, load) {
  const scale = (entry && entry.load) || {}
  const keys = ['deliveredTons', 'tonsConvertedFromLb', 'truckNumber', 'truckUnitId', 'truckingCompanyId', 'truckingCompanyName', 'haulerName', 'driverName', 'scaleCustomer', 'product', 'grossLb', 'tareLb', 'netLb']
  return Object.fromEntries(keys.filter((key) => !load[key] && scale[key]).map((key) => [key, scale[key]]))
}

function flagText() {
  return FLAG_TEXT
}

/**
 * Park a load. The same ticket parked twice replaces the first. Returns
 * { ok, message, entry }.
 */
function holdLoad(harvest, entry, newId) {
  const ticket = text(entry && entry.ticketNumber)
  if (!ticket) return { ok: false, message: 'Ticket number is required.' }
  if (!Array.isArray(harvest.held)) harvest.held = []
  const next = {
    ...entry,
    ticketNumber: ticket,
    id: entry.id || (typeof newId === 'function' ? newId('held') : `held-${ticket}`),
    savedAt: entry.savedAt || new Date().toISOString(),
  }
  const at = harvest.held.findIndex((item) => text(item.ticketNumber) === ticket)
  if (at >= 0) harvest.held[at] = { ...next, id: harvest.held[at].id }
  else harvest.held.push(next)
  return { ok: true, message: `Saved ticket ${ticket} under ${FLAG_TEXT}.`, entry: next }
}

function removeHeld(harvest, id) {
  harvest.held = heldList(harvest).filter((entry) => entry.id !== id)
}

/**
 * Move a parked CASS load into the real loads with its grower's contract and
 * field. `customer` is the scale customer name the contract matching uses.
 */
function releaseCassLoad(harvest, id, { customer, contractId, fieldId }) {
  const entry = findHeld(harvest, id)
  if (!entry || !entry.row) return { ok: false, message: 'That load is no longer waiting.' }
  const number = text(entry.row.ticketNumber)
  const loads = harvest.loads || []
  if (loads.some((load) => text(load.ticketNumber) === number)) {
    return { ok: false, message: `Ticket ${number} is already on the loads list. Remove one of them first.` }
  }
  harvest.loads = [...loads, { ...entry.row, customer: text(customer) || entry.row.customer || '' }]
  if (!harvest.assign) harvest.assign = {}
  harvest.assign[number] = {
    ...(entry.assign || {}),
    ...(harvest.assign[number] || {}),
    contractId: contractId || '',
    fieldId: fieldId || '',
  }
  removeHeld(harvest, id)
  return { ok: true, message: `Ticket ${number} assigned and added to the loads.` }
}

/** The main-store HMC load a parked entry becomes once a grower, contract, and field are chosen. */
function hmcLoadFrom(entry, { growerId, contractId, fieldId }) {
  const { needsAssignment: _drop, scaleFieldId: _field, scaleFieldName: _name, ...load } = entry.load || {}
  return { ...load, growerId, contractId, fieldId: fieldId || '' }
}

/** { commodity: [ticket, ...] } for every commodity with parked loads, HMC included. */
function heldTickets(cass) {
  const out = {}
  for (const [commodity, harvest] of Object.entries((cass && cass.harvests) || {})) {
    const list = heldList(harvest)
    if (list.length) out[commodity] = list.map((entry) => entry.ticketNumber)
  }
  return out
}

module.exports = {
  heldTickets,
  FLAG_TEXT,
  flagText,
  heldList,
  heldCount,
  findHeld,
  hasTicket,
  missingParts,
  missingTests,
  testFlagText,
  withScale,
  holdTyped,
  scaleBlanks,
  holdLoad,
  removeHeld,
  releaseCassLoad,
  hmcLoadFrom,
}
