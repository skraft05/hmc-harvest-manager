#!/usr/bin/env node
/**
 * Adds the Math Check page to the built main window and lets the high moisture
 * corn math honor a formula changed on this computer.
 *
 *  - main bundle: the "Math Check" sidebar entry (between Export and Season Archive), scale-house
 *    access, and the route to the CASS-bundle screen (src/cass/mathCheck.jsx).
 *    The Health check's golden-case test runs on the stock math so a formula
 *    changed on purpose is not reported as the math drifting.
 *  - shared chunk: calculateLoad's shrink factor, corrected tons, corrected
 *    bushels and corn assessment call hmcFormulaFx. With no local change it
 *    returns the original number, so every other install is unchanged.
 *
 * The formulas and the local changes live in src/cass (mathFormulas.cjs, saved in
 * this install's own CASS data). window.HmcCass.formulas hands them to the chunk.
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
main = once(
  'health check golden case runs on the stock math',
  main,
  'window.HmcCass?.formulas?.stock',
  'let e=L({testedBushelWeight:53.6,testedMoisture:24.7,foreignMaterial:.3,deliveredTons:32.09}),',
  'let e=(window.HmcCass?.formulas?.stock||(e=>e()))(()=>L({testedBushelWeight:53.6,testedMoisture:24.7,foreignMaterial:.3,deliveredTons:32.09})),',
  mainName,
)

chunk = once(
  'calculateLoad asks for a local formula change',
  chunk,
  'function hmcFormulaFx(',
  'function fe(e){return e/56/x*2e3*x}',
  'function hmcFormulaFx(e,t,n){let r=typeof globalThis<`u`&&globalThis.HmcCass&&globalThis.HmcCass.formulas;return r&&r.apply?r.apply(`hmc`,e,t,n):n()}function fe(e){return e/56/x*2e3*x}',
  chunkName,
)
chunk = once(
  'shrink factor, corrected tons, corrected bushels and assessment use it',
  chunk,
  'a=1-t,o=hmcFormulaFx(`shrinkFactor`',
  'a=1-t,o=ue(t),s=le(e.testedBushelWeight,t,r),c=e.deliveredTons*o,l=c*te,u=ce(i,e.moistureBands),d=l*u.payout,f=l*ne,',
  'a=1-t,o=hmcFormulaFx(`shrinkFactor`,{moisture:t},()=>ue(t)),s=le(e.testedBushelWeight,t,r),c=hmcFormulaFx(`correctedTons`,{deliveredTons:e.deliveredTons,shrinkFactor:o},()=>e.deliveredTons*o),l=hmcFormulaFx(`correctedBushels`,{correctedTons:c},()=>c*te),u=ce(i,e.moistureBands),d=l*u.payout,f=hmcFormulaFx(`coloradoCornAssessment`,{correctedBushels:l},()=>l*ne),',
  chunkName,
)

fs.writeFileSync(mainPath, main)
fs.writeFileSync(chunkPath, chunk)
