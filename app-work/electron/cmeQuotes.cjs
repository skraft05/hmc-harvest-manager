/**
 * Electron main-process CME December Corn Futures fetcher, cache, and per-install settings.
 *
 * All external network requests stay in the main process (same architecture as
 * hmc:geocode, hmc:route-miles, and hmc:check-for-updates) so the renderer CSP
 * remains strict ('self' only) and no per-user secrets are ever shipped in the app.
 */

'use strict'

const https = require('node:https')
const fs = require('node:fs')
const path = require('node:path')
const rfvMath = require('../src/cass/rfvMath.cjs')

const SETTINGS_FILE = 'cme-quote-settings.json'
const CACHE_FILE = 'cme-quotes-cache.json'
const DEFAULT_TIMEOUT_MS = 8500
const FALLBACK_CHAIN = ['tradingview', 'cnbc', 'yahoo']

const PROVIDERS = [
  {
    id: 'auto',
    label: 'Auto (TradingView -> CNBC -> Yahoo)',
    delayLabel: 'Delayed ~10 min',
    requiresApiKey: false,
    description: 'Uses free delayed CBOT quotes in fallback order with zero API keys.',
  },
  {
    id: 'tradingview',
    label: 'TradingView Delayed CBOT',
    delayLabel: 'Delayed 10 min (600s)',
    requiresApiKey: false,
    description: 'Public TradingView futures scanner for CBOT:ZCZ{YYYY}.',
  },
  {
    id: 'cnbc',
    label: 'CNBC Quote Cache',
    delayLabel: 'Delayed ~10–15 min',
    requiresApiKey: false,
    description: 'Public CNBC delayed quote & settlement feed for CZ{YY}.',
  },
  {
    id: 'yahoo',
    label: 'Yahoo Finance CBOT Chart',
    delayLabel: 'Delayed ~10 min',
    requiresApiKey: false,
    description: 'Public Yahoo Finance v8 chart feed for ZCZ{YY}.CBT.',
  },
  {
    id: 'barchart_ondemand',
    label: 'Barchart OnDemand (API key)',
    delayLabel: 'Per Barchart plan',
    requiresApiKey: true,
    description: 'Commercial/licensed Barchart OnDemand getQuote.json using your company API key.',
  },
  {
    id: 'manual',
    label: 'Manual Entry Only',
    delayLabel: 'Manual',
    requiresApiKey: false,
    description: 'Turns off automatic CME quote lookups; prices are entered manually.',
  },
]

function validProvider(id) {
  return PROVIDERS.some((p) => p.id === id) ? id : 'auto'
}

