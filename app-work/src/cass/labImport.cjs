/**
 * Lab Import for every commodity in the program.
 *
 * One or several lab files, each with any mix of commodities. A result goes to
 * the load whose ticket number is in the file (its own column, or inside the
 * Sample ID), and the commodity and the date have to agree.
 *
 * A feed lab's Sample ID is often a field name and a clock time instead. Those
 * results go to that field: the scale customer with the same name, or the one a
 * person picked for the name once. Its loads then take the nearest result in
 * time, the rule the CASS load list has always used. Anything else is kept on
 * the lab review list with the reason, for a person to match: it is never
 * guessed and never dropped. A value already on a load is not replaced unless a
 * person says so.
 *
 * The commodities and how each keeps its moisture come from cassMath, so a
 * commodity added there is covered here. Pure functions: the screen
 * (labImport.jsx) reads the files and holds the stores.
 */

'use strict'

const M = require('./cassMath.cjs')
const { parseSampleId, combineSampledAt, customerMatchesSample } = require('../../electron/labNames.cjs')
const { scaleTimeToIso } = require('../../electron/scaleRows.cjs')
const { resolveHarvestProfile } = require('../../electron/harvestProfiles.cjs')

const HEADER_SEARCH_ROWS = 15
const DAY_MS = 86400000
/** A sample is taken as the load comes in, give or take a weekend. */
const SAMPLED_DAYS = 3
/** A received or reported date comes after the load. */
const REPORTED_DAYS = 14
/** A field's result has to have a load this near, the same limit the CASS file import has. */
const FIELD_HOURS = 24
const SAME = 0.005
/** Shorter numbers inside a Sample ID are field names ("OAK FARMS 22"), not tickets. */
const MIN_TICKET_DIGITS = 4

const COLUMN_PATTERNS = [
  ['ticket', [/^(scale |weigh |load )?ticket( (number|num|no|id))?$/, /^load (number|num|no|id)$/]],
  ['labNumber', [/^lab(oratory)? (sample )?(number|num|no|id)$/, /^(accession|report) (number|num|no|id)$/, /^lab$/]],
  ['sampleId', [/^((customer|client|farm) )?sample (id|identification)$/, /^sample (name|number|num|no|description)$/, /^sample$/, /^description$/]],
  ['commodity', [/^feed ?stuff$/, /^commodity( name)?$/, /^(crop|product|material|feed|forage)( (type|name))?$/, /^sample type$/]],
  ['sampled', [/^(date|time|date time) (sampled|collected|taken)$/, /^(sample|sampled|sampling|collection|harvest) (date|time|date time)$/, /^date$/]],
  ['received', [/^date received$/, /^received( date)?$/]],
  ['reported', [/^date reported$/, /^(reported|report)( date)?$/]],
  ['moisture', [/^moisture( as (fed|received|is))?$/, /^(as (fed|received) )moisture$/]],
  ['dryMatter', [/^dry matter( as (fed|received|is))?$/, /^dm( as (fed|received|is))?$/]],
  ['testWeight', [/^(test|bushel) (weight|wt)( (lbs?|pounds?)( per)? bu(shel)?)?$/, /^(lbs?|pounds?)( per)? bu(shel)?$/, /^tw$/]],
  ['client', [/^(client|customer|grower|producer|farm)( name)?$/]],
]

function text(value) {
  return value == null ? '' : String(value).replace(/\s+/g, ' ').trim()
}

/** Whole numbers a spreadsheet turned into "10631.0" are the number itself. */
function idText(value) {
  return text(value).replace(/^(\d+)\.0+$/, '$1')
}

function headerWords(value) {
  return String(value ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/#/g, ' number ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(percent|pct)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function columnsOf(header) {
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
  return ['moisture', 'dryMatter', 'testWeight'].some((field) => columns[field] != null) && ['ticket', 'sampleId', 'labNumber'].some((field) => columns[field] != null)
}

const round4 = (value) => Math.round(value * 10000) / 10000

function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const cleaned = String(value ?? '').replace(/,/g, '').replace(/\s*(%|lbs?(\s*\/\s*bu)?)\.?\s*$/i, '').trim()
  if (cleaned === '') return null
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : null
}

/** A percent. An Excel cell formatted as a percent holds 0.62 for 62%. */
function percent(value) {
  const read = number(value)
  if (read == null || !(read > 0) || !(read < 100)) return null
  return round4(read <= 1 ? read * 100 : read)
}

const plain = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()

