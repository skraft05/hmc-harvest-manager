/**
 * Pure CME quote sync helpers shared between the RFV Pricing tab, HMC Corn
 * Contracts (Growers screen), and tests.
 *
 * Futures contract month + year rollover mapping for HMC Growers options:
 *   - opt1_sept_2026 -> September (U) of harvest/season year   (e.g. 2026 -> ZCU26)
 *   - opt2_dec_2026  -> December (Z) of harvest/season year    (e.g. 2026 -> ZCZ26)
 *   - opt3_mar_2027  -> March (H) of harvest/season year + 1   (e.g. 2026 -> ZCH27)
 *   - opt4_may_2027  -> May (K) of harvest/season year + 1     (e.g. 2026 -> ZCK27)
 *   - opt5_jul_2027  -> July (N) of harvest/season year + 1    (e.g. 2026 -> ZCN27)
 *   - opt6_average   -> No single month -> December (Z) of season year (e.g. ZCZ26)
 *   - opt7_set_offer -> Fixed $/bu offer (not CME-indexed)
 *
 * Key invariants:
 *  - Every CME tranche (Options 1–6) auto-fills from its matched CME futures
 *    contract month when untouched ($0/blank) or previously auto-synced.
 *  - Hand-entered prices (cmeSource === 'manual', OR pre-existing non-zero
 *    cmePrice without cmeSource === 'auto') are NEVER silently overwritten.
 *  - If a user clears CME $/bu to $0 (cmeSource === 'manual'), it stays $0 and
 *    hmcRuleContractPriced keeps its loads UNPRICED.
 *  - When offline or expired with no quote (e.g. settled Sept ZCU26), cmePrice
 *    remains $0 -> UNPRICED until a quote arrives or user enters one manually.
 */

'use strict'

const rfvMath = require('./rfvMath.cjs')

const CME_PROVIDERS = [
  {
    id: 'auto',
    label: 'Auto (CME Group -> TradingView -> CNBC -> Yahoo)',
    delayLabel: 'Delayed ~10 min',
    requiresApiKey: false,
  },
  {
    id: 'cmegroup',
    label: 'CME Group Delayed CBOT (cmegroup.com)',
    delayLabel: 'Delayed 10 min',
    requiresApiKey: false,
  },
  {
    id: 'tradingview',
    label: 'TradingView Delayed CBOT',
    delayLabel: 'Delayed 10 min (600s)',
    requiresApiKey: false,
  },
  {
    id: 'cnbc',
    label: 'CNBC Quote Cache',
    delayLabel: 'Delayed ~10–15 min',
    requiresApiKey: false,
  },
  {
    id: 'yahoo',
    label: 'Yahoo Finance CBOT Chart',
    delayLabel: 'Delayed ~10 min',
    requiresApiKey: false,
  },
  {
    id: 'barchart_ondemand',
    label: 'Barchart OnDemand (API key)',
    delayLabel: 'Per Barchart plan',
    requiresApiKey: true,
  },
  {
    id: 'manual',
    label: 'Manual Entry Only',
    delayLabel: 'Manual',
    requiresApiKey: false,
  },
]

function syncMarketQuotes(quotesBySymbolInput = {}, quotesByYearInput = {}) {
  const quotesBySymbol = {}
  const quotesByYear = {}
  for (const [yrKey, q] of Object.entries(quotesByYearInput || {})) {
    if (!q || typeof q !== 'object') continue
    const spec = rfvMath.decemberCornContractForYear(Number(yrKey) || q.year)
    const normalized = { monthCode: 'Z', ...q, symbol: q.symbol || spec.symbol, year: q.year || spec.year }
    quotesByYear[String(normalized.year)] = normalized
    quotesBySymbol[normalized.symbol] = normalized
  }
  for (const [sym, q] of Object.entries(quotesBySymbolInput || {})) {
    if (!q || typeof q !== 'object') continue
    const parsed = rfvMath.parseCornSymbol(sym) || rfvMath.parseCornSymbol(q.symbol)
    const symbol = (parsed && parsed.symbol) || q.symbol || sym
    const monthCode = q.monthCode || (parsed && parsed.monthCode) || 'Z'
    const year = q.year || (parsed && parsed.year)
    const normalized = { ...q, symbol, monthCode, ...(year ? { year } : {}) }
    quotesBySymbol[symbol] = normalized
    if (monthCode === 'Z' && year) {
      quotesByYear[String(year)] = normalized
    }
  }
  return { quotesBySymbol, quotesByYear }
}

