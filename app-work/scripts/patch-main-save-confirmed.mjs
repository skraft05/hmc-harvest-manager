#!/usr/bin/env node
/**
 * "Saved" in the main bundle means the record is on this computer's disk.
 *
 *  - The Harvest Day form (High Moisture Corn and Dry Corn) and the Load audit
 *    editor save through window.HmcCass.saveRecord (src/cass/saveRecord.js). When
 *    the disk does not take the load, they say so and keep what was typed.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-save-confirmed.mjs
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
    'Harvest Day saves through saveRecord',
    'i=(__dc?__dc.save:z&&B?a:window.HmcCass.holdHmcLoad)(_n(',
    'i=window.HmcCass.saveRecord(()=>{let __r=(__dc?__dc.save:z&&B?a:window.HmcCass.holdHmcLoad)(_n(',
  ],
  [
    'Harvest Day takes the ticket off the waiting list in the same save',
    'driverName:r?.name||void 0}));if(!i.ok){w(i.message),S(``);return}z&&B&&window.HmcCass?.dropHeldTicket?.(__dc?__dc.commodity:`hmc`,__tk);',
    'driverName:r?.name||void 0}));__r.ok&&z&&B&&window.HmcCass?.dropHeldTicket?.(__dc?__dc.commodity:`hmc`,__tk);return __r},{blank:!0});if(!i.ok){w(i.message),S(``);return}',
  ],
  [
    'The Load audit editor saves through saveRecord',
    'o=a(e.id,{ticketNumber:t,growerId:h.growerId,',
    'o=window.HmcCass.saveRecord(()=>a(e.id,{ticketNumber:t,growerId:h.growerId,',
  ],
  [
    'The Load audit editor shows why a load was not saved',
    'nightBefore:h.nightBefore,notes:h.notes.trim()||void 0});o.ok?',
    'nightBefore:h.nightBefore,notes:h.notes.trim()||void 0}));o.ok?',
  ],
]
for (const [label, from, to] of edits) main = once(label, main, from, to, mainName)

fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