function defaultSettings() {
  return {
    provider: 'auto',
    barchartApiKey: '',
    autoFetchOnLaunch: true,
    autoPopulateContracts: true,
  }
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null
    const raw = fs.readFileSync(filePath, 'utf8')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeJsonSafe(filePath, data) {
  if (!filePath) return
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
}

function readSettings(userDataDir) {
  const base = defaultSettings()
  if (!userDataDir) return base
  const saved = readJsonSafe(path.join(userDataDir, SETTINGS_FILE))
  if (!saved || typeof saved !== 'object') return base
  return {
    provider: validProvider(saved.provider),
    barchartApiKey: typeof saved.barchartApiKey === 'string' ? saved.barchartApiKey.trim() : '',
    autoFetchOnLaunch: saved.autoFetchOnLaunch !== false,
    autoPopulateContracts: saved.autoPopulateContracts !== false,
  }
}

function publicSettings(settings) {
  const s = settings || defaultSettings()
  const key = String(s.barchartApiKey || '').trim()
  return {
    provider: validProvider(s.provider),
    autoFetchOnLaunch: s.autoFetchOnLaunch !== false,
    autoPopulateContracts: s.autoPopulateContracts !== false,
    apiKeyConfigured: Boolean(key),
    apiKeyHint: key ? `••••${key.slice(-4)}` : '',
  }
}

function writeSettings(userDataDir, patch = {}) {
  const current = readSettings(userDataDir)
  const next = { ...current }
  if (patch.provider !== undefined) next.provider = validProvider(patch.provider)
  if (patch.autoFetchOnLaunch !== undefined) next.autoFetchOnLaunch = Boolean(patch.autoFetchOnLaunch)
  if (patch.autoPopulateContracts !== undefined) next.autoPopulateContracts = Boolean(patch.autoPopulateContracts)
  if (patch.clearApiKey) next.barchartApiKey = ''
  else if (typeof patch.barchartApiKey === 'string') {
    const trimmed = patch.barchartApiKey.trim()
    if (trimmed) next.barchartApiKey = trimmed
  }
  writeJsonSafe(path.join(userDataDir, SETTINGS_FILE), next)
  return next
}

function readCache(userDataDir) {
  const saved = userDataDir ? readJsonSafe(path.join(userDataDir, CACHE_FILE)) : null
  const quotesByYear = saved && saved.quotesByYear && typeof saved.quotesByYear === 'object' ? saved.quotesByYear : {}
  return { quotesByYear }
}

function writeCache(userDataDir, cache) {
  if (!userDataDir) return
  writeJsonSafe(path.join(userDataDir, CACHE_FILE), cache)
}

function roundQuoteDollars(value) {
  return Math.round(Number(value) * 10000) / 10000
}

/**
 * CBOT Corn futures typically quote in US cents/bu (e.g. 439.75 = $4.3975/bu).
 * Some APIs/custom endpoints return dollars/bu directly (e.g. 4.3975).
 */
function normalizeCornPrice(rawValue, currencyHint = '') {
  const n = Number(rawValue)
  if (!Number.isFinite(n) || n <= 0) return null
  const cur = String(currencyHint || '').trim().toUpperCase()
  if (cur === 'USX' || cur === 'USCENT' || cur === 'CENTS') {
    return { pricePerBu: roundQuoteDollars(n / 100), rawQuoteCents: n }
  }
  if (n >= 25) {
    return { pricePerBu: roundQuoteDollars(n / 100), rawQuoteCents: n }
  }
  return { pricePerBu: roundQuoteDollars(n), rawQuoteCents: Math.round(n * 10000) / 100 }
}

function httpsRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname + target.search,
        method,
        headers,
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => {
      req.destroy()
      reject(new Error('Request timed out'))
    })
    if (body) req.write(body)
    req.end()
  })
}

function parseTradingViewResponse(jsonText, contract, nowIso) {
  const payload = JSON.parse(jsonText)
  const rows = Array.isArray(payload && payload.data) ? payload.data : []
  const row = rows.find((item) => item && item.s === contract.tradingViewSymbol) || rows[0]
  const d = Array.isArray(row && row.d) ? row.d : null
  if (!d || d.length < 3) throw new Error(`TradingView returned no quote for ${contract.tradingViewSymbol}`)
  const [name, description, close, , , , , unixTime, updateMode] = d
  const normalized = normalizeCornPrice(close, 'USX')
  if (!normalized) throw new Error(`TradingView quote price missing for ${contract.tradingViewSymbol}`)
  const delaySecMatch = /(\d+)$/.exec(String(updateMode || ''))
  const delayMin = delaySecMatch ? Math.max(1, Math.round(Number(delaySecMatch[1]) / 60)) : 10
  return {
    year: contract.year,
    symbol: contract.symbol,
    provider: 'tradingview',
    providerLabel: 'TradingView Delayed CBOT',
    providerSymbol: String(row.s || contract.tradingViewSymbol),
    description: String(description || name || contract.label),
    exchange: 'CBOT / CME',
    pricePerBu: normalized.pricePerBu,
    rawQuoteCents: normalized.rawQuoteCents,
    settlePricePerBu: normalized.pricePerBu,
    settleDate: Number.isFinite(Number(unixTime)) ? new Date(Number(unixTime) * 1000).toISOString().slice(0, 10) : '',
    marketTimestamp: Number.isFinite(Number(unixTime)) ? new Date(Number(unixTime) * 1000).toISOString() : '',
    fetchedAt: nowIso,
    delayLabel: `Delayed ${delayMin} min`,
    stale: false,
  }
}

