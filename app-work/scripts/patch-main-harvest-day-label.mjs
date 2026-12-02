#!/usr/bin/env node
/**
 * Renames the sidebar tab "HMC harvest" to "Harvest Day" in the built main window,
 * and the places in the tour, Help, and buttons that send the user to that tab by
 * name ("Back to HMC Harvest", "Show on HMC Harvest", ...).
 *
 * Left alone on purpose: the app and folder name "HMC Harvest Manager", and the
 * heading inside the High Moisture Corn view ("HMC Harvest"), because that view is
 * now one of the two crops on the Harvest Day tab.
 *
 * Exact-text replacements, safe to run again.  Usage: node scripts/patch-main-harvest-day-label.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainName = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)?.[1]
if (!mainName) throw new Error('dist/index.html does not load a main-*.js bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')

const LABEL_OLD = '{id:`harvest`,label:`HMC harvest`}'
const LABEL_NEW = '{id:`harvest`,label:`Harvest Day`}'
if (main.includes(LABEL_NEW)) {
  console.log('sidebar label: already patched')
} else {
  if (main.split(LABEL_OLD).length !== 2) throw new Error(`sidebar label: expected exactly one match in ${mainName}`)
  main = main.replace(LABEL_OLD, () => LABEL_NEW)
  console.log('sidebar label: patched')
}

const KEEP_TITLE = 'title:`HMC Harvest`,lead:`'
const HOLD = 'title:`\u0000HELD-HEADING\u0000`,lead:`'
const heading = main.split(KEEP_TITLE).length - 1
const renamedHeading = main.includes('kicker:`Pit entry`,title:`Harvest Day`')
if (heading !== 1 && !renamedHeading) throw new Error('the High Moisture Corn view heading was not found exactly once')
main = main.replace(KEEP_TITLE, () => HOLD)
let count = 0
main = main.replace(/HMC Harvest(?! Manager)/g, () => {
  count += 1
  return 'Harvest Day'
})
main = main.replace(HOLD, () => KEEP_TITLE)
console.log(`tab name in tour, Help, and buttons: ${count ? `${count} replaced` : 'already patched'}`)

fs.writeFileSync(mainPath, main)
