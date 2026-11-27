/**
 * Pure CME quote sync helpers shared between the RFV Pricing tab, HMC Corn
 * Contracts (Growers screen), and tests.
 *
 * Key invariants:
 *  - Only December CME corn contracts (e.g. Option 2: Dec CME + Basis) auto-sync
 *    with the December quote of that contract's season/harvest year (ZCZ26, ZCZ27, ...).
 *  - Hand-entered prices (cmeSource === 'manual', OR pre-existing non-zero
 *    cmePrice without cmeSource === 'auto') are NEVER silently overwritten.
 *  - If a user clears CME $/bu to $0 (cmeSource === 'manual'), it stays $0 and
 *    hmcRuleContractPriced keeps its loads UNPRICED.
 *  - When offline with no cached quote yet, cmePrice remains 0 -> UNPRICED.
 */

'use strict'

const rfvMath = require('./rfvMath.cjs')

const CME_PROVIDERS = [
  {
    id: 'auto',
    label: 'Auto (TradingView -> CNBC -> Yahoo)',
    delayLabel: 'Delayed ~10 min',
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

function defaultCmeMarket() {
  return {
    provider: 'auto',
    autoFetchOnLaunch: true,
    autoPopulateContracts: true,
    apiKeyConfigured: false,
    apiKeyHint: '',
    quotesByYear: {},
    statusByYear: {},
    lastErrorByYear: {},
  }
}

function normalizeCmeMarket(saved) {
  const base = defaultCmeMarket()
  if (!saved || typeof saved !== 'object') return base
  const providerOk = CME_PROVIDERS.some((p) => p.id === saved.provider)
  return {
    provider: providerOk ? saved.provider : 'auto',
    autoFetchOnLaunch: saved.autoFetchOnLaunch !== false,
    autoPopulateContracts: saved.autoPopulateContracts !== false,
    apiKeyConfigured: Boolean(saved.apiKeyConfigured),
    apiKeyHint: String(saved.apiKeyHint || ''),
    quotesByYear: saved.quotesByYear && typeof saved.quotesByYear === 'object' ? { ...saved.quotesByYear } : {},
    statusByYear: saved.statusByYear && typeof saved.statusByYear === 'object' ? { ...saved.statusByYear } : {},
    lastErrorByYear: saved.lastErrorByYear && typeof saved.lastErrorByYear === 'object' ? { ...saved.lastErrorByYear } : {},
  }
}

function isDecemberCornTranche(tranche) {
  if (!tranche || typeof tranche !== 'object') return false
  const opt = String(tranche.option || '')
  if (!opt || opt === 'opt7_set_offer' || opt === 'opt6_average') return false
  return opt === 'opt2_dec_2026' || /(^|_)dec(_|$)/i.test(opt)
}

function contractCmeYear(contract, tranche, now = new Date()) {
  if (contract && contract.harvestYear) {
    const match = /\b(20\d{2})\b/.exec(String(contract.harvestYear))
    if (match) return Number(match[1])
  }
  if (tranche && tranche.payoutDueDate) {
    const match = /\b(20\d{2})\b/.exec(String(tranche.payoutDueDate))
    if (match) return Number(match[1])
  }
  return rfvMath.deriveSeasonYear(null, now)
}

function shouldAutoPopulateTranche(tranche, quote, opts = {}) {
  if (!isDecemberCornTranche(tranche)) return false
  if (opts.forceApply) return Boolean(quote && Number(quote.pricePerBu) > 0)
  if (tranche.cmeSource === 'manual') return false
  const currentPrice = Number(tranche.cmePrice) || 0
  if (tranche.cmeSource === 'auto') {
    return Boolean(quote && Number(quote.pricePerBu) > 0)
  }
  // Legacy / pre-existing non-zero hand-entered or imported price: never overwrite silently.
  if (currentPrice > 0) return false
  // Untouched $0/blank December tranche: populate when a quote is available.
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
    cmeProvider: quote.providerLabel || quote.provider || '',
    cmeDelayLabel: quote.delayLabel || '',
    cmeStale: Boolean(quote.stale),
    cmeError: quote.stale ? String(quote.lastError || '') : '',
  }
}

/**
 * Given current HMC contracts and a fetch result for `year`, compute minimal
 * immutable contract updates while protecting every hand-entered/manual price.
 */
function planHmcContractCmeSync(contracts, year, fetchResult, opts = {}) {
  const list = Array.isArray(contracts) ? contracts : []
  const quote = (fetchResult && (fetchResult.quote || fetchResult.cachedQuote)) || null
  const targetYear = rfvMath.deriveSeasonYear(year, opts.now)
  const autoPopulate = opts.autoPopulate !== false
  const updates = []
  let updatedTranches = 0
  let skippedManual = 0

  if (!autoPopulate && !opts.forceApply) {
    return { updates, updatedTranches, skippedManual }
  }

  for (const contract of list) {
    if (!contract || contract.active === false) continue
    if (!Array.isArray(contract.tranches) || !contract.tranches.length) continue

    let changed = false
    const nextTranches = contract.tranches.map((tranche) => {
      if (!isDecemberCornTranche(tranche)) return tranche
      if (contractCmeYear(contract, tranche, opts.now) !== targetYear) return tranche

      if (tranche.cmeSource === 'manual' || (!(tranche.cmeSource === 'auto') && (Number(tranche.cmePrice) || 0) > 0)) {
        skippedManual += 1
        if (!opts.forceApply) return tranche
      }

      if (shouldAutoPopulateTranche(tranche, quote, opts)) {
        changed = true
        updatedTranches += 1
        return applyQuoteToTranche(tranche, quote, { manual: false })
      }

      // If offline/failed and this tranche was previously auto-populated, mark stale while preserving last good price.
      if (tranche.cmeSource === 'auto' && fetchResult && fetchResult.ok === false && !fetchResult.manualOnly) {
        const errText = String(fetchResult.error || (quote && quote.lastError) || 'Quote refresh failed')
        if (!tranche.cmeStale || tranche.cmeError !== errText) {
          changed = true
          return {
            ...tranche,
            cmeStale: true,
            cmeError: errText,
          }
        }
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
  if (!isDecemberCornTranche(baseTranche)) return baseTranche
  const year = contractCmeYear(contract, baseTranche, now)
  const quote = market.quotesByYear[String(year)] || market.quotesByYear[year] || null
  if (!quote || !(Number(quote.pricePerBu) > 0)) return baseTranche
  return applyQuoteToTranche(baseTranche, quote, { manual: false })
}

function collectContractYears(contracts, rfvState, now = new Date()) {
  const years = new Set()
  years.add(rfvMath.deriveSeasonYear(rfvState && rfvState.seasonYear, now))
  for (const contract of Array.isArray(contracts) ? contracts : []) {
    if (!contract || contract.active === false) continue
    const hasDec = Array.isArray(contract.tranches) && contract.tranches.some(isDecemberCornTranche)
    if (!hasDec && !contract.harvestYear) continue
    const decTranche = Array.isArray(contract.tranches) ? contract.tranches.find(isDecemberCornTranche) : null
    years.add(contractCmeYear(contract, decTranche, now))
  }
  return [...years].sort((a, b) => a - b)
}

module.exports = {
  CME_PROVIDERS,
  defaultCmeMarket,
  normalizeCmeMarket,
  isDecemberCornTranche,
  contractCmeYear,
  shouldAutoPopulateTranche,
  applyQuoteToTranche,
  planHmcContractCmeSync,
  newTrancheWithQuote,
  collectContractYears,
}
