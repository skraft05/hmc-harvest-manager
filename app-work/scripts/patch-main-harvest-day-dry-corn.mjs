#!/usr/bin/env node
/**
 * Puts Dry Corn on the Harvest Day tab (sidebar "HMC harvest").
 *
 * The tab's route used to render the HMC screen directly. It now hands that
 * screen to __cass.HarvestDay (src/cass/dryCornDay.jsx), which shows a
 * High Moisture Corn / Dry Corn switch above it. HMC is the default and is
 * rendered untouched. If the CASS bundle is missing, __cw falls back to the
 * HMC screen alone.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.  Usage: node scripts/patch-main-harvest-day-dry-corn.mjs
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

const done = 'e===`harvest`?__cw(`HarvestDay`,'
if (main.includes(done)) {
  console.log('harvest route: already patched')
} else {
  const from = /e===`harvest`\?\(0,X\.jsx\)\((\w+),\{\}\):null,/g
  const hits = main.match(from) || []
  if (hits.length !== 1) throw new Error(`harvest route: expected exactly one match in ${mainName}, found ${hits.length}`)
  main = main.replace(from, (_all, screen) => `e===\`harvest\`?__cw(\`HarvestDay\`,${screen}):null,`)
  console.log('harvest route: patched')
}

fs.writeFileSync(mainPath, main)