function parseCnbcResponse(jsonText, contract, nowIso) {
  const payload = JSON.parse(jsonText)
  const list = payload && payload.FormattedQuoteResult && payload.FormattedQuoteResult.FormattedQuote
  const row = Array.isArray(list) ? list[0] : null
  if (!row || Number(row.code) !== 0) {
    throw new Error(`CNBC returned no quote for ${contract.cnbcSymbol}`)
  }
  const normalized = normalizeCornPrice(row.last ?? row.settlePrice ?? row.previous_day_closing)
  if (!normalized) throw new Error(`CNBC quote price missing for ${contract.cnbcSymbol}`)
  const settleNorm = normalizeCornPrice(row.settlePrice)
  let marketTimestamp = ''
  if (row.last_time) {
    const parsed = new Date(row.last_time)
    if (!Number.isNaN(parsed.getTime())) marketTimestamp = parsed.toISOString()
  }
  return {
    year: contract.year,
    symbol: contract.symbol,
    provider: 'cnbc',
    providerLabel: 'CNBC Delayed CBOT',
    providerSymbol: String(row.symbol || contract.cnbcSymbol),
    description: String(row.altName || row.shortName || contract.label),
    exchange: String(row.exchange || 'Chicago Board of Trade'),
    pricePerBu: normalized.pricePerBu,
    rawQuoteCents: normalized.rawQuoteCents,
    settlePricePerBu: settleNorm ? settleNorm.pricePerBu : normalized.pricePerBu,
    settleDate: String(row.settleDate || ''),
    marketTimestamp,
    fetchedAt: nowIso,
    delayLabel: row.realTime === 'true' ? 'Real-time' : 'Delayed ~10–15 min',
    stale: false,
  }
}

function parseYahooResponse(jsonText, contract, nowIso) {
  const payload = JSON.parse(jsonText)
  const result = payload && payload.chart && Array.isArray(payload.chart.result) ? payload.chart.result[0] : null
  if (!result || !result.meta) {
    const desc = payload && payload.chart && payload.chart.error && payload.chart.error.description
    throw new Error(desc || `Yahoo returned no chart for ${contract.yahooSymbol}`)
  }
  const meta = result.meta
  const closes = result.indicators && Array.isArray(result.indicators.quote) && result.indicators.quote[0] && Array.isArray(result.indicators.quote[0].close)
    ? result.indicators.quote[0].close.filter((v) => typeof v === 'number' && Number.isFinite(v))
    : []
  const rawPrice = meta.regularMarketPrice ?? (closes.length ? closes[closes.length - 1] : null)
  const normalized = normalizeCornPrice(rawPrice, meta.currency)
  if (!normalized) throw new Error(`Yahoo quote price missing for ${contract.yahooSymbol}`)
  const settleRaw = closes.length ? closes[closes.length - 1] : rawPrice
  const settleNorm = normalizeCornPrice(settleRaw, meta.currency)
  const marketTime = Number(meta.regularMarketTime)
  return {
    year: contract.year,
    symbol: contract.symbol,
    provider: 'yahoo',
    providerLabel: 'Yahoo Finance CBOT',
    providerSymbol: String(meta.symbol || contract.yahooSymbol),
    description: String(meta.longName || meta.shortName || contract.label),
    exchange: String(meta.fullExchangeName || meta.exchangeName || 'CBOT'),
    pricePerBu: normalized.pricePerBu,
    rawQuoteCents: normalized.rawQuoteCents,
    settlePricePerBu: settleNorm ? settleNorm.pricePerBu : normalized.pricePerBu,
    settleDate: Number.isFinite(marketTime) ? new Date(marketTime * 1000).toISOString().slice(0, 10) : '',
    marketTimestamp: Number.isFinite(marketTime) ? new Date(marketTime * 1000).toISOString() : '',
    fetchedAt: nowIso,
    delayLabel: 'Delayed ~10 min',
    stale: false,
  }
}

