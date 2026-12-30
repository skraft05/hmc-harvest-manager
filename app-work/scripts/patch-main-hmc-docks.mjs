#!/usr/bin/env node
/**
 * Exhibit B docks on High Moisture Corn (rules in src/cass/hmcRules.cjs) in the
 * screens and sheets that live only in the main bundle:
 *
 *  - foreign material, light corn and heat damage docks come out of each load's pay,
 *  - heat damage % on Harvest Day and in the load editor; over 1%, the office
 *    picks dock or reject in the load editor, and a rejected load pays $0,
 *  - the docks show on the Load audit, Settlements, Dairy Analytics and the sheets,
 *  - the printed contract, on paper and in Word, says 54 lb/bu in Exhibit B, or
 *    the limit a signed contract was printed with.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run patch-main-audit-fixes.mjs first: it copies
 * the shared rules into the chunk.
 *
 *   node scripts/patch-main-hmc-docks.mjs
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

const changes = []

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

if (!chunk.includes('function hmcRuleDocks(')) throw new Error('run patch-main-audit-fixes.mjs first: the shared chunk has no hmcRuleDocks')

/* ------------------------------ shared chunk ------------------------------ */

const chunkEdits = [
  ['load math: rejected loads have no paid tons', 'c=e.deliveredTons*o,l=c*te,u=ce(i,e.moistureBands),d=l*u.payout,f=hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d)', '__rj=hmcRuleRejected(e),c=__rj?0:e.deliveredTons*o,l=c*te,u=ce(i,e.moistureBands),d=l*u.payout,__dk=hmcRuleDocks(e,s,l),f=hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d-__dk.qualityDock)', 'e.contractPricePerBu,d-__dk.qualityDock,[{load:e.assessmentLoad'],
  ['load math: docks come out of the pay', 'hmcRuleX=hmcRuleBlend(e.tranches,e.contractPricePerBu,l,d,f)', 'hmcRuleX=hmcRuleBlend(e.tranches,e.contractPricePerBu,l,d-__dk.qualityDock,f)'],
  ['load math: the contract’s light corn limit', 'bushelWeightPass:s>=54,', 'bushelWeightPass:Math.round(s*1e6)/1e6>=(e.lightLimit||54),lightLimit:e.lightLimit||54,rejected:__rj,...__dk,'],
  ['Dairy Analytics: docks per load', 'nightBefore:p.nightBefore,correctionSlope:t.correctionSlope,', 'nightBefore:p.nightBefore,...hmcRuleQuality(p,t),correctionSlope:t.correctionSlope,'],
  ['Dairy Analytics: docks summed', 'l+=e.premiumPerLoad,Nt(p)', 'l+=e.premiumPerLoad,__qd+=e.qualityDock,Nt(p)'],
  ['Dairy Analytics: docks counter', 'function Ft(e,t,n,r){let i=0,', 'function Ft(e,t,n,r){let __qd=0,i=0,'],
  ['Dairy Analytics: docks returned', 'moistureW:c,premium:l,padDock:u', 'moistureW:c,premium:l,qualityDock:__qd,padDock:u'],
  ['Dairy Analytics: rejected loads are not in the pile', 'function It(e,t,n,r){[t,n]=hmcRulePaidView(t,n);', 'function It(e,t,n,r){[t,n]=hmcRulePaidView(t,n);n=n.filter(e=>!hmcRuleRejected(e));'],
  ['Dairy Analytics: gross after docks', 'b=i*m+v,ee=b+y,', '__qk=l.qualityDock*n,b=i*m+v-__qk,ee=b+y,'],
  ['Dairy Analytics: docks on the row', 'cca:y,moisturePremium:v,grossPayout:b,', 'cca:y,moisturePremium:v,qualityDock:__qk,grossPayout:b,'],
  ['Dairy Analytics: docks added up', 'allInCost:e.allInCost+t.allInCost,', 'qualityDock:e.qualityDock+t.qualityDock,allInCost:e.allInCost+t.allInCost,'],
  ['Dairy Analytics: docks total', 'moisturePremium:0,cca:0,fullPileBeforeShrink:0,', 'moisturePremium:0,cca:0,fullPileBeforeShrink:0,qualityDock:0,'],
  ['sheets: docks per load', 'nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n,tranches:t?.tranches});return t?r:', 'nightBefore:e.nightBefore,...hmcRuleQuality(e,t),correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n,tranches:t?.tranches});return t?r:'],
  ['grower snapshot: docks per load', 'nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n,tranches:t?.tranches,moistureBands:i}),r=t?r0', 'nightBefore:e.nightBefore,...hmcRuleQuality(e,t),correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n,tranches:t?.tranches,moistureBands:i}),r=t?r0'],
  ['settlement sheet: docks summed', 'e.prem+=n.premiumPerLoad,e.cca+=n.coloradoCornAssessment,e.gross', 'e.prem+=n.premiumPerLoad,e.dock=(e.dock||0)+(n.unpriced?0:n.qualityDock),e.rej=(e.rej||0)+(n.rejected?1:0),e.cca+=n.coloradoCornAssessment,e.gross'],
  ['settlement sheet: docks line', '${E(`Total Moisture Premium`,', '${v.dock>0||v.rej?E(`Exhibit B Docks: Foreign Material, Light Corn, Heat`,M(0-v.dock),`Loads Rejected for Heat Damage`,String(v.rej),`mid`):``}${E(`Total Moisture Premium`,'],
  ['load sheet: docks under the net', '<td class="n">${n.unpriced?`—`:T(n.netPayout)}</td>\n      </tr>`}).join(``),o=n.reduce(', '<td class="n">${n.unpriced?`—`:T(n.netPayout)}${hmcRuleDockText(n)?`<br/><small>${D(hmcRuleDockText(n))}</small>`:``}</td>\n      </tr>`}).join(``),o=n.reduce(', '${hmcRuleDockText(n)?`<br/><small>${D(hmcRuleDockText(n))}</small>`:``}</td>'],
  ['load sheet: docks summed', 'e.cca+=r.coloradoCornAssessment,e.net+=r.netPayout,e},', 'e.cca+=r.coloradoCornAssessment,e.net+=r.netPayout,e.dock=(e.dock||0)+(r.unpriced?0:r.qualityDock),e},'],
  ['load sheet: docks total', '        <tr>\n          <td colspan="20" class="n">Pad dock and pull-out fees</td>', '        ${o.dock>0?`<tr>\n          <td colspan="20" class="n">Exhibit B docks: foreign material, light corn, heat damage (already in the net payout)</td>\n          <td class="n">${T(0-o.dock)}</td>\n        </tr>`:``}\n        <tr>\n          <td colspan="20" class="n">Pad dock and pull-out fees</td>'],
  ['progress sheet: docks summed', 'e.prem+=i.premiumPerLoad,e.cca+=i.coloradoCornAssessment,', 'e.prem+=i.premiumPerLoad,e.dock=(e.dock||0)+(i.unpriced?0:i.qualityDock),e.cca+=i.coloradoCornAssessment,'],
  ['progress sheet: docks heading', '<th>Moisture premium</th>\n          <th>${hmcCheckoffShortLabel()}</th>', '<th>Moisture premium</th>${a.dock>0?`<th>Exhibit B docks</th>`:``}\n          <th>${hmcCheckoffShortLabel()}</th>'],
  ['progress sheet: docks amount', '<td class="n">${M(a.prem)}</td>\n          <td class="n">${M(a.cca)}</td>', '<td class="n">${M(a.prem)}</td>${a.dock>0?`<td class="n">${M(0-a.dock)}</td>`:``}\n          <td class="n">${M(a.cca)}</td>'],
  // Beside the first shared rules, not at the end of the list: the archived grower
  // portal is restored against the end of it.
  ['shared chunk exports', ',hmcRulePaidView as hmcRulePaid,', ',hmcRuleQuality as hmcRuleQual,hmcRuleOver as hmcRuleOverPct,hmcRuleDockText as hmcRuleDockWords,hmcRuleLightLimit as hmcRuleLight,hmcRulePaidView as hmcRulePaid,'],
]
for (const [label, from, to, done] of chunkEdits) chunk = once(label, chunk, from, to, chunkName, done)

