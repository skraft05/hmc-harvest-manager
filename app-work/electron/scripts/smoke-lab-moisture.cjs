#!/usr/bin/env node
/**
 * Smoke: parse fixtures/lab/FD64124.CSV and demo moisture matching.
 *
 *   node app-work/electron/scripts/smoke-lab-moisture.cjs
 */

'use strict'

const path = require('path')
const { parseLabMoistureFile } = require('../labMoisture.cjs')
const { matchLoadsToSamples } = require('../moistureMatch.cjs')
const { listHarvestProfiles, resolveHarvestProfile } = require('../harvestProfiles.cjs')

const fixture = path.join(__dirname, '..', 'fixtures', 'lab', 'FD64124.CSV')

const parsed = parseLabMoistureFile(fixture)
const { samples, warnings } = parsed

console.log('=== Lab moisture smoke ===')
console.log('fixture:', fixture)
console.log('samples:', samples.length)
console.log('warnings:', warnings.length)
if (warnings.length) {
  for (const w of warnings.slice(0, 8)) console.log('  -', w)
  if (warnings.length > 8) console.log(`  … ${warnings.length - 8} more`)
}

/** @type {Record<string, number>} */
const byGrower = {}
/** @type {Record<string, number>} */
const byField = {}
/** @type {Record<string, number>} */
const byGrowerField = {}
let withTime = 0
let withSampledAt = 0

for (const s of samples) {
  const g = s.parsedId.growerHint || '(none)'
  const f = s.parsedId.fieldHint || '(none)'
  byGrower[g] = (byGrower[g] || 0) + 1
  byField[`${g} / ${f}`] = (byField[`${g} / ${f}`] || 0) + 1
  byGrowerField[`${g}||${f}`] = (byGrowerField[`${g}||${f}`] || 0) + 1
  if (s.parsedId.time) withTime++
  if (s.sampledAt) withSampledAt++
}

console.log('\nBy growerHint:')
for (const [k, n] of Object.entries(byGrower).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${n.toString().padStart(3)}  ${k}`)
}

console.log('\nBy growerHint / fieldHint:')
for (const [k, n] of Object.entries(byField).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${n.toString().padStart(3)}  ${k}`)
}

console.log('\nTime / sampledAt:')
console.log(`  with time in Sample ID: ${withTime}`)
console.log(`  with sampledAt ISO:     ${withSampledAt}`)

const feedstuffs = [...new Set(samples.map((s) => s.feedstuff).filter(Boolean))]
console.log('\nFeedstuffs:', feedstuffs.join(', ') || '(none)')
for (const fs of feedstuffs) {
  const profile = resolveHarvestProfile({ feedstuff: fs })
  console.log(`  ${fs} → profile ${profile ? profile.id : '(none)'}`)
}

console.log('\nProfiles:', listHarvestProfiles().map((p) => p.id).join(', '))

// Fake loads aligned to real sample windows
const fakeLoads = [
  {
    id: 'L1',
    growerName: 'Blach',
    fieldName: 'T15',
    arrivedAt: '2026-09-21T23:20:00.000Z', // ~5:20 PM MDT-ish local depending on TZ
  },
  {
    id: 'L2',
    growerName: 'JT Farms',
    fieldId: '22',
    arrivedAt: '2026-09-22T21:30:00.000Z',
  },
  {
    id: 'L3',
    growerName: 'T&T Farms',
    arrivedAt: '2026-09-16T18:00:00.000Z',
  },
  {
    id: 'L4',
    growerName: 'Trujillo',
    fieldName: '11',
    arrivedAt: '2026-09-18T17:00:00.000Z',
  },
  {
    id: 'L5',
    growerName: 'Nobody Here',
    fieldName: 'ZZ',
    arrivedAt: '2026-09-21T12:00:00.000Z',
  },
]

// Build arrivedAt from a known sample's sampledAt for deterministic demos
const blach = samples.find(
  (s) =>
    s.parsedId.growerHint === 'BLACH' &&
    s.parsedId.fieldHint === 'T15' &&
    s.parsedId.time === '5:02 PM',
)
const jt = samples.find(
  (s) =>
    s.parsedId.growerHint === 'JT FARMS' &&
    s.parsedId.fieldHint === '22' &&
    s.parsedId.time === '3:22 PM',
)
const tt = samples.find(
  (s) =>
    s.parsedId.growerHint === 'T&T FARMS' &&
    s.parsedId.time === '12:00 PM',
)

if (blach?.sampledAt) fakeLoads[0].arrivedAt = blach.sampledAt
if (jt?.sampledAt) {
  // 10 minutes after sample for previous/nearest demo
  fakeLoads[1].arrivedAt = new Date(
    Date.parse(jt.sampledAt) + 10 * 60 * 1000,
  ).toISOString()
}
if (tt?.sampledAt) fakeLoads[2].arrivedAt = tt.sampledAt

console.log('\n=== Match examples (nearest) ===')
const nearest = matchLoadsToSamples({
  loads: fakeLoads,
  samples,
  mode: 'nearest',
})
for (const a of nearest.assignments) {
  console.log(
    `  ${a.loadId} → ${a.sampleId}  moist=${a.moisturePct}  dm=${a.dryMatterPct}  scope=${a.scope}`,
  )
}
console.log(
  'unmatched:',
  nearest.unmatched.map((l) => l.id).join(', ') || '(none)',
)

console.log('\n=== Match examples (previous) on L2 ===')
const prev = matchLoadsToSamples({
  loads: [fakeLoads[1]],
  samples,
  mode: 'previous',
})
for (const a of prev.assignments) {
  console.log(
    `  ${a.loadId} → ${a.sampleId}  moist=${a.moisturePct}  (${a.reason})`,
  )
}

console.log('\n=== Match examples (interpolate) on L2 ===')
const interp = matchLoadsToSamples({
  loads: [fakeLoads[1]],
  samples,
  mode: 'interpolate',
})
for (const a of interp.assignments) {
  console.log(
    `  ${a.loadId} → moist=${a.moisturePct != null ? a.moisturePct.toFixed(2) : null}  dm=${a.dryMatterPct != null ? a.dryMatterPct.toFixed(2) : null}  w=${a.weight != null ? a.weight.toFixed(3) : null}  (${a.reason})`,
  )
}

console.log('\nOK')
