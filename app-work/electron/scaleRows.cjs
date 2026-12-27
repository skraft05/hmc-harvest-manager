/**
 * Columns and rows of a scale computer download, the same for every commodity.
 *
 * The file carries: ticket time with the date, ticket number, truck, hauler,
 * customer / grower, product, gross, tare, net, and tons. Columns are found by
 * name, in any order. Used by the Scale Import screen (main window) and by the
 * CASS / Resell file readers (desktop side), so all of them read a file alike.
 */

'use strict'

const { hmcRuleTons } = require('../src/cass/hmcRules.cjs')

const HEADER_SEARCH_ROWS = 15

/**
 * For each field, name patterns from the best match to the weakest. A field
 * takes the column with the best pattern, and a column is used only once.
 */
const COLUMN_PATTERNS = [
  ['arrived', [/^(ticket|scale|weigh|arrival) (date (and )?)?time$/, /^(ticket |scale |weigh )?(date time|time date|date and time|time and date|datetime)$/, /^(ticket|scale|weigh) time\b/, /^arrived( at)?$/, /^time( in)?$/]],
  ['date', [/^ticket date\b/, /^(weigh|scale|load|delivery) date\b/, /^date\b/]],
  ['ticket', [/^(scale )?ticket (number|num|no|id)\b/, /^(scale )?ticket$/, /^(scale )?ticket (?!type|status|date|time|note)/]],
  ['driver', [/^(truck )?driver( name)?$/, /^trucker( name)?$/]],
  ['hauler', [/^hauler( name)?$/, /^carrier( name)?$/, /^(trucking|hauling)( company)?( name)?$/, /^hauler (?!number|num|no|id)/]],
  ['truck', [/^truck (number|num|no|id)\b/, /^truck$/, /^truck (?!driver|company|type)/, /^(unit|vehicle) (number|num|no|id)\b/, /^vehicle$/]],
  ['customer', [/^customer( name)?$/, /^customer (or )?(grower|producer)( name)?$/, /^customer (?!number|num|no|id|code)/]],
  ['grower', [/^(grower|producer|farmer)( name)?$/, /^(grower|producer) (or )?customer( name)?$/, /^account( name)?$/]],
  ['field', [/^field( name)?$/, /^(farm|pivot|field|quarter) (?!number|num|no|id|code|date|time|rep)/, /^field (number|num|no|id)$/]],
  ['product', [/^product( name)?$/, /^(commodity|crop)( name)?$/, /^(product|commodity|crop) (?!number|num|no|id|code)/, /^(material|item)( name)?$/, /^(product |item )?description$/]],
  ['tons', [/^(net|delivered|wet) tons?\b/, /^tons?$/, /^tonnage$/, /^tons? (net|delivered)$/]],
  ['gross', [/^gross$/, /^gross (?!tons?\b)/]],
  ['tare', [/^tare$/, /^tare (?!tons?\b)/]],
  ['net', [/^net$/, /^net (?!tons?\b)/, /^netlbs?$/]],
  ['location', [/^(scale|weigh) (location|site|house|name)( name)?$/, /^(ticket )?(location|site|facility|yard|branch|plant)( name)?$/]],
  ['status', [/^(ticket |scale |load )?status$/, /^(ticket |scale )?state$/]],
  ['void', [/^(is )?void(ed)?$/]],
  ['notes', [/^(ticket |scale )?(notes?|memo|comments?|remarks?)$/]],
  ['quantity', [/^(quantity|qty)$/]],
  ['units', [/^(units?|uom|unit of measure)$/]],
]

/** Column order of the scale download, for a file with no header row. */
const DOWNLOAD_ORDER = ['arrived', 'ticket', 'truck', 'hauler', 'customer', 'product', 'gross', 'tare', 'net', 'tons']

