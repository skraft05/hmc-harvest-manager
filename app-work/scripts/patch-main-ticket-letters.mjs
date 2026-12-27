#!/usr/bin/env node
/**
 * The letters of a scale ticket are part of its number in the main bundle too.
 *
 * The main window compared tickets by their digits, so with A5001 saved, B5001
 * could not be entered on the Harvest Day form, and restoring a company file left
 * it out. The same rule as hmcKey in src/cass/loadIdentity.cjs. A load saved
 * before letters were kept is found by HmcCass.whichTicket, which asks.
 *
 * Same method as the other patch scripts: exact-text replacement, must match
 * once, safe to run again.
 *
 *   node scripts/patch-main-ticket-letters.mjs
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
const main = fs.readFileSync(mainPath, 'utf8')

const from = 'function Ct(e){let t=String(e??``).trim().replace(/\\s+/g,``);if(!t)return``;let n=t.replace(/\\D/g,``);return n.length>=3&&n.length>=t.length-2?n:t.toLowerCase()}'
const to = 'function Ct(e){return String(e??``).trim().replace(/\\s+/g,``).toLowerCase()}'

if (main.includes(to)) console.log('already applied: ticket letters are kept')
else {
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`ticket letters: expected exactly one match in ${mainName}, found ${count}`)
  fs.writeFileSync(mainPath, main.replace(from, () => to))
  console.log('patched: ticket letters are kept')
}
