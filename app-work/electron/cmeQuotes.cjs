/**
 * Electron main-process CME Corn Futures fetcher, cache, and per-install settings.
 *
 * Primary free delayed source is official cmegroup.com (/CmeWS/mvc/quotes/v2/300)
 * fetched through a hidden Chromium BrowserWindow session so Akamai/session
 * cookies and HTTP/2 framing match a standard browser (plain Node https gets 403
 * and bare net.fetch without a page visit fails HTTP/2 checks).
 *
 * Free fallback chain: cmegroup -> tradingview -> cnbc -> yahoo
 * Optional licensed source: barchart_ondemand (per-install API key)
 * Manual override mode: manual (0 network requests)
 */

'use strict'

const https = require('node:https')
const fs = require('node:fs')
const path = require('node:path')
const rfvMath = require('../src/cass/rfvMath.cjs')

const SETTINGS_FILE = 'cme-quote-settings.json'
const CACHE_FILE = 'cme-quotes-cache.json'
const DEFAULT_TIMEOUT_MS = 8500
const CME_BOARD_TIMEOUT_MS = 18000
const CME_BOARD_MEMORY_TTL_MS = 15000
const CME_QUOTES_PAGE_URL = 'https://www.cmegroup.com/markets/agriculture/grains/corn/quotes'
const CME_QUOTES_API_PATH = '/CmeWS/mvc/quotes/v2/300'
const CME_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'

const FALLBACK_CHAIN = ['cmegroup', 'tradingview', 'cnbc', 'yahoo']

