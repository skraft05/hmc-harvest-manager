#!/usr/bin/env node
/**
 * Wires the RFV Forage Pricing tab, Company CME quote settings, and HMC all-tranche
 * CME corn futures auto-population + manual-override tracking into the built main bundle.
 *
 * Safe to run more than once (idempotent no-op once applied).
 * Usage: node scripts/patch-main-rfv-pricing.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8')
const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)?.[1]
if (!entry) throw new Error('dist/index.html does not load a main-*.js bundle')
const file = path.join(root, 'dist/assets', entry)
let code = readFileSync(file, 'utf8')
const before = code

function once(label, done, pattern, replace) {
  if (typeof done === 'string' ? code.includes(done) : done.test(code)) {
    console.log(`already applied: ${label}`)
    return
  }
  const patterns = Array.isArray(pattern) ? pattern : [pattern]
  for (const pat of patterns) {
    const matches =
      typeof pat === 'string'
        ? code.split(pat).length - 1
        : (code.match(new RegExp(pat.source, pat.flags.includes('g') ? pat.flags : pat.flags + 'g')) || []).length
    if (matches === 1) {
      code = code.replace(pat, typeof replace === 'function' ? replace : () => replace)
      console.log(`patched: ${label}`)
      return
    }
    if (matches > 1) throw new Error(`${label}: expected 1 match in ${entry}, found ${matches}`)
  }
  throw new Error(`${label}: pattern not found in ${entry}`)
}

once(
  'sidebar RFV pricing entry (between Company and access and Resell)',
  '{id:`admin`,label:`Company and access`,adminOnly:!0},{id:`rfv`,label:`RFV pricing`},{id:`resell`',
  [
    // Bundle patched earlier with RFV pricing right after Pricing Rules:
    '{id:`pricing`,label:`Pricing Rules`,adminOnly:!0},{id:`rfv`,label:`RFV pricing`},{id:`admin`,label:`Company and access`,adminOnly:!0}',
    // Unpatched base bundle:
    '{id:`admin`,label:`Company and access`,adminOnly:!0},{id:`resell`',
  ],
  (m) =>
    m.startsWith('{id:`pricing`')
      ? '{id:`pricing`,label:`Pricing Rules`,adminOnly:!0},{id:`admin`,label:`Company and access`,adminOnly:!0},{id:`rfv`,label:`RFV pricing`}'
      : '{id:`admin`,label:`Company and access`,adminOnly:!0},{id:`rfv`,label:`RFV pricing`},{id:`resell`',
)

once(
  'scale-house access includes RFV pricing',
  /Te=\[[^\]]*`rfv`/,
  /(Te=\[[^\]]*`auditall`)(?=[,\]])/,
  (_, prefix) => `${prefix},\`rfv\``,
)

once(
  'route renders __cass.RfvPricing',
  'e===`rfv`&&__cass&&__cass.RfvPricing',
  'e===`pricing`?(0,X.jsx)(Sn,{children:__cw(`Pricing`,ps)}):null,',
  'e===`rfv`&&__cass&&__cass.RfvPricing?(0,X.jsx)(__cass.RfvPricing,{}):null,e===`pricing`?(0,X.jsx)(Sn,{children:__cw(`Pricing`,ps)}):null,',
)

once(
  'Company & access renders __cass.CmeSettings',
  '__cass&&__cass.CmeSettings',
  '__cass&&__cass.Facilities?(0,X.jsx)(__cass.Facilities,{}):null',
  '__cass&&__cass.Facilities?(0,X.jsx)(__cass.Facilities,{}):null,__cass&&__cass.CmeSettings?(0,X.jsx)(__cass.CmeSettings,{compact:!0}):null',
)

once(
  'new contract default tranche uses cached/live CME quote when enabled',
  'window.HmcCass?.cme?.newTrancheWithQuote',
  'tranches:[mn()],infoPremiumAddon:!1',
  'tranches:[((t)=>{let y=String(new Date().getFullYear());return window.HmcCass?.cme?.newTrancheWithQuote?window.HmcCass.cme.newTrancheWithQuote(t,{harvestYear:y}):t})(mn())],infoPremiumAddon:!1',
)

once(
  'Add tranche button in Growers populates matched CME quote cleanly',
  '__cass?.cme?.newTrancheWithQuote',
  'if(!t.combinable){ce({tranches:[mn({option:e,label:t.shortLabel,percentOfTons:1,payoutDueDate:t.defaultDue})]});return}let n=W.tranches.filter(e=>e.option!==`opt6_average`&&e.option!==`opt7_set_offer`);ce({tranches:[...n,mn({option:e,label:t.shortLabel,percentOfTons:n.length?.25:1,payoutDueDate:t.defaultDue})]})',
  'let wrap=x=>__cass?.cme?.newTrancheWithQuote?__cass.cme.newTrancheWithQuote(x,W):x;if(!t.combinable){ce({tranches:[wrap(mn({option:e,label:t.shortLabel,percentOfTons:1,payoutDueDate:t.defaultDue}))]});return}let n=W.tranches.filter(e=>e.option!==`opt6_average`&&e.option!==`opt7_set_offer`);ce({tranches:[...n,wrap(mn({option:e,label:t.shortLabel,percentOfTons:n.length?.25:1,payoutDueDate:t.defaultDue}))]})',
)

once(
  'Growers contract editor displays CME banner above pricing tranches',
  '__cass.cme.HmcContractBanner',
  'W.tranches.map(e=>{let t=fe.find',
  '__cass&&__cass.cme&&__cass.cme.HmcContractBanner?(0,X.jsx)(__cass.cme.HmcContractBanner,{contract:W}):null,W.tranches.map(e=>{let t=fe.find',
)

once(
  'Tranche header uses dynamic contract month & symbol label',
  '__cass?.cme?.optionBoardLabel?__cass.cme.optionBoardLabel(t,W):t?.boardLabel',
  '[t?.shortLabel??e.label,` —`,` `,t?.boardLabel]',
  '[t?.shortLabel??e.label,` —`,` `,__cass?.cme?.optionBoardLabel?__cass.cme.optionBoardLabel(t,W):t?.boardLabel]',
)

once(
  'Option dropdown in Growers uses harvest year labels and syncs all CME options',
  '__cass?.cme?.switchTrancheOption',
  [
    // From PR #51 Dec-only patch:
    'onChange:t=>{let n=t.target.value,r=fe.find(e=>e.id===n),patch={option:n,label:r.shortLabel,payoutDueDate:e.payoutDueDate||r.defaultDue};!e.cmePrice&&e.cmeSource!==`manual`&&n.includes(`_dec_`)&&__cass?.cme?.newTrancheWithQuote&&(patch=__cass.cme.newTrancheWithQuote({...e,...patch},W));le(e.id,patch)},children:fe.map(e=>{let hy=String(W.harvestYear||``).trim(),lbl=e.id===`opt2_dec_2026`&&/^20\\d{2}$/.test(hy)?`${hy} Dec CME + Basis (ZCZ${hy.slice(-2)})`:e.boardLabel;return(0,X.jsxs)(`option`,{value:e.id,children:[e.shortLabel,`: `,lbl]},e.id)})',
    // From unpatched base bundle:
    'onChange:t=>{let n=t.target.value,r=fe.find(e=>e.id===n);le(e.id,{option:n,label:r.shortLabel,payoutDueDate:e.payoutDueDate||r.defaultDue})},children:fe.map(e=>(0,X.jsxs)(`option`,{value:e.id,children:[e.shortLabel,`: `,e.boardLabel]},e.id))',
  ],
  'onChange:t=>{let n=t.target.value,r=fe.find(e=>e.id===n),patch=__cass?.cme?.switchTrancheOption?__cass.cme.switchTrancheOption(e,r,W):{option:n,label:r.shortLabel,payoutDueDate:e.payoutDueDate||r.defaultDue};le(e.id,patch)},children:fe.map(e=>{let lbl=__cass?.cme?.optionBoardLabel?__cass.cme.optionBoardLabel(e,W):e.boardLabel;return(0,X.jsxs)(`option`,{value:e.id,children:[e.shortLabel,`: `,lbl]},e.id)})',
)

once(
  'Harvest year edit resyncs auto-filled CME tranches cleanly',
  '__cass?.cme?.resyncContractHarvestYear',
  'onChange:e=>ce({harvestYear:e.target.value})',
  'onChange:e=>{let hy=e.target.value,patch={harvestYear:hy};__cass?.cme?.resyncContractHarvestYear&&(patch.tranches=__cass.cme.resyncContractHarvestYear(W,hy));ce(patch)}',
)

once(
  'CME $/bu input marks manual override (including clears to 0)',
  'cmeSource:`manual`,cmeStale:!1',
  'onChange:t=>le(e.id,{cmePrice:Number(t.target.value)||0})})]}),(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Basis $/bu`})',
  'onChange:t=>le(e.id,{cmePrice:Number(t.target.value)||0,cmeSource:`manual`,cmeStale:!1,cmeError:``})})]}),(0,X.jsxs)(`div`,{className:`field`,children:[(0,X.jsx)(`label`,{children:`Basis $/bu`})',
)

once(
  'Per-tranche CME status & quick-action footer renders in Growers',
  '__cass.cme.HmcTrancheStatus',
  '`% of contracted tons`]}):null]},e.id)',
  '`% of contracted tons`]}):null,__cass&&__cass.cme&&__cass.cme.HmcTrancheStatus?(0,X.jsx)(__cass.cme.HmcTrancheStatus,{contract:W,tranche:e,onPatchTranche:t=>le(e.id,t)}):null]},e.id)',
)

if (code !== before) writeFileSync(file, code)
