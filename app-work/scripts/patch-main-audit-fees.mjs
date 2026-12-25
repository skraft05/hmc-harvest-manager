#!/usr/bin/env node
/**
 * Pad dock and pull-out fees on Settlements, the printed settlement sheet, load
 * sheet, progress sheet (and its email) and the grower portal, so every screen
 * ends on the same net as Dairy Analytics. Uses the shared fee rules already in
 * the chunk (hmcRulePadDock, hmcRulePullOut): per-load rate, else per-ton rate x
 * that load's tons, else the fee saved on the load. A load with no contract is
 * unpriced and carries no fee, as in Dairy Analytics.
 *
 * Also routes every load-sheet caller (Settlements, print all, season export)
 * through one chunk helper that prints a sheet per contract plus one for loads
 * with no contract, replacing the first-contract load sheet in the season export.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run patch-main-audit-fixes.mjs,
 * patch-main-audit-findings.mjs, patch-main-audit-everywhere.mjs, then this one.
 *
 *   node scripts/patch-main-audit-fees.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
if (!mainName) throw new Error('index.html has no main bundle')
const mainPath = path.join(dist, 'assets', mainName)
let main = fs.readFileSync(mainPath, 'utf8')
const chunkName = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)?.[1]
if (!chunkName) throw new Error('main bundle does not import the shared chunk')
const chunkPath = path.join(dist, 'assets', chunkName)
let chunk = fs.readFileSync(chunkPath, 'utf8')

if (!chunk.includes('function hmcRulePadDock') || !chunk.includes('blendedPricePerBu:0,tranchePayouts:[]')) {
  throw new Error('run the fixes, findings and everywhere patch scripts first')
}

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
const inChunk = (label, from, to, done) => {
  chunk = once(label, chunk, from, to, chunkName, done)
}
const inMain = (label, from, to, done) => {
  main = once(label, main, from, to, mainName, done)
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

/* ------------------------------ chunk: shared helpers ------------------------------ */

const HELPERS =
  'function hmcLoadFee(e,t){return(Nt(e)?hmcRulePadDock(e,t||{}):0)+(Pt(e)?hmcRulePullOut(e,t||{}):0)}' +
  'function hmcLoadSheets(e,t,n,r,f){[t,n]=hmcRulePaidView(t,n);let a=t.filter(c=>n.some(l=>l.contractId===c.id)).map(c=>Zt(e,c,n.filter(l=>l.contractId===c.id),r,f)).join(``),o=n.filter(l=>!t.some(c=>c.id===l.contractId));return n.length?a+(o.length?Zt(e,null,o,r,f):``):``}'
inChunk(
  'shared helpers: load fee and per-contract load sheets',
  'function Kt(e,t,n=0){let r=de(',
  `${HELPERS}function Kt(e,t,n=0){let r=de(`,
  'function hmcLoadSheets(e,t,n,r,f){[t,n]=hmcRulePaidView(t,n);let h=hmcRuleOverContract(',
)
share('hmcLoadFee', '__hrFee')
share('hmcLoadSheets', '__hrSheets')

/* ---------------------------------- printed load sheet ---------------------------------- */

inChunk(
  'load sheet takes the fee settings',
  'function Zt(e,t,n,r=zt){let i=hmcRuleBlend(',
  'function Zt(e,t,n,r=zt,__f={}){let i=hmcRuleBlend(',
  'function Zt(e,t,n,r=zt,__f={},__h=new Set){',
)
inChunk(
  'load sheet totals add the fees',
  'o=n.reduce((e,n)=>{let r=Kt(n,t&&n.contractId===t.id?t:null);return e.del+=n.deliveredTons,',
  'o=n.reduce((e,n)=>{let r=Kt(n,t&&n.contractId===t.id?t:null);return e.fee+=r.unpriced?0:hmcLoadFee(n,__f),e.del+=n.deliveredTons,',
  'if(__h.has(n))return e;let r=Kt(n,t&&n.contractId===t.id?t:null);return e.fee+=',
)
inChunk(
  'load sheet totals start the fee at zero',
  '{del:0,corrT:0,corrB:0,prem:0,cca:0,net:0});return`\n  <div class="sheet load-sheet">',
  '{del:0,corrT:0,corrB:0,prem:0,cca:0,net:0,fee:0});return`\n  <div class="sheet load-sheet">',
)
inChunk(
  'load sheet shows the fees and the net after fees',
  '</tr>\n      </tfoot>\n    </table>\n    ${Ht(r)}',
  '</tr>\n        <tr>\n          <td colspan="20" class="n">Pad dock and pull-out fees</td>\n          <td class="n">${T(0-o.fee)}</td>\n        </tr>\n        <tr>\n          <td colspan="20" class="n"><strong>Net payout after fees</strong></td>\n          <td class="n"><strong>${T(me(o.net-o.fee))}</strong></td>\n        </tr>\n      </tfoot>\n    </table>\n    ${Ht(r)}',
  '<td colspan="20" class="n">Pad dock and pull-out fees</td>',
)

