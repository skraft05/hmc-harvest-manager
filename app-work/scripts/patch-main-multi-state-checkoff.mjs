#!/usr/bin/env node
/**
 * Wires multi-state US corn checkoff assessments and the company state selector
 * into the built main bundle and shared chunk.
 *
 *  - shared chunk (jsx-runtime-*.js):
 *      - adds default `state: 'CO'` to the default companyProfile (`zt`) so
 *        every existing Colorado company stays 100% backward compatible.
 *      - adds `hmcStateAssessment()` and wires `calculateLoad` to compute
 *        per-bushel, percent-of-value, or $0 withholding from the active
 *        company state (still honoring Math Check local formula overrides via
 *        `hmcFormulaFx('coloradoCornAssessment', ...)`).
 *      - updates Settlement, Load, and Progress sheet assessment labels from
 *        the active state (exact existing Colorado wording when state === 'CO').
 *  - main bundle (main-*.js):
 *      - mounts `window.HmcCass.CompanyStateSelector` inside Company & Access.
 *      - delegates CARF / remittance report building (`nt`) and HTML rendering
 *        (`at`) to `window.HmcCass.checkoff`.
 *      - updates Harvest Day, Audit, Settlements, Dairy Analytics, Export, and
 *        App Health self-check for multi-state checkoffs and no-assessment states.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again.
 *
 *   node scripts/patch-main-multi-state-checkoff.mjs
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

const changes = []

function once(label, text, done, from, to, file) {
  if (text.includes(done)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${label}: expected exactly one match in ${file}, found ${count}`)
  changes.push(`patched: ${label}`)
  return text.replace(from, () => to)
}

/* ==================== Shared chunk (jsx-runtime-*.js) ==================== */

chunk = once(
  'chunk: default companyProfile includes state: CO',
  chunk,
  'cityStateZip:`Harrow Bend, CO 80500`,state:`CO`',
  'cityStateZip:`Harrow Bend, CO 80500`',
  'cityStateZip:`Harrow Bend, CO 80500`,state:`CO`',
  chunkName,
)

chunk = once(
  'chunk: add hmcStateAssessment & label helpers',
  chunk,
  'function hmcStateAssessment(',
  'function hmcFormulaFx(',
  'function hmcCheckoffCfg(){let c=typeof globalThis<`u`&&globalThis.HmcCass&&globalThis.HmcCass.checkoff;return c&&c.getActiveConfig?c.getActiveConfig():null}function hmcStateAssessment(bu,tranches,singlePrice,premium){let c=typeof globalThis<`u`&&globalThis.HmcCass&&globalThis.HmcCass.checkoff;if(!c||!c.getActiveConfig||!c.computeAssessment)return bu*ne;let cfg=c.getActiveConfig();if(!cfg.hasAssessment||cfg.rateType===`none`)return 0;if(cfg.rateType===`percent_of_value`){let g=hmcRuleBlend(tranches,singlePrice,bu,premium,0).gross;return c.computeAssessment(cfg,{correctedBushels:bu,grossValue:g})}return c.computeAssessment(cfg,{correctedBushels:bu})}function hmcCheckoffSettlementLabel(){let c=typeof globalThis<`u`&&globalThis.HmcCass&&globalThis.HmcCass.checkoff;return c&&c.settlementLineLabel?c.settlementLineLabel(c.getActiveConfig()):`Colorado Corn Assessment $0.01/Bushel total`}function hmcCheckoffShortLabel(){let cfg=hmcCheckoffCfg();return cfg?cfg.shortLabel:`CCA`}function hmcFormulaFx(',
  chunkName,
)

chunk = once(
  'chunk: calculateLoad uses hmcStateAssessment',
  chunk,
  '()=>hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d)',
  'f=hmcFormulaFx(`coloradoCornAssessment`,{correctedBushels:l},()=>l*ne)',
  'f=hmcFormulaFx(`coloradoCornAssessment`,{correctedBushels:l},()=>hmcStateAssessment(l,e.tranches,e.contractPricePerBu,d))',
  chunkName,
)