const PROVIDERS = [
  {
    id: 'auto',
    label: 'Auto (CME Group -> TradingView -> CNBC -> Yahoo)',
    delayLabel: 'Delayed ~10 min',
    requiresApiKey: false,
    description: 'Uses cmegroup.com first via Chromium session, falling back to TradingView, CNBC, and Yahoo.',
  },
  {
    id: 'cmegroup',
    label: 'CME Group Delayed CBOT (cmegroup.com)',
    delayLabel: 'Delayed 10 min',
    requiresApiKey: false,
    description: 'Official cmegroup.com quotes page (/CmeWS/mvc/quotes/v2/300) fetched through Electron session.',
  },
  {
    id: 'tradingview',
    label: 'TradingView Delayed CBOT',
    delayLabel: 'Delayed 10 min (600s)',
    requiresApiKey: false,
    description: 'Public TradingView futures scanner for CBOT:ZC{M}{YYYY}.',
  },
  {
    id: 'cnbc',
    label: 'CNBC Quote Cache',
    delayLabel: 'Delayed ~10–15 min',
    requiresApiKey: false,
    description: 'Public CNBC delayed quote & settlement feed for C{M}{YY}.',
  },
  {
    id: 'yahoo',
    label: 'Yahoo Finance CBOT Chart',
    delayLabel: 'Delayed ~10 min',
    requiresApiKey: false,
    description: 'Public Yahoo Finance v8 chart feed for ZC{M}{YY}.CBT.',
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

const CME_MONTH_ABBR_TO_CODE = {
  JAN: 'F',
  FEB: 'G',
  MAR: 'H',
  APR: 'J',
  MAY: 'K',
  JUN: 'M',
  JUL: 'N',
  AUG: 'Q',
  SEP: 'U',
  SEPT: 'U',
  OCT: 'V',
  NOV: 'X',
  DEC: 'Z',
}

let memoryBoardCache = null
let inFlightBoardPromise = null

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
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {}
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

function syncQuotesMaps(quotesBySymbolInput = {}, quotesByYearInput = {}) {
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

function readCache(userDataDir) {
  const saved = userDataDir ? readJsonSafe(path.join(userDataDir, CACHE_FILE)) : null
  return syncQuotesMaps(saved && saved.quotesBySymbol, saved && saved.quotesByYear)
}

function writeCache(userDataDir, cache) {
  if (!userDataDir) return
  const synced = syncQuotesMaps(cache && cache.quotesBySymbol, cache && cache.quotesByYear)
  writeJsonSafe(path.join(userDataDir, CACHE_FILE), synced)
}

function roundQuoteDollars(value) {
  return Math.round(Number(value) * 10000) / 10000
}

/**
 * CBOT Corn futures trade in 1/8 cent ticks represented as "439'6" (= 439.75 cents/bu)
 * or "439-6", or decimal cents/dollars ("439.75" or "4.3975").
 */
function parseCbotTickPrice(rawValue) {
  if (rawValue === null || rawValue === undefined) return null
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue > 0 ? rawValue : null
  }
  const s = String(rawValue).replace(/,/g, '').trim()
  if (!s || s === '-' || s === '--' || s.toUpperCase() === 'N/A' || s.toUpperCase() === 'UNCH') return null
  const tickMatch = /^(\d+)['-](\d+)$/.exec(s)
  if (tickMatch) {
    const whole = Number(tickMatch[1])
    const fracStr = tickMatch[2]
    let eighths
    if (fracStr.length === 1) {
      eighths = Number(fracStr)
    } else {
      eighths = Number(fracStr[0]) + Number(fracStr.slice(1)) / Math.pow(10, fracStr.length - 1)
    }
    const cents = whole + eighths / 8
    return Number.isFinite(cents) && cents > 0 ? cents : null
  }
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * CBOT Corn futures typically quote in US cents/bu (e.g. 439.75 = $4.3975/bu).
 * Some APIs/custom endpoints return dollars/bu directly (e.g. 4.3975).
 */
function normalizeCornPrice(rawValue, currencyHint = '') {
  const parsed = parseCbotTickPrice(rawValue)
  if (parsed === null) return null
  const n = Number(parsed)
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

function resolveContractFromCmeRow(row, now) {
  if (!row || typeof row !== 'object') return null
  if (row.expirationMonth) {
    const m = /^([A-Z]{3,4})\s+(20\d{2})$/i.exec(String(row.expirationMonth).trim())
    if (m) {
      const code = CME_MONTH_ABBR_TO_CODE[m[1].toUpperCase()]
      if (code) return rfvMath.cornContractFor(code, Number(m[2]), now)
    }
  }
  if (row.expirationDate && /^\d{6,8}$/.test(String(row.expirationDate))) {
    const ym = String(row.expirationDate).slice(0, 6)
    const year = Number(ym.slice(0, 4))
    const monthNum = Number(ym.slice(4, 6))
    const entry = Object.values(rfvMath.CORN_MONTH_SPECS).find((s) => s.monthNumber === monthNum)
    if (entry && year >= 2000) return rfvMath.cornContractFor(entry.code, year, now)
  }
  if (row.priceChart && row.priceChart.year && row.priceChart.monthYear) {
    const code = String(row.priceChart.monthYear).trim().charAt(0).toUpperCase()
    if (rfvMath.CORN_MONTH_SPECS[code]) {
      return rfvMath.cornContractFor(code, Number(row.priceChart.year), now)
    }
  }
  const qc = String(row.quoteCode || row.code || '').trim().toUpperCase()
  const qm = /^ZC([FGHJKMNQUVXZ])(\d)$/.exec(qc)
  if (qm) {
    const baseDecade = Math.floor(((now && now.getFullYear()) || 2026) / 10) * 10
    let yr = baseDecade + Number(qm[2])
    if (now && yr < now.getFullYear() - 2) yr += 10
    return rfvMath.cornContractFor(qm[1], yr, now)
  }
  return null
}

function buildCmeGroupQuoteRecord(row, contract, payload, nowIso) {
  const rawPrice =
    parseCbotTickPrice(row.last) ??
    parseCbotTickPrice(row.close) ??
    parseCbotTickPrice(row.priorSettle) ??
    parseCbotTickPrice(row.open)
  const normalized = normalizeCornPrice(rawPrice, 'USX')
  if (!normalized) return null

  const settleRaw =
    parseCbotTickPrice(row.priorSettle) ?? parseCbotTickPrice(row.close) ?? parseCbotTickPrice(row.last)
  const settleNorm = settleRaw !== null ? normalizeCornPrice(settleRaw, 'USX') : null

  let marketTimestamp = ''
  if (row.updated) {
    const parsed = new Date(row.updated)
    if (!Number.isNaN(parsed.getTime())) marketTimestamp = parsed.toISOString()
  }
  const settleDate = marketTimestamp ? marketTimestamp.slice(0, 10) : ''
  const delayRaw = payload && payload.quoteDelay ? String(payload.quoteDelay).trim() : '10 minutes'
  const delayLabel = payload && payload.quoteDelayed === false ? 'Real-time' : `Delayed ${delayRaw}`

  return {
    year: contract.year,
    monthCode: contract.monthCode,
    symbol: contract.symbol,
    provider: 'cmegroup',
    providerLabel: 'CME Group Delayed CBOT',
    providerSymbol: String(row.quoteCode || contract.cmeQuoteCode || contract.symbol),
    description: `${row.productName || 'Corn Futures'} (${row.expirationMonth || contract.cmeMonthLabel})`,
    exchange: 'CBOT / CME Group',
    pricePerBu: normalized.pricePerBu,
    rawQuoteCents: normalized.rawQuoteCents,
    settlePricePerBu: settleNorm ? settleNorm.pricePerBu : normalized.pricePerBu,
    settleDate,
    marketTimestamp,
    fetchedAt: nowIso,
    delayLabel,
    stale: false,
  }
}

function parseCmeGroupBoard(jsonText, nowIso = new Date().toISOString()) {
  const payload = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText
  const list = Array.isArray(payload && payload.quotes) ? payload.quotes : []
  if (!list.length) {
    throw new Error('CME Group returned an empty quotes board')
  }
  const nowDate = new Date(nowIso)
  const now = Number.isNaN(nowDate.getTime()) ? new Date() : nowDate
  const quotesBySymbol = {}
  for (const row of list) {
    const contract = resolveContractFromCmeRow(row, now)
    if (!contract) continue
    const record = buildCmeGroupQuoteRecord(row, contract, payload, nowIso)
    if (record) quotesBySymbol[contract.symbol] = record
  }
  return {
    tradeDate: String((payload && payload.tradeDate) || ''),
    quoteDelay: String((payload && payload.quoteDelay) || '10 minutes'),
    quotesBySymbol,
  }
}

function parseCmeGroupResponse(jsonText, contract, nowIso = new Date().toISOString()) {
  const board = parseCmeGroupBoard(jsonText, nowIso)
  const match = board.quotesBySymbol[contract.symbol]
  if (!match) {
    throw new Error(`CME Group has no active quote for ${contract.symbol} (expired or unlisted)`)
  }
  return { ...match, boardQuotesBySymbol: board.quotesBySymbol }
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
    monthCode: contract.monthCode,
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
    monthCode: contract.monthCode,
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
  const closes =
    result.indicators &&
    Array.isArray(result.indicators.quote) &&
    result.indicators.quote[0] &&
    Array.isArray(result.indicators.quote[0].close)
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
    monthCode: contract.monthCode,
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
    monthCode: contract.monthCode,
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

/**
 * Fetches cmegroup.com corn quotes using Electron's hidden Chromium BrowserWindow
 * so Chromium handles HTTP/2, Akamai/bot-manager session cookies, and consent/Referer
 * headers identically to a real desktop browser session on cmegroup.com.
 */
async function electronCmeGroupFetcher(opts = {}) {
  let electronMod
  try {
    electronMod = require('electron')
  } catch {
    throw new Error('CME Group Chromium session requires Electron main process')
  }
  const { app, BrowserWindow } = electronMod || {}
  if (!app || typeof BrowserWindow !== 'function') {
    throw new Error('CME Group Chromium session requires Electron BrowserWindow')
  }
  if (typeof app.whenReady === 'function') await app.whenReady()

  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : CME_BOARD_TIMEOUT_MS
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: 'persist:cme-quotes',
    },
  })

  try {
    win.webContents.setUserAgent(CME_DESKTOP_UA)
    await Promise.race([
      win.loadURL(CME_QUOTES_PAGE_URL),
      new Promise((_, reject) => setTimeout(() => reject(new Error('CME Group page load timed out')), timeoutMs)),
    ])
    const apiResult = await Promise.race([
      win.webContents.executeJavaScript(`
        fetch(${JSON.stringify(CME_QUOTES_API_PATH)}, {
          credentials: 'include',
          headers: { Accept: 'application/json, text/plain, */*' }
        }).then(async (res) => ({ status: res.status, body: await res.text() }))
      `),
      new Promise((_, reject) => setTimeout(() => reject(new Error('CME Group quotes API timed out')), timeoutMs)),
    ])
    if (!apiResult || Number(apiResult.status) !== 200) {
      throw new Error(`CME Group API HTTP ${apiResult ? apiResult.status : 'error'}`)
    }
    return { status: 200, body: String(apiResult.body || '') }
  } finally {
    try {
      if (!win.isDestroyed()) win.destroy()
    } catch {
      /* ignore destroy error */
    }
  }
}

async function fetchCmeGroupBoardRaw(opts = {}) {
  const bypass = Boolean(opts.bypassCache)
  const nowMs = Date.now()
  if (!bypass && !opts.cmeGroupFetcher && memoryBoardCache && nowMs - memoryBoardCache.fetchedMs < CME_BOARD_MEMORY_TTL_MS) {
    return memoryBoardCache.body
  }

  const runFetch = async () => {
    const fetcher = typeof opts.cmeGroupFetcher === 'function' ? opts.cmeGroupFetcher : electronCmeGroupFetcher
    const res = await fetcher({ timeoutMs: opts.timeoutMs || CME_BOARD_TIMEOUT_MS })
    const status = res && res.status !== undefined ? Number(res.status) : 200
    if (status !== 200) throw new Error(`CME Group HTTP ${status}`)
    const body = typeof res === 'string' ? res : String((res && res.body) || '')
    if (!body) throw new Error('CME Group returned empty body')
    if (!opts.cmeGroupFetcher) {
      memoryBoardCache = { body, fetchedMs: Date.now() }
    }
    return body
  }

  if (opts.cmeGroupFetcher) {
    return runFetch()
  }
  if (!bypass && inFlightBoardPromise) {
    return inFlightBoardPromise
  }
  inFlightBoardPromise = runFetch().finally(() => {
    inFlightBoardPromise = null
  })
  return inFlightBoardPromise
}

async function fetchFromProvider(providerId, contract, opts = {}) {
  const request = opts.requestFn || httpsRequest
  const appVersion = opts.appVersion || '1.0.0'
  const nowIso = opts.nowIso || new Date().toISOString()
  const ua = `HMC-Harvest-Manager/${appVersion} (desktop cme-quote)`

  if (providerId === 'cmegroup') {
    const body = await fetchCmeGroupBoardRaw(opts)
    return parseCmeGroupResponse(body, contract, nowIso)
  }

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

function resolveRequestedContract(options = {}, now = new Date()) {
  if (options.symbol) {
    const parsed = rfvMath.parseCornSymbol(options.symbol, now)
    if (parsed) return parsed
  }
  return rfvMath.cornContractFor(options.monthCode || 'Z', options.year, now)
}

async function fetchCornQuote(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const nowIso = options.nowIso || now.toISOString()
  const contract = resolveRequestedContract(options, now)
  const userDataDir = options.userDataDir || ''
  const settings = options.settings || (userDataDir ? readSettings(userDataDir) : defaultSettings())
  const provider = validProvider(options.provider !== undefined ? options.provider : settings.provider)
  const cache = options.cache ? syncQuotesMaps(options.cache.quotesBySymbol, options.cache.quotesByYear) : userDataDir ? readCache(userDataDir) : { quotesBySymbol: {}, quotesByYear: {} }
  const existing = cache.quotesBySymbol[contract.symbol] || (contract.monthCode === 'Z' ? cache.quotesByYear[String(contract.year)] : null) || null

  if (provider === 'manual') {
    return {
      ok: false,
      manualOnly: true,
      stale: Boolean(existing),
      year: contract.year,
      monthCode: contract.monthCode,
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
      const rawQuote = await fetchFromProvider(id, contract, {
        requestFn: options.requestFn,
        cmeGroupFetcher: options.cmeGroupFetcher,
        appVersion: options.appVersion,
        nowIso,
        apiKey,
        bypassCache: options.bypassCache,
        timeoutMs: options.timeoutMs,
      })
      const { boardQuotesBySymbol, ...quote } = rawQuote
      attempts.push({ provider: id, ok: true })
      const mergedBySymbol = {
        ...cache.quotesBySymbol,
        ...(boardQuotesBySymbol && typeof boardQuotesBySymbol === 'object' ? boardQuotesBySymbol : {}),
        [contract.symbol]: quote,
      }
      const nextCache = syncQuotesMaps(mergedBySymbol, cache.quotesByYear)
      if (userDataDir) writeCache(userDataDir, nextCache)
      return {
        ok: true,
        stale: false,
        year: contract.year,
        monthCode: contract.monthCode,
        symbol: contract.symbol,
        contract,
        quote,
        quotesBySymbol: nextCache.quotesBySymbol,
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
      quotesBySymbol: {
        ...cache.quotesBySymbol,
        [contract.symbol]: staleQuote,
      },
      quotesByYear: cache.quotesByYear,
    })
  }
  return {
    ok: false,
    stale: Boolean(staleQuote),
    year: contract.year,
    monthCode: contract.monthCode,
    symbol: contract.symbol,
    contract,
    quote: staleQuote,
    cachedQuote: staleQuote,
    error: errorSummary || `Unable to fetch CME corn quote for ${contract.symbol}`,
    attempts,
  }
}

async function fetchCornQuotes(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const userDataDir = options.userDataDir || ''
  const rawList = Array.isArray(options.contracts) ? options.contracts : []
  const seen = new Set()
  const specs = []
  for (const item of rawList) {
    const spec = resolveRequestedContract(item, now)
    if (!seen.has(spec.symbol)) {
      seen.add(spec.symbol)
      specs.push(spec)
    }
  }
  if (!specs.length) {
    specs.push(resolveRequestedContract(options, now))
  }

  const resultsBySymbol = {}
  let sharedBoardUsed = false
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]
    const res = await fetchCornQuote({
      ...options,
      symbol: spec.symbol,
      year: spec.year,
      monthCode: spec.monthCode,
      // Only bypass memory board cache on the very first symbol in this batch so CME Group loads once.
      bypassCache: Boolean(options.bypassCache) && !sharedBoardUsed && i === 0,
    })
    if (res && res.ok && res.quote && res.quote.provider === 'cmegroup') {
      sharedBoardUsed = true
    }
    resultsBySymbol[spec.symbol] = res
  }

  const latestCache = userDataDir ? readCache(userDataDir) : syncQuotesMaps(
    Object.fromEntries(
      Object.entries(resultsBySymbol)
        .filter(([, r]) => r && (r.quote || r.cachedQuote))
        .map(([sym, r]) => [sym, r.quote || r.cachedQuote]),
    ),
  )

  return {
    ok: Object.values(resultsBySymbol).some((r) => r && r.ok),
    resultsBySymbol,
    quotesBySymbol: latestCache.quotesBySymbol,
    quotesByYear: latestCache.quotesByYear,
  }
}

async function fetchDecemberCornQuote(options = {}) {
  return fetchCornQuote({ ...options, monthCode: 'Z' })
}

function clearMemoryBoardCache() {
  memoryBoardCache = null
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
  parseCbotTickPrice,
  normalizeCornPrice,
  parseCmeGroupBoard,
  parseCmeGroupResponse,
  parseTradingViewResponse,
  parseCnbcResponse,
  parseYahooResponse,
  parseBarchartOnDemandResponse,
  electronCmeGroupFetcher,
  fetchFromProvider,
  fetchCornQuote,
  fetchCornQuotes,
  fetchDecemberCornQuote,
  clearMemoryBoardCache,
}