/** The program commodity a lab's feed name means, or ''. The longest program name in the text wins. */
function commodityOf(name, commodities = M.COMMODITIES) {
  const said = ` ${plain(name)} `
  if (!said.trim()) return ''
  const named = commodities
    .flatMap((item) => [item.label, item.short].filter(Boolean).map((label) => ({ id: item.id, label: plain(label) })))
    .filter((item) => item.label && said.includes(` ${item.label} `))
    .sort((a, b) => b.label.length - a.label.length)[0]
  if (named) return named.id
  const id = resolveHarvestProfile({ commodity: name, feedstuff: name })?.id || ''
  return commodities.some((item) => item.id === id) ? id : ''
}

function hasClock(cell, sampleId) {
  if (parseSampleId(sampleId).time) return true
  const day = new Date(scaleTimeToIso(cell) || NaN)
  return Boolean(day.getHours() || day.getMinutes())
}

/** Sampled time: the cell's own clock, else the clock at the end of the Sample ID, else noon. */
function sampledAtOf(cell, sampleId) {
  const iso = scaleTimeToIso(cell)
  if (!iso) return ''
  const day = new Date(iso)
  if (day.getHours() || day.getMinutes()) return iso
  return combineSampledAt(`${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`, parseSampleId(sampleId).time) || iso
}

/**
 * Every result in one file.
 * @param {{ name: string, rows: unknown[][] }[]} sheets  from sheetFile.cjs
 */
function readLabSheets(sheets, fileName = '', commodities = M.COMMODITIES) {
  const results = []
  const warnings = []
  const where = fileName ? `${fileName}: ` : ''
  let read = 0
  for (const sheet of sheets || []) {
    const top = (sheet.rows || []).slice(0, HEADER_SEARCH_ROWS).map(columnsOf)
    const at = top.findIndex(isHeader)
    if (at < 0) {
      if ((sheet.rows || []).some((row) => (row || []).some((value) => text(value)))) warnings.push(`${where}sheet "${sheet.name}" has no moisture column with a ticket, Sample ID, or lab number, so it was not read.`)
      continue
    }
    read += 1
    const columns = top[at]
    const empty = []
    const readNumbers = new Set()
    sheet.rows.slice(at + 1).forEach((cells) => {
      const cell = (field) => (columns[field] == null ? '' : (cells || [])[columns[field]])
      const ticket = idText(cell('ticket'))
      const labNumber = idText(cell('labNumber')).replace(/\s+/g, '')
      const sampleId = idText(cell('sampleId'))
      const moisture = percent(cell('moisture'))
      const dryMatter = percent(cell('dryMatter'))
      const weight = number(cell('testWeight'))
      const testWeight = weight > 0 && weight < 100 ? weight : null
      if (moisture == null && dryMatter == null && testWeight == null) {
        if (ticket || labNumber || sampleId) empty.push({ labNumber, name: ticket || sampleId || labNumber })
        return
      }
      readNumbers.add(labNumber)
      const feed = text(cell('commodity'))
      const sampledAt = sampledAtOf(cell('sampled'), sampleId)
      results.push({
        ticket,
        labNumber,
        sampleId,
        feed,
        commodity: commodityOf(feed, commodities),
        client: text(cell('client')),
        sampledAt,
        timed: hasClock(cell('sampled'), sampleId),
        reportedAt: scaleTimeToIso(cell('received')) || scaleTimeToIso(cell('reported')) || '',
        moisturePct: moisture ?? (dryMatter == null ? null : round4(100 - dryMatter)),
        dryMatterPct: dryMatter ?? (moisture == null ? null : round4(100 - moisture)),
        testWeight,
        fileName,
      })
    })
    // A lab can list a sample twice, as fed and dry. The dry row has no moisture, and nothing is lost.
    const lost = empty.filter((row) => !row.labNumber || !readNumbers.has(row.labNumber)).map((row) => row.name)
    if (lost.length) warnings.push(`${where}${lost.length} row${lost.length === 1 ? ' has' : 's have'} no moisture or bushel weight that can be read, so ${lost.length === 1 ? 'it was' : 'they were'} left out: ${lost.slice(0, 8).join(', ')}${lost.length > 8 ? ` and ${lost.length - 8} more` : ''}.`)
  }
  if (!read && !warnings.length) warnings.push(`${where}the file is empty.`)
  return { results: withKeys(results), warnings }
}

const valuesOf = (result) => [result.moisturePct, result.dryMatterPct, result.testWeight].join('|')

/**
 * The same result gets the same key from every file it comes in, so importing
 * again finds it. A row repeated with the same values counts once.
 */
