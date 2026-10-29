/**
 * Turn a scale workbook and a lab CSV into Harvest Day rows.
 */

'use strict'

const { parseLabMoistureFile } = require('./labMoisture.cjs')
const { resolveHarvestProfile } = require('./harvestProfiles.cjs')
const { parseScaleXls, matchScaleLoads, catalogLabSamples } = require('./scaleTickets.cjs')
const { settleHarvestLoad, summarizeSettlement } = require('./silageSettlement.cjs')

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
  const samples = lab.samples.filter((sample) => {
    const profile = resolveHarvestProfile({ feedstuff: sample.feedstuff })
    return profile && profile.id === profileId && sample.sampledAt
  })
  const excludedSampleIds = Array.isArray(opts?.excludedSampleIds) ? opts.excludedSampleIds : []
  const matched = matchScaleLoads({
    loads: scale.harvestLoads,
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
  const loadByTicket = new Map(scale.harvestLoads.map((load) => [load.ticketNumber, load]))
  const lines = []
  for (const row of matched.assignments) {
    const load = loadByTicket.get(row.ticketNumber)
    lines.push(
      settleHarvestLoad({
        ...rates,
        ticketNumber: row.ticketNumber,
        customer: row.customer,
        arrivedAt: load ? load.arrivedAt : null,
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
    ok: true,
    profileId,
    loads: scale.harvestLoads.length,
    labSamples: samples.length,
    lines,
    summary: summarizeSettlement(lines),
    samples: catalogLabSamples(samples, scale.harvestLoads),
    loads: scale.harvestLoads.map((load) => ({
      ticketNumber: load.ticketNumber,
      customer: load.customer,
      arrivedAt: load.arrivedAt,
      wetTons: load.tons,
      truckNumber: load.truckNumber,
      haulerName: load.haulerName || '',
      grossLb: load.grossLb,
      tareLb: load.tareLb,
      netLb: load.netLb,
    })),
  }
}

module.exports = {
  buildHarvestDay,
}
