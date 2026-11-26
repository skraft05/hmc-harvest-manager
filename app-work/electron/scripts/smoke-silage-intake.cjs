#!/usr/bin/env node
/**
 * Prove the Badger scale download against FD64769 and the contract caps.
 *
 *   node app-work/electron/scripts/smoke-silage-intake.cjs
 */

'use strict'

const path = require('path')
const { parseLabMoistureFile } = require('../labMoisture.cjs')
const { resolveHarvestProfile } = require('../harvestProfiles.cjs')
const { parseScaleXls, matchScaleLoads } = require('../scaleTickets.cjs')
const { judgeMoisture, tonsAtTargetDm } = require('../silageContract.cjs')

const root = path.join(__dirname, '..', '..', '..')
const scalePath = path.join(root, 'incoming', 'scale download badger corn silage.xls')
const labPath = path.join(root, 'incoming', 'FD64769.CSV')

const scale = parseScaleXls(scalePath, { genericSilageProfileId: 'corn_silage' })
const lab = parseLabMoistureFile(labPath)

console.log('=== Silage intake smoke ===')
console.log('scale tickets:', scale.tickets.length)
console.log('harvest loads (product Silage → corn silage for this file):', scale.harvestLoads.length)
const other = {}
for (const ticket of scale.tickets) {
  if (ticket.harvest) continue
  other[ticket.product || '(blank)'] = (other[ticket.product || '(blank)'] || 0) + 1
}
console.log('left out:', other)

const byFeed = {}
for (const sample of lab.samples) {
  const profile = resolveHarvestProfile({ feedstuff: sample.feedstuff })
  const key = `${sample.feedstuff} → ${profile ? profile.id : 'none'}`
  byFeed[key] = (byFeed[key] || 0) + 1
}
console.log('lab samples:', lab.samples.length)
for (const [key, count] of Object.entries(byFeed)) console.log(`  ${count}  ${key}`)
const moistureWarnings = lab.warnings.filter((warning) => /Moisture/.test(warning))
console.log('moisture-column warnings:', moistureWarnings.length)

const cornSamples = lab.samples.filter((sample) => {
  const profile = resolveHarvestProfile({ feedstuff: sample.feedstuff })
  return profile && profile.id === 'corn_silage' && sample.sampledAt
})
const { assignments, unmatched } = matchScaleLoads({
  loads: scale.harvestLoads,
  samples: cornSamples,
  mode: 'nearest',
})

let refused = 0
let accepted = 0
let within3h = 0
let adjusted = 0
for (const row of assignments) {
  const judgment = judgeMoisture('corn_silage', row.moisturePct)
  if (judgment.accepted === false) refused++
  if (judgment.accepted === true) accepted++
  if (row.gapMinutes != null && row.gapMinutes <= 180) within3h++
  const dm = row.dryMatterPct
  const tons = tonsAtTargetDm(row.tons, dm, 30)
  if (tons != null) adjusted += tons
}

console.log('\nCorn silage match (nearest lab sample on the same customer):')
console.log('  matched loads:', assignments.length)
console.log('  unmatched loads:', unmatched.length)
console.log('  matched within 3 hours:', within3h)
console.log('  accepted at or under 68% moisture:', accepted)
console.log('  refused over 68% moisture:', refused)
console.log('  matched wet tons restated at 30% DM:', adjusted.toFixed(1))

const byCustomer = {}
for (const row of assignments) {
  if (!byCustomer[row.customer]) byCustomer[row.customer] = { loads: 0, refused: 0 }
  byCustomer[row.customer].loads++
  if (judgeMoisture('corn_silage', row.moisturePct).accepted === false) {
    byCustomer[row.customer].refused++
  }
}
console.log('\nBy scale customer:')
for (const [name, stats] of Object.entries(byCustomer).sort((a, b) => b[1].loads - a[1].loads)) {
  console.log(`  ${String(stats.loads).padStart(4)} loads, ${String(stats.refused).padStart(3)} refused  ${name}`)
}
const missed = {}
for (const load of unmatched) {
  missed[load.customer || '(blank)'] = (missed[load.customer || '(blank)'] || 0) + 1
}
console.log('\nUnmatched silage loads:')
for (const [name, count] of Object.entries(missed)) {
  console.log(`  ${String(count).padStart(4)}  ${name}`)
}

if (!scale.harvestLoads.length || !assignments.length) {
  console.error('\nSmoke failed: no harvest loads matched the lab file.')
  process.exit(1)
}
