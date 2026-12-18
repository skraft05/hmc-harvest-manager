#!/usr/bin/env node
/**
 * Pile before shrink is the all-in cost before shrink (Stratton, Nov 2026).
 *
 * Dairy Analytics used to value the pile as finished corrected tons x finish
 * $/ton, where finish $/ton is the price turned into $/ton at 2,000 / 56 =
 * 35.714 bu/ton, plus PGCIL. That left out the moisture premium, CCA and the
 * pad dock / pull-out fees, and it used a different bushels-per-ton from the
 * payout (35.71).
 *
 * Now a row has an all-in cost: price x corrected bushels at 35.71 bu/ton +
 * moisture premium + CCA + pad dock + pull-out fees + PGCIL $. CCA and the fees
 * come off what growers are paid, but the user still pays them out, so they are
 * cost. Pile before shrink is that all-in cost; with 0% shrink they are equal to
 * the cent. Pile after shrink is the pile before shrink x (1 + shrink %), so
 * Shrink extra $ is pile after - pile before, $0 at 0% shrink. Cost + interest
 * is the all-in cost + interest. What growers are paid (Net after fees), every
 * statement, settlement and payout number is unchanged, and so are the Finish
 * $/ton cells (the price-list $/ton). The screen and the printed sheet show the
 * build-up line by line. A row with no price has no cost.
 *
 * Same method as the other patch scripts: exact-text replacements, each must
 * match once, safe to run again. Run the other patch scripts first.
 *
 *   node scripts/patch-main-pile-all-in.mjs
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

function once(label, text, from, to, file) {
  if (text.includes(to)) {
    changes.push(`already applied: ${label}`)
    return text
  }
  const sources = (Array.isArray(from) ? from : [from]).filter((source) => source && source !== to)
  for (const source of sources) {
    const count = text.split(source).length - 1
    if (count === 1) {
      changes.push(`patched: ${label}`)
      return text.replace(source, () => to)
    }
  }
  throw new Error(`${label}: expected exactly one match in ${file}`)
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

share('hmcRuleAllInLines', '__hrAllIn')

inChunk(
  'Dairy rows: all-in cost; pile before shrink is the all-in cost; pile after shrink marks it up by shrink %',
  'ue=pt(oe,w),de=mt(p,w,ie),fe=Math.max(0,de-ue),',
  'ue=hmcRuleAllInCost(re,y,x,S,le,hmcRuleTranchePriced(e)),de=ue*ut(ie),fe=Math.max(0,de-ue),',
)
inChunk('Dairy rows carry their all-in cost', 'finishPerTonAfterInterest:Se,fullPileBeforeShrink:ue,', 'finishPerTonAfterInterest:Se,allInCost:ue,fullPileBeforeShrink:ue,')
inChunk('Dairy rows: cost + interest is the all-in cost + interest', 'costWithInterest:re+le+E})', 'costWithInterest:ue+E})')
inChunk(
  'Dairy totals add up the all-in build-up',
  'fullPileBeforeShrink:e.fullPileBeforeShrink+t.fullPileBeforeShrink,',
  'allInCost:e.allInCost+t.allInCost,grossCorn:e.grossCorn+(t.grossPayout-t.moisturePremium),moisturePremium:e.moisturePremium+t.moisturePremium,cca:e.cca+t.cca,fullPileBeforeShrink:e.fullPileBeforeShrink+t.fullPileBeforeShrink,',
)
inChunk('Dairy totals start the all-in build-up at 0', 'fullPilePrice:0,fullPileBeforeShrink:0,', 'fullPilePrice:0,allInCost:0,grossCorn:0,moisturePremium:0,cca:0,fullPileBeforeShrink:0,')

inMain('Dairy screen: stat label', '`Pile before shrink`}),(0,X.jsx)(`strong`,{children:q(d.fullPileBeforeShrink)})', '`Pile before shrink (all-in)`}),(0,X.jsx)(`strong`,{children:q(d.fullPileBeforeShrink)})')
inMain('Dairy table: column label', '(0,X.jsx)(`th`,{children:`Pile before shrink`})', '(0,X.jsx)(`th`,{children:`Pile before shrink (all-in)`})')
inMain('Dairy sheet: column label', '$/DM # after interest,Pile before shrink,Pile after shrink,Shrink extra $', '$/DM # after interest,Pile before shrink (all-in),Pile after shrink,Shrink extra $')
inMain('Dairy sheet: summary label', '<span>Pile before shrink</span>', '<span>Pile before shrink (all-in)</span>')

inMain('Dairy table: cost column label', '(0,X.jsx)(`th`,{children:`Cost + interest`})', '(0,X.jsx)(`th`,{children:`All-in cost + interest`})')
inMain('Dairy sheet: cost column label', 'Pile after shrink + int.,Cost + interest`', 'Pile after shrink + int.,All-in cost + interest`')
inMain('Dairy table: total cost + interest', 'q(d.netPayout+d.pgcilCost+d.interestCarry)', 'q(d.allInCost+d.interestCarry)')
inMain('Dairy sheet: total cost + interest', 'v=o.netPayout+o.pgcilCost+o.interestCarry,', 'v=o.allInCost+o.interestCarry,')

const SCREEN_INTRO = 'What the corn cost you before shrink, all loads: price × corrected bushels (35.71 bu/ton) + moisture premium + PGCIL. The corn assessment is taken from the grower\'s check and sent to the Colorado Corn Promotion Council. It is not your cost, and the grower does not keep it. Pull-out, feed, and pad docks are paid by the grower, not by you. Growers are paid the Net after fees, as before.'
const PREV_SCREEN_INTRO = 'What the corn cost you before shrink, all loads. CCA and the pad dock / pull-out fees come off what growers are paid, but you still pay them out, so they stay in your cost. Growers are paid the Net after fees, as before.'
const SCREEN_LINES = [
  ['Corn: price × corrected bushels (35.71 bu/ton)', 'corn', false],
  ['+ Moisture premium', 'premium', false],
  ['= Gross: what the loads come to, before the assessment and docks come off', 'gross', true],
  ['    of which paid to growers (Net after fees, unchanged)', 'net', false, true],
  ['    of which CCA, withheld for the Colorado Corn Promotion Council (not your cost; the grower does not keep it)', 'cca', false, true],
  ['    of which pad dock fees, paid by the grower, not by you', 'padDock', false, true],
  ['    of which pull-out fees, paid by the grower, not by you', 'pullOut', false, true],
  ['+ PGCIL', 'pgcil', false],
  ['= All-in cost before shrink (Pile before shrink at 0% shrink)', 'total', true],
]
const PREV_SCREEN_LINES = [
  ['Corn: price × corrected bushels (35.71 bu/ton)', 'corn', false],
  ['+ Moisture premium', 'premium', false],
  ['= Gross: what the loads come to, before CCA and fees come off', 'gross', true],
  ['    of which paid to growers (Net after fees, unchanged)', 'net', false, true],
  ['    of which CCA, paid by you (not to growers)', 'cca', false, true],
  ['    of which pad dock fees, paid by you (not to growers)', 'padDock', false, true],
  ['    of which pull-out fees, paid by you (not to growers)', 'pullOut', false, true],
  ['+ PGCIL', 'pgcil', false],
  ['= All-in cost before shrink (Pile before shrink at 0% shrink)', 'total', true],
]
function screenRows(lines) {
  return lines.map(([label, key, bold, muted]) => {
    const name = bold ? `(0,X.jsx)(\`strong\`,{children:\`${label}\`})` : `\`${label}\``
    const value = bold ? `(0,X.jsx)(\`strong\`,{children:q(L.${key})})` : `q(L.${key})`
    const cls = muted ? ',className:`muted`' : ''
    return `(0,X.jsxs)(\`tr\`,{children:[(0,X.jsx)(\`td\`,{style:{whiteSpace:\`pre\`},children:${name}}),(0,X.jsx)(\`td\`,{${cls.slice(1) ? cls.slice(1) + ',' : ''}style:{textAlign:\`right\`},children:${value}})]})`
  }).join(',')
}
function screenBlock(intro, lines) {
  return '(0,X.jsx)(`h2`,{className:`section-title`,children:`All-in cost build-up`}),(0,X.jsx)(`p`,{className:`muted`,children:`' + intro + '`}),(L=>(0,X.jsx)(`table`,{className:`data-table`,id:`allInBuildUp`,style:{maxWidth:640,marginBottom:16},children:(0,X.jsxs)(`tbody`,{children:[' + screenRows(lines) + ']})}))(__hrAllIn(d)),(0,X.jsx)(`h2`,{className:`section-title`,children:`How pile & interest are calculated`})'
}
if (!main.includes('__ccD&&__ccD.code!==`CO`')) {
  inMain(
    'Dairy screen shows the all-in cost build-up line by line',
    [
      screenBlock(PREV_SCREEN_INTRO, PREV_SCREEN_LINES),
      '(0,X.jsx)(`h2`,{className:`section-title`,children:`How pile & interest are calculated`})',
    ],
    screenBlock(SCREEN_INTRO, SCREEN_LINES),
  )
} else {
  changes.push('already applied: Dairy screen shows the all-in cost build-up line by line (multi-state checkoff)')
}

const SHEET_LINES = [
  ['Corn: price × corrected bu (35.71 bu/ton)', 'corn'],
  ['Moisture premium', 'premium'],
  ['Gross, before the assessment and docks come off', 'gross'],
  ['of which paid to growers (Net after fees)', 'net'],
  ['of which CCA (withheld for the Colorado Corn Promotion Council; not your cost; the grower does not keep it)', 'cca'],
  ['of which pad dock fees (paid by the grower, not by you)', 'padDock'],
  ['of which pull-out fees (paid by the grower, not by you)', 'pullOut'],
  ['PGCIL', 'pgcil'],
  ['All-in cost before shrink', 'total'],
]
const PREV_SHEET_LINES = [
  ['Corn: price × corrected bu (35.71 bu/ton)', 'corn'],
  ['Moisture premium', 'premium'],
  ['Gross, before CCA and fees come off', 'gross'],
  ['of which paid to growers (Net after fees)', 'net'],
  ['of which CCA (paid by you, not to growers)', 'cca'],
  ['of which pad dock fees (paid by you, not to growers)', 'padDock'],
  ['of which pull-out fees (paid by you, not to growers)', 'pullOut'],
  ['PGCIL', 'pgcil'],
  ['All-in cost before shrink', 'total'],
]
const sheetRows = (lines) => lines.map(([label, key]) => `<div><span>${label}</span><strong>\${q(__hrAllIn(o).${key})}</strong></div>`).join('')
const sheetHead = '<div><span>Net after fees (paid to growers)</span><strong>${q(o.netPayout)}</strong></div>'
if (!main.includes('__ccS&&__ccS.code!==`CO`')) {
  inMain(
    'Dairy sheet prints the all-in cost build-up line by line',
    [
      sheetHead + sheetRows(PREV_SHEET_LINES),
      '<div><span>Net after fees</span><strong>${q(o.netPayout)}</strong></div>',
    ],
    sheetHead + sheetRows(SHEET_LINES),
  )
} else {
  changes.push('already applied: Dairy sheet prints the all-in cost build-up line by line (multi-state checkoff)')
}

const DAIRY_INTRO = 'Grower payouts still use pre-shrink corrected tons. Pile before shrink is the all-in cost before shrink: price × corrected bushels at 35.71 bu/ton + moisture premium + PGCIL, after the corn assessment and the pull-out, feed, and pad docks come off (see All-in cost build-up below). The assessment is taken from the grower\'s check and sent to the Colorado Corn Promotion Council. It is not your cost, and the grower does not keep it. Pull-out, feed, and pad docks are paid by the grower, not by you. With 0% shrink, pile before shrink equals the all-in cost. PGCIL interest starts on `,y,'
const PREV_DAIRY_INTRO = 'Grower payouts still use pre-shrink corrected tons. Pile before shrink is the all-in cost before shrink: gross corn (price × corrected bushels at 35.71 bu/ton) + moisture premium + PGCIL $ (see All-in cost build-up below). That is what growers are paid (Net after fees) plus the CCA and the pad dock / pull-out fees that come off their pay, which you still pay out, plus PGCIL. With 0% shrink, pile before shrink equals the all-in cost. PGCIL interest starts on `,y,'
inMain(
  'Dairy screen intro says what pile before shrink is',
  [PREV_DAIRY_INTRO, 'Grower payouts still use pre-shrink corrected tons. PGCIL interest starts on `,y,'],
  DAIRY_INTRO,
)
inMain(
  'How pile is calculated: finish $/ton is the price-list basis',
  '`Finish $/ton (before shrink)`}),` = $ at 15.5% moisture ton + PGCIL $/ton.`',
  '`Finish $/ton (before shrink)`}),` = $ at 15.5% moisture ton + PGCIL $/ton (price-list $/ton: no moisture premium, CCA or fees).`',
)
inMain(
  'How pile is calculated: pile before shrink',
  [
    '`Pile before shrink`}),` = all-in cost before shrink = price × corrected bushels (35.71 bu/ton) + moisture premium + PGCIL $ on corrected tons = Net after fees + CCA + pad dock + pull-out fees + PGCIL (CCA and fees come off grower pay but are your cost). With 0% shrink it equals the all-in cost.`',
    '`Pile before shrink`}),` = finished corrected tons × finish $/ton (remaining inventory at purchase $/ton — lower $).`',
  ],
  '`Pile before shrink`}),` = all-in cost before shrink = price × corrected bushels (35.71 bu/ton) + moisture premium + PGCIL, after the corn assessment and the pull-out, feed, and pad docks come off. The assessment goes to the Colorado Corn Promotion Council, not to you and not to the grower. Those docks are paid by the grower. With 0% shrink it equals the all-in cost.`',
)
inMain(
  'How pile is calculated: pile after shrink',
  '` = (inbound corrected tons × finish $/ton) × (1 + `,K(_,1),`%) — paid-for pile marked up by shrink% (higher $ than before shrink).`',
  '` = pile before shrink × (1 + `,K(_,1),`%) — the all-in cost of all inbound product, marked up by shrink% (higher $ than before shrink).`',
)
inMain(
  'How pile is calculated: $/ton columns',
  '` = pile $ at that stage ÷ finished corrected tons.`',
  '` = pile $ at that stage ÷ finished corrected tons (the totals row and the summary; a row’s Finish $/ton cells are the price-list $/ton).`',
)
inMain(
  'Pricing Rules example uses the all-in pile',
  '`Example: 100 tons @ $100 → pile before shrink $`,K(100*(1-g/100)*100,0),` (`,K(100*(1-g/100),0),` t × $100); pile after shrink $`',
  '`Example: 100 tons @ $100 all-in → pile before shrink $`,K(1e4,0),` (what the 100 t cost you, before shrink); pile after shrink $`',
)

fs.writeFileSync(chunkPath, chunk)
fs.writeFileSync(mainPath, main)
console.log(changes.join('\n'))