function withKeys(results) {
  const seen = new Map()
  const out = []
  for (const result of results) {
    const ids = [result.labNumber, result.sampleId, result.ticket].map(plain)
    const base = result.labNumber ? ids.join('|') : [...ids, plain(result.feed), String(result.sampledAt || result.reportedAt).slice(0, 10), valuesOf(result)].join('|')
    const versions = seen.get(base) || []
    if (versions.includes(valuesOf(result))) continue
    versions.push(valuesOf(result))
    seen.set(base, versions)
    out.push({ ...result, key: versions.length > 1 ? `${base}|${valuesOf(result)}` : base })
  }
  return out
}

/** Results of several files together. */
function combineResults(lists) {
  return withKeys(lists.flat())
}

/** A ticket as compared: no spaces or marks, no leading zeros. */
function ticketKey(value) {
  return idText(value).toUpperCase().replace(/[^A-Z0-9]+/g, '').replace(/^0+(?=\d)/, '')
}

const digitsKey = (value) => ticketKey(String(value).replace(/\D/g, ''))

/** Where a commodity keeps a tested moisture: the main store's load, the load itself, or the lab samples. */
function keeps(item) {
  if (!item.cass) return 'main'
  return M.HARVEST_DAY_IDS.includes(item.id) ? 'load' : 'samples'
}

const positive = (value) => (Number(value) > 0 ? Number(value) : null)

function pinnedSample(harvest, ticket) {
  return (harvest.samples || []).find((sample) => sample.ticketNumber && ticketKey(sample.ticketNumber) === ticketKey(ticket)) || null
}

/** Every load a result can go to, saved or waiting, with the values it has now. */
function listLoads({ cass, hmcLoads = [], growers = [], commodities = M.COMMODITIES }) {
  const out = []
  const names = new Map(growers.map((grower) => [grower.id, grower.name]))
  for (const item of commodities) {
    const harvest = cass.harvests[item.id] || {}
    const kind = keeps(item)
    const add = (waiting, ref, ticketNumber, row) => {
      if (!text(ticketNumber)) return
      out.push({ id: `${item.id}|${waiting ? 'waiting' : 'saved'}|${ref}`, ref, commodity: item.id, kind, waiting, ticketNumber: text(ticketNumber), key: ticketKey(ticketNumber), ...row })
    }
    if (kind === 'main') {
      const row = (load) => ({
        customer: names.get(load.growerId) || '',
        at: load.date ? scaleTimeToIso(load.timeArrived || '', load.date) || '' : load.createdAt || '',
        settled: Boolean(load.settled || load.settledAt),
        moisturePct: positive(load.testedMoisture),
        testWeight: positive(load.testedBushelWeight),
      })
      for (const load of hmcLoads) add(false, load.id, load.ticketNumber, row(load))
      for (const entry of harvest.held || []) if (entry.load) add(true, entry.id, entry.ticketNumber, row(entry.load))
      continue
    }
    const row = (load, current) => {
      const assigned = (harvest.assign || {})[text(load.ticketNumber)] || {}
      return { customer: load.customer || '', at: load.arrivedAt || '', settled: Boolean(assigned.settled || assigned.settledAt), testWeight: positive(load.testWeightLbsBu), ...current }
    }
    const pairs = kind === 'samples' ? M.matchedLoads(harvest) : (harvest.loads || []).map((load) => ({ load, sample: null }))
    for (const { load, sample } of pairs) add(false, text(load.ticketNumber), load.ticketNumber, row(load, { moisturePct: positive(sample?.moisturePct) ?? positive(load.moisturePct), labNumber: sample?.labNumber || '' }))
    for (const entry of harvest.held || []) {
      if (!entry.row) continue
      const sample = kind === 'samples' ? pinnedSample(harvest, entry.ticketNumber) : null
      add(true, entry.id, entry.ticketNumber, row({ ...entry.row, ticketNumber: entry.ticketNumber }, { moisturePct: positive(sample?.moisturePct) ?? positive(entry.row.moisturePct), labNumber: sample?.labNumber || '' }))
    }
  }
  return out
}

/** The field name in a Sample ID, without the clock time. */
function fieldName(result) {
  const { growerHint, fieldHint } = parseSampleId(result.sampleId)
  return plain(`${growerHint} ${fieldHint}`)
}

const nameKey = (result) => `${result.commodity}|${fieldName(result)}`

/** A season is thousands of loads, so what a lookup needs from them is worked out once for each list. */
const customerLists = new WeakMap()

/** The scale customers a commodity's saved loads have, by name. */
function customersOf(loads, commodity) {
  if (!customerLists.has(loads)) customerLists.set(loads, new Map())
  const lists = customerLists.get(loads)
  if (!lists.has(commodity)) lists.set(commodity, [...new Set(loads.filter((load) => load.commodity === commodity && !load.waiting && load.customer).map((load) => load.customer))].sort((a, b) => a.localeCompare(b)))
  return lists.get(commodity)
}

