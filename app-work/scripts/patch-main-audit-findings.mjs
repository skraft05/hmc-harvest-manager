#!/usr/bin/env node
/**
 * Applies the five audit-finding rules to the shipped main-window files
 * (dist/assets/main-*.js and the shared jsx-runtime-*.js chunk). Same method as
 * patch-main-audit-fixes.mjs: exact-text replacements, each must match once, safe
 * to run again. Run patch-main-audit-fixes.mjs first, then this one. The rules
 * live in src/cass/hmcRules.cjs and are copied into the chunk as source text.
 *
 *   node scripts/patch-main-audit-findings.mjs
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
const block = `${START}${rules.SHARED_FUNCTIONS.map((fn) => fn.toString()).join('\n')}${END}`
{
  const next = chunk.slice(0, chunk.indexOf(START)) + block + chunk.slice(chunk.indexOf(END) + END.length)
  changes.push(next === chunk ? 'already applied: shared rule functions' : 'patched: shared rule functions (refreshed)')
  chunk = next
}

/** Export `name` from the shared chunk and import it into main as `alias`. */
function share(name, alias) {
  if (!chunk.includes(`${name} as ${alias.replace('__', 'hmcShared_')}`)) {
    const exportAt = chunk.lastIndexOf('export{')
    const closeAt = chunk.indexOf('}', exportAt)
    if (exportAt < 0 || closeAt < 0) throw new Error('shared chunk has no export list')
    chunk = `${chunk.slice(0, closeAt)},${name} as ${alias.replace('__', 'hmcShared_')}${chunk.slice(closeAt)}`
    changes.push(`patched: chunk exports ${name}`)
  }
  if (!main.includes(`${alias.replace('__', 'hmcShared_')} as ${alias}`)) {
    const importAt = main.indexOf(`}from"./${chunkName}"`)
    if (importAt < 0) throw new Error('main import of the shared chunk not found')
    main = `${main.slice(0, importAt)},${alias.replace('__', 'hmcShared_')} as ${alias}${main.slice(importAt)}`
    changes.push(`patched: main imports ${name}`)
  }
}

const mainEdits = []
const edit = (label, from, to, done) => mainEdits.push([label, from, to, done])

/* ----------------------- rule 1: corrected bushel weight ---------------------- */

chunk = once(
  'corrected bushel weight = BW + slope x (moisture % - 15.5)',
  chunk,
  'function le(e,t,n=S){let r=t-ee;return r===0?e:e+n/r}',
  'function le(e,t,n=S){return hmcRuleCorrectedBushelWeight(e,t,n)}',
  chunkName,
)

/* ------------------------- rule 2: a missing contract is unpriced ------------------------- */

chunk = once(
  'Dairy Analytics prices only loads on the contract picked',
  chunk,
  'let e=n.filter(e=>e.growerId===c.id&&(!e.contractId||e.contractId===t.id))',
  'let e=n.filter(e=>e.growerId===c.id&&e.contractId===t.id)',
  chunkName,
  'n.filter(e=>e.growerId===c.id&&e.contractId===t.id)',
)

