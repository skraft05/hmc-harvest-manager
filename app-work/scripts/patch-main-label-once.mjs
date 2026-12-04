#!/usr/bin/env node
/**
 * One automatic label per sample in the built main window.
 *
 * Apply on a GAC reading printed the label, and Save load on the same sample printed it again,
 * because both call the Harvest Day label function when "auto-print" is on. The automatic calls
 * (they pass silent:true) now ask HmcCass.labelOnce (src/cass/labelOnce.cjs) first: a sample
 * that already has its label, or is being printed or previewed, is not printed again. A failed
 * print is released so the next automatic print can try. The "Print sample label" button is an
 * explicit reprint and always prints.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match once, safe
 * to run again.  Usage: node scripts/patch-main-label-once.mjs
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
  if ([].concat(done).some((marker) => text.includes(marker))) {
    console.log(`${label}: already patched`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  console.log(`${label}: patched`)
  return text.replace(from, () => to)
}

main = once(
  'automatic label asks the ledger first',
  main,
  '__cl=!!t?.silent',
  'if(!n){O(`Enter a ticket / Sample ID before printing a label.`);return}',
  'if(!n){O(`Enter a ticket / Sample ID before printing a label.`);return}let __lk=__dc?__dc.labelSource:`gac-hmc`,__cl=!!t?.silent;if(__cl&&!window.HmcCass.labelOnce.claim(__lk,n)){O(`The label for Sample ID ${n} was already printed. Use Print sample label to print it again.`);return}',
  mainName,
)

main = once(
  'label printed, failed or reprinted is noted in the ledger',
  main,
  ['labelOnce.done(__lk,n)', 'window.HmcCass.labelFlow.print({type:__dc?'],
  't=await window.hmcDesktop.printHtmlSilent(window.HmcCass.trackPrintPayload(__pg,d.printerName));t.ok!==!1&&window.HmcCass?.recordGacLabel?.(__tk),O(t.message)}else window.HmcCass?.recordGacLabel?.(__tk),oe(',
  't=await window.hmcDesktop.printHtmlSilent(window.HmcCass.trackPrintPayload(__pg,d.printerName)).catch(e=>{throw __cl&&window.HmcCass.labelOnce.release(__lk,n),e});t.ok!==!1?(window.HmcCass?.recordGacLabel?.(__tk),window.HmcCass.labelOnce.done(__lk,n)):__cl&&window.HmcCass.labelOnce.release(__lk,n),O(t.message)}else window.HmcCass?.recordGacLabel?.(__tk),window.HmcCass.labelOnce.done(__lk,n),oe(',
  mainName,
)

fs.writeFileSync(mainPath, main)
