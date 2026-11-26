#!/usr/bin/env node
/**
 * Landowner split on the shipped main-window files (dist/assets/main-*.js and
 * the shared jsx-runtime-*.js chunk). The split is a percent of each payout (net
 * after CCA and fees), per contract, defaulting to the grower's percent. The
 * landowner check is the percent of the payout to the cent and the grower gets
 * the remainder. The rules (hmcRuleLandowner, hmcRuleSplit, hmcRuleReconcile)
 * live in src/cass/hmcRules.cjs, shared with the CASS payout calendar.
 *
 * Same method as the other audit patch scripts: exact-text replacements, each
 * must match once, safe to run again. Run the fixes, findings, everywhere and
 * fees scripts first, then this one.
 *
 *   node scripts/patch-main-audit-landowner.mjs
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

if (!chunk.includes('function hmcLoadFee')) throw new Error('run the fixes, findings, everywhere and fees patch scripts first')

const changes = []

function once(label, text, from, to, file) {
  if (text.includes(to)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}
const inChunk = (label, from, to) => {
  chunk = once(label, chunk, from, to, chunkName)
}
const inMain = (label, from, to) => {
  main = once(label, main, from, to, mainName)
}

function share(name, alias) {
  const exported = alias.replace('__', 'hmcShared_')
  if (!chunk.includes(`${name} as ${exported}`)) {
    const exportAt = chunk.lastIndexOf('export{')
    const closeAt = chunk.indexOf('}', exportAt)
    if (exportAt < 0 || closeAt < 0) throw new Error('shared chunk has no export list')
    chunk = `${chunk.slice(0, closeAt)},${name} as ${exported}${chunk.slice(closeAt)}`
    changes.push(`patched: chunk exports ${name}`)
  }
  if (!main.includes(`${exported} as ${alias}`)) {
    const importAt = main.indexOf(`}from"./${chunkName}"`)
    if (importAt < 0) throw new Error('main import of the shared chunk not found')
    main = `${main.slice(0, importAt)},${exported} as ${alias}${main.slice(importAt)}`
    changes.push(`patched: main imports ${name}`)
  }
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

const SUMMARY =
  "function hmcSplitSummary(e,t,n,f){let cm=new Map(t.map(c=>[c.id,c])),opt={},feeBy={},net=0,fee=0;for(let l of n){let r=Kt(l,cm.get(l.contractId)??null),g=r.unpriced?0:hmcLoadFee(l,f);fee+=g;feeBy[l.contractId]=(feeBy[l.contractId]||0)+g;net+=r.netPayout;let p=r.tranchePayouts||[];for(let i=0;i<p.length;i++){let k=l.contractId+`:`+i;opt[k]=(opt[k]||0)+p[i].share*p[i].net}}let list=t.flatMap(c=>(c.tranches||[]).map((tr,i)=>({contract:c,tranche:tr,index:i,raw:(opt[c.id+`:`+i]||0)-(tr.percentOfTons||0)*(feeBy[c.id]||0)}))),amounts=hmcRuleReconcile(list.map(o=>o.raw)),options=list.map((o,i)=>{let owner=hmcRuleLandowner(o.contract,e),s=hmcRuleSplit(amounts[i],owner);return{contract:o.contract,tranche:o.tranche,index:o.index,owner:owner,amount:s.amount,landowner:s.landowner,grower:s.grower}}),usd=x=>x.toLocaleString(`en-US`,{style:`currency`,currency:`USD`}),byContract=new Map;for(let o of options){if(!o.owner.on||!n.some(l=>l.contractId===o.contract.id))continue;let b=byContract.get(o.contract.id)||{contract:o.contract,owner:o.owner,landowner:0,grower:0};b.landowner=hmcRuleCents(b.landowner+o.landowner);b.grower=hmcRuleCents(b.grower+o.grower);byContract.set(o.contract.id,b)}let blocks=[...byContract.values()];return{net:hmcRuleCents(net-fee),fee:fee,options:options,active:blocks.length>0,missing:blocks.some(b=>b.owner.percentMissing),landownerTotal:hmcRuleCents(options.reduce((a,o)=>a+o.landowner,0)),growerTotal:hmcRuleCents(options.reduce((a,o)=>a+o.grower,0)),names:[...new Set(blocks.map(b=>b.owner.name))],lines:blocks.map(b=>b.owner.percentMissing?`Landowner split is on for ${b.contract.name||`this contract`} but no percent is set. The grower is paid 100%.`:`Landowner check \u2014 ${b.owner.name} \u2014 ${+b.owner.percent.toFixed(2)}%${blocks.length>1?` (${b.contract.name||`contract`})`:``}: ${usd(b.landowner)} \u00b7 grower check: ${usd(b.grower)}`)}}"

inChunk(
  "shared helper: landowner split summary",
  "function hmcLoadFee(e,t){",
  SUMMARY + "function hmcLoadFee(e,t){",
)
share('hmcSplitSummary', '__hrSplit')
share('hmcRuleLandowner', '__hrOwner')
inChunk(
  "settlement sheet works out the split and builds the landowner row",
  "__nf=me(v.net-v.fee),__pr=d.map(t=>me((v.opt[`${t.contract.id}:${t.contract.tranches.indexOf(t.tranche)}`]||0)-(t.tranche.percentOfTons||0)*(v.feeBy[t.contract.id]||0)));__pr.length>1&&(__pr[__pr.length-1]=me(__nf-__pr.slice(0,-1).reduce((a,b)=>a+b,0)));if(!d.length||d.length===1){let t=d[0]?.tranche,n=t?.percentOfTons??1,r=t?.payoutDueDate||``;",
  "__nf=me(v.net-v.fee),__sm=hmcSplitSummary(e,t,_,__ff),__pr=__sm.options.map(o=>o.amount),__sv=o=>o&&o.owner.on?o.owner.percentMissing?`Yes \u2014 percent not set`:`Yes \u2014 ${+o.owner.percent.toFixed(2)}%`:`No`,__or=(o,last)=>`\n      <tr>\n        ${P(`Landowner Check \u2014 ${D(o.owner.name)} \u2014 ${o.owner.percentMissing?`percent not set`:`${+o.owner.percent.toFixed(2)}%`}`,{colspan:2,border:last?`bl bb`:`bl`})}\n        ${P(M(o.landowner),{border:last?`br bb`:`br`,className:`val`})}\n        ${F()}\n        ${P(`Grower + Landowner Checks`,{colspan:2,border:last?`bl bb`:`bl`})}\n        ${P(M(o.amount),{border:last?`br bb`:`br`,className:`val`})}\n      </tr>`;if(!d.length||d.length===1){let t=d[0]?.tranche,n=t?.percentOfTons??1,r=t?.payoutDueDate||``,__so=__sm.options[0],__sl=!!(__so&&__so.owner.on);",
)
inChunk(
  "single-option settlement shows the split and the grower share",
  "        ${P(`Payout Split`,{colspan:2,border:`bl bb`})}\n        ${P(e.landownerSplit?`Yes`:`No`,{border:`br bb`,className:`val`})}\n        ${F()}\n        ${P(`Grower Direct Payment`,{colspan:2,border:`bl bb`})}\n        ${P(M(__nf),{border:`br bb`,className:`val`})}\n      </tr>`}else",
  "        ${P(`Payout Split`,{colspan:2,border:__sl?`bl`:`bl bb`})}\n        ${P(__sv(__so),{border:__sl?`br`:`br bb`,className:`val`})}\n        ${F()}\n        ${P(`Grower Direct Payment`,{colspan:2,border:__sl?`bl`:`bl bb`})}\n        ${P(M(__so?__so.grower:__nf),{border:__sl?`br`:`br bb`,className:`val`})}\n      </tr>${__sl?__or(__so,!0):``}`}else",
)
inChunk(
  "multi-option settlement picks up each option split",
  "o=n===d.length-1;return`",
  "o=n===d.length-1,__o=__sm.options[n],__l=!!(__o&&__o.owner.on),__e=o&&!__l;return`",
)
inChunk(
  "multi-option settlement shows the split, grower share and landowner row",
  "        ${P(`${D(a)} Payout`,{colspan:2,border:o?`bl bb`:`bl`})}\n        ${P(e.landownerSplit?`Yes`:`No`,{border:o?`br bb`:`br`,className:`val`})}\n        ${F()}\n        ${P(`Grower Direct Payment`,{colspan:2,border:o?`bl bb`:`bl`})}\n        ${P(M(i),{border:o?`br bb`:`br`,className:`val`})}\n      </tr>`}).join(``)",
  "        ${P(`${D(a)} Payout`,{colspan:2,border:__e?`bl bb`:`bl`})}\n        ${P(__sv(__o),{border:__e?`br bb`:`br`,className:`val`})}\n        ${F()}\n        ${P(`Grower Direct Payment`,{colspan:2,border:__e?`bl bb`:`bl`})}\n        ${P(M(__o?__o.grower:i),{border:__e?`br bb`:`br`,className:`val`})}\n      </tr>${__l?__or(__o,o):``}`}).join(``)",
)
inChunk(
  "settlement totals show the landowner and grower checks",
  "`Grower Payout after Pad Dock and Pull-out`,M(__nf),`bot`)}",
  "`Grower Payout after Pad Dock and Pull-out`,M(__nf),__sm.active?`mid`:`bot`)}\n      ${__sm.active?E(`Landowner Checks \u2014 ${__sm.names.join(` / `)}`,M(__sm.landownerTotal),`Grower Checks`,M(__sm.growerTotal),`bot`):``}",
)
inChunk(
  "campaign totals work out the split",
  "fee:0});return`\n  <div class=\"progress-contract-block\">",
  "fee:0}),__s=hmcSplitSummary(e,[t],i,__f);return`\n  <div class=\"progress-contract-block\">",
)
inChunk(
  "campaign totals header has the landowner columns",
  "          <th>Net after fees</th>\n        </tr>",
  "          <th>Net after fees</th>${__s.active?`<th>Landowner check</th><th>Grower check</th>`:``}\n        </tr>",
)
inChunk(
  "campaign totals row has the landowner columns",
  "<td class=\"n\">${M(me(a.net-a.fee))}</td>\n        </tr>",
  "<td class=\"n\">${M(me(a.net-a.fee))}</td>${__s.active?`<td class=\"n\">${M(__s.landownerTotal)}</td><td class=\"n\">${M(__s.growerTotal)}</td>`:``}\n        </tr>",
)
inMain(
  "Settlements works out the landowner split",
  "te=V.pricedBushels?V.priceWeight/V.pricedBushels:0,",
  "te=V.pricedBushels?V.priceWeight/V.pricedBushels:0,__sm=O?__hrSplit(O,k,z,__fe):null,",
)
inMain(
  "Settlements shows the landowner checks and the not-set warning",
  "O?.landownerSplit?` \u00b7 landowner split flagged \u2014 verify recipients before paying`:``]}):null",
  "``]}):null,__sm&&__sm.active?(0,X.jsx)(`div`,{className:`banner ${__sm.missing?`bad`:`ok`}`,style:{marginTop:12},children:__sm.lines.map(e=>(0,X.jsx)(`div`,{children:e},e))}):null",
)
inMain(
  "growers screen has the landowner percent",
  "(0,X.jsx)(`input`,{value:H.landownerAddress??``,onChange:e=>c(H.id,{landownerAddress:e.target.value}),disabled:!H.landownerSplit})]})]}),(0,X.jsxs)(`div`,{className:`grower-danger-zone`",
  "(0,X.jsx)(`input`,{value:H.landownerAddress??``,onChange:e=>c(H.id,{landownerAddress:e.target.value}),disabled:!H.landownerSplit})]}),(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Landowner percent of each payout (default for this grower's contracts)`}),(0,X.jsx)(`input`,{type:`number`,min:0,max:100,step:`0.1`,value:H.landownerSplitPercent??``,onChange:e=>c(H.id,{landownerSplitPercent:e.target.value===``?0:Number(e.target.value)}),disabled:!H.landownerSplit})]})]}),(0,X.jsxs)(`div`,{className:`grower-danger-zone`",
)
inMain(
  "contract editor has the landowner split section",
  "(0,X.jsxs)(`section`,{className:`panel panel-pad`,children:[(0,X.jsx)(`h2`,{className:`section-title`,children:`Contract writer / updater`})",
  "(0,X.jsxs)(`section`,{className:`panel panel-pad`,children:[(0,X.jsx)(`h2`,{className:`section-title`,children:`Landowner split \u2014 this contract`}),(0,X.jsx)(`p`,{className:`muted`,children:(e=>e.on?e.percentMissing?`The split is on but no percent is set, so the grower is paid 100%.`:`${e.percent}% of each payout goes on a separate check to ${e.name}${e.percentInherited?` (percent from the grower)`:``}. Pad dock and pull-out come off first.`:`No landowner split on this contract.`)(__hrOwner(W,H))}),(0,X.jsxs)(`div`,{className:`field-grid cols-3`,children:[(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Landowner split on this contract`}),(0,X.jsxs)(`select`,{value:W.landownerSplit==null?`inherit`:W.landownerSplit?`yes`:`no`,onChange:e=>ce({landownerSplit:e.target.value===`inherit`?null:e.target.value===`yes`}),children:[(0,X.jsx)(`option`,{value:`inherit`,children:`Use the grower setting (${H.landownerSplit?`Yes`:`No`})`}),(0,X.jsx)(`option`,{value:`yes`,children:`Yes`}),(0,X.jsx)(`option`,{value:`no`,children:`No`})]})]}),(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Landowner percent of each payout`}),(0,X.jsx)(`input`,{type:`number`,min:0,max:100,step:`0.1`,value:W.landownerSplitPercent??``,placeholder:H.landownerSplitPercent?`${H.landownerSplitPercent} (grower)`:`Uses the grower percent`,onChange:e=>ce({landownerSplitPercent:e.target.value===``?null:Number(e.target.value)})})]}),(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Landowner payee (blank uses the grower)`}),(0,X.jsx)(`input`,{value:W.landownerName??``,placeholder:H.landownerName||``,onChange:e=>ce({landownerName:e.target.value})})]})]})]}),(0,X.jsxs)(`section`,{className:`panel panel-pad`,children:[(0,X.jsx)(`h2`,{className:`section-title`,children:`Contract writer / updater`})",
)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
