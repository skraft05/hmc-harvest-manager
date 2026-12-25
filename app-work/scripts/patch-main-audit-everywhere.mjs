#!/usr/bin/env node
/**
 * Carries the audit rules to the places that still used their own math:
 * Settlements totals, the printed load sheet, settlement sheet, progress sheet,
 * the daily progress email table, the grower portal feed, and the sample-label
 * moisture. Same method as patch-main-audit-fixes.mjs and
 * patch-main-audit-findings.mjs: exact-text replacements on the shipped main
 * bundle and shared chunk, each must match once, safe to run again.
 *
 * Run patch-main-audit-fixes.mjs, patch-main-audit-findings.mjs, then this one.
 * Everything here calls the shared rule functions already in the chunk
 * (hmcRuleBlend, hmcRulePadDock, hmcRulePullOut) and calculateLoad. Nothing is
 * copied.
 *
 *   node scripts/patch-main-audit-everywhere.mjs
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

if (!chunk.includes('function hmcRuleBlend') || !chunk.includes('function hmcRulePadDock')) {
  throw new Error('run patch-main-audit-fixes.mjs and patch-main-audit-findings.mjs first')
}

const changes = []

// `done` is text that shows the change is in even after a later patch script rewrote it.
function once(label, text, from, to, file, done) {
  if (text.includes(to) || [].concat(done || []).some((d) => text.includes(d))) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}
/** Present once the Grower Portal is taken out (patch-main-remove-grower-portal.mjs). */
const PORTAL_REMOVED = 'function Ir(){return null}'
const inChunk = (label, from, to, done) => {
  chunk = once(label, chunk, from, to, chunkName, done)
}
const inMain = (label, from, to, done) => {
  main = once(label, main, from, to, mainName, done)
}

const UNPRICED_ZERO =
  '{...r,grossPayout:0,netPayout:0,premiumPerLoad:0,coloradoCornAssessment:0,blendedPricePerBu:0,tranchePayouts:[],payoutLabel:`—`,unpriced:!0}'

/* ---------------------------------------------------------------------------
 * Chunk: the document load helper. A load is priced on the contract it is on,
 * split across every pricing option by share. No contract: unpriced, all zero.
 * ------------------------------------------------------------------------- */

inChunk(
  'document load helper uses every pricing option and returns unpriced without a contract',
  'function Kt(e,t,n=0){return de({testedBushelWeight:e.testedBushelWeight,testedMoisture:e.testedMoisture,foreignMaterial:e.foreignMaterial,deliveredTons:e.deliveredTons,nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n})}',
  `function Kt(e,t,n=0){let r=de({testedBushelWeight:e.testedBushelWeight,testedMoisture:e.testedMoisture,foreignMaterial:e.foreignMaterial,deliveredTons:e.deliveredTons,nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n,tranches:t?.tranches});return t?r:${UNPRICED_ZERO}}`,
  'contractPricePerBu:n,tranches:t?.tranches});return t?r:',
)

/* ------------------------------- printed load sheet ------------------------------- */

inChunk(
  'load sheet header shows the blended price, rows are priced on their own contract',
  'function Zt(e,t,n,r=zt){let i=t?.tranches[0]?xe(t.tranches[0]):0,a=n.map(e=>{let n=Kt(e,t,i),r=w(e.foreignMaterial);return`<tr>',
  'function Zt(e,t,n,r=zt){let i=hmcRuleBlend(t?.tranches,0,0,0,0).price,a=n.map(e=>{let n=Kt(e,t&&e.contractId===t.id?t:null),r=w(e.foreignMaterial);return`<tr>',
  '){let i=hmcRuleBlend(t?.tranches,0,0,0,0).price,a=n.map(e=>{let n=Kt(e,t&&e.contractId===t.id?t:null),r=w(e.foreignMaterial);return`<tr>',
)
inChunk(
  'load sheet header says UNPRICED when there is no contract',
  'Contract $/bu: ${T(i)}</th>',
  'Contract $/bu: ${t?T(i):`UNPRICED`}</th>',
  '?T(i):`UNPRICED`}</th>',
)
inChunk(
  'load sheet row: each load shows its own blended price and UNPRICED when it has no contract',
  '        <td class="n">${T(n.premiumPerLoad)}</td>\n        <td class="n">${T(i)}</td>\n        <td class="n">${T(n.coloradoCornAssessment)}</td>\n        <td class="n">${T(n.netPayout)}</td>\n      </tr>`}).join(``),o=n.reduce((e,n)=>{let r=Kt(n,t,i);',
  '        <td class="n">${n.unpriced?`—`:T(n.premiumPerLoad)}</td>\n        <td class="n">${n.unpriced?`UNPRICED`:T(n.blendedPricePerBu)}</td>\n        <td class="n">${n.unpriced?`—`:T(n.coloradoCornAssessment)}</td>\n        <td class="n">${n.unpriced?`—`:T(n.netPayout)}</td>\n      </tr>`}).join(``),o=n.reduce((e,n)=>{let r=Kt(n,t&&n.contractId===t.id?t:null);',
  '<td class="n">${n.unpriced?`UNPRICED`:T(n.blendedPricePerBu)}</td>',
)