function parseBarchartOnDemandResponse(jsonText, contract, nowIso) {
  const payload = JSON.parse(jsonText)
  if (payload && payload.status && Number(payload.status.code) !== 200) {
    throw new Error(payload.status.message || 'Barchart OnDemand returned an error')
  }
  const rows = Array.isArray(payload && payload.results) ? payload.results : []
  const row = rows[0]
  if (!row) throw new Error(`Barchart OnDemand returned no quote for ${contract.barchartSymbol}`)
  const normalized = normalizeCornPrice(row.lastPrice ?? row.close ?? row.settlement)
  if (!normalized) throw new Error(`Barchart OnDemand quote price missing for ${contract.barchartSymbol}`)
  const settleNorm = normalizeCornPrice(row.settlement ?? row.close)
  const ts = row.tradeTimestamp || row.serverTimestamp || ''
  return {
    year: contract.year,
    symbol: contract.symbol,
    provider: 'barchart_ondemand',
    providerLabel: 'Barchart OnDemand',
    providerSymbol: String(row.symbol || contract.barchartSymbol),
    description: String(row.name || contract.label),
    exchange: String(row.exchange || 'CBOT'),
    pricePerBu: normalized.pricePerBu,
    rawQuoteCents: normalized.rawQuoteCents,
    settlePricePerBu: settleNorm ? settleNorm.pricePerBu : normalized.pricePerBu,
    settleDate: ts ? String(ts).slice(0, 10) : '',
    marketTimestamp: ts ? String(ts) : '',
    fetchedAt: nowIso,
    delayLabel: 'Barchart feed',
    stale: false,
  }
}

async function fetchFromProvider(providerId, contract, opts = {}) {
  const request = opts.requestFn || httpsRequest
  const appVersion = opts.appVersion || '1.0.0'
  const nowIso = opts.nowIso || new Date().toISOString()
  const ua = `HMC-Harvest-Manager/${appVersion} (desktop cme-quote)`

  if (providerId === 'tradingview') {
    const res = await request({
      url: 'https://scanner.tradingview.com/futures/scan',
      method: 'POST',
      headers: {
        'User-Agent': ua,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://www.tradingview.com',
        Referer: 'https://www.tradingview.com/',
      },
      body: JSON.stringify({
        symbols: { tickers: [contract.tradingViewSymbol], query: { types: [] } },
        columns: ['name', 'description', 'close', 'open', 'high', 'low', 'change', 'time', 'update_mode', 'pricescale', 'minmov', 'exchange'],
      }),
    })
    if (res.status !== 200) throw new Error(`TradingView HTTP ${res.status}`)
    return parseTradingViewResponse(res.body, contract, nowIso)
  }

  if (providerId === 'cnbc') {
    const url = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(contract.cnbcSymbol)}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1`
    const res = await request({
      url,
      method: 'GET',
      headers: { 'User-Agent': ua, Accept: 'application/json' },
    })
    if (res.status !== 200) throw new Error(`CNBC HTTP ${res.status}`)
    return parseCnbcResponse(res.body, contract, nowIso)
  }

  if (providerId === 'yahoo') {
    const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']
    let lastErr = null
    for (const host of hosts) {
      try {
        const url = `https://${host}/v8/finance/chart/${encodeURIComponent(contract.yahooSymbol)}?interval=1d&range=5d`
        const res = await request({
          url,
          method: 'GET',
          headers: { 'User-Agent': ua, Accept: 'application/json' },
        })
        if (res.status !== 200) throw new Error(`Yahoo (${host}) HTTP ${res.status}`)
        return parseYahooResponse(res.body, contract, nowIso)
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr || new Error('Yahoo Finance failed')
  }

  if (providerId === 'barchart_ondemand') {
    const apiKey = String(opts.apiKey || '').trim()
    if (!apiKey) {
      throw new Error('Barchart OnDemand requires an API key in Settings.')
    }
    const url = `https://ondemand.websol.barchart.com/getQuote.json?apikey=${encodeURIComponent(apiKey)}&symbols=${encodeURIComponent(contract.barchartSymbol)}`
    const res = await request({
      url,
      method: 'GET',
      headers: { 'User-Agent': ua, Accept: 'application/json' },
    })
    if (res.status !== 200) throw new Error(`Barchart OnDemand HTTP ${res.status}`)
    return parseBarchartOnDemandResponse(res.body, contract, nowIso)
  }

  throw new Error(`Unknown CME quote provider: ${providerId}`)
}

