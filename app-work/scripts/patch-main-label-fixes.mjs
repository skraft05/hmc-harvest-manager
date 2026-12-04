#!/usr/bin/env node
/**
 * Label fixes in the built main window:
 *
 *  - the sample label commodity choices are the Simple Track list (High Moisture Corn, Dry
 *    Corn, Corn Silage, Alfalfa Haylage, Sorghum Silage, Small Grains Silage, Other). Saved
 *    label settings are loaded through migrateLabelSettings (src/cass/labelSettings.cjs, its
 *    source is copied in here), so Alfalfa Hay becomes Alfalfa Haylage and Wheat becomes
 *    Small Grains Silage, and an unchanged old default list becomes the new list.
 *  - new label settings: the safe margin at the right and bottom edge, the cut command switch,
 *    and the "Print test label" buttons.
 *  - the Harvest Day (HMC) label is sent through the same page builder and print payload as the
 *    Dry Corn and Simple Track labels, instead of its own copy of the page CSS.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match once, safe
 * to run again.  Usage: node scripts/patch-main-label-fixes.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { migrateLabelSettings } = require('../src/cass/labelSettings.cjs')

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

const migrateSource = String(migrateLabelSettings).replace(/^function migrateLabelSettings/, 'function __migLabel')

main = once(
  'commodity list and migration',
  main,
  'function __migLabel(',
  'var gt=[`High Moisture Corn`,`Corn Silage`,`Alfalfa Hay`,`Wheat`,`Other`];',
  `var gt=[\`High Moisture Corn\`,\`Dry Corn\`,\`Corn Silage\`,\`Alfalfa Haylage\`,\`Sorghum Silage\`,\`Small Grains Silage\`,\`Other\`];${migrateSource};`,
  mainName,
)
main = once(
  'label setting defaults',
  main,
  'labelSafeMarginIn:.2',
  'autoPrintOnSample:!1,printerName:``,labelWidthIn:3.15,labelHeightIn:2}}',
  'autoPrintOnSample:!1,printerName:``,labelWidthIn:3.15,labelHeightIn:2,labelSafeMarginIn:.2,cutAfterLabel:!0}}',
  mainName,
)
main = once(
  'saved label settings are migrated',
  main,
  'sampleLabelSettings:__migLabel(r.sampleLabelSettings,_t(o))',
  'sampleLabelSettings:{..._t(o),...r.sampleLabelSettings??{}}',
  'sampleLabelSettings:__migLabel(r.sampleLabelSettings,_t(o))',
  mainName,
)

const oldHmcPage = main.slice(main.indexOf('e=`<!doctype html><html><head><meta charset="utf-8"/><title>${s}</title><style>'), main.indexOf('</style></head><body>${o}</body></html>`') + '</style></head><body>${o}</body></html>`'.length)
if (!main.includes('__pg=window.HmcCass.trackLabelPageFor') && !main.includes('window.HmcCass.labelFlow.print({type:__dc?')) {
  if (!oldHmcPage.startsWith('e=`<!doctype html>') || oldHmcPage.length > 3000) throw new Error('Harvest Day label page: the old page template was not found')
}
main = once(
  'Harvest Day label page from the shared builder',
  main,
  ['__pg=window.HmcCass.trackLabelPageFor', 'window.HmcCass.labelFlow.print({type:__dc?'],
  oldHmcPage,
  '__pg=window.HmcCass.trackLabelPageFor(o,s,d),e=__pg.html',
  mainName,
)
main = once(
  'Harvest Day label print payload',
  main,
  ['printHtmlSilent(window.HmcCass.trackPrintPayload(__pg,d.printerName))', 'window.HmcCass.labelFlow.print({type:__dc?'],
  'window.hmcDesktop.printHtmlSilent({html:e,deviceName:d.printerName,pageWidthIn:w,pageHeightIn:h})',
  'window.hmcDesktop.printHtmlSilent(window.HmcCass.trackPrintPayload(__pg,d.printerName))',
  mainName,
)

const testButton = (kind, text, primary) =>
  `(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn ${primary ? 'btn-primary' : 'btn-secondary'} btn-sm\`,"data-print-test-label":\`${kind}\`,onClick:async()=>{let e=window.HmcCass;if(!e||!e.trackTestLabelPrint||!window.hmcDesktop){alert(\`Printing a test label needs the desktop app.\`);return}let t=await e.trackTestLabelPrint(r,${kind === 'longest' ? '!0' : '!1'});alert(t.message)},children:\`${text}\`})`

const settingsFields =
  '(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Safe margin at the right and bottom edge (inches)`}),(0,X.jsx)(`input`,{type:`number`,step:`0.01`,min:`0.1`,max:`0.5`,value:r.labelSafeMarginIn??.2,onChange:e=>i({labelSafeMarginIn:Number(e.target.value)||.2}),style:{width:80}}),(0,X.jsx)(`p`,{className:`muted`,style:{marginTop:6,marginBottom:0},children:`The printer cannot print right at the edge. Raise this if the QR code or a line is clipped.`})]}),' +
  '(0,X.jsxs)(`label`,{className:`check-row`,children:[(0,X.jsx)(`input`,{type:`checkbox`,checked:r.cutAfterLabel!==!1,onChange:e=>i({cutAfterLabel:e.target.checked})}),`Send a cut command after each label (turn this off if a blank label comes out after each one)`]}),' +
  '(0,X.jsxs)(`div`,{className:`field`,style:{gridColumn:`1 / -1`},children:[(0,X.jsx)(`label`,{children:`Test the label printer`}),(0,X.jsxs)(`div`,{className:`btn-row`,style:{marginTop:0,flexWrap:`wrap`,gap:8},children:[' +
  testButton('normal', 'Print test label', true) +
  ',' +
  testButton('longest', 'Print test label (longest names)', false) +
  ']}),(0,X.jsx)(`p`,{className:`muted`,style:{marginTop:6,marginBottom:0},children:`Prints one label with sample content, with no GAC reading, and tells you how many pages were sent.`})]}),'

main = once(
  'label settings: safe margin, cut switch, test buttons',
  main,
  'data-print-test-label',
  '(0,X.jsxs)(`div`,{className:`field`,style:{gridColumn:`1 / -1`},children:[(0,X.jsx)(`label`,{children:`Commodity list (one per line)`})',
  `${settingsFields}(0,X.jsxs)(\`div\`,{className:\`field\`,style:{gridColumn:\`1 / -1\`},children:[(0,X.jsx)(\`label\`,{children:\`Commodity list (one per line)\`})`,
  mainName,
)

fs.writeFileSync(mainPath, main)
