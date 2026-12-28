/**
 * Turn a scale workbook and a lab CSV into Harvest Day rows.
 */

'use strict'

const { parseLabMoistureFile } = require('./labMoisture.cjs')
const { resolveHarvestProfile } = require('./harvestProfiles.cjs')
const { parseScaleXls, matchScaleLoads, catalogLabSamples } = require('./scaleTickets.cjs')
const { COMMODITIES } = require('../src/cass/commodities.cjs')
const { settleHarvestLoad, summarizeSettlement } = require('./silageSettlement.cjs')

const CASS_PROFILE_IDS = COMMODITIES.filter((item) => item.cass).map((item) => item.id)

function profileForSample(sample) {
  return resolveHarvestProfile({ feedstuff: sample?.feedstuff })?.id || null
}

function buildProfile({ profileId, scaleLoads, labSamples, opts }) {
  const samples = labSamples.filter((sample) => profileForSample(sample) === profileId && sample.sampledAt)
  const excludedSampleIds = Array.isArray(opts?.excludedSampleIds) ? opts.excludedSampleIds : []
  const matched = matchScaleLoads({
    loads: scaleLoads,
    samples,
    mode: 'nearest',
    excludedSampleIds,
  })
  const holds = opts?.holds || {}
  const rates = {
    growerPerTon: opts?.growerPerTon,
    truckPerTon: opts?.truckPerTon,
    choppingPerTon: opts?.choppingPerTon,
  }
  const lines = []
  for (const row of matched.assignments) {
    lines.push(
      settleHarvestLoad({
        ...rates,
        ticketNumber: row.ticketNumber,
        customer: row.customer,
        arrivedAt: row.arrivedAt || null,
        wetTons: row.tons,
        moisturePct: row.moisturePct,
        dryMatterPct: row.dryMatterPct,
        sampleId: row.sampleId,
        gapMinutes: row.gapMinutes,
        profileId,
        matched: true,
        holdGrower: Boolean(holds[row.ticketNumber]),
      }),
    )
  }
  for (const load of matched.unmatched) {
    lines.push(
      settleHarvestLoad({
        ...rates,
        ticketNumber: load.ticketNumber,
        customer: load.customer,
        arrivedAt: load.arrivedAt,
        wetTons: load.tons,
        profileId,
        matched: false,
      }),
    )
  }
  lines.sort((a, b) => String(a.arrivedAt).localeCompare(String(b.arrivedAt)))
  return {
    profileId,
    loads: scaleLoads.length,
    labSamples: samples.length,
    matchedLoads: matched.assignments.length,
    unmatchedLoads: matched.unmatched.length,
    lines,
    summary: summarizeSettlement(lines),
    samples: catalogLabSamples(samples, scaleLoads),
    harvestLoads: scaleLoads.map((load) => ({
      ticketNumber: load.ticketNumber,
      customer: load.customer,
      arrivedAt: load.arrivedAt,
      wetTons: load.tons,
      truckNumber: load.truckNumber,
      haulerName: load.haulerName || '',
      driverName: load.driverName || '',
      grossLb: load.grossLb,
      tareLb: load.tareLb,
      netLb: load.netLb,
      product: load.product,
      fieldName: load.fieldName || '',
      ...(load.location ? { location: load.location } : {}),
      ...(load.weightMismatch ? { weightMismatch: true, weightTons: load.weightTons } : {}),
      profileId,
    })),
  }
}

/**
 * @param {object} opts
 * @param {string} opts.scalePath
 * @param {string | null} [opts.labPath]  Omit to load scale tickets without lab moisture
 * @param {string} [opts.profileId]
 * @param {Record<string, boolean>} [opts.holds]  Ticket numbers whose grower pay stays off the check
 * @param {string[]} [opts.excludedSampleIds]
 * @param {number} [opts.growerPerTon]
 * @param {number} [opts.truckPerTon]
 * @param {number} [opts.choppingPerTon]
 */
function buildHarvestDay(opts) {
  const profileId = opts?.profileId || 'corn_silage'
  const scale = parseScaleXls(opts.scalePath, { genericSilageProfileId: profileId })
  const lab = opts.labPath ? parseLabMoistureFile(opts.labPath) : { samples: [] }
  const scaleLoads = scale.harvestLoads.filter((load) => load.profileId === profileId)
  const built = buildProfile({ profileId, scaleLoads, labSamples: lab.samples, opts })
  return {
    ok: true,
    ...built,
    loads: built.harvestLoads,
    voided: scale.voided || 0,
    warnings: scale.tickets
      .filter((load) => load.profileId && load.profileId !== profileId)
      .map((load) => `Skipped ticket ${load.ticketNumber || 'without a ticket'} (${load.product || 'unknown product'}): it belongs to another commodity.`),
  }
}

/**
 * Parse one mixed scale download and one mixed lab export. Explicit product
 * and feedstuff names decide the commodity. HMC tickets come back as
 * `hmcTickets`, for the Harvest Day loads with the same number. Generic "Silage" rows go only to
 * the operator-selected fallback commodity; all other unknown rows are left
 * out rather than guessed.
 */
function buildMixedHarvestDaysFromParsed({ scale, lab, opts }) {
  const commodities = {}
  for (const profileId of CASS_PROFILE_IDS) {
    const scaleLoads = scale.harvestLoads.filter((load) => load.profileId === profileId)
    if (!scaleLoads.length) continue
    const built = buildProfile({ profileId, scaleLoads, labSamples: lab.samples, opts })
    commodities[profileId] = {
      ...built,
      loads: built.harvestLoads,
    }
  }
  const hmcTickets = scale.tickets
    .filter((ticket) => ticket.profileId === 'hmc' && ticket.ticketNumber && ticket.tons)
  const unknownLab = lab.samples.filter((sample) => {
    const profileId = profileForSample(sample)
    return !CASS_PROFILE_IDS.includes(profileId)
  })
  const warnings = [
    ...unknownLab.map((sample) => `Skipped lab sample ${sample.sampleId || sample.labNumber || 'without an ID'} (${sample.feedstuff || 'unknown feedstuff'}): no CASS commodity was identified.`),
  ]
  return {
    ok: true,
    commodities,
    hmcTickets,
    voided: scale.voided || 0,
    warnings,
    scaleLoads: scale.harvestLoads.length,
    labSamples: lab.samples.length,
  }
}

function buildMixedHarvestDays(opts) {
  const genericSilageProfileId = opts?.genericSilageProfileId || opts?.profileId || 'corn_silage'
  const scale = parseScaleXls(opts.scalePath, { genericSilageProfileId })
  const lab = opts.labPath ? parseLabMoistureFile(opts.labPath) : { samples: [] }
  return buildMixedHarvestDaysFromParsed({ scale, lab, opts })
}

module.exports = {
  buildHarvestDay,
  buildMixedHarvestDays,
  buildMixedHarvestDaysFromParsed,
  CASS_PROFILE_IDS,
}
