#!/usr/bin/env node
/**
 * Settled High Moisture Corn loads (the HMC half of Settlements finalize / mark
 * paid, which lives in src/cass/settlements.jsx). A settled load carries
 * settled / settledAs / settledAt, and it never moves:
 *
 *  - the Load audit shows a Settled label under the ticket,
 *  - updateLoad refuses any change to a settled load (contract, grower, tons...); that
 *    one guard is part of patch-main-audit-findings.mjs, which already patches that spot,
 *  - removeLoad leaves a settled load in place,
 *  - applyScaleTons skips a settled load.
 *
 * Unsettle (in Settlements) clears the marks, after which all of that works again.
 * No pay figure reads the marks, so HMC pay is unchanged.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-hmc-settled.mjs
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

function once(label, text, from, to, file) {
  if (text.includes(to)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}

const edits = [
  [
    'Load audit shows a Settled label under the ticket',
    '(0,X.jsx)(`td`,{children:(0,X.jsx)(`strong`,{children:e.load.ticketNumber})}),(0,X.jsx)(`td`,{children:(0,X.jsx)(`button`,{type:`button`,className:`linkish`,onClick:()=>{c(e.load.growerId),l(`growers`)},children:e.growerName})})',
    '(0,X.jsxs)(`td`,{children:[(0,X.jsx)(`strong`,{children:e.load.ticketNumber}),e.load.settled||e.load.settledAt?(0,X.jsxs)(`div`,{className:`muted`,"data-settled-load":e.load.ticketNumber,title:`Settled loads do not move. Unsettle it in Settlements to change it.`,children:[(0,X.jsx)(`span`,{className:`badge`,children:`Settled`}),` `,e.load.settledAs===`paid`?`Paid`:`Finalized`,e.load.settledAt?` `+window.HmcCass.localDay(e.load.settledAt):``]}):null]}),(0,X.jsx)(`td`,{children:(0,X.jsx)(`button`,{type:`button`,className:`linkish`,onClick:()=>{c(e.load.growerId),l(`growers`)},children:e.growerName})})',
  ],
  [
    'removeLoad leaves a settled load',
    'removeLoad:t=>e(e=>({loads:e.loads.filter(e=>e.id!==t)}))',
    'removeLoad:t=>{let __l=n().loads.find(e=>e.id===t);if(__l&&(__l.settled||__l.settledAt)){typeof alert==`function`&&alert(`Ticket ${__l.ticketNumber} is settled, so it cannot be removed. Unsettle it in Settlements first.`);return}e(e=>({loads:e.loads.filter(e=>e.id!==t)}))}',
  ],
  [
    'applyScaleTons skips a settled load',
    'let t=r.get(String(e.ticketNumber).trim());if(t==null||!(t>0))return e;',
    'let t=r.get(String(e.ticketNumber).trim());if(t==null||!(t>0)||e.settled||e.settledAt)return e;',
  ],
]
for (const [label, from, to] of edits) main = once(label, main, from, to, mainName)

fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
