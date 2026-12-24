/**
 * Scale Import for every commodity in the program.
 *
 * Each ticket goes to the commodity its product names. HMC tickets fill tons on
 * the Harvest Day loads with the same number (an HMC load needs its moisture and
 * bushel weight first). Every other commodity keeps the ticket as a load on its
 * own list. A product that names no commodity is never guessed or dropped
 * quietly: it is listed so a person can choose where it goes.
 */

'use strict'

const M = require('./cassMath.cjs')
const { readSheets, workbookSheets } = require('../../electron/scaleRows.cjs')
const { resolveHarvestProfile } = require('../../electron/harvestProfiles.cjs')

const PROGRAM_IDS = M.COMMODITIES.map((item) => item.id)
const NO_PRODUCT = '(no product)'

/** Fields a scale file can leave blank without erasing what the load already has. */
const SCALE_FIELDS = ['customer', 'arrivedAt', 'arrivedWall', 'wetTons', 'truckNumber', 'haulerName', 'driverName', 'grossLb', 'tareLb', 'netLb', 'product']

const ticketKey = (value) => String(value ?? '').trim()
const productKey = (product) => String(product || '').trim().toLowerCase()

/** HMC loads are saved by the digits of the ticket. */
const hmcTicket = (ticket) => ticketKey(ticket).replace(/\D/g, '') || ticketKey(ticket)

/** The program commodity a product names, or '' when it does not say. */
function commodityOf(product) {
  const id = resolveHarvestProfile({ commodity: product })?.id || ''
  return PROGRAM_IDS.includes(id) ? id : ''
}

/** Read a workbook's bytes with the SheetJS copy the main window already has. */
function readScaleFile(XLSX, bytes) {
  return readScaleSheets(workbookSheets(XLSX, bytes, 'array'))
}

