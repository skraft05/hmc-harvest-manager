#!/usr/bin/env node
/**
 * A basis alone is never a price. A high moisture corn load on a contract whose
 * pricing options have no CME price (cleared, $0 or unset; a set offer needs its
 * set price) is UNPRICED, the same as a load with no contract: no dollars, and
 * out of every payout total. Saved loads are not changed or unfinalized, they
 * are only displayed and totaled as unpriced.
 *
 * The rule (hmcRuleContractPriced, hmcRuleUnpriced) lives in src/cass/hmcRules.cjs
 * and is copied into the shared chunk. calculateLoad is wrapped there, so every
 * screen that figures a load (Load audit, Settlements, load sheets, Dairy
 * Analytics-facing math) gets the unpriced result; this script then makes the
 * screens that decide "unpriced" for themselves honor it.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run the audit patch scripts first, then this one.
 *
 *   node scripts/patch-main-hmc-unpriced.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')
const require = createRequire(import.meta.url)
const rules = require('../src/cass/hmcRules.cjs')

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')
const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
if (!chunkName) throw new Error('main bundle does not import the shared chunk')
const chunkPath = path.join(dist, 'assets', chunkName)
let chunk = fs.readFileSync(chunkPath, 'utf8')

const changes = []

// `done` is text that shows the change is in even after a later patch script rewrote it.
function once(label, text, from, to, file, done) {
  if (text.includes(to) || (done && text.includes(done))) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}

const START = '/*hmc-rules:start*/'
const END = '/*hmc-rules:end*/'
if (!chunk.includes(START)) throw new Error('run patch-main-audit-fixes.mjs first')
{
  const block = `${START}${rules.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n')}${END}`
  const next = chunk.slice(0, chunk.indexOf(START)) + block + chunk.slice(chunk.indexOf(END) + END.length)
  changes.push(next === chunk ? 'already applied: shared rule functions' : 'patched: shared rule functions (refreshed)')
  chunk = next
}

chunk = once(
  'calculateLoad returns an unpriced load when no option has a CME price',
  chunk,
  `${END}function de(e){let t=oe(e.testedMoisture)`,
  `${END}function de(e){let r=hmcRuleCalc(e);return Array.isArray(e.tranches)&&!hmcRuleContractPriced({tranches:e.tranches})?hmcRuleUnpriced(r):r}function hmcRuleCalc(e){let t=oe(e.testedMoisture)`,
  chunkName,
)
chunk = once(
  'load sheet header says UNPRICED without a CME price',
  chunk,
  'Contract $/bu: ${t?T(i):`UNPRICED`}',
  'Contract $/bu: ${t&&hmcRuleContractPriced(t)?T(i):`UNPRICED`}',
  chunkName,
)

chunk = once(
  'Dairy Analytics leaves the loads of a contract with no CME price out',
  chunk,
  'let e=n.filter(e=>e.growerId===c.id&&e.contractId===t.id),l=Ft(e,t,i,r.fees)',
  'let e=hmcRuleContractPriced(t)?n.filter(e=>e.growerId===c.id&&e.contractId===t.id):[],l=Ft(e,t,i,r.fees)',
  chunkName,
)
chunk = once(
  'Dairy Analytics rows never carry a price made of a basis alone',
  chunk,
  'let n=Number(e.percentOfTons)||0,i=xe(e),d=Mt(i)',
  'let n=Number(e.percentOfTons)||0,i=hmcRuleTranchePriced(e)?xe(e):0,d=Mt(i)',
  chunkName,
)
chunk = once(
  'contract price text says UNPRICED without a CME price',
  chunk,
  'function Mn(e){return e.tranches.map(e=>{let t=xe(e);return`${e.label||e.option}: $${t.toFixed(2)}/bu`}).join(` · `)}',
  'function Mn(e){return e.tranches.map(e=>{let t=xe(e);return`${e.label||e.option}: ${hmcRuleTranchePriced(e)?`$${t.toFixed(2)}/bu`:`UNPRICED`}`}).join(` · `)}',
  chunkName,
)
chunk = once(
  'settlement sheet prices never come from a basis alone',
  chunk,
  'ee=d.map(e=>({weight:e.tranche.percentOfTons||1/Math.max(d.length,1),cme:e.tranche.option===`opt7_set_offer`?e.tranche.setPricePerBu:e.tranche.cmePrice,basis:e.tranche.option===`opt7_set_offer`?0:e.tranche.basis}))',
  'ee=d.map(e=>({weight:e.tranche.percentOfTons||1/Math.max(d.length,1),cme:hmcRuleTranchePriced(e.tranche)?e.tranche.option===`opt7_set_offer`?e.tranche.setPricePerBu:e.tranche.cmePrice:0,basis:hmcRuleTranchePriced(e.tranche)&&e.tranche.option!==`opt7_set_offer`?e.tranche.basis:0}))',
  chunkName,
  'e.tranche.setPricePerBu:e.tranche.cmePrice:0,basis:hmcRuleTranchePriced(e.tranche)',
)
chunk = once(
  'settlement sheet banner says UNPRICED without a CME price',
  chunk,
  '${P(D(c),{className:`banner`})}',
  '${P(D(c)+(t.some(e=>!hmcRuleContractPriced(e))?` — UNPRICED`:``),{className:`banner`})}',
  chunkName,
)

