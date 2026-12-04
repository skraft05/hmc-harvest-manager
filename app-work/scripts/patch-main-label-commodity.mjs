#!/usr/bin/env node
/**
 * Label setup per commodity in the built main window.
 *
 * The label settings' "Label position and margins" block is replaced by the CASS bundle's
 * LabelCommoditySetup panel: pick the commodity being set up, its margins and shift, Arrange
 * fields for it, Copy from another commodity, and back to the shared default. The setups are
 * saved in the label settings (labelCommoditySetups, labelEditCommodity), which the saved-settings
 * loader already merges; the defaults below only make the keys visible.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match once, safe
 * to run again.  Usage: node scripts/patch-main-label-commodity.mjs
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

const panel = '(0,X.jsx)(window.HmcCass.LabelCommoditySetup,{}),'
const start = '(0,X.jsxs)(`div`,{className:`field`,style:{gridColumn:`1 / -1`},"data-label-position-settings":`1`'
const end = 'The label preview shows the same numbers with + and - buttons.`})]}),'
let oldBlock = ''
if (!main.includes(panel)) {
  const at = main.indexOf(start)
  const stop = at < 0 ? -1 : main.indexOf(end, at)
  if (at < 0 || stop < 0 || stop - at > 4000) throw new Error('label settings: the position block was not found')
  oldBlock = main.slice(at, stop + end.length)
}
main = once('label settings: setup per commodity', main, panel, oldBlock || panel, panel, mainName)

main = once(
  'label setting defaults: commodity setups',
  main,
  'labelCommoditySetups:{}',
  'labelOffsetYIn:0,printModes:',
  'labelOffsetYIn:0,labelCommoditySetups:{},labelEditCommodity:``,printModes:',
  mainName,
)

fs.writeFileSync(mainPath, main)