function readScaleSheets(sheets) {
  const read = readSheets(sheets)
  const warnings = [...read.warnings]
  const usable = read.tickets.filter((ticket) => ticket.tons)
  const noWeight = read.tickets.length - usable.length
  const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`
  if (read.noProductColumn && usable.length) warnings.push('This file has no product column, so its tickets were read as High Moisture Corn.')
  if (noWeight) warnings.push(`${count(noWeight, 'ticket')} had no weight or tons and ${noWeight === 1 ? 'was' : 'were'} left out.`)
  if (read.noTicket) warnings.push(`${count(read.noTicket, 'row')} had a weight but no ticket number and ${read.noTicket === 1 ? 'was' : 'were'} left out.`)
  const converted = usable.filter((ticket) => ticket.tonsConvertedFromLb).length
  if (converted) warnings.push(`${count(converted, 'ton value')} ${converted === 1 ? 'was' : 'were'} over 60, so read as pounds and divided by 2,000 (marked below).`)
  const check = usable.filter((ticket) => ticket.checkTons)
  if (check.length) warnings.push(`More than one truck can carry on ticket ${check.slice(0, 6).map((ticket) => ticket.ticketNumber).join(', ')}${check.length > 6 ? ` and ${check.length - 6} more` : ''}. Check the tons.`)
  return {
    tickets: usable.map((ticket) => ({ ...ticket, commodity: read.noProductColumn ? 'hmc' : commodityOf(ticket.product) })),
    totalRows: read.tickets.length,
    warnings,
  }
}

/**
 * Sort tickets by commodity. `choices` maps a product that names no commodity
 * to the one picked for it on screen. A ticket listed twice counts once, and
 * the last row wins.
 */
function routeTickets(tickets, choices = {}) {
  const byCommodity = {}
  const unmatched = new Map()
  for (const ticket of tickets || []) {
    const key = productKey(ticket.product)
    const chosen = PROGRAM_IDS.includes(choices[key]) ? choices[key] : ''
    const commodity = ticket.commodity || chosen
    if (!ticket.commodity) {
      const row = unmatched.get(key) || { key, product: ticket.product || NO_PRODUCT, count: 0, commodity: chosen }
      row.count += 1
      unmatched.set(key, row)
    }
    if (!commodity) continue
    const ticketNumber = commodity === 'hmc' ? hmcTicket(ticket.ticketNumber) : ticketKey(ticket.ticketNumber)
    if (!byCommodity[commodity]) byCommodity[commodity] = new Map()
    byCommodity[commodity].set(ticketNumber, { ...ticket, ticketNumber, commodity })
  }
  return {
    byCommodity: Object.fromEntries(PROGRAM_IDS.filter((id) => byCommodity[id]).map((id) => [id, [...byCommodity[id].values()]])),
    unmatched: [...unmatched.values()].sort((a, b) => b.count - a.count),
  }
}

/** The load a CASS list keeps for a scale ticket. */
function loadFromTicket(ticket, whenText) {
  return {
    ticketNumber: ticketKey(ticket.ticketNumber),
    customer: ticket.customer || '',
    arrivedAt: ticket.arrivedAt || '',
    arrivedWall: ticket.arrivedAt ? whenText(ticket.arrivedAt) : '',
    wetTons: ticket.tons,
    truckNumber: ticket.truckNumber || '',
    haulerName: ticket.haulerName || '',
    driverName: ticket.driverName || '',
    grossLb: ticket.grossLb ?? null,
    tareLb: ticket.tareLb ?? null,
    netLb: ticket.netLb ?? ticket.tonsConvertedFromLb ?? null,
    product: ticket.product || '',
    importCommodity: ticket.commodity || '',
  }
}

function overlay(fresh, previous) {
  const next = M.DS.keepDeviceFields(fresh, previous)
  if (!previous) return next
  for (const key of SCALE_FIELDS) {
    if ((next[key] == null || next[key] === '') && previous[key] != null) next[key] = previous[key]
  }
  return next
}

/**
 * Put scale loads on one commodity's harvest (a store draft). The same ticket
 * updates its load and keeps its moisture and assignments. A settled load is
 * never changed. A load parked without a grower moves to the list once the
 * scale names its customer.
 */
function mergeLoads(harvest, loads) {
  const out = { added: 0, updated: 0, settled: 0, loads: [] }
  const list = new Map((harvest.loads || []).map((load, index) => [ticketKey(load.ticketNumber) || `blank:${index}`, load]))
  if (!harvest.assign) harvest.assign = {}
  const parked = new Map((harvest.held || []).filter((entry) => entry.row).map((entry) => [ticketKey(entry.ticketNumber), entry]))
  for (const load of loads || []) {
    const key = ticketKey(load.ticketNumber)
    if (!key) continue
    const assigned = harvest.assign[key]
    if (assigned && (assigned.settled || assigned.settledAt)) {
      out.settled += 1
      continue
    }
    const previous = list.get(key)
    const waiting = previous ? null : parked.get(key)
    const next = overlay(load, previous || waiting?.row)
    if (waiting && !next.customer) {
      waiting.row = next
      out.updated += 1
      continue
    }
    if (waiting) {
      const kept = Object.fromEntries(Object.entries(waiting.assign || {}).filter(([, value]) => value))
      harvest.assign[key] = { ...kept, ...assigned }
      harvest.held = harvest.held.filter((entry) => entry !== waiting)
    }
    list.set(key, next)
    out.loads.push(next)
    if (previous || waiting) out.updated += 1
    else out.added += 1
  }
  harvest.loads = [...list.values()]
  return out
}

/** Every commodity but HMC, onto its own load list in the CASS book. */
function importCass(draft, byCommodity, { whenText, fileName = '' }) {
  const results = {}
  for (const [id, tickets] of Object.entries(byCommodity)) {
    if (!M.isCass(id)) continue
    const result = mergeLoads(draft.harvests[id], tickets.map((ticket) => loadFromTicket(ticket, whenText)))
    draft.harvests[id].fileNote = `Scale import${fileName ? ` of ${fileName}` : ''}: ${resultText(id, result)}`
    results[id] = result
  }
  return results
}

function resultText(id, result) {
  const parts = [`${result.added} added`, `${result.updated} updated`]
  if (result.settled) parts.push(`${result.settled} settled and not changed`)
  return `${M.commodityLabel(id)}: ${parts.join(', ')}.`
}

/** What the main store's applyScaleTons takes. */
function hmcTonRows(tickets) {
  return (tickets || []).map((ticket) => ({
    ticketNumber: hmcTicket(ticket.ticketNumber),
    deliveredTons: ticket.tons,
    tonsConvertedFromLb: ticket.tonsConvertedFromLb,
  }))
}

function hmcText(filled, total) {
  const left = total - filled
  return `${M.commodityLabel('hmc')}: tons filled on ${filled} Harvest Day load${filled === 1 ? '' : 's'}.${left > 0 ? ` ${left} ${left === 1 ? 'was' : 'were'} not filled: not on Harvest Day yet, or settled. Enter the load on Harvest Day, then import again.` : ''}`
}

module.exports = {
  NO_PRODUCT,
  commodityOf,
  readScaleFile,
  readScaleSheets,
  routeTickets,
  loadFromTicket,
  mergeLoads,
  importCass,
  resultText,
  hmcTonRows,
  hmcText,
}
