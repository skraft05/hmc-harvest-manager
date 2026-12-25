#!/usr/bin/env node
/**
 * Applies the four HMC pay-rule fixes to the shipped main-window files
 * (dist/assets/main-*.js and the shared jsx-runtime-*.js chunk). The files are
 * minified, so each change is an exact-text replacement. Safe to run again, and
 * run it again after a merge conflict in either file (take the other side
 * first). The rules themselves live in src/cass/hmcRules.cjs; their source
 * text is copied into the chunk, so the screens and the audit run the same code.
 *
 *   node scripts/patch-main-audit-fixes.mjs
 *
 * Rules: every pricing option pays its share of a load; a pad dock per-ton rate
 * charges rate x that load's tons; a fee saved on a load is charged when the
 * rate is $0; moisture and foreign material are percents exactly as typed.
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

/* ------------------------------ shared chunk ------------------------------ */

const START = '/*hmc-rules:start*/'
const END = '/*hmc-rules:end*/'
const block = `${START}${rules.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n')}${END}`

if (chunk.includes(START)) {
  const before = chunk.slice(0, chunk.indexOf(START))
  const after = chunk.slice(chunk.indexOf(END) + END.length)
  const next = before + block + after
  changes.push(next === chunk ? 'already applied: shared rule functions' : 'patched: shared rule functions (refreshed)')
  chunk = next
} else {
  const anchor = 'function de(e){let t=oe(e.testedMoisture)'
  if (chunk.split(anchor).length !== 2) throw new Error('calculateLoad not found in the shared chunk')
  chunk = chunk.replace(anchor, () => `${block}${anchor}`)
  changes.push('patched: shared rule functions')
}

chunk = once(
  'moisture and FM entries are percents',
  chunk,
  'function oe(e){return!Number.isFinite(e)||e===0?0:e>1?e/100:e}function w(e){return!Number.isFinite(e)||e===0?0:e>1?e/100:e}',
  'function oe(e){return hmcRuleEntryFraction(e)}function w(e){return hmcRuleEntryFraction(e)}',
  chunkName,
)
chunk = once(
  'calculateLoad splits a load across pricing options',
  chunk,
  'm=p+f;return{moisture:t,',
  'm=p+f,hmcRuleX=hmcRuleBlend(e.tranches,e.contractPricePerBu,l,d,f);return{moisture:t,',
  chunkName,
  'hmcRuleX=hmcRuleBlend(e.tranches,e.contractPricePerBu,l,d',
)
chunk = once(
  'calculateLoad returns split pay',
  chunk,
  'grossPayout:p,netPayout:m,statusLabel:u.statusLabel',
  'grossPayout:hmcRuleX.gross,netPayout:hmcRuleX.net,blendedPricePerBu:hmcRuleX.price,tranchePayouts:hmcRuleX.rows,statusLabel:u.statusLabel',
  chunkName,
)
chunk = once(
  'Dairy Analytics pad dock',
  chunk,
  '{let e=Number(r.padDockPerLoad)||Number(r.padDockPerTon)||0,t=Math.round(Math.max(0,e)*100)/100;u+=e>0?t:Number(p.padDockFee)||0}',
  '{u+=hmcRulePadDock(p,r)}',
  chunkName,
)
chunk = once(
  'Dairy Analytics pull-out',
  chunk,
  '{let e=Math.round(Math.max(0,Number(r.pullOutPerLoad)||0)*100)/100;d+=(Number(r.pullOutPerLoad)||0)>0?e:Number(p.pullOutFee)||0}',
  '{d+=hmcRulePullOut(p,r)}',
  chunkName,
)
chunk = once(
  'fees keep the pad dock per-ton rate',
  chunk,
  'return{padDockPerLoad:Number.isFinite(n)?n:0,pullOutPerLoad:Number.isFinite(Number(t.pullOutPerLoad))?Number(t.pullOutPerLoad):0}',
  'return{padDockPerLoad:Number.isFinite(n)?n:0,padDockRatePerTon:Math.max(0,Number(t.padDockRatePerTon)||0),pullOutPerLoad:Number.isFinite(Number(t.pullOutPerLoad))?Number(t.pullOutPerLoad):0}',
  chunkName,
)
chunk = once('fee defaults', chunk, '_t={padDockPerLoad:0,pullOutPerLoad:0}', '_t={padDockPerLoad:0,padDockRatePerTon:0,pullOutPerLoad:0}', chunkName)