/** The one scale customer a field name means: picked before, or matching by every word. */
function findField(result, loads, names = {}) {
  const field = fieldName(result)
  const customers = customersOf(loads, result.commodity)
  // A name picked for one commodity is not asked again for another that has the same customer.
  const chosen = [names[nameKey(result)], ...Object.keys(names).filter((key) => key.endsWith(`|${field}`)).map((key) => names[key])].find((name) => customers.includes(name))
  let hits = chosen ? [chosen] : customers.filter((customer) => customerMatchesSample(customer, parseSampleId(result.sampleId)))
  if (hits.length > 1) {
    // The word match skips NORTH, WEST and the like; they tell two fields of one grower apart.
    const full = hits.filter((customer) => field.split(' ').every((word) => plain(customer).split(' ').includes(word)))
    if (full.length) hits = full
  }
  if (hits.length !== 1) return { customer: '', field, reason: hits.length ? `"${field}" fits more than one scale customer: ${hits.join(', ')}.` : `No scale customer is named "${field}".` }
  const at = Date.parse(result.sampledAt)
  const near = loads.some((load) => load.commodity === result.commodity && !load.waiting && load.customer === hits[0] && Math.abs(Date.parse(load.at) - at) <= FIELD_HOURS * 3600000)
  if (!near) return { customer: '', field: '', reason: `No load from ${hits[0]} came within ${FIELD_HOURS} hours of this result. Check its date.` }
  return { customer: hits[0], field, reason: '' }
}

/** The ticket numbers a result can mean, as compared. */
function ticketsOf(result) {
  const words = String(result.sampleId || '').split(/[^A-Za-z0-9]+/).filter((word) => word.replace(/\D/g, '').length >= MIN_TICKET_DIGITS)
  const exact = [result.ticket, result.sampleId, ...words].map(ticketKey).filter(Boolean)
  const digits = [result.ticket, ...words].map((value) => digitsKey(value || '')).filter(Boolean)
  return { exact: new Set(exact), digits: new Set(digits) }
}

/** Whether a load's ticket is on the result. Main-store loads are saved by the digits of the ticket. */
const hasTicket = (named, load) => named.exact.has(load.key) || (load.kind === 'main' && named.digits.has(load.key))

const dayOf = (iso) => {
  const at = new Date(iso)
  return iso && !Number.isNaN(at.getTime()) ? Math.round(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / DAY_MS) : null
}

/** true, false, or null when the file or the load has no date. */
function datesAgree(result, load) {
  const loaded = dayOf(load.at)
  const sampled = dayOf(result.sampledAt)
  if (loaded == null) return null
  if (sampled != null) return Math.abs(sampled - loaded) <= SAMPLED_DAYS
  const reported = dayOf(result.reportedAt)
  if (reported == null) return null
  return reported - loaded >= -1 && reported - loaded <= REPORTED_DAYS
}

const tickets = (loads) => [...new Set(loads.map((load) => `${load.ticketNumber} (${M.commodityLabel(load.commodity)}${load.waiting ? ', waiting for a grower' : ''})`))].join(', ')

const nameWords = (value) => plain(value).split(' ').filter((word) => /^[A-Z]{3,}$/.test(word))

/**
 * The Sample ID names another customer of this commodity and not the load's own,
 * so the ticket number was probably mistyped. A name no customer has says nothing.
 */
function namesAnother(result, load, loads) {
  const own = nameWords(load.customer)
  const words = nameWords(result.sampleId)
  if (!own.length || words.some((word) => own.includes(word))) return false
  return customersOf(loads, load.commodity).some((customer) => customerMatchesSample(customer, parseSampleId(words.join(' '))))
}