edit(
  'Load audit: no fallback to the first contract; the load is unpriced',
  'i=t.find(e=>e.id===n.contractId)??t.find(e=>e.growerId===n.growerId),o=i?.tranches?.[0]?ae(i.tranches[0]):0,c=L({',
  'i=t.find(e=>e.id===n.contractId&&e.growerId===n.growerId)??null,o=i?.tranches?.[0]?ae(i.tranches[0]):0,c0=L({',
  ',o=i?.tranches?.[0]?ae(i.tranches[0]):0,c0=L({',
)
edit(
  'Load audit: unpriced result',
  'tranches:i?.tranches,moistureBands:a}),l=Jr(n),u=Yr(n);return{load:n,growerName:r?.name??`Unknown grower`,contractName:i?.name??`—`,fieldLabel:qr(n,t),price:c.blendedPricePerBu,result:c,',
  'tranches:i?.tranches,moistureBands:a}),c=i?c0:{...c0,grossPayout:0,netPayout:0,premiumPerLoad:0,coloradoCornAssessment:0,blendedPricePerBu:0,tranchePayouts:[]},l=Jr(n),u=Yr(n);return{load:n,unpriced:!i,growerName:r?.name??`Unknown grower`,contractName:i?.name??(n.contractId?`Missing contract`:`No contract`),fieldLabel:qr(n,t),price:c.blendedPricePerBu,result:c,',
  'tranches:i?.tranches,moistureBands:a}),c=i?c0:{...c0,grossPayout:0,netPayout:0,premiumPerLoad:0,coloradoCornAssessment:0,blendedPricePerBu:0,tranchePayouts:[]},',
)
edit(
  'Load audit: UNPRICED in the price and net cells',
  'children:q(e.price)}),(0,X.jsx)(`td`,{children:q(e.result.coloradoCornAssessment)}),(0,X.jsx)(`td`,{children:q(e.result.netPayout)})',
  'children:e.unpriced?(0,X.jsx)(`span`,{className:`badge warn`,children:`UNPRICED`}):q(e.price)}),(0,X.jsx)(`td`,{children:e.unpriced?`—`:q(e.result.coloradoCornAssessment)}),(0,X.jsx)(`td`,{children:e.unpriced?`—`:q(e.result.netPayout)})',
  '`UNPRICED`}):q(e.price)}),(0,X.jsx)(`td`,{children:e.unpriced?`—`:q(e.result.coloradoCornAssessment)}),',
)
edit(
  'Load audit CSV: unpriced loads',
  't.result.premiumPerLoad.toFixed(2),t.price.toFixed(2),t.result.coloradoCornAssessment.toFixed(2),t.result.netPayout.toFixed(2),',
  't.unpriced?``:t.result.premiumPerLoad.toFixed(2),t.unpriced?`UNPRICED`:t.price.toFixed(2),t.unpriced?``:t.result.coloradoCornAssessment.toFixed(2),t.unpriced?``:t.result.netPayout.toFixed(2),',
)
edit(
  'Load editor: no fallback to the first contract',
  'S=x.find(e=>e.id===h.contractId)??x[0]??null,C=S?.fields??[]',
  'S=x.find(e=>e.id===h.contractId)??null,C=S?.fields??[]',
)
edit(
  'Load editor: no preview without a contract',
  'P=(0,J.useMemo)(()=>{if(!k)return null;',
  'P=(0,J.useMemo)(()=>{if(!k||!S)return null;',
)
edit(
  'HMC entry table: loads without a contract are unpriced',
  'n=t.find(t=>t.id===e.contractId)??B,r=n?.tranches[0]?ae(n.tranches[0]):ee,i=L({',
  'n=t.find(t=>t.id===e.contractId&&t.growerId===e.growerId)??null,r=n?.tranches?.[0]?ae(n.tranches[0]):0,i0=L({',
  '??null,e),r=__dc?__dc.contractPrice(n):n?.tranches?.[0]?ae(n.tranches[0]):0,i0=(__dc?__dc.calculate:L)({',
)
edit(
  'HMC entry table: unpriced result',
  'tranches:n?.tranches,moistureBands:o}),a=[e.truckingCompanyName,e.truckNumber].filter(Boolean).join(` · `);',
  'tranches:n?.tranches,moistureBands:o}),i=n?i0:{...i0,grossPayout:0,netPayout:0,premiumPerLoad:0,coloradoCornAssessment:0,blendedPricePerBu:0,tranchePayouts:[]},a=[e.truckingCompanyName,e.truckNumber].filter(Boolean).join(` · `);',
)
edit(
  'HMC entry table: UNPRICED cells',
  '(0,X.jsx)(`td`,{children:q(r)}),(0,X.jsx)(`td`,{children:q(i.coloradoCornAssessment)}),(0,X.jsx)(`td`,{children:q(i.netPayout)})]},e.id)',
  '(0,X.jsx)(`td`,{children:n?q(i.blendedPricePerBu):(0,X.jsx)(`span`,{className:`badge warn`,children:`UNPRICED`})}),(0,X.jsx)(`td`,{children:n?q(i.coloradoCornAssessment):`—`}),(0,X.jsx)(`td`,{children:n?q(i.netPayout):`—`})]},e.id)',
  '?q(i.blendedPricePerBu):(0,X.jsx)(`span`,{className:`badge warn`,children:`UNPRICED`})}),(0,X.jsx)(`td`,{children:n',
)

/* ------------------- rule 3: options must total exactly 100% ------------------- */

share('hmcRuleLoadBlock', '__hrBlock')

edit(
  'a new load cannot be saved on a contract that is not ready',
  '(e(e=>({loads:[...e.loads,{...t,ticketNumber:r}]})),{ok:!0}):{ok:!1,message:`Ticket number is required.`}}',
  '(__m=>__m?{ok:!1,message:__m}:(e(e=>({loads:[...e.loads,{...t,ticketNumber:r}]})),{ok:!0}))(__hrBlock(n().contracts,{...t,ticketNumber:r})):{ok:!1,message:`Ticket number is required.`}}',
)
edit(
  'moving a saved load to another contract needs a ready contract',
  'r={...r,ticketNumber:e}}return e(e=>({loads:e.loads.map(e=>e.id===t?{...e,...r}:e)})),{ok:!0}}',
  'r={...r,ticketNumber:e}}let __cur=n().loads.find(e=>e.id===t);if(__cur&&(__cur.settled||__cur.settledAt))return{ok:!1,message:`Ticket ${__cur.ticketNumber} is settled, so it cannot be changed. Unsettle it in Settlements first.`};if(__cur&&(r.contractId!=null&&r.contractId!==__cur.contractId||r.growerId!=null&&r.growerId!==__cur.growerId)){let e=__hrBlock(n().contracts,{...__cur,...r});if(e)return{ok:!1,message:e}}return e(e=>({loads:e.loads.map(e=>e.id===t?{...e,...r}:e)})),{ok:!0}}',
)

/* ------------------------------------ write ----------------------------------- */

for (const [label, from, to, done] of mainEdits) main = once(label, main, from, to, mainName, done)
fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