/* ------------------------------ progress sheet campaign totals ------------------------------ */

inChunk(
  'campaign totals take the fee settings',
  'function tn(e,t,n){let r=t.tranches[0]?xe(t.tranches[0]):0,',
  'function tn(e,t,n,__f={}){let r=t.tranches[0]?xe(t.tranches[0]):0,',
)
inChunk(
  'campaign totals add the fees',
  'e.net+=i.netPayout,e.gross+=i.grossPayout,e},{del:0,corrT:0,corrB:0,prem:0,cca:0,net:0,gross:0});',
  'e.net+=i.netPayout,e.gross+=i.grossPayout,e.fee+=hmcLoadFee(n,__f),e},{del:0,corrT:0,corrB:0,prem:0,cca:0,net:0,gross:0,fee:0});',
  'e.net+=i.netPayout,e.gross+=i.grossPayout,e.fee+=hmcLoadFee(n,__f),e},{del:0,corrT:0,corrB:0,prem:0,cca:0,net:0,gross:0,fee:0})',
)
inChunk(
  'campaign totals header',
  '          <th>Net payout</th>\n        </tr>',
  '          <th>Net payout</th>\n          <th>Pad dock / pull-out</th>\n          <th>Net after fees</th>\n        </tr>',
  '          <th>Net payout</th>\n          <th>Pad dock / pull-out</th>\n          <th>Net after fees</th>',
)
inChunk(
  'campaign totals cells',
  '          <td class="n">${M(me(a.net))}</td>\n        </tr>',
  '          <td class="n">${M(me(a.net))}</td>\n          <td class="n">${M(0-a.fee)}</td>\n          <td class="n">${M(me(a.net-a.fee))}</td>\n        </tr>',
  '          <td class="n">${M(me(a.net))}</td>\n          <td class="n">${M(0-a.fee)}</td>\n          <td class="n">${M(me(a.net-a.fee))}</td>',
)
inChunk(
  'progress extras pass the fee settings to campaign totals',
  'function rn(e,t,n,r){let i=t.length?t.map(t=>tn(e,t,n)).join(``)',
  'function rn(e,t,n,r,__f={}){let i=t.length?t.map(t=>tn(e,t,n,__f)).join(``)',
)

/* ------------------------------------- settlement sheet ------------------------------------- */