function defaultCmeMarket() {
  return {
    provider: 'auto',
    autoFetchOnLaunch: true,
    autoPopulateContracts: true,
    apiKeyConfigured: false,
    apiKeyHint: '',
    quotesBySymbol: {},
    statusBySymbol: {},
    lastErrorBySymbol: {},
    quotesByYear: {},
    statusByYear: {},
    lastErrorByYear: {},
  }
}

function normalizeCmeMarket(saved) {
  const base = defaultCmeMarket()
  if (!saved || typeof saved !== 'object') return base
  const providerOk = CME_PROVIDERS.some((p) => p.id === saved.provider)
  const synced = syncMarketQuotes(saved.quotesBySymbol, saved.quotesByYear)
  const statusByYear = saved.statusByYear && typeof saved.statusByYear === 'object' ? { ...saved.statusByYear } : {}
  const statusBySymbol = saved.statusBySymbol && typeof saved.statusBySymbol === 'object' ? { ...saved.statusBySymbol } : {}
  for (const [yr, st] of Object.entries(statusByYear)) {
    const sym = rfvMath.decemberCornContractForYear(Number(yr)).symbol
    if (!statusBySymbol[sym]) statusBySymbol[sym] = st
  }
  const lastErrorByYear = saved.lastErrorByYear && typeof saved.lastErrorByYear === 'object' ? { ...saved.lastErrorByYear } : {}
  const lastErrorBySymbol = saved.lastErrorBySymbol && typeof saved.lastErrorBySymbol === 'object' ? { ...saved.lastErrorBySymbol } : {}
  for (const [yr, err] of Object.entries(lastErrorByYear)) {
    const sym = rfvMath.decemberCornContractForYear(Number(yr)).symbol
    if (!lastErrorBySymbol[sym]) lastErrorBySymbol[sym] = err
  }
  return {
    provider: providerOk ? saved.provider : 'auto',
    autoFetchOnLaunch: saved.autoFetchOnLaunch !== false,
    autoPopulateContracts: saved.autoPopulateContracts !== false,
    apiKeyConfigured: Boolean(saved.apiKeyConfigured),
    apiKeyHint: String(saved.apiKeyHint || ''),
    quotesBySymbol: synced.quotesBySymbol,
    statusBySymbol,
    lastErrorBySymbol,
    quotesByYear: synced.quotesByYear,
    statusByYear,
    lastErrorByYear,
  }
}

function isCmeAutoTranche(tranche) {
  if (!tranche || typeof tranche !== 'object') return false
  const rule = rfvMath.trancheMonthRule(tranche)
  return Boolean(rule && rule.cmeIndexed)
}

function isDecemberCornTranche(tranche) {
  if (!tranche || typeof tranche !== 'object') return false
  const rule = rfvMath.trancheMonthRule(tranche)
  return Boolean(rule && rule.cmeIndexed && rule.monthCode === 'Z')
}

function contractCmeYear(contract, tranche, now = new Date()) {
  return rfvMath.deriveTrancheSeasonYear(contract, tranche, { now })
}

function trancheContractSpec(contract, tranche, opts = {}) {
  return rfvMath.cornContractForTranche(contract, tranche, opts)
}

function lookupQuoteForSpec(marketOrCache, spec) {
  if (!marketOrCache || !spec) return null
  const bySym = marketOrCache.quotesBySymbol && typeof marketOrCache.quotesBySymbol === 'object' ? marketOrCache.quotesBySymbol : {}
  const byYr = marketOrCache.quotesByYear && typeof marketOrCache.quotesByYear === 'object' ? marketOrCache.quotesByYear : {}
  return bySym[spec.symbol] || (spec.monthCode === 'Z' ? byYr[String(spec.year)] || byYr[spec.year] : null) || null
}

function isManualProtectedTranche(tranche) {
  if (!tranche || typeof tranche !== 'object') return false
  if (tranche.cmeSource === 'manual') return true
  const currentPrice = Number(tranche.cmePrice) || 0
  // Legacy / pre-existing non-zero hand-entered or imported price without cmeSource='auto'
  return tranche.cmeSource !== 'auto' && currentPrice > 0
}

function shouldAutoPopulateTranche(tranche, quote, opts = {}) {
  if (!isCmeAutoTranche(tranche)) return false
  if (opts.forceApply) return Boolean(quote && Number(quote.pricePerBu) > 0)
  if (isManualProtectedTranche(tranche)) return false
  const currentPrice = Number(tranche.cmePrice) || 0
  if (tranche.cmeSource === 'auto') {
    return Boolean(quote && Number(quote.pricePerBu) > 0)
  }
  if (currentPrice > 0) return false
  return Boolean(quote && Number(quote.pricePerBu) > 0 && (!quote.stale || opts.allowStaleOnEmpty))
}

