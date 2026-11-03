/**
 * Badger / Quail scale ticket rows.
 * The Sept 2026 corn-silage download uses product "Silage" for every harvest
 * load, plus a few non-harvest tickets (milk, feed, bedding).
 */

'use strict'

const { matchOneLoad } = require('./moistureMatch.cjs')
const { resolveHarvestProfile } = require('./harvestProfiles.cjs')

const DIRECTION_TOKENS = new Set([
  'NORTH',
  'SOUTH',
  'EAST',
  'WEST',
  'NE',
  'NW',
  'SE',
  'SW',
])

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function num(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const n = Number(String(value ?? '').replace(/,/g, '').trim())
  return Number.isFinite(n) ? n : null
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function text(value) {
  if (value == null) return ''
  return String(value).trim()
}

/**
 * Header match is case-insensitive. "Truck Number", "Truck", and "Hauler" all count.
 * @param {Record<string, unknown>} row
 * @param {string[]} names
 */
function rowValue(row, names) {
  const wanted = new Set(names.map((name) => name.toLowerCase()))
  for (const [key, value] of Object.entries(row || {})) {
    if (wanted.has(String(key).trim().toLowerCase())) return value
  }
  return undefined
}

/**
 * Excel serial → ISO instant of that wall-clock time in the machine timezone.
 * Same convention as labMoisture.combineSampledAt.
 * @param {unknown} serial
 * @returns {string | null}
 */
function excelSerialToLocalIso(serial) {
  if (serial instanceof Date && !Number.isNaN(serial.getTime())) {
    const local = new Date(
      serial.getFullYear(),
      serial.getMonth(),
      serial.getDate(),
      serial.getHours(),
      serial.getMinutes(),
      serial.getSeconds(),
    )
    return local.toISOString()
  }
  const n = num(serial)
  if (n == null) return null
  const utc = new Date(Math.round((n - 25569) * 86400 * 1000))
  if (Number.isNaN(utc.getTime())) return null
  const local = new Date(
    utc.getUTCFullYear(),
    utc.getUTCMonth(),
    utc.getUTCDate(),
    utc.getUTCHours(),
    utc.getUTCMinutes(),
    utc.getUTCSeconds(),
  )
  return local.toISOString()
}

/**
 * @param {string} value
 * @returns {string[]}
 */
function nameTokens(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !DIRECTION_TOKENS.has(token))
}

/**
 * One-character substitution for names like SCHLONTZ / SCHLUNTZ.
 * Short tokens such as 3T must match exactly.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function tokenEquals(a, b) {
  if (a === b) return true
  if (a.length < 6 || a.length !== b.length) return false
  let diffs = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diffs++
    if (diffs > 1) return false
  }
  return diffs === 1
}

/**
 * Scale customer strings carry the field ("Nick Meeks Schluntz",
 * "Bernie Hoogland 3T"). Every grower and field token from the lab
 * Sample ID has to show up in that customer name.
 * @param {string} customer
 * @param {{ growerHint?: string, fieldHint?: string }} [parsedId]
 * @returns {boolean}
 */
function customerMatchesSample(customer, parsedId) {
  const cust = nameTokens(customer)
  const need = [
    ...nameTokens(parsedId?.growerHint || ''),
    ...nameTokens(parsedId?.fieldHint || ''),
  ]
  if (!cust.length || !need.length) return false
  return need.every((token) => cust.some((have) => tokenEquals(have, token)))
}

/**
 * @param {string} product
 * @param {string} [genericSilageProfileId]
 * @returns {{ harvest: boolean, profileId: string | null, genericSilage: boolean }}
 */
function classifyScaleProduct(product, genericSilageProfileId) {
  const label = text(product)
  const profile = resolveHarvestProfile({ commodity: label })
  if (profile && profile.id !== 'hmc') {
    return { harvest: true, profileId: profile.id, genericSilage: false }
  }
  if (/^silage$/i.test(label) && genericSilageProfileId) {
    return {
      harvest: true,
      profileId: genericSilageProfileId,
      genericSilage: true,
    }
  }
  return { harvest: false, profileId: profile ? profile.id : null, genericSilage: false }
}

