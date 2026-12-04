#!/usr/bin/env node
/**
 * Label preview and field arranger in the built main window.
 *
 *  - The Harvest Day label function (HMC and Dry Corn Harvest Day share it) no longer builds and
 *    sends the page itself. It hands the label's fields to HmcCass.labelFlow.print, which opens the
 *    preview in "confirm" mode or prints straight away in "automatic" mode, and sends one page
 *    either way. Its labelOnce claim (Apply and Save print a sample once) is kept and handed over.
 *  - New label settings: how each label type prints (confirm or automatic, default confirm), and
 *    an "Arrange fields" button per label type. The arrangement and the mode are saved in the
 *    label settings (labelLayouts, printModes), which the saved-settings loader already merges.
 *
 *  - saved label settings are also migrated after every load (see below), not only when the stored
 *    version changes, so an installed app gets the new commodity names and print-mode defaults.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match once, safe
 * to run again.  Usage: node scripts/patch-main-label-preview.mjs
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
  'Harvest Day label keeps its fields as an object',
  main,
  '__m={facilityName:d.facilityName',
  'let o=vt({facilityName:d.facilityName,sampleId:n,growerName:St(e,z),commodity:k||d.defaultCommodity,moisture:r,testWeight:i,temperature:a,sampleDate:c,sampleTime:l}),s=`Sample label — ${n}`,',
  'let __m={facilityName:d.facilityName,sampleId:n,growerName:St(e,z),commodity:k||d.defaultCommodity,moisture:r,testWeight:i,temperature:a,sampleDate:c,sampleTime:l},s=`Sample label — ${n}`,',
  mainName,
)

const oldBlock =
  'if(d.printerName&&window.hmcDesktop?.printHtmlSilent){let w=Math.max(1,Number(d.labelWidthIn)||3.15),h=Math.max(1,(Number(d.labelHeightIn)||2)-0.0),__pg=window.HmcCass.trackLabelPageFor(o,s,d),e=__pg.html,t=await window.hmcDesktop.printHtmlSilent(window.HmcCass.trackPrintPayload(__pg,d.printerName)).catch(e=>{throw __cl&&window.HmcCass.labelOnce.release(__lk,n),e});t.ok!==!1?(window.HmcCass?.recordGacLabel?.(__tk),window.HmcCass.labelOnce.done(__lk,n)):__cl&&window.HmcCass.labelOnce.release(__lk,n),O(t.message)}else window.HmcCass?.recordGacLabel?.(__tk),window.HmcCass.labelOnce.done(__lk,n),oe(s,o,{kind:`label`,labelWidthIn:w,labelHeightIn:h}),O(`Label ready for Sample ID ${n}.`)}'
const newBlock =
  'let __r=await window.HmcCass.labelFlow.print({type:__dc?`dryCorn`:`hmc`,model:__m,settings:d,title:s,doneText:` for Sample ID ${n}`,source:__lk,claimed:__cl,onPrinted:()=>window.HmcCass?.recordGacLabel?.(__tk)});O(__r.message)}'
main = once('Harvest Day label goes through the preview flow', main, 'window.HmcCass.labelFlow.print({type:__dc?', oldBlock, newBlock, mainName)

main = once(
  'label setting defaults: print modes and layouts',
  main,
  'printModes:{hmc:`confirm`',
  'labelSafeMarginIn:.2,cutAfterLabel:!0}}',
  'labelSafeMarginIn:.2,cutAfterLabel:!0,printModes:{hmc:`confirm`,dryCorn:`confirm`,track:`confirm`,box:`confirm`},labelLayouts:{}}}',
  mainName,
)

// The saved-settings loader (migrate) only runs when the stored version changes, so settings saved by
// version 20 never went through it. Running the same migration after every load gives an app with
// saved label settings the new commodity names and the new print-mode defaults.
main = once(
  'saved label settings are migrated on every load',
  main,
  'e.sampleLabelSettings=__migLabel(e.sampleLabelSettings,_t(e.companyProfile))',
  'e.dairySettings=y(e.dairySettings),e.growers=(e.growers??[]).map(bn),',
  'e.dairySettings=y(e.dairySettings),e.sampleLabelSettings=__migLabel(e.sampleLabelSettings,_t(e.companyProfile)),e.growers=(e.growers??[]).map(bn),',
  mainName,
)

const typeRow =
  '(0,X.jsxs)(`div`,{style:{display:`flex`,gap:8,alignItems:`center`,flexWrap:`wrap`,marginBottom:6},children:[' +
  '(0,X.jsx)(`span`,{style:{minWidth:250},children:v.name}),' +
  '(0,X.jsxs)(`select`,{"data-label-print-mode":t,style:{width:340,maxWidth:`100%`},value:r.printModes?.[t]===`automatic`?`automatic`:`confirm`,onChange:e=>i({printModes:{...r.printModes,[t]:e.target.value}}),children:[' +
  '(0,X.jsx)(`option`,{value:`confirm`,children:window.HmcCass.labelLayout.PRINT_MODES.confirm}),' +
  '(0,X.jsx)(`option`,{value:`automatic`,children:window.HmcCass.labelLayout.PRINT_MODES.automatic})]}),' +
  '(0,X.jsx)(`button`,{type:`button`,className:`btn btn-secondary btn-sm`,"data-arrange-label":t,onClick:()=>{window.HmcCass.labelFlow.arrange(t)},children:`Arrange fields…`})],key:t})'
const settingsFields =
  '(0,X.jsxs)(`div`,{className:`field`,style:{gridColumn:`1 / -1`},children:[(0,X.jsx)(`label`,{children:`How each label prints`}),' +
  `Object.entries(window.HmcCass.labelLayout.LABEL_TYPES).map(([t,v])=>${typeRow}),` +
  '(0,X.jsx)(`p`,{className:`muted`,style:{marginTop:6,marginBottom:0},children:`Confirm opens the label as it will print, with Print and Cancel. Arrange fields lets you reorder and hide lines; the arrangement is saved for that label type.`})]}),'

main = once(
  'label settings: print mode and Arrange fields',
  main,
  'data-label-print-mode',
  '(0,X.jsxs)(`div`,{className:`field`,style:{gridColumn:`1 / -1`},children:[(0,X.jsx)(`label`,{children:`Commodity list (one per line)`})',
  `${settingsFields}(0,X.jsxs)(\`div\`,{className:\`field\`,style:{gridColumn:\`1 / -1\`},children:[(0,X.jsx)(\`label\`,{children:\`Commodity list (one per line)\`})`,
  mainName,
)

fs.writeFileSync(mainPath, main)