async function fetchDecemberCornQuote(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const nowIso = options.nowIso || now.toISOString()
  const contract = rfvMath.decemberCornContractForYear(options.year, now)
  const userDataDir = options.userDataDir || ''
  const settings = options.settings || (userDataDir ? readSettings(userDataDir) : defaultSettings())
  const provider = validProvider(options.provider !== undefined ? options.provider : settings.provider)
  const cache = options.cache || (userDataDir ? readCache(userDataDir) : { quotesByYear: {} })
  const existing = cache.quotesByYear[String(contract.year)] || null

  if (provider === 'manual') {
    return {
      ok: false,
      manualOnly: true,
      stale: Boolean(existing),
      year: contract.year,
      symbol: contract.symbol,
      contract,
      quote: existing ? { ...existing, stale: true } : null,
      cachedQuote: existing ? { ...existing, stale: true } : null,
      message: 'CME quote provider is set to Manual Entry Only.',
      attempts: [],
    }
  }

  const chain = provider === 'auto' ? FALLBACK_CHAIN : [provider]
  const attempts = []
  const apiKey = options.apiKey !== undefined ? String(options.apiKey || '').trim() : settings.barchartApiKey

  for (const id of chain) {
    try {
      const quote = await fetchFromProvider(id, contract, {
        requestFn: options.requestFn,
        appVersion: options.appVersion,
        nowIso,
        apiKey,
      })
      attempts.push({ provider: id, ok: true })
      const nextCache = {
        quotesByYear: {
          ...cache.quotesByYear,
          [String(contract.year)]: quote,
        },
      }
      if (userDataDir) writeCache(userDataDir, nextCache)
      return {
        ok: true,
        stale: false,
        year: contract.year,
        symbol: contract.symbol,
        contract,
        quote,
        attempts,
      }
    } catch (error) {
      attempts.push({
        provider: id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const errorSummary = attempts.map((a) => `${a.provider}: ${a.error}`).join('; ')
  const staleQuote = existing
    ? {
        ...existing,
        stale: true,
        lastError: errorSummary,
        lastFailedAt: nowIso,
      }
    : null
  if (staleQuote && userDataDir) {
    writeCache(userDataDir, {
      quotesByYear: {
        ...cache.quotesByYear,
        [String(contract.year)]: staleQuote,
      },
    })
  }
  return {
    ok: false,
    stale: Boolean(staleQuote),
    year: contract.year,
    symbol: contract.symbol,
    contract,
    quote: staleQuote,
    cachedQuote: staleQuote,
    error: errorSummary || 'Unable to fetch CME corn quote',
    attempts,
  }
}

module.exports = {
  PROVIDERS,
  FALLBACK_CHAIN,
  SETTINGS_FILE,
  CACHE_FILE,
  defaultSettings,
  publicSettings,
  readSettings,
  writeSettings,
  readCache,
  writeCache,
  normalizeCornPrice,
  parseTradingViewResponse,
  parseCnbcResponse,
  parseYahooResponse,
  parseBarchartOnDemandResponse,
  fetchFromProvider,
  fetchDecemberCornQuote,
}
