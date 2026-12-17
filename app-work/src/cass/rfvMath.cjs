/**
 * RFV-Anchored Forage Pricing Calculator logic.
 * Faithful rebuild of RFV_Forage_Pricing_Calculator.xlsx.
 *
 * Pure CommonJS module so Electron main/tests, CASS React UI, exports,
 * and Audit checks all evaluate the exact same formulas.
 */

'use strict'

const DEFAULT_ANCHOR_MULTIPLIER = 8.0
const DEFAULT_ANCHOR_RFV = 130
const DEFAULT_ANCHOR_DM_PCT = 30.0
const DEFAULT_DEMAND_RATING = 1
const WORKBOOK_EXAMPLE_CME_PRICE = 4.6

const DEMAND_RATING_LEVELS = [
  { rating: 1, label: 'Normal', multiplier: 1.0, pctLabel: '+0%' },
  { rating: 2, label: 'Moderate', multiplier: 1.05, pctLabel: '+5%' },
  { rating: 3, label: 'High', multiplier: 1.1, pctLabel: '+10%' },
  { rating: 4, label: 'Very High', multiplier: 1.15, pctLabel: '+15%' },
  { rating: 5, label: 'Extreme', multiplier: 1.2, pctLabel: '+20%' },
]

function normalizeDemandRating(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_DEMAND_RATING
  return Math.max(1, Math.min(5, Math.round(n)))
}

function demandFactorForRating(rating) {
  const r = normalizeDemandRating(rating)
  return DEMAND_RATING_LEVELS[r - 1] || DEMAND_RATING_LEVELS[0]
}

const WORKBOOK_NOTES = [
  'Multiplier = Anchor Multiplier × (RFV / Anchor RFV) × (DM% / Anchor DM%)',
  'Sorghum and Alfalfa rows use RFV Low / RFV High (editable highlighted inputs). Price Low/High and Median Price calculate automatically.',
  'Grain sorghum typically higher starch/energy than forage sorghum; ranges reflect that difference.',
  'Edit any highlighted cell (corn price, anchors, DM%, CP % DM, RFV Low/High) and all prices update.',
  'Default RFV ranges are typical literature mid-points. Adjust to your lab results.',
  'Small grains and alfalfa priced on 12% moisture (88% DM) basis.',
  'Dry corn shown per bushel (56 lb at 15.5% moisture = 47.32 lb DM).',
]

const WORKBOOK_ROWS = [
  {
    id: 'dry_corn',
    name: 'Dry Corn (Grain)',
    kind: 'dry_corn',
    moisturePct: 15.5,
    dmPct: 84.5,
    cpPct: 9.0,
    rfvLow: null,
    rfvHigh: null,
    notes: 'Energy concentrate; RFV N/A',
    cassCommodity: null,
    cuttingId: null,
  },
  {
    id: 'corn_silage',
    name: 'Corn Silage',
    kind: 'anchor',
    moisturePct: 70.0,
    dmPct: 30.0,
    cpPct: 8.5,
    rfvLow: 130,
    rfvHigh: 130,
    notes: 'Anchor commodity',
    cassCommodity: 'corn_silage',
    cuttingId: null,
  },
  {
    id: 'grain_sorghum_silage',
    name: 'Grain Sorghum Silage',
    kind: 'rfv',
    moisturePct: 70.0,
    dmPct: 30.0,
    cpPct: 9.0,
    rfvLow: 110,
    rfvHigh: 120,
    notes: 'Higher starch; closer to corn silage',
    cassCommodity: 'sorghum_silage',
    cuttingId: null,
  },
  {
    id: 'forage_sorghum_silage',
    name: 'Forage Sorghum Silage',
    kind: 'rfv',
    moisturePct: 70.0,
    dmPct: 30.0,
    cpPct: 8.5,
    rfvLow: 95,
    rfvHigh: 110,
    notes: 'Lower starch; more fiber',
    cassCommodity: 'sorghum_silage',
    cuttingId: null,
  },
  {
    id: 'small_grains_silage',
    name: 'Small Grains Silage',
    kind: 'rfv',
    moisturePct: 12.0,
    dmPct: 88.0,
    cpPct: 13.0,
    rfvLow: 100,
    rfvHigh: 100,
    notes: 'Pricing basis 12% moisture',
    cassCommodity: 'small_grains_silage',
    cuttingId: null,
  },
  {
    id: 'alfalfa_1',
    name: 'Alfalfa Haylage - 1st Cutting',
    kind: 'rfv',
    moisturePct: 12.0,
    dmPct: 88.0,
    cpPct: 18.0,
    rfvLow: 120,
    rfvHigh: 145,
    notes: 'Typically lower RFV range',
    cassCommodity: 'alfalfa_silage',
    cuttingId: 'first',
  },
  {
    id: 'alfalfa_2',
    name: 'Alfalfa Haylage - 2nd Cutting',
    kind: 'rfv',
    moisturePct: 12.0,
    dmPct: 88.0,
    cpPct: 19.0,
    rfvLow: 135,
    rfvHigh: 155,
    notes: 'Mid-range RFV',
    cassCommodity: 'alfalfa_silage',
    cuttingId: 'second',
  },
  {
    id: 'alfalfa_3',
    name: 'Alfalfa Haylage - 3rd Cutting',
    kind: 'rfv',
    moisturePct: 12.0,
    dmPct: 88.0,
    cpPct: 20.0,
    rfvLow: 145,
    rfvHigh: 165,
    notes: 'Higher RFV range',
    cassCommodity: 'alfalfa_silage',
    cuttingId: 'third',
  },
  {
    id: 'alfalfa_4',
    name: 'Alfalfa Haylage - 4th Cutting',
    kind: 'rfv',
    moisturePct: 12.0,
    dmPct: 88.0,
    cpPct: 21.0,
    rfvLow: 155,
    rfvHigh: 175,
    notes: 'Highest RFV range',
    cassCommodity: 'alfalfa_silage',
    cuttingId: 'fourth',
  },
]