/* ---------------------- daily progress email table (two sites) ---------------------- */

inChunk(
  'daily progress table rows use the load contract only',
  'let n=a.get(e.contractId)??t[0],r=Kt(e,n,n?.tranches[0]?xe(n.tranches[0]):0),i=w(e.foreignMaterial);return`<tr>',
  'let n=a.get(e.contractId)??null,r=Kt(e,n),i=w(e.foreignMaterial);return`<tr>',
)
inChunk(
  'daily progress table totals use the load contract only',
  'let r=a.get(n.contractId)??t[0],i=Kt(n,r,r?.tranches[0]?xe(r.tranches[0]):0);',
  'let r=a.get(n.contractId)??null,i=Kt(n,r);',
)

/* ------------------------------- printed settlement sheet ------------------------------- */

inChunk(
  'settlement sheet prices each load on its own contract',
  'u=t[0],d=t.flatMap((e,t)=>e.tranches.map(n=>({contract:e,contractIndex:t+1,tranche:n,price:xe(n)}))),f=d[0]?.price??0,',
  'u=t[0],__cm=new Map(t.map(e=>[e.id,e])),__kc=e=>__cm.get(e.contractId)??null,d=t.flatMap((e,t)=>e.tranches.map(n=>({contract:e,contractIndex:t+1,tranche:n,price:xe(n)}))),f=d[0]?.price??0,',
  ',__cm=new Map(t.map(e=>[e.id,e])),__kc=e=>__cm.get(e.contractId)??null,d=t.flatMap((e,t)=>e.tranches.map(n=>({contract:e,contractIndex:t+1,tranche:n,price:xe(n)',
)
inChunk(
  'settlement sheet over-contract cut uses the load contract',
  'for(let e of n){let t=Kt(e,u,f);p&&g>0&&g+t.correctedBushels>p||',
  'for(let e of n){let t=Kt(e,__kc(e));p&&g>0&&g+t.correctedBushels>p||',
)
inChunk(
  'settlement sheet totals use the load contract and keep each option payout',
  'let n=Kt(t,u,f),r=w(t.foreignMaterial);return e.del+=t.deliveredTons,',
  'let n=Kt(t,__kc(t)),r=w(t.foreignMaterial);for(let __i=0;__i<(n.tranchePayouts||[]).length;__i++){let __k=`${t.contractId}:${__i}`;e.opt[__k]=(e.opt[__k]||0)+n.tranchePayouts[__i].share*n.tranchePayouts[__i].net}return e.del+=t.deliveredTons,',
  ';for(let __i=0;__i<(n.tranchePayouts||[]).length;__i++){let __k=`${t.contractId}:${__i}`;e.opt[__k]=(e.opt[__k]||0)+n.tranchePayouts[__i].share*n.tranchePayouts',
)
inChunk(
  'settlement sheet totals carry the per-option payout',
  '{del:0,corrT:0,corrB:0,prem:0,cca:0,gross:0,net:0,mSum:0,bwSum:0,tbw:0,fmSum:0,adjSum:0,fmFail:0,delBu:0}',
  '{del:0,corrT:0,corrB:0,prem:0,cca:0,gross:0,net:0,mSum:0,bwSum:0,tbw:0,fmSum:0,adjSum:0,fmFail:0,delBu:0,opt:{}}',
  '{del:0,corrT:0,corrB:0,prem:0,cca:0,gross:0,net:0,mSum:0,bwSum:0,tbw:0,fmSum:0,adjSum:0,fmFail:0,delBu:0,opt:{}',
)
inChunk(
  'settlement sheet single option pays the whole net',
  '${P(M(me(se*n)),{border:`br bb`,className:`val`})}',
  '${P(M(me(se)),{border:`br bb`,className:`val`})}',
  '__nf),{border:',
)
inChunk(
  'settlement sheet shows what each option actually pays',
  'let r=t.tranche.percentOfTons||0,i=me(se*r),a=`Contract ${t.contractIndex}`',
  'let r=t.tranche.percentOfTons||0,i=me(v.opt[`${t.contract.id}:${t.contract.tranches.indexOf(t.tranche)}`]||0),a=`Contract ${t.contractIndex}`',
  'let r=t.tranche.percentOfTons||0,i=__pr[n]',
)