function applyQuoteToTranche(tranche, quote, opts = {}) {
  if (!quote || !(Number(quote.pricePerBu) > 0)) return tranche
  return {
    ...tranche,
    cmePrice: Number(quote.pricePerBu),
    cmeSource: opts.manual ? 'manual' : 'auto',
    cmeUpdatedAt: quote.fetchedAt || new Date().toISOString(),
    cmeSymbol: quote.symbol || '',
    cmeMonthCode: quote.monthCode || '',
    cmeProvider: quote.providerLabel || quote.provider || '',
    cmeDelayLabel: quote.delayLabel || '',
    cmeStale: Boolean(quote.stale),
    cmeError: quote.stale ? String(quote.lastError || '') : '',
  }
}

function clearAutoTranchePrice(tranche, spec) {
  return {
    ...tranche,
    cmePrice: 0,
    cmeSource: undefined,
    cmeUpdatedAt: '',
    cmeSymbol: spec ? spec.symbol : '',
    cmeMonthCode: spec ? spec.monthCode : '',
    cmeProvider: '',
    cmeDelayLabel: '',
    cmeStale: false,
    cmeError: '',
  }
}

function resolveBatchInput(targetOrYear, fetchResult) {
  const resultsBySymbol =
    fetchResult && fetchResult.resultsBySymbol && typeof fetchResult.resultsBySymbol === 'object'
      ? fetchResult.resultsBySymbol
      : null
  const quotesBySymbol =
    fetchResult && fetchResult.quotesBySymbol && typeof fetchResult.quotesBySymbol === 'object'
      ? fetchResult.quotesBySymbol
      : null
  const quotesByYear =
    fetchResult && fetchResult.quotesByYear && typeof fetchResult.quotesByYear === 'object'
      ? fetchResult.quotesByYear
      : null

  let targetSymbol = null
  if (typeof targetOrYear === 'string' && targetOrYear.trim()) {
    const parsed = rfvMath.parseCornSymbol(targetOrYear)
    targetSymbol = parsed ? parsed.symbol : targetOrYear.trim().toUpperCase()
  } else if (typeof targetOrYear === 'number') {
    targetSymbol = (fetchResult && fetchResult.symbol) || rfvMath.decemberCornContractForYear(targetOrYear).symbol
  } else if (targetOrYear && typeof targetOrYear === 'object' && targetOrYear.symbol) {
    targetSymbol = targetOrYear.symbol
  }

  return { targetSymbol, resultsBySymbol, quotesBySymbol, quotesByYear }
}

/**
 * Given current HMC contracts and either a single-symbol fetchResult or a
 * batch/market quotes map, compute minimal immutable contract updates while
 * protecting every manual/hand-entered price and manual clear to $0.
 */
