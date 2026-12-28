/**
 * Changing a saved CASS load on the hand entry form. The form opens filled with
 * the load, and only what the person changed is written back, so what the form
 * does not show, or shows from a field's defaults, stays on the load.
 */

'use strict'

const Arrival = require('./arrival.cjs')
const DS = require('./dryCornSamples.cjs')

const text = (value) => String(value ?? '').trim()

/** The form's values for a saved load. `line` is the load as the list shows it; `fieldId` its choice on the form. */
function formOf({ load, assigned = {}, line = {}, fieldId = '' }) {
  const at = new Date(load.arrivedAt)
  const known = load.arrivedAt && !Number.isNaN(at.getTime())
  return {
    growerId: line.growerId || '',
    contractId: line.contractId || '',
    fieldId,
    date: known ? Arrival.dayOf(at) : '',
    time: known ? Arrival.clockOf(at) : '',
    gross: text(load.grossLb),
    tare: text(load.tareLb),
    net: load.grossLb && load.tareLb ? '' : text(load.netLb),
    haulerId: assigned.truckingCompanyId || line.truckingCompanyId || '',
    truck: text(load.truckNumber),
    driver: text(load.driverName),
    chopperId: assigned.chopperId || line.chopperId || '',
    moisture: text(load.moisturePct),
  }
}

/** The names of the values that are not what the form opened with. */
function changedIn(start, form) {
  return new Set(Object.keys(start).filter((key) => text(start[key]) !== text(form[key])))
}

/**
 * The load and its assignment with the changes in. `use` has what the changed
 * choices mean: { when, weights, customer, haulerName, bookId }.
 */
function applied({ load, assigned = {}, form, changed, use, dry }) {
  const has = (...keys) => keys.some((key) => changed.has(key))
  let row = { ...load }
  if (has('date', 'time')) Object.assign(row, use.when)
  if (has('gross', 'tare', 'net')) {
    const { wetTons, grossLb, tareLb, netLb } = use.weights
    Object.assign(row, { wetTons, grossLb, tareLb, netLb })
  }
  if (has('growerId', 'fieldId')) row.customer = use.customer
  if (has('truck')) row.truckNumber = text(form.truck)
  if (has('driver')) row.driverName = text(form.driver)
  if (has('haulerId')) row.haulerName = use.haulerName
  if (dry && has('moisture')) row = DS.typeMoisture(row, form.moisture)

  const next = { ...assigned }
  if (has('growerId', 'contractId')) {
    next.contractId = form.contractId || ''
    for (const key of ['split', 'auto', 'provisional']) delete next[key]
  }
  // A new customer text could match another contract, so the one the load is on is written down.
  else if (has('fieldId') && !('contractId' in next) && form.contractId) next.contractId = form.contractId
  if (has('growerId', 'fieldId')) next.fieldId = use.bookId
  if (has('haulerId')) next.truckingCompanyId = form.haulerId
  if (has('chopperId')) next.chopperId = form.chopperId
  return { row, assigned: next }
}

module.exports = { formOf, changedIn, applied }