/* ------------------------------- main bundle ------------------------------ */

const field = (id, value, onChange, extra = '') =>
  `(0,X.jsxs)(\`div\`,{className:\`field\`,children:[(0,X.jsx)(\`label\`,{htmlFor:\`${id}\`,children:\`Heat damage %\`}),(0,X.jsx)(\`input\`,{id:\`${id}\`,inputMode:\`decimal\`,value:${value},onChange:e=>${onChange}(\`heatDamage\`,e.target.value)${extra}})`

const dockCell = (result) =>
  `__hrDockWords(${result})?(0,X.jsxs)(\`div\`,{className:\`result-cell is-bad\`,"data-hmc-docks":\`1\`,children:[(0,X.jsx)(\`div\`,{className:\`label\`,children:\`Exhibit B docks\`}),(0,X.jsx)(\`div\`,{className:\`value\`,children:${result}.rejected?\`Rejected\`:q(0-${result}.qualityDock)}),(0,X.jsx)(\`div\`,{className:\`hint\`,children:__hrDockWords(${result})})]}):null,`

const allInRow = '(0,X.jsxs)(`tr`,{children:[(0,X.jsx)(`td`,{style:{whiteSpace:`pre`},children:`    of which pad dock fees, paid by the grower, not by you`})'

const edits = [
  ['main imports', ',hmcRulePaid as __hrPaid,', ',hmcRuleQual as __hrQual,hmcRuleOverPct as __hrOver,hmcRuleDockWords as __hrDockWords,hmcRuleLight as __hrLight,hmcRulePaid as __hrPaid,'],

  ['Growers bushels', 'nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n||void 0});o+=', 'nightBefore:e.nightBefore,...__hrQual(e,t),correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n||void 0});o+='],
  ['hauling summary', 'nightBefore:!!t.nightBefore,moistureBands:r,contractPricePerBu:0}', 'nightBefore:!!t.nightBefore,...__hrQual(t,null),moistureBands:r,contractPricePerBu:0}'],
  ['Growers progress', 'nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n});l+=', 'nightBefore:e.nightBefore,...__hrQual(e,t),correctionSlope:t?.correctionSlope??.25,contractPricePerBu:n});l+='],
  ['Load audit math', 'nightBefore:n.nightBefore,correctionSlope:i?.correctionSlope??.25,contractPricePerBu:o||void 0', 'nightBefore:n.nightBefore,...__hrQual(n,i),correctionSlope:i?.correctionSlope??.25,contractPricePerBu:o||void 0'],
  ['recent loads math', 'nightBefore:e.nightBefore,correctionSlope:n?.correctionSlope??.25,contractPricePerBu:r||void 0', 'nightBefore:e.nightBefore,...__hrQual(e,n),correctionSlope:n?.correctionSlope??.25,contractPricePerBu:r||void 0'],
  ['Settlements math', 'nightBefore:e.nightBefore,correctionSlope:t?.correctionSlope??.25,contractPricePerBu:0,', 'nightBefore:e.nightBefore,...__hrQual(e,t),correctionSlope:t?.correctionSlope??.25,contractPricePerBu:0,'],

  ['Harvest Day: blank heat damage', 'foreignMaterial:``,deliveredTons:``,nightBefore:!1,truckingCompanyId:``', 'foreignMaterial:``,heatDamage:``,deliveredTons:``,nightBefore:!1,truckingCompanyId:``'],
  ['Harvest Day: math', 'nightBefore:y.nightBefore,correctionSlope:B?.correctionSlope', 'nightBefore:y.nightBefore,...__hrQual(y,B),correctionSlope:B?.correctionSlope'],
  ['Harvest Day: save', 'foreignMaterial:Number(y.foreignMaterial)||0,deliveredTons:Number.isFinite(e)', 'foreignMaterial:Number(y.foreignMaterial)||0,...(!__dc&&Number(y.heatDamage)>0?{heatDamage:Number(y.heatDamage)}:{}),deliveredTons:Number.isFinite(e)'],
  [
    'Harvest Day: heat damage field',
    'onChange:e=>ue(`foreignMaterial`,e.target.value),placeholder:`0.3`})]})]})',
    `onChange:e=>ue(\`foreignMaterial\`,e.target.value),placeholder:\`0.3\`})]}),__dc?null:${field('heatDamage', 'y.heatDamage', 'ue', ',placeholder:`0`')},__hrOver(y.heatDamage,1)>0?(0,X.jsx)(\`div\`,{className:\`hint\`,children:\`Over 1%: the office picks dock or reject on the Load audit. Docked until then.\`}):null]})]})`,
  ],
  ['Harvest Day: light corn limit', 'G.bushelWeightPass?``:` · under 54`', 'G.bushelWeightPass?``:` · under ${G.lightLimit||54}`'],
  [
    'Harvest Day: docks',
    '(0,X.jsxs)(`div`,{className:`result-cell is-good`,children:[(0,X.jsx)(`div`,{className:`label`,children:`Net payout / load`})',
    `${dockCell('G')}(0,X.jsxs)(\`div\`,{className:\`result-cell is-good\`,children:[(0,X.jsx)(\`div\`,{className:\`label\`,children:\`Net payout / load\`})`,
  ],

  ['load editor: heat damage state', 'foreignMaterial:String(e.foreignMaterial||``),deliveredTons:String(', 'foreignMaterial:String(e.foreignMaterial||``),heatDamage:String(e.heatDamage||``),heatDecision:e.heatDecision||``,deliveredTons:String('],
  ['load editor: math', 'nightBefore:h.nightBefore,correctionSlope:S?.correctionSlope', 'nightBefore:h.nightBefore,...__hrQual({...e0,heatDamage:h.heatDamage,heatDecision:h.heatDecision},S),correctionSlope:S?.correctionSlope'],
  ['load editor: the load behind the math', 'P=(0,J.useMemo)(()=>{if(!k||!S)return null;', 'e0=e,P=(0,J.useMemo)(()=>{if(!k||!S)return null;'],
  ['load editor: save', 'foreignMaterial:Number(h.foreignMaterial)||0,deliveredTons:j,', 'foreignMaterial:Number(h.foreignMaterial)||0,heatDamage:Number(h.heatDamage)||0,heatDecision:__hrOver(h.heatDamage,1)>0?h.heatDecision:``,deliveredTons:j,'],
  [
    'load editor: heat damage and dock or reject',
    'onChange:e=>F(`foreignMaterial`,e.target.value)})]}),',
    `onChange:e=>F(\`foreignMaterial\`,e.target.value)})]}),${field('editHeat', 'h.heatDamage', 'F')}]}),__hrOver(h.heatDamage,1)>0?(0,X.jsxs)(\`div\`,{className:\`field\`,children:[(0,X.jsx)(\`label\`,{htmlFor:\`editHeatDecision\`,children:\`Heat over 1%: office decision\`}),(0,X.jsxs)(\`select\`,{id:\`editHeatDecision\`,value:h.heatDecision,onChange:e=>F(\`heatDecision\`,e.target.value),children:[(0,X.jsx)(\`option\`,{value:\`\`,children:\`Choose… (docked until then)\`}),(0,X.jsx)(\`option\`,{value:\`dock\`,children:\`Dock $0.12 / bu\`}),(0,X.jsx)(\`option\`,{value:\`reject\`,children:\`Reject the load (pays $0)\`})]})]}):null,`,
  ],
  [
    'load editor: docks',
    '(0,X.jsxs)(`div`,{className:`result-cell`,children:[(0,X.jsx)(`div`,{className:`label`,children:`Premium / net`})',
    `${dockCell('P')}(0,X.jsxs)(\`div\`,{className:\`result-cell\`,children:[(0,X.jsx)(\`div\`,{className:\`label\`,children:\`Premium / net\`})`,
  ],

  ['Load audit: docks summed', 'e.net+=t.result.netPayout,e.padDock+=', 'e.net+=t.result.netPayout,e.dock=(e.dock||0)+(t.unpriced?0:t.result.qualityDock),e.padDock+='],
  ['Load audit: docks total', '(0,X.jsxs)(`div`,{className:`dash-season-stat`,children:[(0,X.jsx)(`span`,{className:`dash-season-label`,children:`Pad dock`})', '(0,X.jsxs)(`div`,{className:`dash-season-stat`,children:[(0,X.jsx)(`span`,{className:`dash-season-label`,children:`Exhibit B docks`}),(0,X.jsx)(`strong`,{children:q(0-(E.dock||0))})]}),(0,X.jsxs)(`div`,{className:`dash-season-stat`,children:[(0,X.jsx)(`span`,{className:`dash-season-label`,children:`Pad dock`})'],
  ['Load audit: docks under the net', 'children:e.unpriced?`—`:q(e.result.netPayout)})', 'children:e.unpriced?`—`:[q(e.result.netPayout),__hrDockWords(e.result)?(0,X.jsx)(`div`,{className:`muted`,style:{fontSize:12,whiteSpace:`normal`,minWidth:150},children:__hrDockWords(e.result)},`dock`):null]})'],
  [
    'Load audit: flags',
    'children:`BW<54`})',
    'children:`BW<${e.result.lightLimit}`}),__hrOver(e.load.heatDamage,1)>0?(0,X.jsx)(`span`,{className:`flag flag-bad`,children:e.load.heatDecision===`reject`?`Rejected: heat`:e.load.heatDecision===`dock`?`Heat dock`:`Heat: dock or reject?`}):null',
  ],
  ['Load audit CSV: headings', '.Notes.Created at`', '.Notes.Created at.Heat damage %.Heat decision.FM dock $.Light corn dock $.Heat dock $`'],
  ['Load audit CSV: values', 't.load.notes??``,t.load.createdAt]', 't.load.notes??``,t.load.createdAt,Number(t.load.heatDamage)||0,t.load.heatDecision||``,...(t.unpriced?[``,``,``]:[t.result.fmDock.toFixed(2),t.result.lightDock.toFixed(2),t.result.heatDock.toFixed(2)])]'],

  ['Settlements: docks summed', 'e.net+=n.netPayout,e.moistureSum+=n.moisture,', 'e.net+=n.netPayout,e.dock=(e.dock||0)+(n.unpriced?0:n.qualityDock),e.moistureSum+=n.moisture,'],
  ['Settlements: docks', '` · pad dock / pull-out `,q(0-V.fees),', 'V.dock>0?` · Exhibit B docks ${q(0-V.dock)}`:``,` · pad dock / pull-out `,q(0-V.fees),'],

  ['Dairy Analytics: docks in the build-up', allInRow, `(0,X.jsxs)(\`tr\`,{children:[(0,X.jsx)(\`td\`,{style:{whiteSpace:\`pre\`},children:\`    of which Exhibit B docks (foreign material, light corn, heat), taken off grower pay\`}),(0,X.jsx)(\`td\`,{className:\`muted\`,style:{textAlign:\`right\`},children:q(L.quality)})]}),${allInRow}`],
  ['Dairy Analytics export: docks in the build-up', '<div><span>of which pad dock fees (paid by the grower, not by you)</span>', '<div><span>of which Exhibit B docks (foreign material, light corn, heat; taken off grower pay)</span><strong>${q(__hrAllIn(o).quality)}</strong></div><div><span>of which pad dock fees (paid by the grower, not by you)</span>'],

  ['printed contract: Exhibit B says 54 lb/bu', 'Test Weight &lt; 52 lb/bu @15.5% Moisture', 'Test Weight &lt; 54 lb/bu @15.5% Moisture'],
  ['printed contract: a signed contract keeps its limit', 'let n=_i;n=n.replace(/<\\/?s>/g,``)', 'let n=_i;n=n.replace(`Test Weight &lt; 54 lb`,`Test Weight &lt; ${__hrLight(t)} lb`).replace(/<\\/?s>/g,``)'],
  ['Word contract: a signed contract keeps its limit', '{runs:i,full:a}=mr(r),o=yr(t.contractDate);', '{runs:i,full:a}=mr(r),o=yr(t.contractDate);{let e=/(Test Weight\\s*<\\s*)(\\d\\d)/.exec(a);e&&(hr(i,e.index+e[1].length,e.index+e[0].length,String(__hrLight(n))),a=i.map(e=>e.text).join(``))}'],
]
for (const [label, from, to] of edits) main = once(label, main, from, to, mainName)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