/** Plain words of a header: "Truck #" is "truck number", "haulerName" is "hauler name". */
function headerWords(value) {
  return String(value ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/#/g, ' number ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** @returns {Record<string, number>} field name to column index */
function columnMap(header) {
  const words = Array.from(header || [], headerWords)
  const taken = new Set()
  const columns = {}
  for (const [field, patterns] of COLUMN_PATTERNS) {
    for (const pattern of patterns) {
      const at = words.findIndex((name, index) => name && !taken.has(index) && pattern.test(name))
      if (at < 0) continue
      columns[field] = at
      taken.add(at)
      break
    }
  }
  return columns
}

function isHeader(columns) {
  return columns.ticket != null && ['product', 'tons', 'net', 'quantity', 'gross'].some((field) => columns[field] != null)
}

function text(value) {
  return value == null ? '' : String(value).replace(/\s+/g, ' ').trim()
}

/** Whole numbers that Excel saved as text, "10631.0", are the number itself. */
function idText(value) {
  return text(value).replace(/^(\d+)\.0+$/, '$1')
}

function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const cleaned = String(value ?? '').replace(/,/g, '').replace(/\s*(lbs?|pounds?|tons?)\.?\s*$/i, '').trim()
  if (cleaned === '') return null
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * The clock on the scale, as parts: an Excel date number, a Date, or text such
 * as "9/25/2026 12:21 AM" or "2026-09-25 14:05". `date` is null for a time alone.
 */
function clockParts(value) {
  if (value == null || value === '') return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return {
      date: [value.getFullYear(), value.getMonth() + 1, value.getDate()],
      time: [value.getHours(), value.getMinutes(), value.getSeconds()],
    }
  }
  const raw = String(value).trim()
  const serial = typeof value === 'number' ? value : /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : null
  if (serial != null) {
    if (!Number.isFinite(serial) || serial < 0 || serial > 200000) return null
    const utc = new Date(Math.round((serial - 25569) * 86400 * 1000))
    return {
      date: serial >= 1 ? [utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate()] : null,
      time: serial % 1 ? [utc.getUTCHours(), utc.getUTCMinutes(), utc.getUTCSeconds()] : null,
    }
  }
  const iso = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  const us = iso ? null : raw.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{2})(?!\d)/)
  let date = null
  if (iso) date = [Number(iso[1]), Number(iso[2]), Number(iso[3])]
  else if (us) date = [Number(us[3]) + (us[3].length === 2 ? 2000 : 0), Number(us[1]), Number(us[2])]
  if (date && (date[1] < 1 || date[1] > 12 || date[2] < 1 || date[2] > 31)) return null
  const clock = raw.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([ap])?\.?m?/i)
  let time = null
  if (clock) {
    let hour = Number(clock[1])
    if (clock[4]) hour = (hour % 12) + (clock[4].toLowerCase() === 'p' ? 12 : 0)
    if (hour > 23 || Number(clock[2]) > 59) return null
    time = [hour, Number(clock[2]), Number(clock[3] || 0)]
  }
  return date || time ? { date, time } : null
}

/**
 * ISO instant of the scale's wall clock in this machine's timezone. The date
 * can be in the ticket time itself or in a date column of its own.
 * @returns {string | null}
 */
function scaleTimeToIso(ticketTime, ticketDate) {
  const when = clockParts(ticketTime)
  const day = clockParts(ticketDate)
  const date = when?.date || day?.date
  if (!date) return null
  const [hour, minute, second] = when?.time || day?.time || [0, 0, 0]
  const local = new Date(date[0], date[1] - 1, date[2], hour, minute, second)
  return Number.isNaN(local.getTime()) ? null : local.toISOString()
}

const round3 = (value) => Math.round(value * 1000) / 1000

/** Tons from the tons column, else quantity in its units, else the net weight, else gross less tare. */
function tonsOf({ tons, quantity, units, gross, tare, net }) {
  const pounds = /\b(lbs?|pounds?)\b/i.test(units)
  let found = 0
  if (tons > 0) found = tons
  else if (quantity > 0 && (units === '' || /\bto?ns?\b/i.test(units))) found = quantity
  else if (net > 0) found = net / 2000
  else if (gross > 0 && tare != null && gross > tare) found = (gross - tare) / 2000
  else if (quantity > 0 && pounds) found = quantity / 2000
  if (!(found > 0)) return { tons: null, fromLb: 0, check: false }
  const read = hmcRuleTons(round3(found))
  return { tons: read.tons, fromLb: read.fromLb, check: read.bad }
}

const VOID_WORD = /\bvoid(ed)?\b/i
const VOID_STATUS = /^\W*(void(ed)?|cancel+ed|deleted)\b|^v$/i
const VOID_TICKED = /^(v|void(ed)?|true|yes|y|1|x)$/i
/** A note about another ticket, "replaces void ticket 4999", does not void this one. */
const VOID_NOTE = /^\W*void(ed)?\b/i

/** Whether a scale row is marked VOID and must not be saved as a load. */
function isVoidRow(cells, columns) {
  const cell = (field) => (columns[field] == null ? undefined : cells[columns[field]])
  if (VOID_STATUS.test(text(cell('status'))) || VOID_TICKED.test(text(cell('void'))) || VOID_NOTE.test(text(cell('notes')))) return true
  for (const field of ['ticket', 'customer', 'product']) {
    if (VOID_WORD.test(text(cell(field)))) return true
  }
  return Array.from(cells || []).some((value) => /^void(ed)?$/i.test(text(value)))
}