/**
 * @param {Record<string, unknown>} row
 * @param {string} [genericSilageProfileId]
 * @returns {object | null}
 */
function parseScaleRow(row, genericSilageProfileId) {
  const product = text(row['Product'] ?? row.product)
  const customer = text(row['Customer'] ?? row.customer)
  const ticketNumber = text(row['Ticket Number'] ?? row.ticketNumber).replace(/\.0$/, '')
  const truckNumber = text(
    rowValue(row, ['Truck Number', 'Truck', 'Truck #', 'Truck No', 'Truck No.', 'Unit Number']) ?? row.truckNumber,
  ).replace(/\.0$/, '')
  const haulerName = text(
    rowValue(row, [
      'Hauler',
      'Hauler Name',
      'Carrier',
      'Carrier Name',
      'Trucking Company',
      'Trucking Company Name',
      'Trucking',
      'Hauling Company',
    ]),
  ).replace(/\s+/g, ' ')
  const driverName = text(
    rowValue(row, ['Driver', 'Driver Name', 'Truck Driver', 'Trucker', 'Trucker Name']),
  ).replace(/\s+/g, ' ')
  const gross = num(row['Gross'] ?? row.gross)
  const tare = num(row['Tare'] ?? row.tare)
  const net = num(row['Net'] ?? row.net)
  let tons = num(row['Quantity'] ?? row.quantity ?? row.tons)
  const units = text(row['Units'] ?? row.units) || 'Tons'
  if ((tons == null || tons <= 0) && net != null && /ton/i.test(units)) {
    tons = net / 2000
  }
  const arrivedAt = excelSerialToLocalIso(row['Ticket Time'] ?? row.ticketTime ?? row.arrivedAt)
  if (!ticketNumber && !customer && !product) return null
  const kind = classifyScaleProduct(product, genericSilageProfileId)
  return {
    id: ticketNumber || '',
    ticketNumber,
    truckNumber,
    haulerName,
    driverName,
    customer,
    product,
    grossLb: gross,
    tareLb: tare,
    netLb: net,
    tons,
    units,
    arrivedAt,
    harvest: kind.harvest,
    // Keep the detected profile even when this intake path does not accept it.
    // The mixed importer can then report HMC/other rows instead of silently
    // treating them as an unknown product.
    profileId: kind.profileId,
    genericSilage: kind.genericSilage,
  }
}

/**
 * @param {Record<string, unknown>[]} rows
 * @param {{ genericSilageProfileId?: string }} [opts]
 */
function parseScaleRows(rows, opts = {}) {
  const genericSilageProfileId = opts.genericSilageProfileId || ''
  const tickets = []
  for (const row of rows || []) {
    const ticket = parseScaleRow(row, genericSilageProfileId)
    if (ticket) tickets.push(ticket)
  }
  return {
    tickets,
    harvestLoads: tickets.filter((ticket) => ticket.harvest && ticket.arrivedAt && ticket.tons),
  }
}

/**
 * @param {string} filePath
 * @param {{ genericSilageProfileId?: string }} [opts]
 */
function parseScaleXls(filePath, opts = {}) {
  const XLSX = require('xlsx')
  const book = XLSX.readFile(filePath, { cellDates: false })
  const sheet = book.Sheets[book.SheetNames[0]]
  const rows = XLSX.utils.sheet_to_json(sheet, { raw: true, defval: '' })
  return parseScaleRows(rows, opts)
}

/**
 * Assign lab samples to scale loads by customer name, then by time.
 * @param {object} opts
 * @param {object[]} opts.loads
 * @param {object[]} opts.samples
 * @param {'nearest' | 'previous' | 'interpolate'} [opts.mode]
 */
