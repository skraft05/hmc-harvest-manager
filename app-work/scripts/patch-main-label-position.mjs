#!/usr/bin/env node
/**
 * Label position settings in the built main window.
 *
 *  - New label settings: a bottom margin of its own (default 0.3 in, the QR code sits just above
 *    it), and a shift of the whole label in inches (right/down positive, left/up negative).
 *    The right margin keeps its setting (labelSafeMarginIn, default 0.2 in).
 *  - The label settings screen gets the four numbers and a "Print calibration label" button.
 *    The label page builder (src/cass/simpleTrack.cjs) and the preview use the same numbers.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match once, safe
 * to run again.  Usage: node scripts/patch-main-label-position.mjs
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
  if ((Array.isArray(done) ? done : [done]).some((marker) => text.includes(marker))) {
    console.log(`${label}: already patched`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  console.log(`${label}: patched`)
  return text.replace(from, () => to)
}

main = once(
  'label setting defaults: bottom margin and shift',
  main,
  'labelBottomMarginIn:.3',
  'labelSafeMarginIn:.2,cutAfterLabel:!0,printModes:',
  'labelSafeMarginIn:.2,cutAfterLabel:!0,labelBottomMarginIn:.3,labelOffsetXIn:0,labelOffsetYIn:0,printModes:',
  mainName,
)

const numberBox = (key, fallback, min, max, name) =>
  '(0,X.jsxs)(`label`,{style:{display:`flex`,flexDirection:`column`,gap:2,fontSize:13},children:[' +
  `(0,X.jsx)(\`span\`,{children:\`${name}\`}),` +
  `(0,X.jsx)(\`input\`,{type:\`number\`,"data-label-position":\`${key}\`,step:\`0.05\`,min:\`${min}\`,max:\`${max}\`,defaultValue:r.${key}??${fallback},onChange:e=>{let t=parseFloat(e.target.value);Number.isFinite(t)&&i({${key}:t})},style:{width:110}})]})`

const oldMarginField =
  '(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Safe margin at the right and bottom edge (inches)`}),(0,X.jsx)(`input`,{type:`number`,step:`0.01`,min:`0.1`,max:`0.5`,value:r.labelSafeMarginIn??.2,onChange:e=>i({labelSafeMarginIn:Number(e.target.value)||.2}),style:{width:80}}),(0,X.jsx)(`p`,{className:`muted`,style:{marginTop:6,marginBottom:0},children:`The printer cannot print right at the edge. Raise this if the QR code or a line is clipped.`})]}),'

const newMarginField =
  '(0,X.jsxs)(`div`,{className:`field`,style:{gridColumn:`1 / -1`},"data-label-position-settings":`1`,children:[(0,X.jsx)(`label`,{children:`Label position and margins (inches)`}),' +
  '(0,X.jsxs)(`div`,{className:`btn-row`,style:{marginTop:0,flexWrap:`wrap`,gap:12},children:[' +
  numberBox('labelBottomMarginIn', '.3', '0.1', '0.8', 'Bottom margin') +
  ',' +
  numberBox('labelSafeMarginIn', '.2', '0.1', '0.5', 'Right margin') +
  ',' +
  numberBox('labelOffsetXIn', '0', '-0.5', '0.5', 'Shift right (+) / left (-)') +
  ',' +
  numberBox('labelOffsetYIn', '0', '-0.5', '0.5', 'Shift down (+) / up (-)') +
  ']}),(0,X.jsx)(`p`,{className:`muted`,style:{marginTop:6,marginBottom:0},children:`The printer cannot print right at the edge, and some printers print the label a little low. The QR code sits just above the bottom margin. If the QR code or a line is clipped, raise the bottom margin or shift the label up (a negative number). The label preview shows the same numbers with + and - buttons.`})]}),'

main = once('label settings: margins and shift', main, ['data-label-position-settings', 'window.HmcCass.LabelCommoditySetup'], oldMarginField, newMarginField, mainName)

const calibrationButton =
  '(0,X.jsx)(`button`,{type:`button`,className:`btn btn-secondary btn-sm`,"data-print-calibration-label":`1`,onClick:async()=>{let e=window.HmcCass;if(!e||!e.trackCalibrationLabelPrint||!window.hmcDesktop){alert(`Printing the calibration label needs the desktop app.`);return}let t=await e.trackCalibrationLabelPrint(r);alert(t.message)},children:`Print calibration label`})'

main = once(
  'label settings: calibration label button',
  main,
  'data-print-calibration-label',
  'children:`Print test label (longest names)`})]}),(0,X.jsx)(`p`,{className:`muted`,style:{marginTop:6,marginBottom:0},children:`Prints one label with sample content, with no GAC reading, and tells you how many pages were sent.`})',
  `children:\`Print test label (longest names)\`}),${calibrationButton}]}),(0,X.jsx)(\`p\`,{className:\`muted\`,style:{marginTop:6,marginBottom:0},children:\`Prints one label with sample content, with no GAC reading, and tells you how many pages were sent. The calibration label prints the page edge, rulers every 0.1 inch and boxes inside it: the lowest number you can still see on each side is how many inches the printer clips there.\`})`,
  mainName,
)

fs.writeFileSync(mainPath, main)