/** The one load a result belongs to, or why there is not exactly one. */
function findLoad(result, loads) {
  if (result.feed && !result.commodity) return { load: null, reason: `The lab calls this "${result.feed}", which does not name one commodity.` }
  const on = ticketsOf(result)
  const hits = loads.filter((load) => hasTicket(on, load))
  if (!hits.length) {
    const named = result.ticket || /\d{4}/.test(result.sampleId)
    return { load: null, noTicket: !named, reason: named ? 'No load has this ticket number.' : 'The file has no ticket number for this result.' }
  }
  const crop = result.commodity ? hits.filter((load) => load.commodity === result.commodity) : hits
  if (!crop.length) return { load: null, reason: `The lab says ${M.commodityLabel(result.commodity)}, but the ticket is on ${tickets(hits)}.` }
  const dated = crop.filter((load) => datesAgree(result, load) !== false)
  if (!dated.length) return { load: null, reason: `The lab date does not fit the date of ticket ${tickets(crop)}.` }
  if (dated.length > 1) return { load: null, reason: `More than one load fits: ${tickets(dated)}.` }
  if (!result.commodity && datesAgree(result, dated[0]) !== true) return { load: null, reason: 'The file does not say the commodity, and there is no date to confirm the ticket.' }
  if (namesAnother(result, dated[0], loads)) return { load: null, reason: `The Sample ID says "${result.sampleId}", but ticket ${dated[0].ticketNumber} is from ${dated[0].customer}.` }
  return { load: dated[0], reason: '' }
}

const differs = (a, b) => a != null && b != null && Math.abs(a - b) > SAME

/** What saving a result on a load would do: save, already, conflict, settled, or none (nothing usable for it). */
function check(result, load) {
  if (result.moisturePct == null && load.kind !== 'main') return { status: 'review', reason: 'The result has no moisture.' }
  const needsWeight = load.kind !== 'samples'
  const differences = []
  if (differs(load.moisturePct, result.moisturePct)) differences.push(`moisture ${load.moisturePct}% on the load, ${result.moisturePct}% from the lab`)
  if (needsWeight && differs(load.testWeight, result.testWeight)) differences.push(`bushel weight ${load.testWeight} on the load, ${result.testWeight} from the lab`)
  const fills = (load.moisturePct == null && result.moisturePct != null) || (needsWeight && load.testWeight == null && result.testWeight != null)
  if (!differences.length && !fills) return { status: 'already', reason: '' }
  if (load.settled) return { status: 'settled', reason: `Ticket ${load.ticketNumber} is settled, so it was not changed.` }
  if (differences.length) return { status: 'conflict', reason: `Ticket ${load.ticketNumber} already has a different value: ${differences.join('; ')}.` }
  return { status: 'save', reason: '' }
}

/**
 * Plan an import. `results` are the new files' results; results still on the
 * review list are planned with them, so one that now has its load is saved too.
 * @returns {{ rows: { result: object, load: object | null, status: string, reason: string, waited: boolean }[], loads: object[] }}
 */
function planImport({ results = [], review = [], names = {}, ...stores }) {
  const loads = listLoads(stores)
  const aside = new Set(review.filter((item) => item.dismissed).map((item) => item.key))
  const fresh = new Set(results.map((result) => result.key))
  const waiting = review.filter((item) => !item.dismissed && !fresh.has(item.key)).map((item) => ({ ...item.result, key: item.key }))
  const waited = new Set(review.map((item) => item.key))
  const rows = [...results, ...waiting].map((result) => {
    const row = { result, load: null, waited: waited.has(result.key) }
    const found = findLoad(result, loads)
    row.load = found.load
    // A result matched by hand is found by its key, whatever its ticket says.
    if (onFile(result, stores)) return { ...row, status: 'already', reason: '' }
    if (aside.has(result.key)) return { ...row, status: 'aside', reason: 'Set aside earlier.' }
    if (found.noTicket && fieldKind(result, stores.commodities) && fieldName(result)) return { ...row, ...checkField(result, loads, names, stores.cass) }
    if (!found.load) return { ...row, status: 'review', reason: found.reason }
    return { ...row, ...check(result, found.load) }
  })
  const byLoad = new Map()
  for (const row of rows) {
    if (row.status !== 'save') continue
    const id = row.load ? row.load.id : `${row.result.commodity}|${row.customer}|${row.result.sampledAt}`
    byLoad.set(id, [...(byLoad.get(id) || []), row])
  }
  for (const group of byLoad.values()) {
    if (group.length < 2) continue
    const [first, ...rest] = group
    const same = rest.every((row) => valuesOf(row.result) === valuesOf(first.result))
    for (const row of same ? rest : group) {
      row.status = same ? 'already' : 'review'
      row.reason = same ? '' : `${group.length} different results name ${first.load ? `ticket ${first.load.ticketNumber}` : 'the same field and time'}.`
    }
  }
  return { rows, loads, ...coverage(rows, stores.cass) }
}

/** Results by field name are for commodities whose loads take the nearest lab sample. */
function fieldKind(result, commodities = M.COMMODITIES) {
  const item = commodities.find((option) => option.id === result.commodity)
  return Boolean(item) && keeps(item) === 'samples'
}

const sameLabRow = (sample, result) => Boolean(result.labNumber) && plain(sample.labNumber) === plain(result.labNumber) && plain(sample.sampleId) === plain(result.sampleId)