function matchScaleLoads(opts) {
  const loads = Array.isArray(opts?.loads) ? opts.loads : []
  const excluded = new Set(
    (Array.isArray(opts?.excludedSampleIds) ? opts.excludedSampleIds : []).map((id) => String(id)),
  )
  const samples = (Array.isArray(opts?.samples) ? opts.samples : []).filter((sample) => {
    if (excluded.has(String(sample?.sampleId || ''))) return false
    if (sample?.labNumber && excluded.has(String(sample.labNumber))) return false
    return true
  })
  const mode = ['nearest', 'previous', 'interpolate'].includes(opts?.mode)
    ? opts.mode
    : 'nearest'
  const customers = [...new Set(loads.map((load) => load.customer).filter(Boolean))]
  // A sample that fits two scale customers (HOOGLAND vs gerritt hoogland) stays unmatched.
  const usable = samples.filter((sample) => {
    const hits = customers.filter((customer) =>
      customerMatchesSample(customer, sample.parsedId),
    )
    return hits.length === 1
  })
  const assignments = []
  const unmatched = []
  const maxGapMinutes = Number.isFinite(Number(opts?.maxGapMinutes))
    ? Math.max(0, Number(opts.maxGapMinutes))
    : 24 * 60

  for (const load of loads) {
    const pool = usable.filter((sample) =>
      customerMatchesSample(load.customer, sample.parsedId),
    )
    if (!pool.length || !load.arrivedAt) {
      unmatched.push(load)
      continue
    }
    const targetMs = Date.parse(load.arrivedAt)
    const distances = pool
      .map((sample) => ({
        sample,
        gapMs: Math.abs(targetMs - Date.parse(sample.sampledAt || '')),
      }))
      .filter((item) => Number.isFinite(item.gapMs))
      .sort((a, b) => a.gapMs - b.gapMs)
    // A sample must be from the same day (24 hours) and have a single closest
    // result. Do not silently break an equal-time tie between two lab tests.
    if (
      !distances.length ||
      distances[0].gapMs > maxGapMinutes * 60000 ||
      (distances[1] && distances[1].gapMs === distances[0].gapMs)
    ) {
      unmatched.push(load)
      continue
    }
    const assignment = matchOneLoad(
      {
        id: load.id || load.ticketNumber,
        growerName: '',
        fieldName: '',
        arrivedAt: load.arrivedAt,
      },
      pool,
      mode,
    )
    if (!assignment) {
      unmatched.push(load)
      continue
    }
    const gapMs = Math.abs(Date.parse(load.arrivedAt) - Date.parse(assignment.sampledAt || ''))
    assignments.push({
      ...assignment,
      ticketNumber: load.ticketNumber,
      customer: load.customer,
      tons: load.tons,
      gapMinutes: Number.isFinite(gapMs) ? Math.round(gapMs / 60000) : null,
    })
  }

  return { assignments, unmatched, mode }
}

/**
 * Samples the Harvest Day screen can rematch after one test is dropped.
 * A sample that fits two customers is left untagged so it is not used.
 * @param {object[]} samples
 * @param {object[]} loads
 */
function catalogLabSamples(samples, loads) {
  const customers = [...new Set((loads || []).map((load) => load.customer).filter(Boolean))]
  return (samples || []).map((sample) => {
    const hits = customers.filter((customer) => customerMatchesSample(customer, sample.parsedId))
    return {
      sampleId: sample.sampleId || '',
      labNumber: sample.labNumber || '',
      moisturePct: sample.moisturePct ?? null,
      dryMatterPct: sample.dryMatterPct ?? null,
      sampledAt: sample.sampledAt || null,
      customer: hits.length === 1 ? hits[0] : '',
    }
  })
}

module.exports = {
  excelSerialToLocalIso,
  nameTokens,
  tokenEquals,
  customerMatchesSample,
  classifyScaleProduct,
  parseScaleRow,
  parseScaleRows,
  parseScaleXls,
  matchScaleLoads,
  catalogLabSamples,
}