/* ---------------------------------- grower portal feed ---------------------------------- */

inChunk(
  'portal feed: signature takes the saved fee settings',
  'function Nn(e,t,n,r=zt,i=wt.moistureBands,a={}){',
  'function Nn(e,t,n,r=zt,i=wt.moistureBands,a={},__f={}){',
)
inChunk(
  'portal feed: premium and totals split across every option, no first-contract fallback',
  'let t=o.find(t=>t.id===e.contractId)??c,n=t?.tranches[0]?xe(t.tranches[0]):0,r=de({',
  'let t=o.find(t=>t.id===e.contractId)??null,n=0,r0=de({',
)
inChunk(
  'portal feed: a load with no contract carries no money',
  'contractPricePerBu:n,moistureBands:i}),',
  'contractPricePerBu:n,tranches:t?.tranches,moistureBands:i}),r=t?r0:{...r0,premiumPerLoad:0},',
)
inChunk(
  'portal feed: pad dock and pull-out use the shared fee rules',
  'padDockFee:e.padDockFee||0,pullOutFee:e.pullOutFee||0',
  'padDockFee:Nt(e)?hmcRulePadDock(e,__f||{}):0,pullOutFee:Pt(e)?hmcRulePullOut(e,__f||{}):0',
)
inChunk(
  'portal feed builder passes the fee settings',
  'Nn(i,e.contracts,e.loads,e.company,t,e.gacTempByTicket??{})',
  'Nn(i,e.contracts,e.loads,e.company,t,e.gacTempByTicket??{},e.fees||{})',
)

/* ------------------------------------ main: Settlements ------------------------------------ */

inMain(
  'Settlements: a load is priced only on its own contract, split by share',
  'function N(e){let t=(k.find(t=>t.id===e)??j)?.tranches[0];return t?ae(t):0}function P(e){let t=k.find(t=>t.id===e.contractId)??j;return L({testedBushelWeight:e.testedBushelWeight,testedMoisture:e.testedMoisture,foreignMaterial:e.foreignMaterial,deliveredTons:e.deliveredTons,nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:N(e.contractId),moistureBands:m})}',
  `function P(e){let t=k.find(t=>t.id===e.contractId)??null,r=L({testedBushelWeight:e.testedBushelWeight,testedMoisture:e.testedMoisture,foreignMaterial:e.foreignMaterial,deliveredTons:e.deliveredTons,nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:0,tranches:t?.tranches,moistureBands:m});return t?r:${UNPRICED_ZERO}}`,
  'contractPricePerBu:0,tranches:t?.tranches,moistureBands:m});return t?r:',
)
inMain(
  'Settlements totals: weight the price by priced bushels only and count unpriced loads',
  'let n=P(t),r=N(t.contractId);return e.deliveredTons+=t.deliveredTons,e.correctedTons+=n.correctedTons,e.correctedBushels+=n.correctedBushels,e.premium+=n.premiumPerLoad,e.cca+=n.coloradoCornAssessment,e.gross+=n.grossPayout,e.net+=n.netPayout,e.moistureSum+=n.moisture,e.priceWeight+=r*n.correctedBushels,e},{deliveredTons:0,correctedTons:0,correctedBushels:0,premium:0,cca:0,gross:0,net:0,moistureSum:0,priceWeight:0})',
  'let n=P(t);return e.deliveredTons+=t.deliveredTons,e.correctedTons+=n.correctedTons,e.correctedBushels+=n.correctedBushels,e.premium+=n.premiumPerLoad,e.cca+=n.coloradoCornAssessment,e.gross+=n.grossPayout,e.net+=n.netPayout,e.moistureSum+=n.moisture,e.priceWeight+=n.unpriced?0:n.blendedPricePerBu*n.correctedBushels,e.pricedBushels+=n.unpriced?0:n.correctedBushels,e.unpriced+=n.unpriced?1:0,e},{deliveredTons:0,correctedTons:0,correctedBushels:0,premium:0,cca:0,gross:0,net:0,moistureSum:0,priceWeight:0,pricedBushels:0,unpriced:0})',
  'let n=P(t);return e.deliveredTons+=t.deliveredTons,e.correctedTons+=n.correctedTons,e.correctedBushels+=n.correctedBushels,e.premium+=n.premiumPerLoad,e.cca+=n.',
)
inMain(
  'Settlements average price is the blended price of the priced loads',
  'te=V.correctedBushels?V.priceWeight/V.correctedBushels:N(j?.id??``),',
  'te=V.pricedBushels?V.priceWeight/V.pricedBushels:0,',
)
inMain(
  'Settlements header says how many loads are unpriced',
  ' tons) not in this payout`:``]})',
  ' tons) not in this payout`:``,V.unpriced?` · ${V.unpriced} unpriced load${V.unpriced===1?``:`s`} (no contract) not in the dollars`:``]})',
  ' tons) not in this payout`:``,V.unpriced?` · ${V.unpriced} unpriced load${V.unpriced===1?``:`s`} (no contract',
)

