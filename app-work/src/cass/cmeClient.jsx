import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { getCass, updateCass, useCass } from './store.js'
import rfvMath from './rfvMath.cjs'
import CmeSync from './cmeSync.cjs'
import PriceLock from './priceLock.cjs'
import { PriceLockPanel } from './priceLockPanel.jsx'

const inFlightByKey = new Map()
let bootstrapped = false

export function fmtQuotePrice(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '—'
  const fixed4 = n.toFixed(4)
  const trimmed = fixed4.replace(/0+$/, '')
  const decimals = trimmed.includes('.') ? trimmed.split('.')[1].length : 0
  if (decimals < 2) return `$${n.toFixed(2)}`
  return `$${trimmed}`
}

export function fmtQuoteTime(iso) {
  if (!iso) return 'Never'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function syncHmcStoreContracts(targetOrYear, fetchResult, opts = {}) {
  const store = D.useStore
  if (!store || typeof store.getState !== 'function') return { updatedTranches: 0, skippedManual: 0 }
  const st = store.getState()
  if (!st || !Array.isArray(st.contracts) || typeof st.updateContract !== 'function') {
    return { updatedTranches: 0, skippedManual: 0 }
  }
  const market = CmeSync.normalizeCmeMarket(getCass().cmeMarket)
  const payload = fetchResult || {
    quotesBySymbol: market.quotesBySymbol,
    quotesByYear: market.quotesByYear,
  }
  const plan = CmeSync.planHmcContractCmeSync(st.contracts, targetOrYear, payload, {
    autoPopulate: market.autoPopulateContracts,
    forceApply: opts.forceApply,
    allowStaleOnEmpty: opts.allowStaleOnEmpty,
  })
  for (const item of plan.updates) {
    st.updateContract(item.contractId, { tranches: item.tranches })
  }
  return plan
}

export async function loadCmeSettingsFromDesktop() {
  const desktop = typeof window !== 'undefined' ? window.hmcDesktop : null
  if (!desktop || typeof desktop.getCmeQuoteSettings !== 'function') return null
  try {
    const res = await desktop.getCmeQuoteSettings()
    if (!res || !res.ok) return null
    updateCass((draft) => {
      const prev = CmeSync.normalizeCmeMarket(draft.cmeMarket)
      const s = res.settings || {}
      const cachedBySym = res.quotesBySymbol && typeof res.quotesBySymbol === 'object' ? res.quotesBySymbol : {}
      const cachedByYr = res.quotesByYear && typeof res.quotesByYear === 'object' ? res.quotesByYear : {}
      const mergedBySymbol = { ...prev.quotesBySymbol }
      for (const [sym, q] of Object.entries(cachedBySym)) {
        if (q && Number(q.pricePerBu) > 0) mergedBySymbol[sym] = q
      }
      const mergedByYear = { ...prev.quotesByYear }
      for (const [yr, q] of Object.entries(cachedByYr)) {
        if (q && Number(q.pricePerBu) > 0) mergedByYear[yr] = q
      }
      draft.cmeMarket = CmeSync.normalizeCmeMarket({
        ...prev,
        provider: s.provider || prev.provider,
        autoFetchOnLaunch: s.autoFetchOnLaunch !== false,
        autoPopulateContracts: s.autoPopulateContracts !== false,
        apiKeyConfigured: Boolean(s.apiKeyConfigured),
        apiKeyHint: String(s.apiKeyHint || ''),
        quotesBySymbol: mergedBySymbol,
        quotesByYear: mergedByYear,
      })
    })
    return res
  } catch {
    return null
  }
}

export async function saveCmeSettings(patch = {}) {
  const desktop = typeof window !== 'undefined' ? window.hmcDesktop : null
  let savedPublic = null
  if (desktop && typeof desktop.setCmeQuoteSettings === 'function') {
    const res = await desktop.setCmeQuoteSettings(patch)
    if (!res || !res.ok) {
      throw new Error((res && res.message) || 'Could not save CME quote settings.')
    }
    savedPublic = res.settings
  }
  updateCass((draft) => {
    const cur = CmeSync.normalizeCmeMarket(draft.cmeMarket)
    draft.cmeMarket = CmeSync.normalizeCmeMarket({
      ...cur,
      ...savedPublic,
      ...(patch.provider !== undefined && !savedPublic ? { provider: patch.provider } : {}),
      ...(patch.autoFetchOnLaunch !== undefined && !savedPublic ? { autoFetchOnLaunch: Boolean(patch.autoFetchOnLaunch) } : {}),
      ...(patch.autoPopulateContracts !== undefined && !savedPublic ? { autoPopulateContracts: Boolean(patch.autoPopulateContracts) } : {}),
    })
  })
  return getCass().cmeMarket
}

function normalizeSpecsList(specInputs) {
  const arr = Array.isArray(specInputs) ? specInputs : [specInputs]
  const bySymbol = new Map()
  for (const item of arr) {
    if (!item) continue
    let spec = null
    if (typeof item === 'string') {
      spec = rfvMath.parseCornSymbol(item)
    } else if (typeof item === 'number') {
      spec = rfvMath.decemberCornContractForYear(item)
    } else if (typeof item === 'object') {
      if (item.symbol && item.monthCode && item.year) spec = item
      else if (item.symbol) spec = rfvMath.parseCornSymbol(item.symbol)
      else spec = rfvMath.cornContractFor(item.monthCode || 'Z', item.year)
    }
    if (spec && !bySymbol.has(spec.symbol)) bySymbol.set(spec.symbol, spec)
  }
  return [...bySymbol.values()]
}

function applySingleResultToMarket(m, spec, result) {
  const sym = spec.symbol
  const isDec = spec.monthCode === 'Z'
  const yrKey = String(spec.year)

  if (result && result.quotesBySymbol && typeof result.quotesBySymbol === 'object') {
    for (const [bSym, bQuote] of Object.entries(result.quotesBySymbol)) {
      if (bQuote && Number(bQuote.pricePerBu) > 0 && !bQuote.stale) {
        m.quotesBySymbol[bSym] = bQuote
        if (!m.statusBySymbol[bSym] || m.statusBySymbol[bSym] === 'idle') {
          m.statusBySymbol[bSym] = 'fresh'
        }
        m.lastErrorBySymbol[bSym] = ''
        if (bQuote.monthCode === 'Z' && bQuote.year) {
          const bYr = String(bQuote.year)
          m.quotesByYear[bYr] = bQuote
          if (!m.statusByYear[bYr] || m.statusByYear[bYr] === 'idle') m.statusByYear[bYr] = 'fresh'
          m.lastErrorByYear[bYr] = ''
        }
      }
    }
  }

  if (result && result.ok && result.quote) {
    m.quotesBySymbol[sym] = result.quote
    m.statusBySymbol[sym] = 'fresh'
    m.lastErrorBySymbol[sym] = ''
    if (isDec) {
      m.quotesByYear[yrKey] = result.quote
      m.statusByYear[yrKey] = 'fresh'
      m.lastErrorByYear[yrKey] = ''
    }
  } else if (result && result.manualOnly) {
    m.statusBySymbol[sym] = 'manual'
    m.lastErrorBySymbol[sym] = result.message || 'Manual entry mode'
    if (result.cachedQuote) m.quotesBySymbol[sym] = result.cachedQuote
    if (isDec) {
      m.statusByYear[yrKey] = 'manual'
      m.lastErrorByYear[yrKey] = result.message || 'Manual entry mode'
      if (result.cachedQuote) m.quotesByYear[yrKey] = result.cachedQuote
    }
  } else {
    const existing = result?.cachedQuote || m.quotesBySymbol[sym] || (isDec ? m.quotesByYear[yrKey] : null) || null
    const errMsg = (result && (result.error || result.message)) || 'Unable to reach CME quote feed'
    m.lastErrorBySymbol[sym] = errMsg
    if (isDec) m.lastErrorByYear[yrKey] = errMsg
    if (existing) {
      const staleQuote = {
        ...existing,
        stale: true,
        lastError: errMsg,
        lastFailedAt: new Date().toISOString(),
      }
      m.quotesBySymbol[sym] = staleQuote
      m.statusBySymbol[sym] = 'stale'
      if (isDec) {
        m.quotesByYear[yrKey] = staleQuote
        m.statusByYear[yrKey] = 'stale'
      }
    } else {
      m.statusBySymbol[sym] = 'error'
      if (isDec) m.statusByYear[yrKey] = 'error'
    }
  }
}

export async function refreshCmeSpecs(specInputs, opts = {}) {
  const specs = normalizeSpecsList(specInputs)
  if (!specs.length) return { ok: false, resultsBySymbol: {} }

  const key = `${specs.map((s) => s.symbol).sort().join(',')}:${opts.provider || ''}`
  if (inFlightByKey.has(key) && !opts.bypassDedupe) {
    return inFlightByKey.get(key)
  }

  const run = (async () => {
    const market = CmeSync.normalizeCmeMarket(getCass().cmeMarket)
    const provider = opts.provider || market.provider
    const desktop = typeof window !== 'undefined' ? window.hmcDesktop : null

    updateCass((draft) => {
      const m = CmeSync.normalizeCmeMarket(draft.cmeMarket)
      for (const spec of specs) {
        m.statusBySymbol[spec.symbol] = 'loading'
        if (spec.monthCode === 'Z') m.statusByYear[String(spec.year)] = 'loading'
      }
      draft.cmeMarket = m
    })

    const resultsBySymbol = {}
    if (!desktop || typeof desktop.fetchCmeCornQuote !== 'function') {
      const msg = 'Live CME quote lookup requires the desktop app (Electron).'
      for (const spec of specs) {
        const existing = CmeSync.lookupQuoteForSpec(market, spec)
        resultsBySymbol[spec.symbol] = {
          ok: false,
          stale: Boolean(existing),
          year: spec.year,
          monthCode: spec.monthCode,
          symbol: spec.symbol,
          quote: existing ? { ...existing, stale: true, lastError: msg } : null,
          cachedQuote: existing ? { ...existing, stale: true, lastError: msg } : null,
          error: msg,
        }
      }
    } else if (specs.length === 1 && !opts.forceBatch) {
      const spec = specs[0]
      try {
        resultsBySymbol[spec.symbol] = await desktop.fetchCmeCornQuote({
          symbol: spec.symbol,
          year: spec.year,
          monthCode: spec.monthCode,
          provider,
          apiKey: opts.apiKey,
          bypassCache: Boolean(opts.bypassCache),
        })
      } catch (err) {
        resultsBySymbol[spec.symbol] = {
          ok: false,
          stale: false,
          year: spec.year,
          monthCode: spec.monthCode,
          symbol: spec.symbol,
          error: err instanceof Error ? err.message : 'CME fetch failed',
        }
      }
    } else {
      try {
        const batch = await desktop.fetchCmeCornQuote({
          contracts: specs.map((s) => ({ symbol: s.symbol, year: s.year, monthCode: s.monthCode })),
          provider,
          apiKey: opts.apiKey,
          bypassCache: Boolean(opts.bypassCache),
        })
        if (batch && batch.resultsBySymbol && typeof batch.resultsBySymbol === 'object') {
          for (const spec of specs) {
            resultsBySymbol[spec.symbol] = batch.resultsBySymbol[spec.symbol] || {
              ok: false,
              stale: false,
              year: spec.year,
              monthCode: spec.monthCode,
              symbol: spec.symbol,
              error: batch.error || 'No result returned',
            }
          }
        } else {
          for (const spec of specs) {
            resultsBySymbol[spec.symbol] = {
              ok: false,
              stale: false,
              year: spec.year,
              monthCode: spec.monthCode,
              symbol: spec.symbol,
              error: (batch && batch.error) || 'CME batch fetch failed',
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'CME batch fetch failed'
        for (const spec of specs) {
          resultsBySymbol[spec.symbol] = {
            ok: false,
            stale: false,
            year: spec.year,
            monthCode: spec.monthCode,
            symbol: spec.symbol,
            error: msg,
          }
        }
      }
    }

    updateCass((draft) => {
      const m = CmeSync.normalizeCmeMarket(draft.cmeMarket)
      for (const spec of specs) {
        applySingleResultToMarket(m, spec, resultsBySymbol[spec.symbol])
      }
      draft.cmeMarket = CmeSync.normalizeCmeMarket(m)
    })

    const nextMarket = CmeSync.normalizeCmeMarket(getCass().cmeMarket)
    const enrichedResults = {}
    for (const spec of specs) {
      const r = resultsBySymbol[spec.symbol]
      const cached = CmeSync.lookupQuoteForSpec(nextMarket, spec)
      enrichedResults[spec.symbol] = r && !r.quote && cached ? { ...r, cachedQuote: cached } : r
    }

    syncHmcStoreContracts(
      null,
      {
        resultsBySymbol: enrichedResults,
        quotesBySymbol: nextMarket.quotesBySymbol,
        quotesByYear: nextMarket.quotesByYear,
      },
      opts,
    )

    return {
      ok: Object.values(enrichedResults).some((r) => r && r.ok),
      resultsBySymbol: enrichedResults,
      quotesBySymbol: nextMarket.quotesBySymbol,
    }
  })()

  inFlightByKey.set(key, run)
  try {
    return await run
  } finally {
    inFlightByKey.delete(key)
  }
}

export async function refreshCmeSpec(specOrSymbol, opts = {}) {
  const [spec] = normalizeSpecsList(specOrSymbol)
  if (!spec) return { ok: false, error: 'Invalid CME contract symbol' }
  const res = await refreshCmeSpecs([spec], opts)
  return res.resultsBySymbol[spec.symbol] || res
}

export async function refreshCmeYear(yearInput, opts = {}) {
  const targetYear = rfvMath.deriveSeasonYear(yearInput)
  return refreshCmeSpec(rfvMath.decemberCornContractForYear(targetYear), opts)
}

export async function refreshContractCme(contract, opts = {}) {
  const specs = CmeSync.collectTrancheSpecsForContract(contract)
  if (!specs.length) return { ok: false, resultsBySymbol: {} }
  return refreshCmeSpecs(specs, { ...opts, bypassCache: opts.bypassCache !== false })
}

export async function bootstrapCmeMarket() {
  if (bootstrapped) return
  bootstrapped = true

  const runBootstrap = async () => {
    await loadCmeSettingsFromDesktop()
    const cass = getCass()
    const market = CmeSync.normalizeCmeMarket(cass.cmeMarket)
    const store = D.useStore
    const hmcContracts = store && typeof store.getState === 'function' ? store.getState().contracts : []
    const specs = CmeSync.collectContractSpecs(hmcContracts, cass.rfv)

    // Sync any cached quotes immediately onto untouched auto/blank tranches
    syncHmcStoreContracts(null, {
      quotesBySymbol: market.quotesBySymbol,
      quotesByYear: market.quotesByYear,
    })

    if (!market.autoFetchOnLaunch || market.provider === 'manual') return
    if (specs.length) {
      await refreshCmeSpecs(specs)
    }
  }

  const store = D.useStore
  const persist = store && store.persist
  if (persist && typeof persist.hasHydrated === 'function' && !persist.hasHydrated() && typeof persist.onFinishHydration === 'function') {
    const unsub = persist.onFinishHydration(() => {
      if (typeof unsub === 'function') unsub()
      void runBootstrap()
    })
  } else {
    void runBootstrap()
  }
}

export function CmeSettingsPanel({ compact = false }) {
  const cass = useCass()
  const market = CmeSync.normalizeCmeMarket(cass.cmeMarket)
  const [apiKeyDraft, setApiKeyDraft] = R.useState('')
  const [busy, setBusy] = R.useState(false)
  const [note, setNote] = R.useState('')
  const [error, setError] = R.useState('')

  const seasonYear = rfvMath.deriveSeasonYear(cass.rfv?.seasonYear)
  const decContract = rfvMath.decemberCornContractForYear(seasonYear)
  const currentQuote = CmeSync.lookupQuoteForSpec(market, decContract)
  const cachedSymbols = Object.keys(market.quotesBySymbol || {}).sort()

  async function onProviderChange(nextProvider) {
    setError('')
    setNote('')
    try {
      await saveCmeSettings({ provider: nextProvider })
      setNote(`Quote source updated to ${CmeSync.CME_PROVIDERS.find((p) => p.id === nextProvider)?.label || nextProvider}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update provider')
    }
  }

  async function onSaveApiKey() {
    setError('')
    setNote('')
    setBusy(true)
    try {
      await saveCmeSettings({ barchartApiKey: apiKeyDraft })
      setApiKeyDraft('')
      setNote('Saved Barchart OnDemand API key locally for this computer/company.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save API key')
    } finally {
      setBusy(false)
    }
  }

  async function onClearApiKey() {
    setError('')
    setNote('')
    setBusy(true)
    try {
      await saveCmeSettings({ clearApiKey: true })
      setNote('Removed saved Barchart API key.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear API key')
    } finally {
      setBusy(false)
    }
  }

  async function onTestFetch() {
    setError('')
    setNote('')
    setBusy(true)
    try {
      const store = D.useStore
      const hmcContracts = store && typeof store.getState === 'function' ? store.getState().contracts : []
      const specs = CmeSync.collectContractSpecs(hmcContracts, cass.rfv)
      const res = await refreshCmeSpecs(specs, { bypassDedupe: true, bypassCache: true })
      const decRes = res.resultsBySymbol && res.resultsBySymbol[decContract.symbol]
      if (decRes && decRes.ok && decRes.quote) {
        const fetchedCount = Object.values(res.resultsBySymbol || {}).filter((r) => r && r.ok).length
        setNote(
          `Fetched ${decRes.quote.symbol} = ${fmtQuotePrice(decRes.quote.pricePerBu)}/bu from ${decRes.quote.providerLabel} (${fetchedCount}/${specs.length} active contract month(s) updated).`,
        )
      } else if (decRes && decRes.manualOnly) {
        setNote(decRes.message)
      } else if (res.ok) {
        const firstOk = Object.values(res.resultsBySymbol || {}).find((r) => r && r.ok && r.quote)
        setNote(`Fetched ${firstOk.quote.symbol} = ${fmtQuotePrice(firstOk.quote.pricePerBu)}/bu from ${firstOk.quote.providerLabel}.`)
      } else {
        setError((decRes && decRes.error) || 'Fetch failed')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel panel-pad" data-cme-settings="1" style={compact ? { marginTop: 16 } : undefined}>
      <h2 className="section-title">CME Corn Futures quote feed (all contract months)</h2>
      <p className="muted">
        Primary feed loads official <strong>cmegroup.com</strong> delayed CBOT corn futures via Chromium session and caches every active delivery month (Sept, Dec, Mar, May, Jul — e.g. <strong>{decContract.symbol}</strong>,{' '}
        <strong>{rfvMath.cornContractFor('H', seasonYear + 1).symbol}</strong>, <strong>{rfvMath.cornContractFor('K', seasonYear + 1).symbol}</strong>,{' '}
        <strong>{rfvMath.cornContractFor('N', seasonYear + 1).symbol}</strong>) with TradingView, CNBC, and Yahoo fallbacks. Settings and optional API keys are saved per installation on this computer — nothing is hardcoded to any company.
      </p>
      <div className="field-grid cols-2">
        <div className="field">
          <label>Quote provider</label>
          <select value={market.provider} onChange={(e) => void onProviderChange(e.target.value)} data-cme-provider-select="1">
            {CmeSync.CME_PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} ({p.delayLabel})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Current cached quote ({decContract.symbol})</label>
          <input
            readOnly
            value={
              currentQuote
                ? `${fmtQuotePrice(currentQuote.pricePerBu)} /bu · ${currentQuote.providerLabel} · ${fmtQuoteTime(currentQuote.fetchedAt)}${currentQuote.stale ? ' (STALE)' : ''}`
                : 'No quote cached yet'
            }
          />
        </div>
      </div>

      {cachedSymbols.length ? (
        <p className="muted cass-hint" style={{ marginTop: 8 }}>
          Cached contract months ({cachedSymbols.length}):{' '}
          {cachedSymbols
            .map((sym) => {
              const q = market.quotesBySymbol[sym]
              return `${sym} ${fmtQuotePrice(q.pricePerBu)}${q.stale ? ' (stale)' : ''}`
            })
            .join(' · ')}
        </p>
      ) : null}

      <div style={{ marginTop: 12 }}>
        <label className="check-row" style={{ paddingTop: 0, minHeight: 32 }}>
          <input
            type="checkbox"
            checked={market.autoFetchOnLaunch !== false}
            onChange={(e) => void saveCmeSettings({ autoFetchOnLaunch: e.target.checked })}
          />
          Automatically fetch live CME corn quotes when the app opens
        </label>
        <label className="check-row" style={{ paddingTop: 0, minHeight: 32 }}>
          <input
            type="checkbox"
            checked={market.autoPopulateContracts !== false}
            onChange={(e) => void saveCmeSettings({ autoPopulateContracts: e.target.checked })}
          />
          Auto-populate blank or auto-synced CME options (Options 1–6) on HMC corn contracts (never overwrites hand-entered or cleared prices)
        </label>
      </div>

      {market.provider === 'barchart_ondemand' || market.apiKeyConfigured ? (
        <div className="panel panel-pad" style={{ marginTop: 12, background: 'var(--paper)' }}>
          <div className="field-grid cols-2" style={{ alignItems: 'end' }}>
            <div className="field">
              <label>
                Barchart OnDemand API key {market.apiKeyConfigured ? `(saved ${market.apiKeyHint})` : '(required for Barchart OnDemand)'}
              </label>
              <input
                type="password"
                value={apiKeyDraft}
                placeholder={market.apiKeyConfigured ? 'Enter new key to replace saved key…' : 'Paste company Barchart OnDemand API key…'}
                onChange={(e) => setApiKeyDraft(e.target.value)}
              />
            </div>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || !apiKeyDraft.trim()} onClick={() => void onSaveApiKey()}>
                Save key
              </button>
              {market.apiKeyConfigured ? (
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void onClearApiKey()}>
                  Clear key
                </button>
              ) : null}
            </div>
          </div>
          <p className="muted cass-hint">
            Required only if your company switches from the free delayed feeds to a commercial Barchart OnDemand subscription. Stored only on this computer.
          </p>
        </div>
      ) : null}

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || market.provider === 'manual'} onClick={() => void onTestFetch()}>
          {busy ? 'Fetching…' : `Refresh CME quotes now`}
        </button>
      </div>
      {error ? (
        <div className="banner warn" style={{ marginTop: 12 }}>
          {error}
        </div>
      ) : null}
      {note ? (
        <div className="banner ok" style={{ marginTop: 12 }}>
          {note}
        </div>
      ) : null}
      <p className="muted cass-hint" style={{ marginTop: 10 }}>
        Data notice: Primary feed uses official CME Group delayed quotes (10 min delay) with TradingView, CNBC, and Yahoo Finance fallbacks — all free delayed CBOT quotes requiring zero per-user API keys.
      </p>
    </section>
  )
}

/** Today's board prices for these months, straight from the feed. Only quotes that came back now. */
async function fetchSigningQuotes(specs) {
  const { resultsBySymbol } = await refreshCmeSpecs(specs, { bypassDedupe: true, bypassCache: true, forceBatch: true })
  return Object.fromEntries(Object.entries(resultsBySymbol || {}).filter(([, result]) => result && result.ok && result.quote).map(([symbol, result]) => [symbol, result.quote]))
}

/** Above the pricing rows: whether the prices are locked, then the live board while they are not. */
export function HmcContractBanner({ contract }) {
  if (!contract) return null
  return (
    <Fragment>
      <PriceLockPanel contract={contract} fetchQuotes={fetchSigningQuotes} />
      {PriceLock.isSigned(contract) ? null : <HmcContractCmeBanner contract={contract} />}
    </Fragment>
  )
}

export function HmcContractCmeBanner({ contract }) {
  const cass = useCass()
  const market = CmeSync.normalizeCmeMarket(cass.cmeMarket)
  const specs = R.useMemo(() => CmeSync.collectTrancheSpecsForContract(contract), [contract])
  const [busy, setBusy] = R.useState(false)

  const missingOrIdleKey = specs
    .filter((spec) => !CmeSync.lookupQuoteForSpec(market, spec) && (market.statusBySymbol[spec.symbol] || 'idle') === 'idle')
    .map((s) => s.symbol)
    .join(',')

  R.useEffect(() => {
    if (!specs.length || !missingOrIdleKey) return
    if (!market.autoFetchOnLaunch || market.provider === 'manual') return
    const toFetch = specs.filter((s) => !CmeSync.lookupQuoteForSpec(market, s) && (market.statusBySymbol[s.symbol] || 'idle') === 'idle')
    if (toFetch.length) void refreshCmeSpecs(toFetch)
  }, [missingOrIdleKey, market.autoFetchOnLaunch, market.provider, specs.length])

  if (!contract || !specs.length) return null

  async function handleRefresh() {
    setBusy(true)
    try {
      await refreshCmeSpecs(specs, { bypassDedupe: true, bypassCache: true })
    } finally {
      setBusy(false)
    }
  }

  const anyLoading = busy || specs.some((s) => market.statusBySymbol[s.symbol] === 'loading')
  const anyStale = specs.some((s) => Boolean(CmeSync.lookupQuoteForSpec(market, s)?.stale))
  const anyError = specs.some((s) => !CmeSync.lookupQuoteForSpec(market, s) && market.statusBySymbol[s.symbol] === 'error')
  const allPriced = specs.every((s) => {
    const q = CmeSync.lookupQuoteForSpec(market, s)
    return q && Number(q.pricePerBu) > 0 && !q.stale
  })

  return (
    <div
      className={`banner ${anyStale || anyError ? 'warn' : allPriced ? 'ok' : ''}`}
      style={{ marginBottom: 14, display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}
      data-hmc-cme-banner="1"
      data-cme-symbol={specs.map((s) => s.symbol).join(',')}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {specs.map((spec) => {
          const quote = CmeSync.lookupQuoteForSpec(market, spec)
          const st = market.statusBySymbol[spec.symbol] || 'idle'
          const lastErr = market.lastErrorBySymbol[spec.symbol] || (quote && quote.lastError) || ''
          return (
            <div key={spec.symbol} data-cme-banner-symbol={spec.symbol}>
              <strong>{spec.label}:</strong>{' '}
              {quote ? (
                <Fragment>
                  <strong>{fmtQuotePrice(quote.pricePerBu)} /bu</strong>{' '}
                  <span>
                    · {quote.providerLabel} ({quote.delayLabel || 'Delayed'}) · Last updated {fmtQuoteTime(quote.fetchedAt)}
                  </span>
                  {quote.stale ? (
                    <span style={{ marginLeft: 6, fontWeight: 700 }}>
                      — STALE (offline/fetch failed{lastErr ? `: ${lastErr}` : ''})
                    </span>
                  ) : null}
                </Fragment>
              ) : (
                <span>
                  {st === 'loading' ? 'Fetching live quote…' : `No CME quote available${lastErr ? ` (${lastErr})` : ''} — loads stay `}
                  {st === 'loading' ? null : <strong>UNPRICED</strong>}
                  {st === 'loading' ? null : ' until a quote loads or you enter one manually.'}
                </span>
              )}
            </div>
          )
        })}
      </div>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={anyLoading || market.provider === 'manual'}
          onClick={() => void handleRefresh()}
          data-cme-refresh-btn="1"
        >
          {anyLoading ? 'Refreshing CME…' : specs.length === 1 ? `Refresh ${specs[0].symbol}` : 'Refresh CME quotes'}
        </button>
      </div>
    </div>
  )
}

export function HmcTrancheCmeStatus({ contract, tranche, onPatchTranche }) {
  const cass = useCass()
  const market = CmeSync.normalizeCmeMarket(cass.cmeMarket)
  if (!tranche || tranche.option === 'opt7_set_offer') return null

  const spec = CmeSync.trancheContractSpec(contract, tranche)
  if (!spec) return null

  if (PriceLock.isSigned(contract)) {
    const locked = PriceLock.lockedFor(contract, tranche)
    return (
      <div className="cass-hint" style={{ marginTop: 6 }} data-tranche-cme-status={locked.price > 0 ? 'locked' : 'needs-paper'}>
        {locked.price > 0 ? (
          <span className="muted">Locked price. Change it in the locked prices above.</span>
        ) : (
          <span style={{ color: 'var(--warn)', fontWeight: 600 }}>Enter the price on the signed paper above. Unpaid loads are held until then.</span>
        )}
      </div>
    )
  }

  const isAverage = tranche.option === 'opt6_average'
  const quote = CmeSync.quoteForTranche(market, contract, tranche)
  const symStatus = market.statusBySymbol[spec.symbol] || 'idle'
  const lastErr = market.lastErrorBySymbol[spec.symbol] || (quote && quote.lastError) || ''

  const price = Number(tranche.cmePrice) || 0
  const isAuto = tranche.cmeSource === 'auto'
  const isManual = tranche.cmeSource === 'manual' || (!isAuto && price > 0)
  const delayNote = tranche.cmeDelayLabel || quote?.delayLabel || 'Delayed ~10 min'

  return (
    <div
      className="cass-hint"
      style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
      data-tranche-cme-status={isAuto ? (tranche.cmeStale ? 'auto-stale' : 'auto') : isManual ? 'manual' : 'empty'}
      data-tranche-cme-symbol={spec.symbol}
    >
      {isAuto && price > 0 ? (
        <span className="muted">
          Not locked · follows the board ({isAverage ? 'five-month average' : tranche.cmeSymbol || spec.symbol} · {tranche.cmeProvider || quote?.providerLabel || 'CME'} · {delayNote} · Updated{' '}
          {fmtQuoteTime(tranche.cmeUpdatedAt || quote?.fetchedAt)})
          {tranche.cmeStale ? <strong style={{ color: 'var(--warn)', marginLeft: 6 }}>· STALE (kept last good quote)</strong> : null}
        </span>
      ) : isManual && price > 0 ? (
        <span className="muted">Not locked · typed price{isAverage ? '' : ` (${spec.symbol})`}</span>
      ) : isManual && price <= 0 ? (
        <span style={{ color: 'var(--warn)', fontWeight: 600 }}>Cleared manually{isAverage ? '' : ` (${spec.symbol})`} — loads on this contract are UNPRICED</span>
      ) : (
        <span style={{ color: 'var(--warn)', fontWeight: 600 }}>
          {isAverage ? 'No average: one or more of the five months has no board price' : `No CME price (${spec.symbol}${lastErr ? `: ${lastErr}` : ''})`} — loads on this contract are UNPRICED
        </span>
      )}

      {!isAuto && quote && Number(quote.pricePerBu) > 0 ? (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
          onClick={() => onPatchTranche(CmeSync.applyQuoteToTranche(tranche, quote, { manual: false }))}
        >
          Use live {isAverage ? 'average' : spec.symbol} ({fmtQuotePrice(quote.pricePerBu)})
        </button>
      ) : null}

      {market.provider !== 'manual' && !isAverage ? (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
          disabled={symStatus === 'loading'}
          onClick={() => void refreshCmeSpec(spec, { bypassDedupe: true, bypassCache: true })}
        >
          {symStatus === 'loading' ? `Refreshing ${spec.symbol}…` : `Refresh ${spec.symbol}`}
        </button>
      ) : null}
    </div>
  )
}

export const cmeApi = {
  refreshYear: refreshCmeYear,
  refreshSpec: refreshCmeSpec,
  refreshSpecs: refreshCmeSpecs,
  refreshContract: refreshContractCme,
  bootstrap: bootstrapCmeMarket,
  saveSettings: saveCmeSettings,
  newTrancheWithQuote: (baseTranche, contract) => CmeSync.newTrancheWithQuote(baseTranche, contract, getCass().cmeMarket),
  switchTrancheOption: (tranche, nextOptDef, contract) => CmeSync.switchTrancheOption(tranche, nextOptDef, contract, getCass().cmeMarket),
  resyncContractHarvestYear: (contract, nextHarvestYear) => CmeSync.resyncContractOnHarvestYearChange(contract, nextHarvestYear, getCass().cmeMarket),
  optionBoardLabel: (optDef, contract) => CmeSync.optionBoardLabel(optDef, contract),
  contractYear: (contract, tranche) => CmeSync.contractCmeYear(contract, tranche),
  decemberContract: (year) => rfvMath.decemberCornContractForYear(year),
  trancheContractSpec: (contract, tranche) => CmeSync.trancheContractSpec(contract, tranche),
  HmcContractBanner,
  isSigned: PriceLock.isSigned,
  printParts: PriceLock.printParts,
  HmcTrancheStatus: HmcTrancheCmeStatus,
  SettingsPanel: CmeSettingsPanel,
}