chunk = once(
  'chunk: settlement sheet assessment line label is state-aware',
  chunk,
  '${E(hmcCheckoffSettlementLabel(),M(v.cca)',
  '${E(`Colorado Corn Assessment $0.01/Bushel total`,M(v.cca)',
  '${E(hmcCheckoffSettlementLabel(),M(v.cca)',
  chunkName,
)

chunk = once(
  'chunk: load sheet CCA header is state-aware',
  chunk,
  '<th>${hmcCheckoffShortLabel()===`CCA`?`CCA (bushel tax)`:hmcCheckoffShortLabel()}</th>',
  '<th>CCA (bushel tax)</th>',
  '<th>${hmcCheckoffShortLabel()===`CCA`?`CCA (bushel tax)`:hmcCheckoffShortLabel()}</th>',
  chunkName,
)

chunk = once(
  'chunk: progress sheet CCA header is state-aware',
  chunk,
  '<th>${hmcCheckoffShortLabel()}</th>\n          <th>Gross payout</th>',
  '<th>CCA</th>\n          <th>Gross payout</th>',
  '<th>${hmcCheckoffShortLabel()}</th>\n          <th>Gross payout</th>',
  chunkName,
)

/* ==================== Main bundle (main-*.js) ==================== */

main = once(
  'main: delegate CARF builder nt() to HmcCass.checkoff.buildReports',
  main,
  'window.HmcCass?.checkoff?.buildReports',
  'function nt(e,t,n){let r=new Map;',
  'function nt(e,t,n){if(window.HmcCass?.checkoff?.buildReports)return window.HmcCass.checkoff.buildReports(e,t,n,{calculateLoad:L,tranchePrice:ae});let r=new Map;',
  mainName,
)

main = once(
  'main: delegate CARF renderer at() to HmcCass.checkoff.renderReportHtml',
  main,
  'window.HmcCass?.checkoff?.renderReportHtml',
  'function at(e,t,n={}){let r=n.includeInstructions!==!1,',
  'function at(e,t,n={}){if(window.HmcCass?.checkoff?.renderReportHtml)return window.HmcCass.checkoff.renderReportHtml(e,t,n);let r=n.includeInstructions!==!1,',
  mainName,
)

main = once(
  'main: mount CompanyStateSelector in Company & Access',
  main,
  'window.HmcCass.CompanyStateSelector',
  '(0,X.jsx)(`label`,{children:`City, state, ZIP`}),(0,X.jsx)(`input`,{value:e.cityStateZip,onChange:e=>n({cityStateZip:e.target.value})})]})',
  '(0,X.jsx)(`label`,{children:`City, state, ZIP`}),(0,X.jsx)(`input`,{value:e.cityStateZip,onChange:e=>n({cityStateZip:e.target.value})})]}),window.HmcCass?.CompanyStateSelector?(0,X.jsx)(window.HmcCass.CompanyStateSelector,{}):null',
  mainName,
)

main = once(
  'main: Harvest Day assessment box uses active state label & hint',
  main,
  'window.HmcCass?.checkoff?.rateHint',
  'children:[(0,X.jsx)(`div`,{className:`label`,children:`CCA (bushel tax)`}),(0,X.jsx)(`div`,{className:`value`,children:q(G.coloradoCornAssessment)}),(0,X.jsx)(`div`,{className:`hint`,children:G.ccaHint||`−$0.01 / corrected bu`})]}',
  'children:[(0,X.jsx)(`div`,{className:`label`,children:(()=>{let c=window.HmcCass?.checkoff?.getActiveConfig?.();return !c||c.code===`CO`?`CCA (bushel tax)`:c.hasAssessment?c.shortLabel:`State checkoff`})()}),(0,X.jsx)(`div`,{className:`value`,children:q(G.coloradoCornAssessment)}),(0,X.jsx)(`div`,{className:`hint`,children:G.ccaHint||(window.HmcCass?.checkoff?.rateHint?window.HmcCass.checkoff.rateHint(window.HmcCass.checkoff.getActiveConfig()):`−$0.01 / corrected bu`)})]}',
  mainName,
)