/* -------------- main: printed load sheets, one sheet per contract plus unpriced -------------- */

inMain(
  'Settlements load sheet: one sheet per contract plus one for loads with no contract',
  'ie=(0,J.useMemo)(()=>O?i(O,j,A,h):``,[O,j,A,h])',
  'ie=(0,J.useMemo)(()=>O?k.filter(c=>A.some(l=>l.contractId===c.id)).map(c=>i(O,c,A.filter(l=>l.contractId===c.id),h)).join(``)+((u=>u.length?i(O,null,u,h):``)(A.filter(l=>!k.some(c=>c.id===l.contractId)))):``,[O,k,A,h])',
  'ie=(0,J.useMemo)(()=>O?__hrSheets(O,k,A,h,__fe)',
)
inMain(
  'All grower load sheets: one sheet per contract plus one for loads with no contract',
  'return a.length?i(e,r[0],a,h):``}).join(``)',
  'return a.length?r.filter(c=>a.some(l=>l.contractId===c.id)).map(c=>i(e,c,a.filter(l=>l.contractId===c.id),h)).join(``)+((u=>u.length?i(e,null,u,h):``)(a.filter(l=>!r.some(c=>c.id===l.contractId)))):``}).join(``)',
  ')):``}).join(``)',
)

/* ------------------------------- main: portal feed fee settings ------------------------------- */

inMain(
  'portal auto-publish passes the saved fee settings',
  'moistureBands:i,gacTempByTicket:s,pinsByGrowerId:o})',
  'moistureBands:i,fees:Y.getState().dairySettings.fees,gacTempByTicket:s,pinsByGrowerId:o})',
  ['moistureBands:i,fees:Y.getState().dairySettings.fees,gacTempByTicket:s,keysByGrowerId:o})', PORTAL_REMOVED],
)
inMain(
  'portal publish button passes the saved fee settings',
  'moistureBands:F,gacTempByTicket:n,pinsByGrowerId:P})',
  'moistureBands:F,fees:Y.getState().dairySettings.fees,gacTempByTicket:n,pinsByGrowerId:P})',
  ['moistureBands:F,fees:Y.getState().dairySettings.fees,gacTempByTicket:n,keysByGrowerId:P})', PORTAL_REMOVED],
)

/* ------------------------------ main: GAC / sample label moisture ------------------------------ */

inMain(
  'sample-label moisture is the typed percent, never a fraction',
  'function xt(e){return Number.isFinite(e)?e>0&&e<=1?Math.round(e*1e3)/10:Math.round(e*10)/10:0}',
  'function xt(e){return Number.isFinite(e)?Math.round(e*10)/10:0}',
)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