function planHmcContractCmeSync(contracts, targetOrYear, fetchResult, opts = {}) {
  const list = Array.isArray(contracts) ? contracts : []
  const autoPopulate = opts.autoPopulate !== false
  const updates = []
  let updatedTranches = 0
  let skippedManual = 0

  if (!autoPopulate && !opts.forceApply) {
    return { updates, updatedTranches, skippedManual }
  }

  const { targetSymbol, resultsBySymbol, quotesBySymbol, quotesByYear } = resolveBatchInput(targetOrYear, fetchResult)
  const singleQuote = (fetchResult && (fetchResult.quote || fetchResult.cachedQuote)) || null

  for (const contract of list) {
    if (!contract || contract.active === false) continue
    if (!Array.isArray(contract.tranches) || !contract.tranches.length) continue

    let changed = false
    const nextTranches = contract.tranches.map((tranche) => {
      if (!isCmeAutoTranche(tranche)) return tranche
      const spec = trancheContractSpec(contract, tranche, { now: opts.now })
      if (!spec) return tranche
      if (targetSymbol && spec.symbol !== targetSymbol) return tranche

      const symResult = resultsBySymbol ? resultsBySymbol[spec.symbol] : targetSymbol === spec.symbol ? fetchResult : null
      const quote =
        (symResult && (symResult.quote || symResult.cachedQuote)) ||
        (quotesBySymbol && quotesBySymbol[spec.symbol]) ||
        (spec.monthCode === 'Z' && quotesByYear && (quotesByYear[String(spec.year)] || quotesByYear[spec.year])) ||
        (targetSymbol === spec.symbol ? singleQuote : null) ||
        null

      if (isManualProtectedTranche(tranche)) {
        skippedManual += 1
        if (!opts.forceApply) return tranche
      }

      const activeResult = symResult || (targetSymbol === spec.symbol ? fetchResult : null)
      if (activeResult && activeResult.ok === false) {
        if (!activeResult.manualOnly && tranche.cmeSource === 'auto') {
          const errText = String(activeResult.error || (quote && quote.lastError) || 'Quote refresh failed')
          if (tranche.cmeSymbol && tranche.cmeSymbol !== spec.symbol && !quote) {
            changed = true
            return clearAutoTranchePrice(tranche, spec)
          }
          if (!tranche.cmeStale || tranche.cmeError !== errText) {
            changed = true
            return {
              ...tranche,
              cmeStale: true,
              cmeError: errText,
            }
          }
        } else if (!activeResult.manualOnly && opts.allowStaleOnEmpty && shouldAutoPopulateTranche(tranche, quote, opts)) {
          const nextT = applyQuoteToTranche(tranche, quote, { manual: false })
          changed = true
          updatedTranches += 1
          return nextT
        }
        return tranche
      }

      if (shouldAutoPopulateTranche(tranche, quote, opts)) {
        const nextT = applyQuoteToTranche(tranche, quote, { manual: false })
        if (
          nextT.cmePrice !== tranche.cmePrice ||
          nextT.cmeSource !== tranche.cmeSource ||
          nextT.cmeSymbol !== tranche.cmeSymbol ||
          nextT.cmeUpdatedAt !== tranche.cmeUpdatedAt ||
          nextT.cmeStale !== tranche.cmeStale ||
          nextT.cmeError !== tranche.cmeError
        ) {
          changed = true
          updatedTranches += 1
          return nextT
        }
        return tranche
      }

      return tranche
    })

    if (changed) {
      updates.push({ contractId: contract.id, tranches: nextTranches })
    }
  }

  return { updates, updatedTranches, skippedManual }
}

function newTrancheWithQuote(baseTranche, contract, cmeMarket, now = new Date()) {
  const market = normalizeCmeMarket(cmeMarket)
  if (!market.autoPopulateContracts || market.provider === 'manual') return baseTranche
  if (!isCmeAutoTranche(baseTranche)) return baseTranche
  const spec = trancheContractSpec(contract, baseTranche, { now })
  if (!spec) return baseTranche
  const quote = lookupQuoteForSpec(market, spec)
  if (!quote || !(Number(quote.pricePerBu) > 0)) {
    return { ...baseTranche, cmeSymbol: spec.symbol, cmeMonthCode: spec.monthCode }
  }
  return applyQuoteToTranche(baseTranche, quote, { manual: false })
}

function switchTrancheOption(tranche, nextOptionDef, contract, cmeMarket, now = new Date()) {
  if (!tranche || !nextOptionDef) return tranche
  const basePatch = {
    option: nextOptionDef.id,
    label: nextOptionDef.shortLabel,
    payoutDueDate: tranche.payoutDueDate || nextOptionDef.defaultDue,
  }
  const merged = { ...tranche, ...basePatch }

  // User-entered prices and manual clears ($0 with cmeSource='manual') are NEVER overwritten.
  if (isManualProtectedTranche(tranche)) {
    return basePatch
  }

  if (nextOptionDef.id === 'opt7_set_offer') {
    return {
      ...basePatch,
      cmePrice: 0,
      cmeSource: undefined,
      cmeUpdatedAt: '',
      cmeSymbol: '',
      cmeMonthCode: '',
      cmeProvider: '',
      cmeDelayLabel: '',
      cmeStale: false,
      cmeError: '',
    }
  }

  const market = normalizeCmeMarket(cmeMarket)
  const spec = trancheContractSpec(contract, merged, { now })
  const quote = spec ? lookupQuoteForSpec(market, spec) : null
  if (market.autoPopulateContracts && market.provider !== 'manual' && quote && Number(quote.pricePerBu) > 0) {
    const populated = applyQuoteToTranche(merged, quote, { manual: false })
    return {
      ...basePatch,
      cmePrice: populated.cmePrice,
      cmeSource: populated.cmeSource,
      cmeUpdatedAt: populated.cmeUpdatedAt,
      cmeSymbol: populated.cmeSymbol,
      cmeMonthCode: populated.cmeMonthCode,
      cmeProvider: populated.cmeProvider,
      cmeDelayLabel: populated.cmeDelayLabel,
      cmeStale: populated.cmeStale,
      cmeError: populated.cmeError,
    }
  }

  // Switched away from an auto-synced month to a month without a live/cached quote (e.g. expired Sept ZCU26):
  // do not keep the previous month's auto price pretending to be the new month.
  return {
    ...basePatch,
    cmePrice: 0,
    cmeSource: undefined,
    cmeUpdatedAt: '',
    cmeSymbol: spec ? spec.symbol : '',
    cmeMonthCode: spec ? spec.monthCode : '',
    cmeProvider: '',
    cmeDelayLabel: '',
    cmeStale: false,
    cmeError: '',
  }
}

