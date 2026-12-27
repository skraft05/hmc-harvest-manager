#!/usr/bin/env node
/**
 * Keeps the HMC "New load" form on the Harvest Day screen (ticket, field,
 * moisture, bushel weight, trucking, GAC pending/bridge, sample label) on screen
 * and saving when the main store has no growers. The stock screen swapped the
 * whole form for one banner, so a computer with an empty grower list showed no
 * place to type anything.
 *
 * The form now always renders. With a grower and an active contract chosen,
 * Save works exactly as before. With none, Save parks the load in the
 * "Needs grower / field" list (window.HmcCass.holdHmcLoad) so it stays out of
 * settlements, exports, Audit all, and Math Check until the office assigns a
 * grower. This also replaces the earlier banner and disabled-Save version of
 * this patch.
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

const BANNER_V1 =
  '(0,X.jsx)(`div`,{className:`panel panel-pad banner warn`,"data-hmc-no-growers":`1`,children:`No grower is set up on this computer yet. You can fill in the load below; Save turns on once a grower with an active contract is added (Growers tab, or import harvest data).`})'
const HINT_V1 =
  '!z||!B?(0,X.jsx)(`p`,{className:`muted`,"data-hmc-save-off":`1`,style:{marginTop:12},children:`Save is off until a grower with an active contract is chosen above.`}):null,'
const HINT_V2 =
  '!z||!B?(0,X.jsx)(`p`,{className:`muted`,"data-hmc-held-hint":`1`,style:{marginTop:12},children:`No grower or contract is chosen, so Save keeps this load under Needs grower / field until the office assigns one.`}):null,'

const HEAD_STOCK = 'e.length?(0,X.jsxs)(X.Fragment,{children:[(0,X.jsx)(`div`,{className:`grower-picker`,'
const HEAD_OPEN = '(0,X.jsxs)(X.Fragment,{children:[(0,X.jsx)(`div`,{className:`grower-picker`,'
const TAIL_STOCK =
  '`No loads for this grower yet.`})]})]})]}):(0,X.jsx)(`div`,{className:`panel panel-pad banner warn`,children:`Add a grower or import harvest data first — then log loads here.`})]})}function os('
const TAIL_OPEN = '`No loads for this grower yet.`})]})]})]})]})}function os('

/** Replace `from` with `to`; accept `done` as already patched. Each form must match once. */
function swap(label, text, done, from, to) {
  if (text.includes(done)) {
    console.log(`${label}: already patched`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${mainName}, found ${count}`)
  console.log(`${label}: patched`)
  return text.replace(from, () => to)
}

// Form always shown: drop the stock gate (head and tail) and the v1 banner.
if (main.includes(HEAD_STOCK)) {
  main = main.replace(HEAD_STOCK, () => HEAD_OPEN)
  console.log('harvest form gate (head): removed')
} else if (main.includes(`e.length?null:${BANNER_V1},`)) {
  main = main.replace(`e.length?null:${BANNER_V1},`, () => '')
  console.log('no-growers banner: removed')
} else if (main.includes(HEAD_OPEN)) {
  console.log('harvest form gate (head): already patched')
} else {
  throw new Error(`harvest form head not found in ${mainName}`)
}
if (main.includes(TAIL_STOCK)) {
  main = main.replace(TAIL_STOCK, () => TAIL_OPEN)
  console.log('harvest form gate (tail): removed')
} else if (main.includes(TAIL_OPEN)) {
  console.log('harvest form gate (tail): already patched')
} else {
  throw new Error(`harvest form tail not found in ${mainName}`)
}

// Hint above Save.
if (main.includes(HINT_V1)) {
  main = main.replace(HINT_V1, () => HINT_V2)
  console.log('save hint: replaced')
} else {
  main = swap(
    'save hint',
    main,
    'data-hmc-held-hint',
    '(0,X.jsxs)(`div`,{className:`btn-row`,children:[(0,X.jsx)(`button`,{type:`button`,className:`btn btn-primary`,disabled:',
    `${HINT_V2}(0,X.jsxs)(\`div\`,{className:\`btn-row\`,children:[(0,X.jsx)(\`button\`,{type:\`button\`,className:\`btn btn-primary\`,disabled:`,
  )
}

// Save button: always on once there is a ticket, moisture, and bushel weight.
main = swap(
  'Save button always enabled',
  main,
  // patch-main-repeated-tickets.mjs and patch-main-load-entry.mjs change what comes before this.
  '?`Save load`:`Save as Needs grower / field`',
  'disabled:!ne||!z||!B||!!W,onClick:me,children:`Save load`',
  'disabled:!ne||!!W,onClick:me,children:z&&B?`Save load`:`Save as Needs grower / field`',
)
main = swap(
  'Save handler no longer needs a grower',
  main,
  'function me(){if(!ne)return;',
  'function me(){if(!z||!B||!ne)return;',
  'function me(){if(!ne)return;',
)
main = swap(
  'Save parks a load that has no grower or contract',
  main,
  'window.HmcCass.holdHmcLoad',
  'i=a(_n(z,B.id,{',
  'i=(z&&B?a:window.HmcCass.holdHmcLoad)(_n(z&&B?z:``,z&&B?B.id:``,{',
)
main = swap(
  'Saved message names the flag',
  main,
  'S((z&&B?`Saved ticket ${c}`:`Saved ticket ${c} under Needs grower / field`)',
  'S(`Saved ticket ${c}`+(__tn.fromLb?',
  'S((z&&B?`Saved ticket ${c}`:`Saved ticket ${c} under Needs grower / field`)+(__tn.fromLb?',
)
main = swap(
  'Saving with a grower clears a parked copy of the ticket',
  main,
  'window.HmcCass?.dropHeldTicket',
  'let o=mt(s,y.ticketNumber);o&&u(o.id,`applied`);',
  'z&&B&&window.HmcCass?.dropHeldTicket?.(`hmc`,y.ticketNumber.trim());let o=mt(s,y.ticketNumber);o&&u(o.id,`applied`);',
)

fs.writeFileSync(mainPath, main)
