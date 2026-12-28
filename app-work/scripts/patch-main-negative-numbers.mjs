#!/usr/bin/env node
/**
 * Boxes in the main bundle that take a negative number keep the minus sign
 * while it is typed. They redrew from the saved number at every key, so "-0" on
 * the way to -0.15 was saved as 0, the box went blank and .15 was left.
 *
 * The box itself is SignedNumber in src/cass/signedNumber.jsx.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-negative-numbers.mjs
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
  [
    'HMC contract Basis $/bu',
    '(0,X.jsx)(`input`,{type:`number`,step:`0.001`,value:e.basis||``,onChange:t=>le(e.id,{basis:Number(t.target.value)||0})})',
    '(0,X.jsx)(window.HmcCass.SignedNumber,{step:`0.001`,value:e.basis,onNumber:t=>le(e.id,{basis:t})})',
  ],
  [
    'moisture premiums & docks $/bu',
    '(0,X.jsx)(`input`,{type:`number`,step:`0.01`,value:e.payoutPerBu,onChange:t=>N(e.id,{payoutPerBu:Number(t.target.value)||0,payoutLabel:ms(Number(t.target.value)||0)})})',
    '(0,X.jsx)(window.HmcCass.SignedNumber,{step:`0.01`,value:e.payoutPerBu,zero:0,onNumber:t=>N(e.id,{payoutPerBu:t,payoutLabel:ms(t)})})',
  ],
  [
    'the label filled in for a typed dock reads -$0.20, like the starting labels',
    'function ms(e){return e===0?`$0.00`:`${e>0?`+`:``}$${e.toFixed(2)}`}',
    'function ms(e){return e===0?`$0.00`:`${e>0?`+`:`-`}$${Math.abs(e).toFixed(2)}`}',
  ],
  [
    'labour hours adjust',
    '(0,X.jsx)(`input`,{type:`number`,step:`0.5`,value:e.hoursAdjust||``,placeholder:`0`,onChange:t=>f(e.id,{hoursAdjust:Number(t.target.value)||0})})',
    '(0,X.jsx)(window.HmcCass.SignedNumber,{step:`0.5`,value:e.hoursAdjust,placeholder:`0`,onNumber:t=>f(e.id,{hoursAdjust:t})})',
  ],
]

for (const [label, from, to] of edits) once(label, from, to)

fs.writeFileSync(mainPath, main)
console.log(`${mainName}\n${changes.map((line) => `  ${line}`).join('\n')}`)
