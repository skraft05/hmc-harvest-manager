#!/usr/bin/env node
/**
 * Keeps the HMC Harvest "New load" form (ticket, field, moisture, bushel weight,
 * trucking, GAC pending/bridge, sample label) on screen when the main store has
 * no growers. The stock screen swapped the whole form for one banner, so a
 * computer with an empty grower list showed no place to type anything.
 *
 * Now the banner sits above the form, the inputs stay, and Save says why it is
 * off until a grower with an active contract exists.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.  Usage: node scripts/patch-main-hmc-harvest-inputs.mjs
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

function once(label, text, done, from, to) {
  if (text.includes(done)) {
    console.log(`${label}: already patched`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  console.log(`${label}: patched`)
  return text.replace(from, () => to)
}

const NO_GROWER_BANNER =
  '(0,X.jsx)(`div`,{className:`panel panel-pad banner warn`,"data-hmc-no-growers":`1`,children:`No grower is set up on this computer yet. You can fill in the load below; Save turns on once a grower with an active contract is added (Growers tab, or import harvest data).`})'

main = once(
  'harvest form no longer hidden when there are no growers (head)',
  main,
  'data-hmc-no-growers',
  'e.length?(0,X.jsxs)(X.Fragment,{children:[(0,X.jsx)(`div`,{className:`grower-picker`,',
  `(0,X.jsxs)(X.Fragment,{children:[e.length?null:${NO_GROWER_BANNER},(0,X.jsx)(\`div\`,{className:\`grower-picker\`,`,
)
main = once(
  'harvest form no longer hidden when there are no growers (tail)',
  main,
  '`No loads for this grower yet.`})]})]})]})]})}function os(',
  '`No loads for this grower yet.`})]})]})]}):(0,X.jsx)(`div`,{className:`panel panel-pad banner warn`,children:`Add a grower or import harvest data first — then log loads here.`})]})}function os(',
  '`No loads for this grower yet.`})]})]})]})]})}function os(',
)
main = once(
  'Save explains why it is off',
  main,
  'data-hmc-save-off',
  '(0,X.jsxs)(`div`,{className:`btn-row`,children:[(0,X.jsx)(`button`,{type:`button`,className:`btn btn-primary`,disabled:!ne||!z||!B||!!W,onClick:me,children:`Save load`})',
  '!z||!B?(0,X.jsx)(`p`,{className:`muted`,"data-hmc-save-off":`1`,style:{marginTop:12},children:`Save is off until a grower with an active contract is chosen above.`}):null,(0,X.jsxs)(`div`,{className:`btn-row`,children:[(0,X.jsx)(`button`,{type:`button`,className:`btn btn-primary`,disabled:!ne||!z||!B||!!W,onClick:me,children:`Save load`})',
)

fs.writeFileSync(mainPath, main)