function resyncContractOnHarvestYearChange(contract, nextHarvestYear, cmeMarket, now = new Date()) {
  if (!contract || !Array.isArray(contract.tranches)) return []
  const market = normalizeCmeMarket(cmeMarket)
  const updatedContract = { ...contract, harvestYear: nextHarvestYear }
  return contract.tranches.map((tranche) => {
    if (!isCmeAutoTranche(tranche)) return tranche
    if (isManualProtectedTranche(tranche)) return tranche
    const spec = trancheContractSpec(updatedContract, tranche, { now })
    if (!spec) return tranche
    const quote = lookupQuoteForSpec(market, spec)
    if (market.autoPopulateContracts && market.provider !== 'manual' && quote && Number(quote.pricePerBu) > 0) {
      return applyQuoteToTranche(tranche, quote, { manual: false })
    }
    if (tranche.cmeSource === 'auto' && tranche.cmeSymbol && tranche.cmeSymbol !== spec.symbol) {
      return clearAutoTranchePrice(tranche, spec)
    }
    return tranche
  })
}

function collectTrancheSpecsForContract(contract, now = new Date()) {
  if (!contract || !Array.isArray(contract.tranches)) return []
  const bySymbol = new Map()
  for (const tranche of contract.tranches) {
    if (!isCmeAutoTranche(tranche)) continue
    const spec = trancheContractSpec(contract, tranche, { now })
    if (spec && !bySymbol.has(spec.symbol)) bySymbol.set(spec.symbol, spec)
  }
  return [...bySymbol.values()]
}

function collectContractSpecs(contracts, rfvState, now = new Date()) {
  const bySymbol = new Map()
  const rfvSpec = rfvMath.decemberCornContractForYear(rfvState && rfvState.seasonYear, now)
  bySymbol.set(rfvSpec.symbol, rfvSpec)

  for (const contract of Array.isArray(contracts) ? contracts : []) {
    if (!contract || contract.active === false) continue
    for (const spec of collectTrancheSpecsForContract(contract, now)) {
      if (!bySymbol.has(spec.symbol)) bySymbol.set(spec.symbol, spec)
    }
  }
  return [...bySymbol.values()].sort((a, b) => a.year - b.year || a.monthNumber - b.monthNumber)
}

function collectContractYears(contracts, rfvState, now = new Date()) {
  const years = new Set()
  for (const spec of collectContractSpecs(contracts, rfvState, now)) {
    years.add(spec.year)
  }
  return [...years].sort((a, b) => a - b)
}

function optionBoardLabel(optDef, contract, now = new Date()) {
  if (!optDef || optDef.id === 'opt7_set_offer') return (optDef && optDef.boardLabel) || ''
  const fakeTranche = { option: optDef.id, label: optDef.shortLabel }
  const spec = trancheContractSpec(contract, fakeTranche, { now })
  if (!spec) return optDef.boardLabel || ''
  if (optDef.id === 'opt6_average') {
    return `Average Sept–July CME + Basis (${spec.symbol})`
  }
  return `${spec.year} ${spec.monthName} CME + Basis (${spec.symbol})`
}

module.exports = {
  CME_PROVIDERS,
  defaultCmeMarket,
  normalizeCmeMarket,
  isCmeAutoTranche,
  isDecemberCornTranche,
  isManualProtectedTranche,
  contractCmeYear,
  trancheContractSpec,
  lookupQuoteForSpec,
  shouldAutoPopulateTranche,
  applyQuoteToTranche,
  clearAutoTranchePrice,
  planHmcContractCmeSync,
  newTrancheWithQuote,
  switchTrancheOption,
  resyncContractOnHarvestYearChange,
  collectTrancheSpecsForContract,
  collectContractSpecs,
  collectContractYears,
  optionBoardLabel,
}