function checkField(result, loads, names, cass) {
  if (!result.timed || !result.sampledAt) return { status: 'review', reason: 'The result has a field name but no date and time to find its loads.' }
  if (result.moisturePct == null) return { status: 'review', reason: 'The result has no moisture.' }
  const found = findField(result, loads, names)
  if (!found.customer) return { status: 'review', reason: found.reason, field: found.field }
  const samples = (cass.harvests[result.commodity] || {}).samples || []
  const old = samples.find((sample) => (sample.customer || sample.ticketNumber) && (sample.id === result.key || sameLabRow(sample, result)))
  if (old) return { status: 'conflict', customer: old.ticketNumber ? '' : found.customer, reason: `This lab result is saved as ${old.moisturePct}%, and the file says ${result.moisturePct}%.` }
  const tied = samples.find((sample) => sample.customer === found.customer && Date.parse(sample.sampledAt) === Date.parse(result.sampledAt) && differs(positive(sample.moisturePct), result.moisturePct))
  if (tied) return { status: 'review', reason: `${found.customer} already has a different result at this time.` }
  return { status: 'save', customer: found.customer, reason: '' }
}

/** How many loads each field result will be used on, and how many loads change from another lab value. */
function coverage(rows, cass) {
  const byCommodity = new Map()
  for (const row of rows) if (row.status === 'save' && row.customer) byCommodity.set(row.result.commodity, [...(byCommodity.get(row.result.commodity) || []), row])
  let changed = 0
  for (const [id, group] of byCommodity) {
    const before = cass.harvests[id]
    const after = { ...before }
    addFieldResults(after, group)
    const old = M.matchedLoads(before)
    M.matchedLoads(after).forEach((pair, index) => {
      const row = pair.sample && group.find((item) => item.result.key === pair.sample.id)
      if (row) row.covers = (row.covers || 0) + 1
      if (differs(positive(old[index].sample?.moisturePct), positive(pair.sample?.moisturePct))) changed += 1
    })
  }
  return { changed }
}

/**
 * Add field results to a commodity's lab samples. Loads pick the nearest one.
 * A settled load, or one with a moisture of its own, keeps the value it has.
 */
function addFieldResults(harvest, rows) {
  const before = M.matchedLoads(harvest)
  const replaced = (sample) => rows.some(({ result }) => sample.id === result.key || (!sample.ticketNumber && sameLabRow(sample, result)))
  harvest.samples = [...(harvest.samples || []).filter((sample) => !replaced(sample)), ...rows.map(({ result, customer }) => ({ ...sampleFrom(result), customer }))]
  const kept = []
  M.matchedLoads(harvest).forEach(({ load, sample }, index) => {
    const old = before[index].sample
    const assigned = (harvest.assign || {})[text(load.ticketNumber)] || {}
    const fixed = assigned.settled || assigned.settledAt || load.moisturePct != null || load.dryMatterPct != null
    if (!fixed || !old || old.dryMatterPct == null || (sample && sample.moisturePct === old.moisturePct && sample.dryMatterPct === old.dryMatterPct)) return
    const { customer: _field, ...value } = old
    kept.push({ ...value, id: `kept|${text(load.ticketNumber)}`, sampleId: old.sampleId || (old.labNumber ? '' : text(load.ticketNumber)), ticketNumber: text(load.ticketNumber) })
  })
  harvest.samples.push(...kept)
}

function sampleFrom(result) {
  return {
    id: result.key,
    sampleId: result.sampleId,
    labNumber: result.labNumber,
    moisturePct: result.moisturePct,
    dryMatterPct: result.dryMatterPct,
    sampledAt: result.sampledAt || result.reportedAt,
    feedstuff: result.feed,
    fileName: result.fileName,
  }
}

/** The result itself is on a load already, with the values it has in the file. */
function onFile(result, { cass, hmcLoads = [], commodities = M.COMMODITIES }) {
  const holds = (value, found) => found == null || (positive(value) != null && !differs(positive(value), found))
  const same = (moisture, weight) => holds(moisture, result.moisturePct) && holds(weight, result.testWeight)
  return commodities.some((item) => {
    const harvest = cass.harvests[item.id] || {}
    const kind = keeps(item)
    if (kind === 'main') return [...hmcLoads, ...(harvest.held || []).map((entry) => entry.load || {})].some((load) => load.labKey === result.key && same(load.testedMoisture, load.testedBushelWeight))
    if (kind === 'load') return [...(harvest.loads || []), ...(harvest.held || []).map((entry) => entry.row || {})].some((load) => load.labKey === result.key && same(load.moisturePct, load.testWeightLbsBu))
    return (harvest.samples || []).some((sample) => {
      // An older file import can leave a sample no scale customer matched. It is not on any load.
      const known = (sample.customer || sample.ticketNumber) && (sample.id === result.key || (item.id === result.commodity && sameLabRow(sample, result)))
      return known && !differs(positive(sample.moisturePct), result.moisturePct)
    })
  })
}