if (!chunk.includes('hmcRulePadDock as hmcRulePad')) {
  const exportAt = chunk.lastIndexOf('export{')
  const closeAt = chunk.indexOf('}', exportAt)
  if (exportAt < 0 || closeAt < 0) throw new Error('shared chunk has no export list')
  chunk = `${chunk.slice(0, closeAt)},hmcRulePadDock as hmcRulePad,hmcRulePullOut as hmcRulePull,hmcRulePercentCell as hmcRulePct${chunk.slice(closeAt)}`
  changes.push('patched: shared chunk exports')
} else {
  changes.push('already applied: shared chunk exports')
}

/* ------------------------------- main bundle ------------------------------ */

if (!main.includes('hmcRulePad as __hrPad')) {
  const importAt = main.indexOf(`}from"./${chunkName}"`)
  if (importAt < 0) throw new Error('main import of the shared chunk not found')
  main = `${main.slice(0, importAt)},hmcRulePad as __hrPad,hmcRulePull as __hrPull,hmcRulePct as __hrPct${main.slice(importAt)}`
  changes.push('patched: main imports')
} else {
  changes.push('already applied: main imports')
}

const PAD_LABEL = (v) => `(${v}.padDockPerLoad>0||!(${v}.padDockRatePerTon>0)?q(${v}.padDockPerLoad)+\`/load\`:q(${v}.padDockRatePerTon)+\`/ton\`)`