main = once(
  'main: Audit table CCA column header is state-aware',
  main,
  'window.HmcCass?.checkoff?.getActiveConfig?.()?.shortLabel||`CCA`',
  '(0,X.jsx)(`th`,{title:`Colorado Corn Assessment −$0.01/bu`,children:`CCA`})',
  '(0,X.jsx)(`th`,{title:(()=>{let c=window.HmcCass?.checkoff?.getActiveConfig?.();return c?`${c.assessmentName} (${c.rateLabel})`:`Colorado Corn Assessment −$0.01/bu`})(),children:window.HmcCass?.checkoff?.getActiveConfig?.()?.shortLabel||`CCA`})',
  mainName,
)

main = once(
  'main: Settlements CARF memo depends on companyProfile.state',
  main,
  'let me=(0,J.useMemo)(()=>nt(e,t,n),[e,t,n,h?.state]);',
  'let me=(0,J.useMemo)(()=>nt(e,t,n),[e,t,n]);',
  'let me=(0,J.useMemo)(()=>nt(e,t,n),[e,t,n,h?.state]);',
  mainName,
)

main = once(
  'main: Settlements CARF heading & description are state-aware',
  main,
  '__ccState=window.HmcCass?.checkoff?.getActiveConfig?.()',
  'children:[(0,X.jsx)(`h2`,{className:`section-title`,children:`Colorado Corn Assessment — CARF`}),(0,X.jsx)(`p`,{className:`muted`,children:`Official Corn Assessment Reporting Form (Revised October 2021). One form per payout month, auto-filled with each grower receiving a payout that month (corrected bushels × payout %, assessment $0.01/bu). Remit to Colorado Corn Promotion Council.`})',
  'children:(()=>{let __ccState=window.HmcCass?.checkoff?.getActiveConfig?.();if(__ccState&&!__ccState.hasAssessment)return[(0,X.jsx)(`h2`,{className:`section-title`,children:`State Corn Assessment (${__ccState.name})`}),(0,X.jsx)(`div`,{className:`banner ok`,style:{marginTop:8},children:`No state corn checkoff assessment applies for ${__ccState.name}. $0.00 is withheld from grower payouts and no state remittance form is required.`})];return[(0,X.jsx)(`h2`,{className:`section-title`,children:__ccState&&__ccState.code!==`CO`?`${__ccState.assessmentName} — ${__ccState.formShortName}`:`Colorado Corn Assessment — CARF`}),(0,X.jsx)(`p`,{className:`muted`,children:__ccState&&__ccState.code!==`CO`?`${__ccState.rateLabel}. ${__ccState.dueDateDescription}. Remit to ${__ccState.remitToName||__ccState.councilName}.`:`Official Corn Assessment Reporting Form (Revised October 2021). One form per payout month, auto-filled with each grower receiving a payout that month (corrected bushels × payout %, assessment $0.01/bu). Remit to Colorado Corn Promotion Council.`})]})().concat(window.HmcCass?.checkoff?.getActiveConfig?.()?.hasAssessment===!1?[]:[',
  mainName,
)

main = once(
  'main: close Settlements CARF conditional array',
  main,
  'No reporting months yet. Set payout due dates on each grower’s contract pricing options (Growers tab), or enter harvest loads.`})])})]}):(0,X.jsx)(`div`,{className:`panel panel-pad banner warn`,children:`Import harvest data to see settlements.`})',
  'No reporting months yet. Set payout due dates on each grower’s contract pricing options (Growers tab), or enter harvest loads.`})]})]}):(0,X.jsx)(`div`,{className:`panel panel-pad banner warn`,children:`Import harvest data to see settlements.`})',
  'No reporting months yet. Set payout due dates on each grower’s contract pricing options (Growers tab), or enter harvest loads.`})])})]}):(0,X.jsx)(`div`,{className:`panel panel-pad banner warn`,children:`Import harvest data to see settlements.`})',
  mainName,
)

