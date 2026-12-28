#!/usr/bin/env node
/**
 * Dates on this computer's clock, in the parts that live only in the main
 * bundle: a new High Moisture Corn load, the day a load was settled, and the
 * names of the Load audit CSV and the document export. They used the UTC day,
 * which in the evening is already tomorrow.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run it after patch-main-load-entry.mjs.
 *
 *   node scripts/patch-main-local-dates.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')

const changes = []

function once(label, from, to) {
  if (main.includes(to)) {
    changes.push(`already applied: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  changes.push(`patched: ${label}`)
  main = main.replace(from, () => to)
}

const edits = [
  ['new load', 'date:r.toISOString().slice(0,10),timeArrived:', 'date:window.HmcCass.localDay(r),timeArrived:'],
  ['settled day', '` `+String(e.load.settledAt).slice(0,10)', '` `+window.HmcCass.localDay(e.load.settledAt)'],
  ['Load audit CSV name', '`HMC_load_audit_${new Date().toISOString().slice(0,10)}.csv`', '`HMC_load_audit_${window.HmcCass.localDay()}.csv`'],
  ['document export name', '`HMC_Document_Export_${new Date().toISOString().slice(0,10)}.zip`', '`HMC_Document_Export_${window.HmcCass.localDay()}.zip`'],
]

for (const [label, from, to] of edits) once(label, from, to)

fs.writeFileSync(mainPath, main)
console.log(`${mainName}\n${changes.map((line) => `  ${line}`).join('\n')}`)