function numOrNull(value) {
  if (value === '' || value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function posNum(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function roundPct(value) {
  return Math.round(Number(value) * 1000) / 1000
}

function roundCents(value) {
  return Math.round(Number(value) * 100) / 100
}

function deriveSeasonYear(input, now = new Date()) {
  if (typeof input === 'number' && Number.isInteger(input) && input >= 2000 && input <= 2099) {
    return input
  }
  const s = String(input || '').trim()
  const match = /\b(20\d{2})\b/.exec(s)
  if (match) {
    const parsed = Number(match[1])
    if (parsed >= 2000 && parsed <= 2099) return parsed
  }
  return now instanceof Date && !Number.isNaN(now.getTime()) ? now.getFullYear() : new Date().getFullYear()
}

/**
 * Standard CBOT Corn futures month codes.
 * Harvest year HMC corn tranches trade the active delivery months:
 *   Sept (U, harvest year), Dec (Z, harvest year),
 *   March (H, harvest year + 1), May (K, harvest year + 1), July (N, harvest year + 1).
 */
const CORN_MONTH_SPECS = {
  F: { code: 'F', monthNumber: 1, shortName: 'Jan', cmeMonth: 'JAN' },
  G: { code: 'G', monthNumber: 2, shortName: 'Feb', cmeMonth: 'FEB' },
  H: { code: 'H', monthNumber: 3, shortName: 'March', cmeMonth: 'MAR' },
  J: { code: 'J', monthNumber: 4, shortName: 'April', cmeMonth: 'APR' },
  K: { code: 'K', monthNumber: 5, shortName: 'May', cmeMonth: 'MAY' },
  M: { code: 'M', monthNumber: 6, shortName: 'June', cmeMonth: 'JUN' },
  N: { code: 'N', monthNumber: 7, shortName: 'July', cmeMonth: 'JUL' },
  Q: { code: 'Q', monthNumber: 8, shortName: 'Aug', cmeMonth: 'AUG' },
  U: { code: 'U', monthNumber: 9, shortName: 'Sept', cmeMonth: 'SEP' },
  V: { code: 'V', monthNumber: 10, shortName: 'Oct', cmeMonth: 'OCT' },
  X: { code: 'X', monthNumber: 11, shortName: 'Nov', cmeMonth: 'NOV' },
  Z: { code: 'Z', monthNumber: 12, shortName: 'Dec', cmeMonth: 'DEC' },
}

/**
 * Explicit mapping of HMC Growers option tranches to CBOT Corn futures month + season rollover:
 *   - opt1_sept_2026 -> U (Sept of harvest/season year, rollover +0 -> ZCU26 for 2026)
 *   - opt2_dec_2026  -> Z (Dec of harvest/season year, rollover +0 -> ZCZ26 for 2026)
 *   - opt3_mar_2027  -> H (March of harvest/season year + 1 -> ZCH27 for 2026)
 *   - opt4_may_2027  -> K (May of harvest/season year + 1 -> ZCK27 for 2026)
 *   - opt5_jul_2027  -> N (July of harvest/season year + 1 -> ZCN27 for 2026)
 *   - opt6_average   -> Z (No single month; defaults to Dec of season year -> ZCZ26 for 2026)
 *   - opt7_set_offer -> null (Fixed $/bu offer, not CME-indexed)
 */
const TRANCHE_OPTION_RULES = {
  opt1_sept_2026: { optionId: 'opt1_sept_2026', monthCode: 'U', yearOffset: 0, monthLabel: 'Sept', cmeIndexed: true, fallbackToDecember: false },
  opt2_dec_2026: { optionId: 'opt2_dec_2026', monthCode: 'Z', yearOffset: 0, monthLabel: 'Dec', cmeIndexed: true, fallbackToDecember: false },
  opt3_mar_2027: { optionId: 'opt3_mar_2027', monthCode: 'H', yearOffset: 1, monthLabel: 'March', cmeIndexed: true, fallbackToDecember: false },
  opt4_may_2027: { optionId: 'opt4_may_2027', monthCode: 'K', yearOffset: 1, monthLabel: 'May', cmeIndexed: true, fallbackToDecember: false },
  opt5_jul_2027: { optionId: 'opt5_jul_2027', monthCode: 'N', yearOffset: 1, monthLabel: 'July', cmeIndexed: true, fallbackToDecember: false },
  opt6_average: { optionId: 'opt6_average', monthCode: 'Z', yearOffset: 0, monthLabel: 'Dec', cmeIndexed: true, fallbackToDecember: true },
  opt7_set_offer: { optionId: 'opt7_set_offer', monthCode: null, yearOffset: 0, monthLabel: null, cmeIndexed: false, fallbackToDecember: false },
}

function cornContractFor(monthCodeInput = 'Z', yearInput, now = new Date()) {
  const rawCode = String(monthCodeInput || 'Z').trim().toUpperCase()
  const spec = CORN_MONTH_SPECS[rawCode] || CORN_MONTH_SPECS.Z
  const year = deriveSeasonYear(yearInput, now)
  const yy = String(year).slice(-2)
  const y1 = String(year).slice(-1)
  const mm = String(spec.monthNumber).padStart(2, '0')
  const symbol = `ZC${spec.code}${yy}`
  return {
    year,
    yy,
    monthCode: spec.code,
    monthNumber: spec.monthNumber,
    monthName: spec.shortName,
    cmeMonthLabel: `${spec.cmeMonth} ${year}`,
    expirationYm: `${year}${mm}`,
    symbol,
    cmeQuoteCode: `ZC${spec.code}${y1}`,
    tradingViewSymbol: `CBOT:ZC${spec.code}${year}`,
    cnbcSymbol: `C${spec.code}${yy}`,
    yahooSymbol: `${symbol}.CBT`,
    barchartSymbol: symbol,
    label: `${spec.shortName} ${year} CME Corn (${symbol})`,
  }
}

function parseCornSymbol(symbolInput, now = new Date()) {
  const s = String(symbolInput || '').trim().toUpperCase()
  const m = /^ZC([FGHJKMNQUVXZ])(\d{2,4})$/.exec(s)
  if (!m) return null
  const monthCode = m[1]
  const rawYear = m[2]
  const year = rawYear.length === 4 ? Number(rawYear) : 2000 + Number(rawYear)
  return cornContractFor(monthCode, year, now)
}

function decemberCornContractForYear(yearInput, now = new Date()) {
  return cornContractFor('Z', yearInput, now)
}

function trancheMonthRule(tranche) {
  if (!tranche || typeof tranche !== 'object') return null
  const opt = String(tranche.option || '').trim()
  if (opt === 'opt7_set_offer') return TRANCHE_OPTION_RULES.opt7_set_offer
  if (TRANCHE_OPTION_RULES[opt]) return TRANCHE_OPTION_RULES[opt]
  const text = `${opt} ${String(tranche.label || '')}`.toLowerCase()
  if (/\bsep(t|tember)?\b|_sep(t)?(_|$)/i.test(text)) {
    return { ...TRANCHE_OPTION_RULES.opt1_sept_2026, optionId: opt || 'custom_sept' }
  }
  if (/\bdec(ember)?\b|_dec(_|$)/i.test(text)) {
    return { ...TRANCHE_OPTION_RULES.opt2_dec_2026, optionId: opt || 'custom_dec' }
  }
  if (/\bmar(ch)?\b|_mar(_|$)/i.test(text)) {
    return { ...TRANCHE_OPTION_RULES.opt3_mar_2027, optionId: opt || 'custom_mar' }
  }
  if (/\bmay\b|_may(_|$)/i.test(text)) {
    return { ...TRANCHE_OPTION_RULES.opt4_may_2027, optionId: opt || 'custom_may' }
  }
  if (/\bjul(y)?\b|_jul(y)?(_|$)/i.test(text)) {
    return { ...TRANCHE_OPTION_RULES.opt5_jul_2027, optionId: opt || 'custom_jul' }
  }
  return {
    optionId: opt || 'default_dec',
    monthCode: 'Z',
    yearOffset: 0,
    monthLabel: 'Dec',
    cmeIndexed: true,
    fallbackToDecember: true,
  }
}

function deriveTrancheSeasonYear(contract, tranche, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date()
  if (contract && contract.harvestYear) {
    const match = /\b(20\d{2})\b/.exec(String(contract.harvestYear))
    if (match) return Number(match[1])
  }
  const allTranches = contract && Array.isArray(contract.tranches) ? contract.tranches : []
  for (const t of allTranches) {
    const tRule = trancheMonthRule(t)
    if (tRule && tRule.cmeIndexed && tRule.yearOffset === 0 && t.payoutDueDate) {
      const m = /\b(20\d{2})\b/.exec(String(t.payoutDueDate))
      if (m) return Number(m[1])
    }
  }
  if (tranche && tranche.payoutDueDate) {
    const m = /\b(20\d{2})-(\d{2})-\d{2}\b/.exec(String(tranche.payoutDueDate)) || /\b(20\d{2})\b/.exec(String(tranche.payoutDueDate))
    if (m) {
      const dueYear = Number(m[1])
      const dueMonth = m[2] ? Number(m[2]) : null
      const rule = trancheMonthRule(tranche)
      if (rule && rule.yearOffset === 1 && dueMonth && dueMonth <= 8) {
        return dueYear - 1
      }
      return dueYear
    }
  }
  return deriveSeasonYear(opts.seasonYear, now)
}

function cornContractForTranche(contract, tranche, opts = {}) {
  const rule = trancheMonthRule(tranche)
  if (!rule || !rule.cmeIndexed || !rule.monthCode) return null
  const now = opts.now instanceof Date ? opts.now : new Date()
  const seasonYear = deriveTrancheSeasonYear(contract, tranche, opts)
  const targetYear = seasonYear + rule.yearOffset
  return {
    ...cornContractFor(rule.monthCode, targetYear, now),
    seasonYear,
    yearOffset: rule.yearOffset,
    fallbackToDecember: Boolean(rule.fallbackToDecember),
  }
}

function cloneRow(row) {
  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    kind: row.kind === 'dry_corn' || row.kind === 'anchor' ? row.kind : 'rfv',
    moisturePct: Number(row.moisturePct),
    dmPct: Number(row.dmPct),
    cpPct: Number(row.cpPct),
    rfvLow: row.kind === 'dry_corn' ? null : numOrNull(row.rfvLow),
    rfvHigh: row.kind === 'dry_corn' ? null : numOrNull(row.rfvHigh),
    customMultiplierLow: row.kind === 'dry_corn' ? null : numOrNull(row.customMultiplierLow),
    customMultiplierHigh: row.kind === 'dry_corn' ? null : numOrNull(row.customMultiplierHigh),
    notes: String(row.notes || ''),
    cassCommodity: row.cassCommodity || null,
    cuttingId: row.cuttingId || null,
    custom: Boolean(row.custom),
  }
}

function defaultRfvState(opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date()
  const seasonYear = deriveSeasonYear(opts.seasonYear, now)
  const useWorkbookExample = Boolean(opts.workbookExample)
  return {
    seasonYear,
    cornPriceSource: useWorkbookExample ? 'manual' : 'auto',
    manualCornPricePerBu: useWorkbookExample ? WORKBOOK_EXAMPLE_CME_PRICE : null,
    anchorMultiplier: DEFAULT_ANCHOR_MULTIPLIER,
    anchorRfv: DEFAULT_ANCHOR_RFV,
    anchorDmPct: DEFAULT_ANCHOR_DM_PCT,
    demandRating: DEFAULT_DEMAND_RATING,
    sorghumSyncSource: 'grain_sorghum_silage',
    rows: WORKBOOK_ROWS.map(cloneRow),
    lastAppliedToPricing: null,
  }
}

function normalizeRfvRow(raw, fallback) {
  const base = fallback || {
    id: String((raw && raw.id) || 'custom'),
    name: 'Custom Forage',
    kind: 'rfv',
    moisturePct: 12,
    dmPct: 88,
    cpPct: 16,
    rfvLow: 120,
    rfvHigh: 140,
    notes: '',
    cassCommodity: null,
    cuttingId: null,
    custom: true,
  }
  const src = raw && typeof raw === 'object' ? raw : {}
  const kind = src.kind === 'dry_corn' || src.kind === 'anchor' || src.kind === 'rfv' ? src.kind : base.kind
  let dmPct = numOrNull(src.dmPct)
  let moisturePct = numOrNull(src.moisturePct)
  if (dmPct !== null && moisturePct === null) {
    moisturePct = roundPct(100 - dmPct)
  } else if (moisturePct !== null && dmPct === null) {
    dmPct = roundPct(100 - moisturePct)
  } else if (dmPct === null && moisturePct === null) {
    dmPct = base.dmPct
    moisturePct = base.moisturePct
  }
  const cpPct = numOrNull(src.cpPct) ?? base.cpPct
  const rfvLow = kind === 'dry_corn' ? null : (numOrNull(src.rfvLow) ?? base.rfvLow)
  const rfvHigh = kind === 'dry_corn' ? null : (numOrNull(src.rfvHigh) ?? base.rfvHigh)
  const rawCustLow = kind === 'dry_corn' ? null : numOrNull(src.customMultiplierLow)
  const rawCustHigh = kind === 'dry_corn' ? null : numOrNull(src.customMultiplierHigh)
  const customMultiplierLow = rawCustLow !== null && rawCustLow >= 0 ? rawCustLow : null
  const customMultiplierHigh = rawCustHigh !== null && rawCustHigh >= 0 ? rawCustHigh : null
  return {
    id: String(src.id || base.id),
    name: String(src.name ?? base.name),
    kind,
    moisturePct,
    dmPct,
    cpPct,
    rfvLow,
    rfvHigh,
    customMultiplierLow,
    customMultiplierHigh,
    notes: String(src.notes ?? base.notes),
    cassCommodity: src.cassCommodity !== undefined ? src.cassCommodity : base.cassCommodity,
    cuttingId: src.cuttingId !== undefined ? src.cuttingId : base.cuttingId,
    custom: src.custom !== undefined ? Boolean(src.custom) : Boolean(base.custom),
  }
}

function normalizeRfvState(saved, opts = {}) {
  const base = defaultRfvState(opts)
  if (!saved || typeof saved !== 'object') return base
  const byId = new Map(WORKBOOK_ROWS.map((row) => [row.id, row]))
  const rawRows = Array.isArray(saved.rows) && saved.rows.length ? saved.rows : WORKBOOK_ROWS
  const seen = new Set()
  const rows = []
  for (const row of rawRows) {
    if (!row || !row.id || seen.has(row.id)) continue
    seen.add(row.id)
    rows.push(normalizeRfvRow(row, byId.get(row.id)))
  }
  for (const wbRow of WORKBOOK_ROWS) {
    if (!seen.has(wbRow.id)) rows.push(cloneRow(wbRow))
  }
  const cornPriceSource = saved.cornPriceSource === 'manual' ? 'manual' : 'auto'
  const manual = numOrNull(saved.manualCornPricePerBu)
  return {
    seasonYear: deriveSeasonYear(saved.seasonYear, opts.now),
    cornPriceSource,
    manualCornPricePerBu: manual !== null && manual >= 0 ? manual : null,
    anchorMultiplier: posNum(saved.anchorMultiplier, DEFAULT_ANCHOR_MULTIPLIER),
    anchorRfv: posNum(saved.anchorRfv, DEFAULT_ANCHOR_RFV),
    anchorDmPct: posNum(saved.anchorDmPct, DEFAULT_ANCHOR_DM_PCT),
    demandRating: normalizeDemandRating(saved.demandRating),
    sorghumSyncSource: saved.sorghumSyncSource === 'forage_sorghum_silage' ? 'forage_sorghum_silage' : 'grain_sorghum_silage',
    rows,
    lastAppliedToPricing:
      saved.lastAppliedToPricing && typeof saved.lastAppliedToPricing === 'object'
        ? saved.lastAppliedToPricing
        : null,
  }
}

/**
 * Evaluate a single RFV commodity row using the exact workbook formulas.
 *
 * Workbook formulas:
 *   Dry Corn (Row 10):
 *     Median Price = $B$4 ($/bu)
 *     $/lb CP AF   = ($B$4 * 2000 / 56) / (2000 * (DM%/100) * (CP%/100))
 *   Corn Silage (Row 11, anchor commodity):
 *     Median RFV      = (RFV_Low + RFV_High) / 2
 *     Multiplier Low  = Anchor_Multiplier ($B$5)
 *     Multiplier High = Anchor_Multiplier ($B$5)
 *     Price Low/High  = Multiplier * $B$4
 *     Median Price    = (Price Low + Price High) / 2
 *     $/lb CP AF      = Median Price / (2000 * (DM%/100) * (CP%/100))
 *   Other Forages (Rows 12–18):
 *     Median RFV      = (RFV_Low + RFV_High) / 2
 *     Multiplier Low  = Anchor_Multiplier * (RFV_Low / Anchor_RFV) * (DM% / Anchor_DM%)
 *     Multiplier High = Anchor_Multiplier * (RFV_High / Anchor_RFV) * (DM% / Anchor_DM%)
 *     Price Low/High  = Multiplier * $B$4
 *     Median Price    = (Price Low + Price High) / 2
 *     $/lb CP AF      = Median Price / (2000 * (DM%/100) * (CP%/100))
 */
function evaluateRfvRow(row, anchors, cornPricePerBu) {
  const r = normalizeRfvRow(row)
  const mult = Number(anchors && anchors.anchorMultiplier)
  const anchorRfv = Number(anchors && anchors.anchorRfv)
  const anchorDm = Number(anchors && anchors.anchorDmPct)
  const cme = Number(cornPricePerBu)
  const hasCme = Number.isFinite(cme) && cme > 0
  const dmFrac = Number(r.dmPct) / 100
  const cpFrac = Number(r.cpPct) / 100
  const cpLbsPerTon = dmFrac > 0 && cpFrac > 0 ? 2000 * dmFrac * cpFrac : null

  if (r.kind === 'dry_corn') {
    const medianPrice = hasCme ? cme : null
    const pricePerLbCpAf = hasCme && cpLbsPerTon ? ((cme * 2000) / 56) / cpLbsPerTon : null
    return {
      ...r,
      priceUnit: 'bu',
      priced: hasCme,
      medianRfv: null,
      formulaMultiplierLow: null,
      formulaMultiplierHigh: null,
      multiplierLow: null,
      multiplierHigh: null,
      multiplierLowCustom: false,
      multiplierHighCustom: false,
      demandMultiplier: 1,
      priceLow: null,
      priceHigh: null,
      medianPrice,
      pricePerLbCpAf,
    }
  }

  const rfvLow = Number(r.rfvLow)
  const rfvHigh = Number(r.rfvHigh)
  const hasRfv = Number.isFinite(rfvLow) && Number.isFinite(rfvHigh) && rfvLow >= 0 && rfvHigh >= 0
  const medianRfv = hasRfv ? (rfvLow + rfvHigh) / 2 : null

  let formulaMultiplierLow = null
  let formulaMultiplierHigh = null
  if (r.kind === 'anchor') {
    if (Number.isFinite(mult) && mult >= 0) {
      formulaMultiplierLow = mult
      formulaMultiplierHigh = mult
    }
  } else if (hasRfv && Number.isFinite(mult) && anchorRfv > 0 && anchorDm > 0 && r.dmPct >= 0) {
    formulaMultiplierLow = mult * (rfvLow / anchorRfv) * (r.dmPct / anchorDm)
    formulaMultiplierHigh = mult * (rfvHigh / anchorRfv) * (r.dmPct / anchorDm)
  }

  const multiplierLowCustom = r.customMultiplierLow !== null && Number.isFinite(r.customMultiplierLow) && r.customMultiplierLow >= 0
  const multiplierHighCustom = r.customMultiplierHigh !== null && Number.isFinite(r.customMultiplierHigh) && r.customMultiplierHigh >= 0
  const multiplierLow = multiplierLowCustom ? r.customMultiplierLow : formulaMultiplierLow
  const multiplierHigh = multiplierHighCustom ? r.customMultiplierHigh : formulaMultiplierHigh

  const demandMultiplier = demandFactorForRating(anchors && anchors.demandRating).multiplier

  const priceLow = hasCme && multiplierLow !== null ? multiplierLow * cme * demandMultiplier : null
  const priceHigh = hasCme && multiplierHigh !== null ? multiplierHigh * cme * demandMultiplier : null
  const medianPrice = priceLow !== null && priceHigh !== null ? (priceLow + priceHigh) / 2 : null
  const pricePerLbCpAf = medianPrice !== null && cpLbsPerTon ? medianPrice / cpLbsPerTon : null

  return {
    ...r,
    priceUnit: 'ton',
    priced: medianPrice !== null,
    medianRfv,
    formulaMultiplierLow,
    formulaMultiplierHigh,
    multiplierLow,
    multiplierHigh,
    multiplierLowCustom,
    multiplierHighCustom,
    demandMultiplier,
    priceLow,
    priceHigh,
    medianPrice,
    pricePerLbCpAf,
  }
}

function resolveEffectiveCornPrice(rfvState, cmeMarket) {
  const state = normalizeRfvState(rfvState)
  const contract = decemberCornContractForYear(state.seasonYear)
  const market = cmeMarket && typeof cmeMarket === 'object' ? cmeMarket : {}
  const quotesBySymbol = market.quotesBySymbol && typeof market.quotesBySymbol === 'object' ? market.quotesBySymbol : {}
  const quotesByYear = market.quotesByYear && typeof market.quotesByYear === 'object' ? market.quotesByYear : {}
  const quote = quotesBySymbol[contract.symbol] || quotesByYear[String(contract.year)] || quotesByYear[contract.year] || null
  const manualPrice = state.manualCornPricePerBu
  const isManual = state.cornPriceSource === 'manual'

  if (isManual) {
    const valid = Number.isFinite(manualPrice) && manualPrice > 0
    return {
      mode: 'manual',
      priced: valid,
      cornPricePerBu: valid ? manualPrice : null,
      contract,
      quote,
      stale: false,
      sourceLabel: 'Manual entry',
      updatedAt: null,
      delayLabel: '',
    }
  }

  const quotePrice = quote ? Number(quote.pricePerBu) : NaN
  const validQuote = Number.isFinite(quotePrice) && quotePrice > 0
  return {
    mode: 'auto',
    priced: validQuote,
    cornPricePerBu: validQuote ? quotePrice : null,
    contract,
    quote,
    stale: Boolean(quote && quote.stale),
    sourceLabel: quote ? quote.providerLabel || quote.provider || 'CME feed' : 'Not fetched yet',
    updatedAt: quote ? quote.fetchedAt || null : null,
    delayLabel: quote ? quote.delayLabel || '' : '',
  }
}

function evaluateRfv(rfvState, cmeMarketOrCornPrice) {
  const state = normalizeRfvState(rfvState)
  let effective
  if (typeof cmeMarketOrCornPrice === 'number') {
    const contract = decemberCornContractForYear(state.seasonYear)
    effective = {
      mode: state.cornPriceSource,
      priced: Number.isFinite(cmeMarketOrCornPrice) && cmeMarketOrCornPrice > 0,
      cornPricePerBu: Number.isFinite(cmeMarketOrCornPrice) && cmeMarketOrCornPrice > 0 ? cmeMarketOrCornPrice : null,
      contract,
      quote: null,
      stale: false,
      sourceLabel: 'Explicit price',
      updatedAt: null,
      delayLabel: '',
    }
  } else {
    effective = resolveEffectiveCornPrice(state, cmeMarketOrCornPrice)
  }

  const rows = state.rows.map((row) => evaluateRfvRow(row, state, effective.cornPricePerBu))
  const anchorRow = rows.find((row) => row.kind === 'anchor') || rows.find((row) => row.id === 'corn_silage') || null
  const demandFactor = demandFactorForRating(state.demandRating)
  return {
    state,
    effective,
    demandFactor,
    anchorCpCostPerLb: anchorRow ? anchorRow.pricePerLbCpAf : null,
    anchorRow,
    rows,
  }
}

function validateRfvState(evaluated) {
  const issues = []
  if (!evaluated || !evaluated.state) return issues
  const { state, rows, effective } = evaluated
  if (!(state.anchorMultiplier > 0)) {
    issues.push({ severity: 'error', title: 'Anchor multiplier must be above 0', message: 'Corn Silage Anchor Multiplier must be greater than 0.' })
  }
  if (!(state.anchorRfv > 0)) {
    issues.push({ severity: 'error', title: 'Anchor RFV must be above 0', message: 'Corn Silage Anchor RFV must be greater than 0.' })
  }
  if (!(state.anchorDmPct > 0 && state.anchorDmPct <= 100)) {
    issues.push({ severity: 'error', title: 'Anchor DM % out of range', message: 'Corn Silage Anchor DM % must be between 0 and 100.' })
  }
  const anchorRow = rows.find((row) => row.kind === 'anchor')
  if (anchorRow && (anchorRow.dmPct !== state.anchorDmPct || anchorRow.rfvLow !== state.anchorRfv || anchorRow.rfvHigh !== state.anchorRfv)) {
    issues.push({
      severity: 'info',
      title: 'Corn Silage row differs from global Anchor inputs',
      message: `Corn Silage row has DM ${anchorRow.dmPct}% and RFV ${anchorRow.rfvLow}–${anchorRow.rfvHigh}, while global anchors are DM ${state.anchorDmPct}% and RFV ${state.anchorRfv}. Corn Silage still uses the Anchor Multiplier directly (${state.anchorMultiplier}x), while other rows scale against global anchors.`,
    })
  }
  for (const row of rows) {
    if (!(row.dmPct > 0 && row.dmPct <= 100)) {
      issues.push({ severity: 'error', title: 'RFV row DM % out of range', message: `${row.name}: DM % (${row.dmPct}) must be between 0 and 100.` })
    }
    if (!(row.cpPct > 0 && row.cpPct <= 100)) {
      issues.push({ severity: 'error', title: 'RFV row CP % out of range', message: `${row.name}: CP % DM (${row.cpPct}) must be between 0 and 100.` })
    }
    if (row.kind !== 'dry_corn') {
      if (!(row.rfvLow > 0) || !(row.rfvHigh > 0)) {
        issues.push({ severity: 'error', title: 'RFV row missing RFV range', message: `${row.name}: RFV Low and RFV High must be above 0.` })
      } else if (row.rfvLow > row.rfvHigh) {
        issues.push({ severity: 'error', title: 'RFV Low exceeds RFV High', message: `${row.name}: RFV Low (${row.rfvLow}) is higher than RFV High (${row.rfvHigh}).` })
      }
      if (row.multiplierLow !== null && row.multiplierHigh !== null && row.multiplierLow > row.multiplierHigh) {
        issues.push({
          severity: 'error',
          title: 'Multiplier Low exceeds Multiplier High',
          message: `${row.name}: Multiplier Low (${row.multiplierLow.toFixed(2)}) is higher than Multiplier High (${row.multiplierHigh.toFixed(2)}).`,
        })
      }
    }
  }
  if (effective.mode === 'manual') {
    issues.push({
      severity: 'info',
      title: 'RFV pricing uses manual CME corn price',
      message: effective.priced
        ? `Manual override is active ($${effective.cornPricePerBu.toFixed(4)}/bu for ${effective.contract.symbol}). Live CME updates will not overwrite it.`
        : `Manual override is selected with no price entered, so RFV forage prices are unpriced.`,
    })
  } else if (effective.stale && effective.quote) {
    issues.push({
      severity: 'warn',
      title: 'CME December corn quote is stale',
      message: `${effective.contract.symbol} could not refresh (${effective.quote.lastError || 'offline'}), so RFV pricing is using the last cached quote of $${Number(effective.quote.pricePerBu).toFixed(4)}/bu from ${effective.quote.fetchedAt}.`,
    })
  } else if (!effective.priced) {
    issues.push({
      severity: 'warn',
      title: 'No CME corn price fetched for RFV pricing',
      message: `No live quote or manual price is set for ${effective.contract.symbol}, so RFV forage prices cannot calculate yet.`,
    })
  }
  return issues
}

function roundCents(value) {
  return Math.round(Number(value) * 100) / 100
}

/**
 * Compute updates to CASS Contract Pricing Rules (growerPerPayTon & alfalfa cuttings)
 * from an evaluated RFV table. Only includes priced rows.
 * Aligns each commodity's median price to its CASS payTargetDmPct
 * (default 30% DM for corn/sorghum silage, 88% DM / 12% moisture hay for small grains & alfalfa).
 */
function buildCassPricingPatch(evaluated, currentPricing = {}) {
  if (!evaluated || !Array.isArray(evaluated.rows)) return null
  const sorghumChoice = evaluated.state?.sorghumSyncSource || 'grain_sorghum_silage'
  const rows = evaluated.rows
  const find = (id) => rows.find((row) => row.id === id)
  const corn = find('corn_silage')
  const sorghum = find(sorghumChoice) || find('grain_sorghum_silage')
  const smallGrains = find('small_grains_silage')
  const alf1 = find('alfalfa_1')
  const alf2 = find('alfalfa_2')
  const alf3 = find('alfalfa_3')
  const alf4 = find('alfalfa_4')

  const payRateFor = (row, commodity, defaultDm) => {
    if (!row || !row.priced || !(row.medianPrice > 0)) return null
    const rawTarget = Number(currentPricing?.[commodity]?.payTargetDmPct)
    const targetDm = Number.isFinite(rawTarget) && rawTarget > 0 ? rawTarget : defaultDm
    const rowDm = row.dmPct > 0 ? row.dmPct : defaultDm
    return roundCents(row.medianPrice * (targetDm / rowDm))
  }

  const patch = {}
  const cornRate = payRateFor(corn, 'corn_silage', 30)
  if (cornRate != null) patch.corn_silage = { growerPerPayTon: cornRate }
  const sorghumRate = payRateFor(sorghum, 'sorghum_silage', 30)
  if (sorghumRate != null) patch.sorghum_silage = { growerPerPayTon: sorghumRate, sourceRowId: sorghum.id, sourceName: sorghum.name }
  const smallRate = payRateFor(smallGrains, 'small_grains_silage', 88)
  if (smallRate != null) patch.small_grains_silage = { growerPerPayTon: smallRate }

  const cuttings = {}
  const cutValues = []
  for (const [id, row] of [['first', alf1], ['second', alf2], ['third', alf3], ['fourth', alf4]]) {
    const rate = payRateFor(row, 'alfalfa_silage', 88)
    if (rate != null) {
      cuttings[id] = rate
      cutValues.push(rate)
    }
  }
  if (Object.keys(cuttings).length) {
    const avg = cutValues.reduce((s, v) => s + v, 0) / cutValues.length
    patch.alfalfa_silage = {
      growerPerPayTon: roundCents(avg),
      cuttings,
    }
  }
  return Object.keys(patch).length ? patch : null
}

module.exports = {
  DEFAULT_ANCHOR_MULTIPLIER,
  DEFAULT_ANCHOR_RFV,
  DEFAULT_ANCHOR_DM_PCT,
  DEFAULT_DEMAND_RATING,
  DEMAND_RATING_LEVELS,
  WORKBOOK_EXAMPLE_CME_PRICE,
  WORKBOOK_NOTES,
  WORKBOOK_ROWS,
  CORN_MONTH_SPECS,
  TRANCHE_OPTION_RULES,
  normalizeDemandRating,
  demandFactorForRating,
  roundPct,
  roundCents,
  deriveSeasonYear,
  cornContractFor,
  parseCornSymbol,
  decemberCornContractForYear,
  trancheMonthRule,
  deriveTrancheSeasonYear,
  cornContractForTranche,
  defaultRfvState,
  normalizeRfvRow,
  normalizeRfvState,
  evaluateRfvRow,
  resolveEffectiveCornPrice,
  evaluateRfv,
  validateRfvState,
  buildCassPricingPatch,
}