inChunk(
  'settlement sheet reads the fee settings once',
  'u=t[0],__cm=new Map(',
  'u=t[0],__ff=r.fees||{},__cm=new Map(',
)
inChunk(
  'settlement sheet totals add the fees, in total and per contract',
  'let n=Kt(t,__kc(t)),r=w(t.foreignMaterial);for(let __i=0;',
  'let n=Kt(t,__kc(t)),r=w(t.foreignMaterial),__g=n.unpriced?0:hmcLoadFee(t,__ff);e.fee+=__g,e.feeBy[t.contractId]=(e.feeBy[t.contractId]||0)+__g;for(let __i=0;',
)
inChunk(
  'settlement sheet totals start the fee at zero',
  'fmFail:0,delBu:0,opt:{}}',
  'fmFail:0,delBu:0,opt:{},fee:0,feeBy:{}}',
)
inChunk(
  'settlement sheet option payments are after fees and add up to the net',
  've=``;if(!d.length||d.length===1){',
  've=``,__nf=me(v.net-v.fee),__pr=d.map(t=>me((v.opt[`${t.contract.id}:${t.contract.tranches.indexOf(t.tranche)}`]||0)-(t.tranche.percentOfTons||0)*(v.feeBy[t.contract.id]||0)));__pr.length>1&&(__pr[__pr.length-1]=me(__nf-__pr.slice(0,-1).reduce((a,b)=>a+b,0)));if(!d.length||d.length===1){',
  've=``,__nf=me(v.net-v.fee),__',
)
inChunk(
  'settlement sheet single option pays the net after fees',
  '${P(M(me(se)),{border:`br bb`,className:`val`})}',
  '${P(M(__nf),{border:`br bb`,className:`val`})}',
  '__nf),{border:',
)
inChunk(
  'settlement sheet option rows use the rounded, reconciled payments',
  'i=me(v.opt[`${t.contract.id}:${t.contract.tranches.indexOf(t.tranche)}`]||0),a=`Contract ${t.contractIndex}`',
  'i=__pr[n],a=`Contract ${t.contractIndex}`',
)
inChunk(
  'settlement sheet payout totals show the fees and the net after fees',
  '${E(`Total Moisture Premium`,M(v.prem),`Grower Payout with CCA Deduct/ bushel weight (lbs/bu)`,M(se),`bot`)}',
  '${E(`Total Moisture Premium`,M(v.prem),`Grower Payout with CCA Deduct/ bushel weight (lbs/bu)`,M(se),`mid`)}\n      ${E(`Pad Dock and Pull-out Fees`,M(0-v.fee),`Grower Payout after Pad Dock and Pull-out`,M(__nf),`bot`)}',
  '${E(`Total Moisture Premium`,M(v.prem),`Grower Payout with CCA Deduct/ bushel weight (lbs/bu)`,M(se),`mid`)}\n      ${E(`Pad Dock and Pull-out Fees`,M(0-v.fee),`',
)
inChunk(
  'settlement sheet passes the fee settings to the campaign totals',
  '${rn(e,t,n,a)}',
  '${rn(e,t,n,a,__ff)}',
)

/* ----------------------------- progress sheet, email, portal ----------------------------- */

inChunk(
  'progress sheet takes the fee settings',
  'function on(e,t,n,r,i){return an(e,t,n,{kind:`progress`,asOfDate:r,company:i})}',
  'function on(e,t,n,r,i,f){return an(e,t,n,{kind:`progress`,asOfDate:r,company:i,fees:f})}',
)
inChunk(
  'progress email takes the fee settings',
  'function dn(e,t,n,r=sn(),i=zt){let a=on(e,t.filter(t=>t.growerId===e.id),n.filter(t=>t.growerId===e.id),r,i),',
  'function dn(e,t,n,r=sn(),i=zt,f){let a=on(e,t.filter(t=>t.growerId===e.id),n.filter(t=>t.growerId===e.id),r,i,f),',
)
inChunk(
  'portal sheets use the fee settings',
  'settlementHtml:an(e,o,s,{company:r}),progressHtml:on(e,o,s,m,r)',
  'settlementHtml:an(e,o,s,{company:r,fees:__f}),progressHtml:on(e,o,s,m,r,__f)',
)

/* ----------------------------------------- main ----------------------------------------- */