const edits = [
  ['Load audit row is unpriced without a CME price', 'return{load:n,unpriced:!i,growerName:', 'return{load:n,unpriced:!i||c.unpriced,growerName:'],
  ['Load audit totals leave out the fees of unpriced loads', 'e.padDock+=t.padFee,e.pullOut+=t.pullFee', 'e.padDock+=t.unpriced?0:t.padFee,e.pullOut+=t.unpriced?0:t.pullFee'],
  ['HMC recent loads show UNPRICED $/bu', '(0,X.jsx)(`td`,{children:n?q(i.blendedPricePerBu):', '(0,X.jsx)(`td`,{children:n&&!i.unpriced?q(i.blendedPricePerBu):'],
  ['HMC recent loads show no CCA when unpriced', '(0,X.jsx)(`td`,{children:n?q(i.coloradoCornAssessment):`—`})', '(0,X.jsx)(`td`,{children:n&&!i.unpriced?q(i.coloradoCornAssessment):`—`})'],
  ['HMC recent loads show no net when unpriced', '(0,X.jsx)(`td`,{children:n?q(i.netPayout):`—`})', '(0,X.jsx)(`td`,{children:n&&!i.unpriced?q(i.netPayout):`—`})'],
  [
    'Settlements banner names both unpriced reasons',
    ' unpriced load${V.unpriced===1?``:`s`} (no contract) not in the dollars`',
    ' unpriced load${V.unpriced===1?``:`s`} (no contract or no CME price) not in the dollars`',
  ],
  [
    'HMC entry shows UNPRICED for the contract price',
    '(0,X.jsx)(`div`,{className:`value`,children:q(B?.tranches?.length?G.blendedPricePerBu:ee)}),(0,X.jsxs)(`div`,{className:`hint`,children:[B?.name||`No contract`,',
    '(0,X.jsx)(`div`,{className:`value`,children:G.unpriced?`UNPRICED`:q(B?.tranches?.length?G.blendedPricePerBu:ee)}),(0,X.jsxs)(`div`,{className:`hint`,children:[B?.name||`No contract`,',
  ],
  ['Contract list says price TBD without a CME price', 'a=r>0?q(r)+`/bu`:`price TBD`', 'a=r>0&&(e.option===`opt7_set_offer`?e.setPricePerBu>0:e.cmePrice>0)?q(r)+`/bu`:`price TBD`'],
  [
    'Contract editor shows a total only with a CME price',
    '}),n>0?(0,X.jsxs)(`p`,{className:`muted`,style:{marginBottom:0},children:[`= `,q(n),',
    '}),n>0&&(e.option===`opt7_set_offer`?e.setPricePerBu>0:e.cmePrice>0)?(0,X.jsxs)(`p`,{className:`muted`,style:{marginBottom:0},children:[`= `,q(n),',
  ],
  ['HMC entry preview shows UNPRICED net', '(0,X.jsx)(`div`,{className:`value`,children:q(G.netPayout)})', '(0,X.jsx)(`div`,{className:`value`,children:G.unpriced?`UNPRICED`:q(G.netPayout)})'],
  ['HMC entry preview explains UNPRICED', '(0,X.jsxs)(`div`,{className:`hint`,children:[`Gross `,q(G.grossPayout),` after CCA`]})', '(0,X.jsxs)(`div`,{className:`hint`,children:[G.unpriced?`No CME price on the contract`:[`Gross `,q(G.grossPayout),` after CCA`]]})', 'children:[G.unpriced?`No CME price on the contract`:[`Gross `,q(G.grossPayout),'],
  ['Load editor preview shows UNPRICED net', '(0,X.jsxs)(`div`,{className:`hint`,children:[q(P.netPayout),` net`]})', '(0,X.jsxs)(`div`,{className:`hint`,children:[P.unpriced?`UNPRICED`:q(P.netPayout),P.unpriced?` (no CME price)`:` net`]})'],
]
for (const [label, from, to, done] of edits) main = once(label, main, from, to, mainName, done)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
