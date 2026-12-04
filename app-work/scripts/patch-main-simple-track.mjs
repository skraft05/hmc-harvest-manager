#!/usr/bin/env node
/**
 * Adds the Simple Track tab to the built main window and moves the Harvest Day
 * sample label onto the new Simple Track layout.
 *
 *  - sidebar: "Simple Track" right after CASS, open to every role the CASS tab
 *    is open to, and the route to the CASS-bundle screen (src/cass/simpleTrack.jsx).
 *  - the HMC Harvest Day sample label (the function that builds its markup) now
 *    asks the CASS bundle for the label, so the HMC label, the Dry Corn label and
 *    the Simple Track label are one layout with a QR code (the Sample ID only) in
 *    the lower right. The label size and the print path are not changed.
 *  - a label printed from the HMC GAC flow is noted in the Simple Track catalog
 *    (HmcCass.recordGacLabel), once the print went through.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match
 * once, safe to run again.  Usage: node scripts/patch-main-simple-track.mjs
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

main = once('sidebar', main, '{id:`track`', '{id:`cass`,label:`CASS`},', '{id:`cass`,label:`CASS`},{id:`track`,label:`Simple Track`},', mainName)
main = once('access', main, 'Te=[`dashboard`,`harvest`,`cass`,`track`', 'Te=[`dashboard`,`harvest`,`cass`,`audit`', 'Te=[`dashboard`,`harvest`,`cass`,`track`,`audit`', mainName)
main = once(
  'route',
  main,
  'e===`track`&&',
  'e===`mathcheck`&&__cass&&__cass.MathCheck?(0,X.jsx)(__cass.MathCheck,{}):null,',
  'e===`mathcheck`&&__cass&&__cass.MathCheck?(0,X.jsx)(__cass.MathCheck,{}):null,e===`track`&&__cass&&__cass.SimpleTrack?(0,X.jsx)(__cass.SimpleTrack,{}):null,',
  mainName,
)
main = once(
  'Harvest Day label layout',
  main,
  'window.HmcCass.trackLabelHtml(e)',
  'function vt(e){let t=e=>typeof e==`number`',
  'function vt(e){if(window.HmcCass&&window.HmcCass.trackLabelHtml)return window.HmcCass.trackLabelHtml(e);let t=e=>typeof e==`number`',
  mainName,
)
main = once(
  'Harvest Day label entry for the catalog',
  main,
  '__tk={source:`gac-hmc`',
  's=`Sample label — ${n}`;if(d.printerName&&window.hmcDesktop?.printHtmlSilent){',
  's=`Sample label — ${n}`,__tk={source:`gac-hmc`,sampleId:n,growerId:z,growerName:St(e,z),commodity:k||d.defaultCommodity,date:c,time:l,moisture:r,testWeight:i,temperature:a};if(d.printerName&&window.hmcDesktop?.printHtmlSilent){',
  mainName,
)
main = once(
  'Harvest Day label noted once printed',
  main,
  'window.HmcCass?.recordGacLabel?.(__tk)',
  ';O(t.message)}else oe(s,o,{kind:`label`,labelWidthIn:w,labelHeightIn:h}),O(`Label ready for Sample ID ${n}.`)}',
  ';t.ok!==!1&&window.HmcCass?.recordGacLabel?.(__tk),O(t.message)}else window.HmcCass?.recordGacLabel?.(__tk),oe(s,o,{kind:`label`,labelWidthIn:w,labelHeightIn:h}),O(`Label ready for Sample ID ${n}.`)}',
  mainName,
)

fs.writeFileSync(mainPath, main)