inMain(
  'fee settings reader',
  'function iC(){',
  'function __hmcFees(){return Y.getState().dairySettings.fees}function iC(){',
)
inMain(
  'Settlements reads the fee settings',
  'm=Y(e=>e.dairySettings.moistureBands),',
  'm=Y(e=>e.dairySettings.moistureBands),__fe=Y(e=>e.dairySettings.fees),',
)
inMain(
  'Settlements totals add the fees',
  'e.unpriced+=n.unpriced?1:0,e},',
  'e.unpriced+=n.unpriced?1:0,e.fees+=n.unpriced?0:__hrFee(t,__fe),e},',
)
inMain('Settlements totals start the fee at zero', 'pricedBushels:0,unpriced:0})', 'pricedBushels:0,unpriced:0,fees:0})')
inMain(
  'Settlements net is after pad dock and pull-out',
  'children:`Net payout (w/ CCA)`}),(0,X.jsx)(`div`,{className:`value`,children:q(ge(V.net))}),(0,X.jsxs)(`div`,{className:`hint`,children:[`CCA `,q(V.cca),` · gross`,` `,q(ge(V.gross))]})',
  'children:`Net payout (after fees)`}),(0,X.jsx)(`div`,{className:`value`,children:q(ge(V.net-V.fees))}),(0,X.jsxs)(`div`,{className:`hint`,children:[`CCA `,q(V.cca),` · pad dock / pull-out `,q(0-V.fees),` · gross`,` `,q(ge(V.gross))]})',
  'children:`Net payout (after fees)`',
)
inMain(
  'Settlements settlement sheet gets the fee settings',
  'ne(O,k,A,{company:h}):``,[O,k,A,h])',
  'ne(O,k,A,{company:h,fees:__fe}):``,[O,k,A,h,__fe])',
)
inMain(
  'Settlements progress sheet gets the fee settings',
  'g(O,k,A,C,h):``,[O,k,A,C,h])',
  'g(O,k,A,C,h,__fe):``,[O,k,A,C,h,__fe])',
)
inMain(
  'Settlements load sheet is one sheet per contract with the fee totals',
  'ie=(0,J.useMemo)(()=>O?k.filter(c=>A.some(l=>l.contractId===c.id)).map(c=>i(O,c,A.filter(l=>l.contractId===c.id),h)).join(``)+((u=>u.length?i(O,null,u,h):``)(A.filter(l=>!k.some(c=>c.id===l.contractId)))):``,[O,k,A,h])',
  'ie=(0,J.useMemo)(()=>O?__hrSheets(O,k,A,h,__fe):``,[O,k,A,h,__fe])',
)
inMain(
  'Settlements progress email gets the fee settings',
  'let i=r(O,t,n,C,h);if(window.hmcDesktop?.emailHtml){let t=await',
  'let i=r(O,t,n,C,h,__fe);if(window.hmcDesktop?.emailHtml){let t=await',
)
inMain(
  'Print all settlement sheets gets the fee settings',
  ':ne(e,r,i,{company:h})}).join(``);r.trim()?oe(`All grower settlement sheets`',
  ':ne(e,r,i,{company:h,fees:__fe})}).join(``);r.trim()?oe(`All grower settlement sheets`',
)
inMain(
  'Print all load sheets: one sheet per contract with the fee totals',
  'return a.length?r.filter(c=>a.some(l=>l.contractId===c.id)).map(c=>i(e,c,a.filter(l=>l.contractId===c.id),h)).join(``)+((u=>u.length?i(e,null,u,h):``)(a.filter(l=>!r.some(c=>c.id===l.contractId)))):``}).join(``)',
  'return a.length?__hrSheets(e,r,a,h,__fe):``}).join(``)',
)

/* season export */
inMain(
  'season export settlement sheet gets the fee settings',
  'let t=ne(e,a,o,{company:l});if(t.trim()){',
  'let t=ne(e,a,o,{company:l,fees:__hmcFees()});if(t.trim()){',
)
inMain(
  'season export progress sheet gets the fee settings',
  'let t=g(e,a,o,x,l);if(t.trim()){',
  'let t=g(e,a,o,x,l,__hmcFees());if(t.trim()){',
)
inMain(
  'season export load sheet is one sheet per contract, not the first contract',
  'let t=a[0],n=i(e,t,o,l);if(n.trim()){',
  'let n=__hrSheets(e,a,o,l,__hmcFees());if(n.trim()){',
)
inMain(
  'season export all settlements gets the fee settings',
  '?``:ne(e,t,i,{company:l})}).join(``);e.trim()&&d.push({relativePath:`02_Settlement_Sheets/_ALL_',
  '?``:ne(e,t,i,{company:l,fees:__hmcFees()})}).join(``);e.trim()&&d.push({relativePath:`02_Settlement_Sheets/_ALL_',
)
inMain(
  'season export all progress sheets gets the fee settings',
  '?``:g(e,t,i,x,l)}).join(``)',
  '?``:g(e,t,i,x,l,__hmcFees())}).join(``)',
)
inMain(
  'season export all load sheets is one sheet per contract',
  'return a.length?i(e,t[0],a,l):``}).join(``)',
  'return a.length?__hrSheets(e,t,a,l,__hmcFees()):``}).join(``)',
)

/* progress emails (sync to the OS schedule and send) */
inMain(
  'progress email package sync gets the fee settings',
  'let i=r(e,t,n,u,l);return{growerId:e.id,...i}',
  'let i=r(e,t,n,u,l,__hmcFees());return{growerId:e.id,...i}',
)
inMain(
  'progress email auto-send gets the fee settings',
  'let i=r(e,t,n,o,l);(await window.hmcDesktop.emailHtml',
  'let i=r(e,t,n,o,l,__hmcFees());(await window.hmcDesktop.emailHtml',
)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