main = once(
  'main: Export CARF uses state folder name & skips no-assessment states',
  main,
  'window.HmcCass?.checkoff?.exportFolderName',
  'if(b.has(`carf`)){let t=nt(e,n,r);for(let e of t){let t=at(e,S);d.push({relativePath:`04_CARF_Colorado_Corn/${Di(e.reportingPeriodLabel)} — CARF.html`,content:Oi(`CARF — ${e.reportingPeriodLabel}`,t,`carf`)}),v+=1}}',
  'if(b.has(`carf`)){let __cc=window.HmcCass?.checkoff?.getActiveConfig?.(),__dir=window.HmcCass?.checkoff?.exportFolderName?.(__cc)||`04_CARF_Colorado_Corn`,__fn=__cc&&__cc.code!==`CO`?__cc.formShortName:`CARF`,t=nt(e,n,r);for(let e of t){let t=at(e,S);d.push({relativePath:`${__dir}/${Di(e.reportingPeriodLabel)} — ${__fn}.html`,content:Oi(`${__fn} — ${e.reportingPeriodLabel}`,t,`carf`)}),v+=1}}',
  mainName,
)

main = once(
  'main: Health check handles no-assessment state cleanly',
  main,
  'No state corn assessment required',
  'try{let e=nt(o,s,c);for(let t of e){let e=at(t,Ze);if(!e.includes(`carf`)&&!e.includes(`Corn Assessment`))throw Error(`CARF empty for ${t.reportingPeriodLabel}`)}r.push({id:`carf-ok`,severity:`ok`,area:`CARF`,message:e.length?`CARF forms build for ${e.length} payout month(s).`:`CARF builder OK (no payout months with loads yet).`})}',
  'try{let __cc=window.HmcCass?.checkoff?.getActiveConfig?.();if(__cc&&!__cc.hasAssessment){r.push({id:`carf-ok`,severity:`ok`,area:`CARF`,message:`No state corn assessment required for ${__cc.name}.`})}else{let e=nt(o,s,c);for(let t of e){let e=at(t,Ze);if(!e.includes(`carf`)&&!e.includes(`Corn Assessment`))throw Error(`CARF empty for ${t.reportingPeriodLabel}`)}r.push({id:`carf-ok`,severity:`ok`,area:`CARF`,message:e.length?`Remittance forms build for ${e.length} reporting period(s).`:`Checkoff builder OK (no reporting periods with loads yet).`})}}',
  mainName,
)

main = once(
  'main: Dairy Analytics screen build-up line uses active state council while preserving CO literal',
  main,
  '__ccD&&__ccD.code!==`CO`?`    of which',
  'children:`    of which CCA, withheld for the Colorado Corn Promotion Council (not your cost; the grower does not keep it)`',
  'children:(()=>{let __ccD=window.HmcCass?.checkoff?.getActiveConfig?.();return __ccD&&__ccD.code!==`CO`?`    of which ${__ccD.shortLabel}, withheld for ${__ccD.councilName||`state corn checkoff`} (not your cost; the grower does not keep it)`:`    of which CCA, withheld for the Colorado Corn Promotion Council (not your cost; the grower does not keep it)`})()',
  mainName,
)

main = once(
  'main: Dairy Analytics printed sheet build-up line uses active state council while preserving CO literal',
  main,
  '__ccS&&__ccS.code!==`CO`?`<span>of which',
  '<div><span>of which CCA (withheld for the Colorado Corn Promotion Council; not your cost; the grower does not keep it)</span><strong>${q(__hrAllIn(o).cca)}</strong></div>',
  '<div>${(()=>{let __ccS=window.HmcCass?.checkoff?.getActiveConfig?.();return __ccS&&__ccS.code!==`CO`?`<span>of which ${U(__ccS.shortLabel)} (withheld for ${U(__ccS.councilName||`state corn checkoff`)}; not your cost; the grower does not keep it)</span>`:`<span>of which CCA (withheld for the Colorado Corn Promotion Council; not your cost; the grower does not keep it)</span>`})()}<strong>${q(__hrAllIn(o).cca)}</strong></div>',
  mainName,
)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
