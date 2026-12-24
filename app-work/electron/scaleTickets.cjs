/**
 * Badger / Quail scale ticket rows.
 * The Sept 2026 corn-silage download uses product "Silage" for every harvest
 * load, plus a few non-harvest tickets (milk, feed, bedding).
 */

'use strict'

const { matchOneLoad } = require('./moistureMatch.cjs')
const { resolveHarvestProfile } = require('./harvestProfiles.cjs')
const { commodityInCustomer } = require('../src/cass/commodities.cjs')
const { columnMap, readRow, readSheets, scaleTimeToIso } = require('./scaleRows.cjs')
const { readSheetFile } = require('./sheetFile.cjs')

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
 * @returns {string}
 */
function text(value) {
  if (value == null) return ''
  return String(value).trim()
}

/**
 * Excel serial → ISO instant of that wall-clock time in the machine timezone.
 * Same convention as labMoisture.combineSampledAt.
 * @param {unknown} serial
 * @returns {string | null}
 */
function excelSerialToLocalIso(serial) {
  return scaleTimeToIso(serial)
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

/** The ticket plus the commodity its product names. */
function withCommodity(ticket, genericSilageProfileId) {
  const kind = classifyScaleProduct(ticket.product, genericSilageProfileId && (commodityInCustomer(ticket.customer) || genericSilageProfileId))
  return {
    id: ticket.ticketNumber,
    ...ticket,
    harvest: kind.harvest,
    // Keep the detected profile even when this intake path does not accept it.
    // The importers can then route HMC rows to Harvest Day instead of silently
    // treating them as an unknown product.
    profileId: kind.profileId,
    genericSilage: kind.genericSilage,
  }
}

function asParsed(tickets) {
  return {
    tickets,
    harvestLoads: tickets.filter((ticket) => ticket.harvest && ticket.arrivedAt && ticket.tons),
  }
}

/**
 * @param {Record<string, unknown>} row
 * @param {string} [genericSilageProfileId]
 * @returns {object | null}
 */
function parseScaleRow(row, genericSilageProfileId) {
  const ticket = readRow(Object.values(row || {}), columnMap(Object.keys(row || {})))
  return ticket && withCommodity(ticket, genericSilageProfileId)
}

/**
 * @param {Record<string, unknown>[]} rows
 * @param {{ genericSilageProfileId?: string }} [opts]
 */
function parseScaleRows(rows, opts = {}) {
  return asParsed((rows || []).map((row) => parseScaleRow(row, opts.genericSilageProfileId || '')).filter(Boolean))
}

/**
 * @param {string} filePath
 * @param {{ genericSilageProfileId?: string }} [opts]
 */
function parseScaleXls(filePath, opts = {}) {
  const XLSX = require('xlsx')
  const read = readSheets(readSheetFile(XLSX, require('node:fs').readFileSync(filePath)))
  return asParsed(read.tickets.map((ticket) => withCommodity(ticket, opts.genericSilageProfileId || '')))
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