/** The fields a result sets on a load. Without `replace`, only the blank ones. */
function patchFor(result, load, names, replace) {
  const patch = {}
  if (result.moisturePct != null && (replace || load.moisturePct == null)) patch[names.moisture] = result.moisturePct
  if (result.testWeight != null && (replace || load.testWeight == null)) patch[names.weight] = result.testWeight
  if (!Object.keys(patch).length) return null
  return { ...patch, labKey: result.key, labNumber: result.labNumber }
}

/**
 * Save one result on one load. `draft` is the CASS book; `updateLoad` is the
 * main store's action. Pay is not figured here: every screen figures it from
 * the load as it always has.
 */
function saveResult(draft, result, load, { updateLoad, replace = false }) {
  const harvest = draft.harvests[load.commodity]
  if (load.settled) return { ok: false, message: `Ticket ${load.ticketNumber} is settled, so it was not changed.` }
  if (load.kind === 'main') {
    const patch = patchFor(result, load, { moisture: 'testedMoisture', weight: 'testedBushelWeight' }, replace)
    if (!patch) return { ok: true }
    if (!load.waiting) return updateLoad(load.ref, patch)
    const entry = (harvest.held || []).find((item) => item.id === load.ref)
    if (!entry) return { ok: false, message: 'That load is no longer waiting.' }
    entry.load = { ...entry.load, ...patch }
    return { ok: true }
  }
  if (result.moisturePct == null) return { ok: false, message: 'The result has no moisture.' }
  if (load.kind === 'load') {
    const patch = patchFor(result, load, { moisture: 'moisturePct', weight: 'testWeightLbsBu' }, replace)
    if (!patch) return { ok: true }
    const saved = (row) => (patch.moisturePct == null ? { ...row, ...patch } : M.DS.applyLabResult(row, patch, result))
    if (load.waiting) {
      const entry = (harvest.held || []).find((item) => item.id === load.ref)
      if (!entry) return { ok: false, message: 'That load is no longer waiting.' }
      entry.row = saved(entry.row)
    } else harvest.loads = harvest.loads.map((row) => (text(row.ticketNumber) === load.ref ? saved(row) : row))
    return { ok: true }
  }
  if (load.moisturePct != null && !replace) return { ok: true }
  harvest.samples = [
    ...(harvest.samples || []).filter((sample) => !sample.ticketNumber || ticketKey(sample.ticketNumber) !== ticketKey(load.ticketNumber)),
    {
      ...sampleFrom(result),
      ticketNumber: load.ticketNumber,
      sampleId: result.sampleId || (result.labNumber ? '' : load.ticketNumber),
      sampledAt: result.sampledAt || result.reportedAt || load.at,
    },
  ]
  return { ok: true }
}

const reviewList = (draft) => (Array.isArray(draft.labReview) ? draft.labReview : [])

function dropReview(draft, key) {
  draft.labReview = reviewList(draft).filter((item) => item.key !== key)
}

/**
 * Set results aside so they stop asking for a load, or put them back. They stay
 * on the review list either way, also when they come from a file not saved yet.
 */
function setAside(draft, results, dismissed = true, now = new Date()) {
  const review = new Map(reviewList(draft).map((item) => [item.key, item]))
  for (const result of results) {
    if (!dismissed && !review.has(result.key)) continue
    review.set(result.key, { savedAt: now.toISOString(), key: result.key, result, reason: '', ...review.get(result.key), dismissed })
  }
  draft.labReview = [...review.values()]
}

/** Save the whole plan: matched results onto their loads, the rest onto the review list. */
function saveImport(draft, plan, { updateLoad, now = new Date() }) {
  const out = { saved: {}, already: 0, aside: 0, review: 0 }
  const fields = new Map()
  const review = new Map(reviewList(draft).map((item) => [item.key, item]))
  for (const row of plan.rows) {
    let reason = row.reason
    if (row.status === 'already') {
      out.already += 1
      review.delete(row.result.key)
      continue
    }
    if (row.status === 'aside') {
      out.aside += 1
      continue
    }
    if (row.status === 'save') {
      if (row.customer) fields.set(row.result.commodity, [...(fields.get(row.result.commodity) || []), row])
      const done = row.customer ? { ok: true } : saveResult(draft, row.result, row.load, { updateLoad })
      if (done.ok) {
        const id = row.customer ? row.result.commodity : row.load.commodity
        out.saved[id] = (out.saved[id] || 0) + 1
        review.delete(row.result.key)
        continue
      }
      reason = done.message
    }
    out.review += 1
    review.set(row.result.key, { savedAt: now.toISOString(), ...review.get(row.result.key), key: row.result.key, result: row.result, reason })
  }
  for (const [id, rows] of fields) addFieldResults(draft.harvests[id], rows)
  draft.labReview = [...review.values()]
  return out
}