const edits = [
  ['Load audit fee rates', 's={padDockPerLoad:Number(o?.padDockPerLoad)||Number(o?.padDockPerTon)||0,pullOutPerLoad:Number(o?.pullOutPerLoad)||0}', 's={padDockPerLoad:Number(o?.padDockPerLoad)||Number(o?.padDockPerTon)||0,padDockRatePerTon:Number(o?.padDockRatePerTon)||0,pullOutPerLoad:Number(o?.pullOutPerLoad)||0}'],
  [
    'Load audit splits each load across pricing options and charges fees the shared way',
    'contractPricePerBu:o||void 0,moistureBands:a}),l=Jr(n),u=Yr(n);return{load:n,growerName:r?.name??`Unknown grower`,contractName:i?.name??`—`,fieldLabel:qr(n,t),price:o,result:c,padOn:l,pullOn:u,padFee:l?Mt(s.padDockPerLoad):0,pullFee:u?Nt(s.pullOutPerLoad):0}',
    'contractPricePerBu:o||void 0,tranches:i?.tranches,moistureBands:a}),l=Jr(n),u=Yr(n);return{load:n,growerName:r?.name??`Unknown grower`,contractName:i?.name??`—`,fieldLabel:qr(n,t),price:c.blendedPricePerBu,result:c,padOn:l,pullOn:u,padFee:l?__hrPad(n,s):0,pullFee:u?__hrPull(n,s):0}',
    ',fieldLabel:qr(n,t),price:c.blendedPricePerBu,result:c,padOn:l,pullOn:u,padFee:l?__hrPad(n,s):0,pullFee:u?__hrPull(n,s):0}',
  ],
  ['Load audit refreshes on the per-ton rate', 'a,s.padDockPerLoad,s.pullOutPerLoad]', 'a,s.padDockPerLoad,s.padDockRatePerTon,s.pullOutPerLoad]'],
  [
    'Load audit pad and pull-out checkboxes',
    'function A(e,t){let n=t?Mt(s.padDockPerLoad):0;i(e.id,{padDockApplied:t,padDockFee:n})}function j(e,t){let n=t?Nt(s.pullOutPerLoad):0;i(e.id,{pullOutApplied:t,pullOutFee:n})}',
    'function A(e,t){let n=t?__hrPad({deliveredTons:e.deliveredTons,padDockFee:0},s):0;i(e.id,{padDockApplied:t,padDockFee:n})}function j(e,t){let n=t?__hrPull({pullOutFee:0},s):0;i(e.id,{pullOutApplied:t,pullOutFee:n})}',
  ],
  ['Load audit pad column title', 'title:`Pad dock ${q(s.padDockPerLoad)}/load`', 'title:`Pad dock ${' + PAD_LABEL('s') + '}`'],
  ['Load audit fee note', '`Fee rates (admin → Pricing Rules): pad`,` `,q(s.padDockPerLoad),`/load · pull-out`,', `\`Fee rates (admin → Pricing Rules): pad\`,\` \`,${PAD_LABEL('s')},\` · pull-out\`,`],
  [
    'Load audit contract price column',
    '(0,X.jsx)(`td`,{children:q(e.price)})',
    '(0,X.jsx)(`td`,{title:e.result.tranchePayouts?.length>1?e.result.tranchePayouts.map(t=>`${Math.round(t.share*100)}% × ${q(t.price)}`).join(` + `):void 0,children:q(e.price)})',
    '(0,X.jsx)(`td`,{title:e.result.tranchePayouts?.length>1?e.result.tranchePayouts.map(t=>`${Math.round(t.share*100)}% × ${q(t.price)}`).join(` + `):void 0,childre',
  ],
  ['Load audit CSV foreign material', 'r=t.load.foreignMaterial>1?t.load.foreignMaterial:t.load.foreignMaterial*100', 'r=Number(t.load.foreignMaterial)||0'],
  ['Load editor fee rates', 'c={padDockPerLoad:Number(s?.padDockPerLoad)||Number(s?.padDockPerTon)||0,pullOutPerLoad:Number(s?.pullOutPerLoad)||0}', 'c={padDockPerLoad:Number(s?.padDockPerLoad)||Number(s?.padDockPerTon)||0,padDockRatePerTon:Number(s?.padDockRatePerTon)||0,pullOutPerLoad:Number(s?.pullOutPerLoad)||0}'],
  [
    'Load editor fees',
    'M=h.padDockApplied?Mt(c.padDockPerLoad):0,N=h.pullOutApplied?Nt(c.pullOutPerLoad):0',
    'M=h.padDockApplied?__hrPad({deliveredTons:j,padDockFee:e.padDockFee},c):0,N=h.pullOutApplied?__hrPull({pullOutFee:e.pullOutFee},c):0',
  ],
  ['Load editor pad dock label', '`Apply pad dock (`,q(c.padDockPerLoad),`/load)`,', `\`Apply pad dock (\`,${PAD_LABEL('c')},\`)\`,`],
  ['Load editor preview splits options', 'contractPricePerBu:r||void 0,moistureBands:o})},[h,S,k,o,j])', 'contractPricePerBu:r||void 0,tranches:S?.tranches,moistureBands:o})},[h,S,k,o,j])'],
  [
    'Load editor moisture hint',
    'Moisture shown as entered (`,h.testedMoisture||`—`,Number(h.testedMoisture)>1?``:h.testedMoisture?` = ${H(Number(h.testedMoisture)||0,1)}`:``,`).`',
    'Moisture is a percent as typed (`,h.testedMoisture||`—`,h.testedMoisture?`%`:``,`).`',
  ],
  ['HMC entry preview splits options', 'contractPricePerBu:ee||void 0,moistureBands:o})},[y,B,ee,ne,o])', 'contractPricePerBu:ee||void 0,tranches:B?.tranches,moistureBands:o})},[y,B,ee,ne,o])'],
  ['HMC entry table splits options', 'contractPricePerBu:r||void 0,moistureBands:o}),a=[e.truckingCompanyName', 'contractPricePerBu:r||void 0,tranches:n?.tranches,moistureBands:o}),a=[e.truckingCompanyName', 'contractPricePerBu:r||void 0,tranches:n?.tranches,moistureBands:o}),'],
  [
    'Scale tons recompute saved fees',
    'padDockFee:n?Mt(i.padDockPerLoad):0,pullOutFee:o?Nt(i.pullOutPerLoad):0',
    'padDockFee:n?__hrPad({deliveredTons:t,padDockFee:e.padDockFee},i):0,pullOutFee:o?__hrPull({pullOutFee:e.pullOutFee},i):0',
  ],
  ['Built-in math check uses percents', 'testedMoisture:.247,foreignMaterial:.003,deliveredTons:32.09', 'testedMoisture:24.7,foreignMaterial:.3,deliveredTons:32.09'],
  ['Excel import keeps a list of skipped rows', 'n=[],r=[],i=[],a=[],o=0;for(let e of t.SheetNames){if(WS.has(e)', 'n=[],r=[],i=[],a=[],o=0,__hrSk=[];for(let e of t.SheetNames){if(WS.has(e)'],
  ['Excel import moisture percent', 'r=XS(a[`F${e+1}`]?.v),o=XS(a[`E${e+1}`]?.v);', 'r=__hrPct(a[`F${e+1}`]),o=XS(a[`E${e+1}`]?.v);'],
  [
    'Excel import range check',
    'let s=r>1?r/100:r;if(s<.1||s>.5||o<40||o>70)continue;',
    'let s=r/100;if(s<.1||s>.5||o<40||o>70){__hrSk.push(`${c.name}, row ${e+1}: skipped. Moisture ${r}% and bushel weight ${o} must be 10-50% and 40-70.`);continue}',
  ],
  ['Excel import foreign material percent', 'foreignMaterial:XS(a[`G${e+1}`]?.v),deliveredTons:n,', 'foreignMaterial:__hrPct(a[`G${e+1}`]),deliveredTons:n,'],
  ['Excel import warnings', 'loadCount:i.length,warnings:a}}function QS', 'loadCount:i.length,warnings:a.concat(__hrSk)}}function QS'],
  [
    'Pricing Rules fee rates',
    'm={padDockPerLoad:Number(t.fees?.padDockPerLoad)||Number(t.fees?.padDockPerTon)||0,pullOutPerLoad:Number(t.fees?.pullOutPerLoad)||0}',
    'm={padDockPerLoad:Number(t.fees?.padDockPerLoad)||Number(t.fees?.padDockPerTon)||0,padDockRatePerTon:Number(t.fees?.padDockRatePerTon)||0,pullOutPerLoad:Number(t.fees?.pullOutPerLoad)||0}',
  ],
  [
    'Pricing Rules pad dock per-ton field',
    '(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Pull-out $/load`})',
    '(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Pad dock $/ton (used only when $/load is 0)`}),(0,X.jsx)(`input`,{type:`number`,step:`0.01`,value:m.padDockRatePerTon,onChange:e=>r({fees:{padDockRatePerTon:Number(e.target.value)||0}})})]}),(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Pull-out $/load`})',
  ],
  [
    'Pricing Rules fee summary',
    '`Current: pad `,q(m.padDockPerLoad),`/load · pull-out`,',
    '`Current: pad `,q(m.padDockPerLoad),`/load`,m.padDockRatePerTon>0?` + ${q(m.padDockRatePerTon)}/ton (when there is no $/load)`:``,` · pull-out`,',
  ],
]

for (const [label, from, to, done] of edits) main = once(label, main, from, to, mainName, done)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
