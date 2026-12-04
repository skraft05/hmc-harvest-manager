#!/usr/bin/env node
/**
 * Makes the Harvest Day load form one screen for High Moisture Corn and Dry Corn.
 *
 * The HMC screen in the built main window (function `as`) takes a `commodity`
 * prop. For "dry_corn" it asks the CASS bundle for an adapter,
 * window.HmcCass.useHarvestDayEntry (src/cass/harvestDayEntry.jsx), and reads
 * Dry Corn's contracts, loads, selected grower, pay figures, save, and label
 * catalog entry from it. Everything on screen (fields, order, GAC strip and
 * inbox, hauling pickers, result strip, label section, Recent loads) stays the
 * HMC screen's own. With no commodity, "hmc", or no CASS bundle, the adapter is
 * null and every patched spot runs the original HMC code.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once inside `as`, safe to run again.
 * Usage: node scripts/patch-main-harvest-day-shared-form.mjs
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
const main = fs.readFileSync(mainPath, 'utf8')

const START = 'function as(){let e=Y(e=>e.growers),'
const DONE = 'function as(__p){let __dc=window.HmcCass?.useHarvestDayEntry?.(__p?.commodity)||null,'
const END = 'function os(e){'

if (main.includes(DONE)) {
  console.log('Harvest Day shared form: already patched')
  process.exit(0)
}

const at = main.indexOf(START)
if (at < 0 || main.indexOf(START, at + 1) >= 0) throw new Error(`the HMC Harvest Day screen was not found exactly once in ${mainName}`)
const end = main.indexOf(END, at)
if (end < 0) throw new Error('the end of the HMC Harvest Day screen was not found')
let screen = main.slice(at, end)

const edits = [
  ['commodity prop and the Dry Corn adapter', 'function as(){let e=', `${DONE}e=`],
  ['contracts and loads', 't=Y(e=>e.contracts),n=Y(e=>e.loads),', '__t0=Y(e=>e.contracts),__n0=Y(e=>e.loads),t=__dc?__dc.contracts:__t0,n=__dc?__dc.loads:__n0,__L=__dc?__dc.calculateNew:L,'],
  ['selected grower', 'r=Y(e=>e.selectedGrowerId),i=Y(e=>e.setSelectedGrowerId),', '__r0=Y(e=>e.selectedGrowerId),__i0=Y(e=>e.setSelectedGrowerId),r=__dc?__dc.selectedGrowerId:__r0,i=__dc?__dc.setSelectedGrowerId:__i0,'],
  ['label commodity', '[k,A]=(0,J.useState)(d.defaultCommodity)', '[k,A]=(0,J.useState)(__dc?__dc.labelCommodity:d.defaultCommodity)'],
  ['contract price', 'ee=B?.tranches[0]?ae(B.tranches[0]):0', 'ee=__dc?__dc.contractPrice(B):B?.tranches[0]?ae(B.tranches[0]):0'],
  ['duplicate ticket', 'return e?wt(n,e)??null:null', 'return e?(__dc?__dc.findLoad(e):wt(n,e))??null:null'],
  ['result strip figures', 'if(!ne)return null;let e=Number(y.testedBushelWeight)', 'if(!ne)return null;let L=__L,e=Number(y.testedBushelWeight)'],
  ['label catalog source and field', 'moisture:r,testWeight:i,temperature:a};', 'moisture:r,testWeight:i,temperature:a};__dc&&(__tk={...__tk,source:__dc.labelSource,...__dc.labelExtra(y.fieldId,B)});'],
  ['save', 'i=(z&&B?a:window.HmcCass.holdHmcLoad)(', 'i=(__dc?__dc.save:z&&B?a:window.HmcCass.holdHmcLoad)('],
  ['parked ticket cleared', 'z&&B&&window.HmcCass?.dropHeldTicket?.(`hmc`,', 'z&&B&&window.HmcCass?.dropHeldTicket?.(__dc?__dc.commodity:`hmc`,'],
  ['saved message', ':``)),d.autoPrintOnSample&&de({sampleId:o?.sampleId||c,', ':``)),i.saved&&S(i.saved),d.autoPrintOnSample&&de({sampleId:o?.sampleId||c,'],
  ['heading', 'GAC Sample ID fills moisture & test weight when it matches the ticket.`})', 'GAC Sample ID fills moisture & test weight when it matches the ticket.`,...__dc?.header})'],
  ['night-before label', '`Night-before load (−2% moisture before premium)`', '__dc?.text?.nightBefore||`Night-before load (−2% moisture before premium)`'],
  ['field tip', 'children:`Tip: add field names on the Growers tab (optional) and toggle “Show on Harvest Day” to track loads by field later.`', 'children:__dc?.text?.fieldTip||`Tip: add field names on the Growers tab (optional) and toggle “Show on Harvest Day” to track loads by field later.`'],
  ['corrected tons label', 'children:`Corrected tons @ 15.5%`', 'children:G.correctedTonsLabel||`Corrected tons @ 15.5%`'],
  ['premium hint', 'children:[`FM `,G.foreignMaterialPass?`Pass`:`Fail`,', 'children:[G.premiumHint??`FM `,G.premiumHint==null?G.foreignMaterialPass?`Pass`:`Fail`:``,'],
  ['contract hint', '[B?.name||`No contract`,` · Exhibit A`]', '[B?.name||`No contract`,G.contractHint??` · Exhibit A`]'],
  ['CCA hint', 'children:`−$0.01 / corrected bu`', 'children:G.ccaHint||`−$0.01 / corrected bu`'],
  ['label commodity list', 'children:d.commodities.map(', 'children:(__dc?__dc.labelCommodities(d.commodities):d.commodities).map('],
  ['Recent loads figures', 'r=n?.tranches?.[0]?ae(n.tranches[0]):0,i0=L({', 'r=__dc?__dc.contractPrice(n):n?.tranches?.[0]?ae(n.tranches[0]):0,i0=(__dc?__dc.calculate:L)({'],
]

for (const [name, from, to] of edits) {
  const hits = screen.split(from).length - 1
  if (hits !== 1) throw new Error(`${name}: expected exactly one match in the HMC screen, found ${hits}`)
  screen = screen.replace(from, () => to)
}

fs.writeFileSync(mainPath, main.slice(0, at) + screen + main.slice(end))
console.log(`Harvest Day shared form: ${edits.length} edits in ${mainName}`)