/** A person matched a result to a load. `replace` also overwrites values the load has. */
function matchByHand(draft, result, load, options) {
  const done = saveResult(draft, result, load, options)
  if (done.ok) dropReview(draft, result.key)
  return done
}

/** Loads to offer for a result: its commodity first, then the nearest day. `find` narrows by ticket or customer. */
function suggestLoads(result, loads, find = '') {
  const want = plain(find)
  const day = dayOf(result.sampledAt || result.reportedAt)
  const on = ticketsOf(result)
  const gap = (load) => (day == null || dayOf(load.at) == null ? 9999 : Math.abs(dayOf(load.at) - day))
  const rank = (load) => [hasTicket(on, load) ? 0 : 1, load.commodity === result.commodity ? 0 : 1, gap(load)]
  return loads
    .filter((load) => !load.settled && (want ? plain(`${load.ticketNumber} ${load.customer}`).includes(want) : !result.commodity || load.commodity === result.commodity || hasTicket(on, load)))
    .map((load) => ({ load, rank: rank(load) }))
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2])
    .slice(0, 50)
    .map((item) => item.load)
}

/** Words many fields share. Alone they do not make two names alike. */
const COMMON_WORDS = new Set(['FARM', 'FARMS', 'HOME', 'NORTH', 'SOUTH', 'EAST', 'WEST', 'MIDDLE', 'FIELD', 'PIVOT', 'BROS', 'DAIRY', 'SILAGE', 'CORN', 'SORGHUM', 'HAYLAGE'])
const ALIKE = 0.7
const MAX_SUGGESTIONS = 3

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

/**
 * Scale customers a lab's field name could be a misspelling of, for a person to
 * confirm. Every customer that fits about as well as the best is offered; when
 * that is more than a few, the name says too little to suggest any.
 */
function suggestCustomers(field, customers) {
  const words = plain(field).split(' ').filter(Boolean)
  const scored = customers.map((customer) => {
    const have = plain(customer).split(' ')
    let score = 0
    let known = false
    for (const word of words) {
      if (word.length === 1) {
        if (/[A-Z]/.test(word) && have.some((other) => other.startsWith(word))) score += 0.5
        continue
      }
      const best = Math.max(...have.map((other) => 1 - editDistance(word, other) / Math.max(word.length, other.length)))
      if (best < ALIKE) continue
      score += best
      if (word.length >= 4 && /^[A-Z]+$/.test(word) && !COMMON_WORDS.has(word)) known = true
    }
    return { customer, score: known ? score : 0 }
  })
  const top = Math.max(0, ...scored.map((item) => item.score))
  const close = scored.filter((item) => item.score > 0 && item.score >= top - 0.25).sort((a, b) => b.score - a.score)
  return close.length <= MAX_SUGGESTIONS ? close.map((item) => item.customer) : []
}

/** Remember which scale customer a lab's field name means. An empty customer forgets it. */
function nameField(draft, result, customer) {
  const names = { ...draft.labNames }
  if (customer) names[nameKey(result)] = customer
  else delete names[nameKey(result)]
  draft.labNames = names
}

/** The lab corrected a result that is saved for a field: use the new value. */
function replaceFieldResult(draft, result, customer) {
  addFieldResults(draft.harvests[result.commodity], [{ result, customer }])
  dropReview(draft, result.key)
  return { ok: true }
}

/** The load's own values stay. A blank one is filled, and the result is set aside so it does not ask again. */
function keepLoadValues(draft, result, load, options) {
  const done = saveResult(draft, result, load, { ...options, replace: false })
  if (done.ok) setAside(draft, [result])
  return done
}

module.exports = {
  commodityOf,
  readLabSheets,
  combineResults,
  ticketKey,
  listLoads,
  findLoad,
  check,
  planImport,
  saveImport,
  matchByHand,
  keepLoadValues,
  setAside,
  suggestLoads,
  suggestCustomers,
  customersOf,
  nameKey,
  nameField,
  replaceFieldResult,
}
