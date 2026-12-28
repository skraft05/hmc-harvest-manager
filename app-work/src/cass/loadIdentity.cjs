/**
 * Which load a scale ticket is.
 *
 * A ticket is a load already saved only when its location, commodity, season and
 * number match. A number that comes back at one location with another farm, date,
 * weight or commodity is a question for a person: a corrected load, or another
 * load because the scale started its numbers again.
 *
 * Everything in the app finds a load by its ticket number, so a second load with
 * a number is saved under a number of its own, "5001 (at North)" or
 * "5001 (restarted)", and shares nothing with the first. The first keeps the
 * number it was saved with, so its assignments and payments stay with it.
 *
 * Pure functions.
 */

'use strict'

const M = require('./cassMath.cjs')
const { COMMODITIES, commodityById } = require('./commodities.cjs')

const text = (value) => String(value ?? '').trim()
const plain = (value) => text(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const positive = (value) => (Number(value) > 0 ? Number(value) : null)

/** Scales weigh in steps of 20 lb, 0.01 ton. Less than that is rounding. */
const SAME_TONS = 0.0051
/** The same number this far apart, in another year, is another season. */
const SEASON_DAYS = 180
const DAY_MS = 86400000

const OWN_NAME = /\s+\((?:at [^()]+|restarted(?: \d+)?|\d{4} season(?:, [^()]+)?)\)$/

/** The number on the paper ticket: "5001 (at North)" is "5001". */
const scaleNumber = (ticket) => text(ticket).replace(OWN_NAME, '')

/** Normalized ticket key, keeping letters as part of the ticket number (e.g. "A5001" vs "B5001"). */
function hmcKey(ticket) {
  return text(ticket).replace(/\s+/g, '').toLowerCase()
}

/** Legacy digits-only key for loads saved before letters were kept. */
function digitsKey(ticket) {
  const joined = scaleNumber(ticket).replace(/\s+/g, '')
  const digits = joined.replace(/\D/g, '')
  return digits.length >= 3 && digits.length >= joined.length - 2 ? digits : ''
}

const numberKey = (ticket) => hmcKey(scaleNumber(ticket))

/**
 * Whether a load was saved as the bare digits of this ticket. HMC scale imports
 * used to drop every letter, whatever the prefix; the other commodities never did.
 */
function savedWithoutLetters(load, ticket) {
  const digits = scaleNumber(ticket).replace(/\D/g, '')
  const number = numberKey(ticket)
  if (!digits || digits === number || numberKey(load.label) !== digits) return false
  return load.commodity === 'hmc' || digitsKey(ticket) === digits
}

/* Locations */

const yardOf = (place) => text(place.yard) || text(place.name)

/** The company's scale locations. Scales in one yard are one location; pits do not write tickets. */
function locationsOf(cass) {
  const found = new Map()
  for (const place of cass?.pileScales || []) {
    if (place.kind === 'pit' || place.active === false || !yardOf(place)) continue
    if (!found.has(plain(yardOf(place)))) found.set(plain(yardOf(place)), { id: place.id, name: yardOf(place) })
  }
  return [...found.values()]
}

/** What a saved location is compared by. '' when it is not known, also when its scale was removed. */
function locationKey(cass, value) {
  const place = (cass?.pileScales || []).find((item) => item.id === value)
  if (place) return plain(yardOf(place))
  return text(value).startsWith('place-') ? '' : plain(value)
}

function locationName(cass, value) {
  const place = (cass?.pileScales || []).find((item) => item.id === value)
  if (place) return yardOf(place)
  return locationKey(cass, value) ? text(value) : ''
}

/** The location a file's own column names: the scale with that name, or the name itself. */
function locationNamed(cass, name) {
  if (!text(name)) return ''
  const hit = (cass?.pileScales || []).find((place) => place.kind !== 'pit' && [place.name, place.yard].some((own) => plain(own) && plain(own) === plain(name)))
  return hit ? hit.id : text(name)
}

/* What is compared */

function localDay(iso) {
  const at = new Date(iso || '')
  if (!iso || Number.isNaN(at.getTime())) return ''
  const two = (n) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

/** One row of a scale file. A load remembers the rows it came from, so the same file never asks twice. */
function rowMark(ticket) {
  const at = Date.parse(ticket.arrivedAt || '')
  return [Number.isNaN(at) ? '' : new Date(Math.round(at / 60000) * 60000).toISOString(), plain(ticket.customer), (Number(ticket.tons) || 0).toFixed(3), plain(ticket.product)].join('|')
}

const settledMark = (item) => Boolean(item && (item.settled || item.settledAt))

/** What imports noted about an HMC load. Older notes are under the ticket's digits, which two lettered tickets can share. */
function noteOf(harvest, load) {
  const own = harvest.assign?.[hmcKey(load.ticketNumber)]
  const older = harvest.assign?.[digitsKey(load.ticketNumber)]
  return own || (older && (!older.loadId || older.loadId === load.id) ? older : undefined)
}

/** Every saved and waiting load, as it is compared with a ticket. */
function savedLoads(cass, hmcLoads = [], growers = []) {
  const growerName = new Map(growers.map((grower) => [grower.id, grower.name]))
  const out = []
  const add = (commodity, kind, id, ticketNumber, load, extra) => {
    if (!text(ticketNumber)) return
    out.push({
      ref: `${kind}|${commodity}|${text(ticketNumber)}`,
      id,
      kind,
      commodity,
      label: text(ticketNumber),
      place: load.scalePlace || '',
      rows: load.scaleRows || [],
      leftAsSettled: load.scaleLeft || [],
      product: load.product || '',
      truck: load.truckNumber || '',
      settled: false,
      ...extra,
    })
  }
  for (const { id: commodity, cass: listed } of COMMODITIES) {
    const harvest = cass?.harvests?.[commodity] || {}
    if (listed) {
      const rowFacts = (load) => ({ customer: load.customer || '', at: load.arrivedAt || '', days: [localDay(load.arrivedAt)].filter(Boolean), tons: positive(load.wetTons), typed: load.handEntered === true || !load.importCommodity })
      for (const load of harvest.loads || []) add(commodity, 'load', '', load.ticketNumber, load, { ...rowFacts(load), settled: settledMark(harvest.assign?.[text(load.ticketNumber)]) })
      for (const entry of harvest.held || []) if (entry.row) add(commodity, 'held', entry.id, entry.ticketNumber, entry.row, { ...rowFacts(entry.row), growerId: entry.growerId || '', waiting: true })
      continue
    }
    // The form's date is the world-time day, so the moment it was saved counts too.
    const facts = (load, growerId) => ({
      customer: load.scaleCustomer || '',
      grower: growerName.get(growerId) || '',
      growerId: growerId || '',
      at: load.createdAt || '',
      days: [...new Set([text(load.date), localDay(load.createdAt)].filter(Boolean))],
      tons: positive(load.deliveredTons),
    })
    for (const load of hmcLoads) {
      const note = noteOf(harvest, load)
      const scaleTons = positive(note?.scaleTons)
      const mine = note && (note.loadId || '') === (load.id || '') ? note : {}
      add(commodity, 'main', load.id || '', load.ticketNumber, load, {
        ...facts(load, load.growerId),
        settled: settledMark(load),
        place: mine.scalePlace || load.scalePlace || '',
        rows: [...(load.scaleRows || []), ...(mine.scaleRows || [])],
        leftAsSettled: mine.scaleLeft || [],
        scaleTons,
        // An import before rows were remembered filled these tons. The load has the day it was typed, not the ticket's.
        filledTons: mine.scaleRows || load.scaleRows ? null : scaleTons || (load.tonsFromScale ? positive(load.deliveredTons) : null),
      })
    }
    for (const entry of harvest.held || []) if (entry.load) add(commodity, 'held', entry.id, entry.ticketNumber, entry.load, { ...facts(entry.load, entry.growerId || entry.load.growerId), waiting: true })
  }
  return out
}

function otherFarm(ticket, load, growers) {
  if (!plain(ticket.customer)) return false
  if (load.customer && plain(load.customer) === plain(ticket.customer)) return false
  if (load.customer && !load.typed) return true
  // A load typed by hand is named by its grower and field, not the way the scale writes it.
  const here = M.bestGrower(ticket.customer, growers)?.id
  const there = load.growerId || M.bestGrower(load.customer, growers)?.id
  return Boolean(here && there && here !== there)
}

/** What a ticket and a load with its number say differently. A blank says nothing. */
function differences(ticket, load, growers = []) {
  const out = []
  if (otherFarm(ticket, load, growers)) out.push('farm')
  const day = localDay(ticket.arrivedAt)
  const tons = positive(ticket.tons)
  const near = (value) => value != null && Math.abs(value - tons) < SAME_TONS
  const filled = load.filledTons && near(load.filledTons)
  if (day && load.days.length && !load.days.includes(day) && !filled) out.push('date')
  if (tons && load.tons && !near(load.tons) && !near(load.scaleTons)) out.push('weight')
  if (ticket.commodity !== load.commodity) out.push('commodity')
  return out
}

function otherSeason(ticket, load) {
  const day = localDay(ticket.arrivedAt)
  if (!day || !load.days.length) return false
  return load.days.every((other) => other.slice(0, 4) !== day.slice(0, 4) && Math.abs(Date.parse(other) - Date.parse(day)) > SEASON_DAYS * DAY_MS)
}

/* A number of its own */

/** The ticket number a load is saved under when its own is taken. */
function ownNumber(number, taken, { place = '', season = '' } = {}) {
  const free = (name) => !taken.has(hmcKey(name))
  const at = text(place).replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim()
  const names = [number, at && `${number} (at ${at})`, season && `${number} (${season} season)`, `${number} (restarted)`].filter(Boolean)
  for (let n = 2; ; n += 1) {
    const found = names.find(free)
    if (found) return found
    names.push(`${number} (restarted ${n})`)
  }
}

/**
 * Match every ticket of a file with the saved loads and with the other tickets
 * of the file. `byCommodity` is what Scale.routeTickets sorts, `place` the
 * location picked for the file, and `answers` what a person said about a
 * conflict: 'different', or the `ref` of the load the ticket corrects.
 *
 * Returns `rows` to save, each with the number to save it under, `elsewhere`
 * (tickets an earlier import put under another commodity), `older` (rows already
 * answered, which change nothing), and `conflicts`, which are not saved until
 * answered. One conflict is shown for a number at a time. `onFile` holds the
 * tickets that are a load saved before, and `asked` those still in question.
 */
function planTickets(cass, byCommodity, { hmcLoads = [], growers = [], place = '', answers = {} } = {}) {
  const byNumber = new Map()
  const taken = new Set()
  const add = (load) => {
    const key = numberKey(load.label)
    if (!byNumber.has(key)) byNumber.set(key, [])
    byNumber.get(key).push(load)
    taken.add(hmcKey(load.label))
  }
  savedLoads(cass, hmcLoads, growers).forEach(add)

  const rows = new Set()
  const elsewhere = []
  const older = []
  const conflicts = []
  const stopped = new Map()
  const onFile = new Set()
  const asked = new Set()
  const tickets = Object.values(byCommodity || {}).flat().sort((a, b) => (a.rowNo ?? 0) - (b.rowNo ?? 0))

  for (const ticket of tickets) {
    const number = numberKey(ticket.ticketNumber)
    const scalePlace = locationNamed(cass, ticket.location) || place || ''
    const here = locationKey(cass, scalePlace)
    if (stopped.has(number) && stopped.get(number).here === here) {
      stopped.get(number).more += 1
      asked.add(ticket)
      continue
    }
    const mark = rowMark(ticket)
    const exact = byNumber.get(number) || []
    const legacy = (byNumber.get(scaleNumber(ticket.ticketNumber).replace(/\D/g, '')) || [])
      .filter((load) => !load.inFile && (!load.matchedKey || load.matchedKey === number) && savedWithoutLetters(load, ticket.ticketNumber))
    const all = legacy.length ? [...exact, ...legacy] : exact
    const could = all.filter((load) => {
      const there = locationKey(cass, load.place)
      return (!here || !there || here === there) && !otherSeason(ticket, load)
    })
    const differs = new Map(could.map((load) => [load, differences(ticket, load, growers)]))
    const scored = [
      could.find((load) => load.rows[load.rows.length - 1] === mark),
      could.find((load) => load.rows.includes(mark)),
      could.find((load) => !differs.get(load).length),
      // The product is the same, so an earlier import put this very ticket there on purpose.
      could.find((load) => differs.get(load).join() === 'commodity' && load.at === ticket.arrivedAt && plain(load.product) === plain(ticket.product)),
    ]
    const known = scored.find(Boolean)

    const save = (load, extra) => {
      const row = { ...ticket, ticketNumber: load.label, sourceKey: ticket.sourceKey, scalePlace: scalePlace || load.place || '', scaleRows: [...load.rows.filter((other) => other !== mark), mark], ...extra }
      if (load.row) rows.delete(load.row)
      Object.assign(load, { row, matchedKey: number, place: row.scalePlace, rows: row.scaleRows, customer: ticket.customer || load.customer, at: ticket.arrivedAt || load.at, days: [localDay(ticket.arrivedAt)].filter(Boolean), tons: ticket.tons, scaleTons: null, product: ticket.product, truck: ticket.truckNumber, commodity: ticket.commodity, typed: false })
      rows.add(row)
    }
    const saveNew = (reason) => {
      const season = all.length && !could.length && all.some((load) => otherSeason(ticket, load)) ? localDay(ticket.arrivedAt).slice(0, 4) : ''
      const apart = here && !could.some((load) => locationKey(cass, load.place) === here) ? locationName(cass, scalePlace) : ''
      const label = ownNumber(text(ticket.ticketNumber), taken, { place: apart, season })
      const load = { ref: `file|${ticket.commodity}|${label}|${mark}`, label, rows: [], place: scalePlace, leftAsSettled: [], days: [], inFile: true, settled: false }
      save(load, reason ? { ownNumber: true } : {})
      add(load)
    }

    if (known) {
      if (!known.inFile) onFile.add(ticket)
      if (known.commodity !== ticket.commodity && !known.inFile) elsewhere.push({ ticket, commodity: known.commodity, label: known.label })
      else if (known.rows.includes(mark) && known.rows[known.rows.length - 1] !== mark) older.push({ ticket, label: known.label })
      else if (known.row) known.row.repeats = (known.row.repeats || 0) + 1
      else save(known)
      continue
    }
    if (!could.length) {
      saveNew(all.length > 0)
      continue
    }
    const key = `${ticket.commodity}:${number}:${here}:${mark}`
    const answer = answers[key]
    const same = could.find((load) => load.ref === answer)
    const left = could.find((load) => load.settled && load.leftAsSettled.includes(mark))
    if (left || (same && !same.inFile)) onFile.add(ticket)
    if (answer === 'different') {
      saveNew(true)
      continue
    }
    if (left || same?.settled) {
      const load = left || same
      older.push({ ticket, label: load.label, settled: true, load, mark })
      continue
    }
    if (same) {
      const before = same.from || { ...same }
      const saved = !same.inFile
      const extra = saved ? { corrects: before, newFarm: differences(ticket, before, growers).includes('farm') } : {}
      same.from = before
      save(same, extra)
      continue
    }
    stopped.set(number, { here, more: 0 })
    asked.add(ticket)
    conflicts.push({
      key,
      number: text(ticket.ticketNumber),
      ticket,
      location: locationName(cass, scalePlace),
      waiting: stopped.get(number),
      others: could.map((load) => ({ ...load, location: locationName(cass, load.place), differs: differs.get(load) })),
    })
  }
  return { rows: [...rows], elsewhere, older, conflicts, onFile, asked }
}

/**
 * The same answer for every conflict of a file: 'different', or 'same' for the
 * ones with a single load to correct. Returns all the answers.
 */
function answerAll(cass, byCommodity, options, answer) {
  let answers = { ...options.answers }
  for (;;) {
    const { conflicts } = planTickets(cass, byCommodity, { ...options, answers })
    const now = conflicts.filter((item) => answer === 'different' || item.others.length === 1).map((item) => [item.key, answer === 'different' ? answer : item.others[0].ref])
    if (!now.length) return answers
    answers = { ...answers, ...Object.fromEntries(now) }
  }
}

/** The location (an id from locationsOf) a file is from: the only one, or the one its loads are already saved with. '' when neither tells. */
function locationOfFile(cass, tickets, { hmcLoads = [], growers = [] } = {}) {
  const places = locationsOf(cass)
  if (places.length < 2) return places[0]?.id || ''
  const byNumber = new Map()
  for (const load of savedLoads(cass, hmcLoads, growers)) {
    if (!locationKey(cass, load.place)) continue
    byNumber.set(numberKey(load.label), [...(byNumber.get(numberKey(load.label)) || []), load])
  }
  const found = new Set()
  for (const ticket of tickets || []) {
    for (const load of byNumber.get(numberKey(ticket.ticketNumber)) || []) if (load.rows.includes(rowMark(ticket))) found.add(locationKey(cass, load.place))
  }
  return found.size === 1 ? places.find((place) => found.has(plain(place.name)))?.id || '' : ''
}

/** Whether a file has to say where it is from: several locations, and rows that do not name theirs. */
const asksLocation = (cass, tickets) => locationsOf(cass).length > 1 && (tickets || []).some((ticket) => !text(ticket.location))

/**
 * What a ticket number typed on a form can mean. `loads` are the saved loads
 * with that number, and `fresh` the numbers a different load can be saved under.
 * Null when nothing has the number, or the number is written out in full.
 */
function typedTicket(cass, commodity, ticket, { hmcLoads = [], growers = [] } = {}) {
  const typed = text(ticket)
  if (!typed || scaleNumber(typed) !== typed) return null
  const all = savedLoads(cass, hmcLoads, growers)
  const mine = all.filter((load) => load.commodity === commodity)
  const exact = mine.filter((load) => numberKey(load.label) === numberKey(typed))
  const loads = exact.length ? exact : mine.filter((load) => savedWithoutLetters(load, typed))
  if (!loads.length) return null
  const taken = new Set(all.map((load) => hmcKey(load.label)))
  const used = new Set(loads.map((load) => locationKey(cass, load.place)).filter(Boolean))
  const fresh = locationsOf(cass)
    .filter((place) => !used.has(plain(place.name)))
    .map((place) => ({ label: ownNumber(typed, taken, { place: place.name }), name: place.name, place: place.id }))
    .filter((item) => item.label.includes('(at '))
  return { loads, fresh: [...fresh, { label: ownNumber(typed, taken), name: '', place: '' }] }
}

module.exports = {
  scaleNumber,
  hmcKey,
  digitsKey,
  numberKey,
  locationsOf,
  locationName,
  locationNamed,
  locationOfFile,
  asksLocation,
  rowMark,
  savedLoads,
  differences,
  ownNumber,
  planTickets,
  answerAll,
  typedTicket,
  commodityLabel: (id) => commodityById(id)?.label || id,
}
