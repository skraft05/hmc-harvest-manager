#!/usr/bin/env node
/**
 * Adds the Math Check page to the built main window: the "Math Check" sidebar
 * entry (between Export and Season Archive), scale-house access, and the route to
 * the CASS-bundle screen (src/cass/mathCheck.jsx).
 *
 * Earlier versions also let high moisture corn math use a formula changed on one
 * computer. This takes those hooks out, so calculateLoad has only the standard
 * formulas.
 *
 * Same method as the other patch scripts: exact-text replacements, each must match
 * once, safe to run again.  Usage: node scripts/patch-main-math-check.mjs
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
const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
if (!chunkName) throw new Error('main bundle does not import the shared chunk')
const chunkPath = path.join(dist, 'assets', chunkName)
let chunk = fs.readFileSync(chunkPath, 'utf8')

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

main = once('sidebar', main, '{id:`mathcheck`', '{id:`export`,label:`Export`},{id:`archive`', '{id:`export`,label:`Export`},{id:`mathcheck`,label:`Math Check`},{id:`archive`', mainName)
main = once('scale-house access', main, '`auditall`,`mathcheck`', '`audit`,`auditall`,', '`audit`,`auditall`,`mathcheck`,', mainName)
main = once(
  'route',
  main,
  'e===`mathcheck`&&',
  'e===`auditall`&&__cass&&__cass.AuditAll?(0,X.jsx)(__cass.AuditAll,{}):null,',
  'e===`auditall`&&__cass&&__cass.AuditAll?(0,X.jsx)(__cass.AuditAll,{}):null,e===`mathcheck`&&__cass&&__cass.MathCheck?(0,X.jsx)(__cass.MathCheck,{}):null,',
  mainName,
)
/** Takes out an edit an earlier version of this script (or patch-main-multi-state-checkoff.mjs) made. */
function undo(label, text, from, to, file) {
  const count = text.split(from).length - 1
  if (count > 1) throw new Error(`${label}: expected at most one match in ${file}, found ${count}`)
  console.log(`${label}: ${count ? 'removed' : 'not there'}`)
  return count ? text.replace(from, () => to) : text
}

main = undo(
  'health check wrapper for changed formulas',
  main,
  'let e=(window.HmcCass?.formulas?.stock||(e=>e()))(()=>L({testedBushelWeight:53.6,testedMoisture:24.7,foreignMaterial:.3,deliveredTons:32.09})),',
  'let e=L({testedBushelWeight:53.6,testedMoisture:24.7,foreignMaterial:.3,deliveredTons:32.09}),',
  mainName,
)
chunk = undo('shrink factor hook', chunk, 'o=hmcFormulaFx(`shrinkFactor`,{moisture:t},()=>ue(t))', 'o=ue(t)', chunkName)
chunk = undo('corrected tons hook', chunk, 'c=hmcFormulaFx(`correctedTons`,{deliveredTons:e.deliveredTons,shrinkFactor:o},()=>e.deliveredTons*o)', 'c=e.deliveredTons*o', chunkName)
chunk = undo('corrected bushels hook', chunk, 'l=hmcFormulaFx(`correctedBushels`,{correctedTons:c},()=>c*te)', 'l=c*te', chunkName)
chunk = undo('assessment hook', chunk, 'f=hmcFormulaFx(`coloradoCornAssessment`,{correctedBushels:l},()=>l*ne)', 'f=l*ne', chunkName)
chunk = undo(
  'state assessment hook',
  chunk,
  'f=hmcFormulaFx(`coloradoCornAssessment`,{correctedBushels:l},()=>hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d))',
  'f=hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d)',
  chunkName,
)
chunk = undo(
  'changed formula lookup',
  chunk,
  'function hmcFormulaFx(e,t,n){let r=typeof globalThis<`u`&&globalThis.HmcCass&&globalThis.HmcCass.formulas;return r&&r.apply?r.apply(`hmc`,e,t,n):n()}',
  '',
  chunkName,
)
if (main.includes('HmcCass?.formulas') || chunk.includes('hmcFormulaFx')) throw new Error('a changed-formula hook is still in the built window')

fs.writeFileSync(mainPath, main)
fs.writeFileSync(chunkPath, chunk)
