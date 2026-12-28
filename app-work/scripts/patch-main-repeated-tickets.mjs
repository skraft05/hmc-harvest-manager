#!/usr/bin/env node
/**
 * The Harvest Day form saves a load whose ticket number another load has. Save
 * asks which load it is (src/cass/ticketChoice.js) and saves it under the number
 * that was picked; it no longer refuses the number, or puts the tests on the
 * wrong waiting load.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-repeated-tickets.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist')
const mainName = fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')

function once(label, from, to) {
  if (main.includes(to)) {
    console.log(`already applied: ${label}`)
    return
  }
  const count = main.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  main = main.replace(from, () => to)
  console.log(`patched: ${label}`)
}

once(
  'Save asks which load a used number is',
  'function me(){if(!ne)return;if(W){w(`Ticket ${y.ticketNumber.trim()} is already saved.',
  'function me(){if(!ne)return;let e=y.ticketNumber.trim(),t=window.HmcCass?.whichTicket?.(__dc?__dc.commodity:`hmc`,e,z&&B?z:``);t?t.then(e=>{e&&__saveAs(e)}):__saveAs(e)}function __isSaved(e){let t=__dc?__dc.findLoad(e):wt(n,e);return!!t&&!(__dc&&!(Number(t.moisturePct)>0))}function __saveAs(__tk){if(__isSaved(__tk)){w(`Ticket ${__tk} is already saved.',
)
once('the load is saved under the picked number', '(_n(z&&B?z:``,z&&B?B.id:``,{ticketNumber:y.ticketNumber.trim(),', '(_n(z&&B?z:``,z&&B?B.id:``,{ticketNumber:__tk,')
once('the picked waiting ticket is cleared', 'dropHeldTicket?.(__dc?__dc.commodity:`hmc`,y.ticketNumber.trim())', 'dropHeldTicket?.(__dc?__dc.commodity:`hmc`,__tk)')
once('the message names the picked number', 'let c=y.ticketNumber.trim(),l=Number(y.testedMoisture)', 'let c=__tk,l=Number(y.testedMoisture)')
once('the label keeps the number on the paper ticket', 'sampleId:o?.sampleId||c,moisture', 'sampleId:o?.sampleId||y.ticketNumber.trim(),moisture')
once('the notice says Save will ask', '`. Change the ticket number — duplicates cannot be saved.`', '`. Save asks which load this is.`')
// patch-main-load-entry.mjs puts its checks in __me, which then calls me.
if (!main.includes('disabled:!ne,onClick:__me')) once('Save stays on for a used number', 'disabled:!ne||!!W,onClick:me', 'disabled:!ne,onClick:me')

fs.writeFileSync(mainPath, main)
