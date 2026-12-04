#!/usr/bin/env node
/**
 * Harvest Day sample label: date and time when there is no GAC reading.
 *
 * A label printed by hand (Print sample label) or on Save without an applied GAC reading had no
 * date or time: both became "—", and a line with no value is left off the label. So Date and Time
 * turned on in the arranger never printed. They now take the moment the label is printed, as the
 * Dry Corn label already does.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match once, safe
 * to run again.  Usage: node scripts/patch-main-label-date-time.mjs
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

function once(label, text, done, from, to, file) {
  if (text.includes(done)) {
    console.log(`${label}: already patched`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  console.log(`${label}: patched`)
  return text.replace(from, () => to)
}

main = once(
  'Harvest Day label date and time default to the print time',
  main,
  'let __now=new Date();l=fmtT(l)',
  'l=fmtT(l)||(recv&&!Number.isNaN(recv.getTime())?recv.toLocaleTimeString([],{hour:`numeric`,minute:`2-digit`,hour12:!0}):`—`),c||(c=`—`);',
  'let __now=new Date();l=fmtT(l)||(recv&&!Number.isNaN(recv.getTime())?recv:__now).toLocaleTimeString([],{hour:`numeric`,minute:`2-digit`,hour12:!0}),c||(c=__now.toLocaleDateString());',
  mainName,
)

fs.writeFileSync(mainPath, main)