/** One ticket from a row, or null when the row is blank or VOID. */
function readRow(cells, columns) {
  if (isVoidRow(cells, columns)) return null
  const cell = (field) => (columns[field] == null ? undefined : cells[columns[field]])
  const ticketNumber = idText(cell('ticket'))
  const customer = text(cell('customer')) || text(cell('grower'))
  const product = text(cell('product'))
  if (!ticketNumber && !customer && !product) return null
  const gross = number(cell('gross'))
  const tare = number(cell('tare'))
  const net = number(cell('net'))
  const units = text(cell('units'))
  const tonsVal = number(cell('tons'))
  const qtyVal = number(cell('quantity'))
  const weighed = tonsOf({ tons: tonsVal, quantity: qtyVal, units, gross, tare, net })
  const netLb = net ?? (gross != null && tare != null && gross > tare ? gross - tare : null)
  const weightTons = netLb > 0 ? round3(netLb / 2000) : null
  const hasTypedTons = tonsVal > 0 || (qtyVal > 0 && (units === '' || /\bto?ns?\b/i.test(units)))
  const weightMismatch = Boolean(hasTypedTons && weighed.tons != null && weightTons != null && Math.abs(weighed.tons - weightTons) > 0.01)
  return {
    ticketNumber,
    arrivedAt: scaleTimeToIso(cell('arrived'), cell('date')),
    truckNumber: idText(cell('truck')),
    haulerName: text(cell('hauler')),
    driverName: text(cell('driver')),
    customer,
    fieldName: idText(cell('field')),
    ...(columns.location != null ? { location: idText(cell('location')) } : {}),
    product,
    grossLb: gross,
    tareLb: tare,
    netLb,
    tons: weighed.tons,
    ...(weightMismatch ? { weightTons, weightMismatch: true } : {}),
    tonsConvertedFromLb: weighed.fromLb || undefined,
    checkTons: weighed.check,
    units: units || 'Tons',
  }
}

function isTicketNumber(value) {
  return /\d/.test(value) && !/\b(total|count|page|average|report)/i.test(value) && (/^\d+$/.test(value) || value.replace(/\D/g, '').length >= 3)
}

/** The line under the tickets: a ticket count and total weights, with nothing that says whose load it is. */
function isTotalsRow(cells, columns) {
  const named = ['arrived', 'date', 'truck', 'hauler', 'customer', 'grower', 'product'].filter((field) => columns[field] != null)
  return named.length > 1 && named.every((field) => text(cells[columns[field]]) === '')
}

/**
 * Every ticket on every sheet of a workbook.
 * @param {{ name: string, rows: unknown[][] }[]} sheets
 * @returns {{ tickets: object[], noTicket: number, noProductColumn: boolean, warnings: string[] }}
 */
function readSheets(sheets) {
  const warnings = []
  const found = (sheets || [])
    .filter((sheet) => (sheet.rows || []).some((row) => (row || []).some((value) => text(value) !== '')))
    .map((sheet) => {
      const top = sheet.rows.slice(0, HEADER_SEARCH_ROWS).map((row) => columnMap(row))
      const at = top.findIndex(isHeader)
      return { ...sheet, at, columns: at < 0 ? null : top[at] }
    })
  const named = found.filter((sheet) => sheet.columns)
  const use = named.length ? named : found.slice(0, 1)
  for (const sheet of found) {
    if (sheet.columns) continue
    if (named.length) {
      warnings.push(`Sheet "${sheet.name}" has no ticket number column, so it was not read.`)
      continue
    }
    if (!use.includes(sheet)) continue
    const wide = sheet.rows.some((row) => (row || []).length >= DOWNLOAD_ORDER.length - 1)
    sheet.columns = wide ? Object.fromEntries(DOWNLOAD_ORDER.map((field, index) => [field, index])) : { ticket: 0, product: 1, net: 2, tons: 3 }
    warnings.push(
      wide
        ? `Sheet "${sheet.name}" has no header row. Columns were read in the scale download order: ticket time, ticket number, truck, hauler, customer, product, gross, tare, net, tons.`
        : `Sheet "${sheet.name}" has no header row. Columns were read as A = ticket, B = product, C = net pounds, D = tons.`,
    )
  }
  const tickets = []
  let noTicket = 0
  let voided = 0
  for (const sheet of use) {
    const last = sheet.rows.findLastIndex((row) => (row || []).some((value) => text(value) !== ''))
    for (const [index, row] of sheet.rows.entries()) {
      if (index <= sheet.at || (index === last && isTotalsRow(row || [], sheet.columns))) continue
      if (isVoidRow(row || [], sheet.columns)) {
        voided += 1
        continue
      }
      const ticket = readRow(row || [], sheet.columns)
      if (!ticket) continue
      if (isTicketNumber(ticket.ticketNumber)) tickets.push(ticket)
      else if (ticket.tons && ticket.product && !ticket.ticketNumber) noTicket += 1
    }
  }
  return {
    tickets,
    noTicket,
    voided,
    noProductColumn: use.length > 0 && use.every((sheet) => sheet.columns.product == null),
    warnings,
  }
}

module.exports = { columnMap, readRow, readSheets, scaleTimeToIso }
