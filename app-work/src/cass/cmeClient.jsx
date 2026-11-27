import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { getCass, updateCass, useCass } from './store.js'
import rfvMath from './rfvMath.cjs'
import CmeSync from './cmeSync.cjs'

const inFlightByYear = new Map()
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

export function syncHmcStoreContracts(year, fetchResult, opts = {}) {
  const store = D.useStore
  if (!store || typeof store.getState !== 'function') return { updatedTranches: 0, skippedManual: 0 }
  const st = store.getState()
  if (!st || !Array.isArray(st.contracts) || typeof st.updateContract !== 'function') {
    return { updatedTranches: 0, skippedManual: 0 }
  }
  const market = getCass().cmeMarket || CmeSync.defaultCmeMarket()
  const plan = CmeSync.planHmcContractCmeSync(st.contracts, year, fetchResult, {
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
      const cached = res.quotesByYear && typeof res.quotesByYear === 'object' ? res.quotesByYear : {}
      const mergedQuotes = { ...prev.quotesByYear }
      for (const [yr, q] of Object.entries(cached)) {
        if (q && Number(q.pricePerBu) > 0) mergedQuotes[yr] = q
      }
      draft.cmeMarket = {
        ...prev,
        provider: s.provider || prev.provider,
        autoFetchOnLaunch: s.autoFetchOnLaunch !== false,
        autoPopulateContracts: s.autoPopulateContracts !== false,
        apiKeyConfigured: Boolean(s.apiKeyConfigured),
        apiKeyHint: String(s.apiKeyHint || ''),
        quotesByYear: mergedQuotes,
      }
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
    draft.cmeMarket = {
      ...cur,
      ...(savedPublic || {}),
      ...(patch.provider !== undefined && !savedPublic ? { provider: patch.provider } : {}),
      ...(patch.autoFetchOnLaunch !== undefined && !savedPublic ? { autoFetchOnLaunch: Boolean(patch.autoFetchOnLaunch) } : {}),
      ...(patch.autoPopulateContracts !== undefined && !savedPublic ? { autoPopulateContracts: Boolean(patch.autoPopulateContracts) } : {}),
    }
  })
  return getCass().cmeMarket
}

export async function refreshCmeYear(yearInput, opts = {}) {
  const targetYear = rfvMath.deriveSeasonYear(yearInput)
  const key = `${targetYear}:${opts.provider || ''}`
  if (inFlightByYear.has(key) && !opts.bypassDedupe) {
    return inFlightByYear.get(key)
  }

  const run = (async () => {
    const market = CmeSync.normalizeCmeMarket(getCass().cmeMarket)
    const provider = opts.provider || market.provider
    const desktop = typeof window !== 'undefined' ? window.hmcDesktop : null

    updateCass((draft) => {
      const m = CmeSync.normalizeCmeMarket(draft.cmeMarket)
      m.statusByYear[String(targetYear)] = 'loading'
      draft.cmeMarket = m
    })

    if (!desktop || typeof desktop.fetchCmeCornQuote !== 'function') {
      const existing = market.quotesByYear[String(targetYear)] || null
      const msg = 'Live CME quote lookup requires the desktop app (Electron).'
      const result = {
        ok: false,
        stale: Boolean(existing),
        year: targetYear,
        symbol: rfvMath.decemberCornContractForYear(targetYear).symbol,
        quote: existing ? { ...existing, stale: true, lastError: msg } : null,
        cachedQuote: existing ? { ...existing, stale: true, lastError: msg } : null,
        error: msg,
      }
      updateCass((draft) => {
        const m = CmeSync.normalizeCmeMarket(draft.cmeMarket)
        m.statusByYear[String(targetYear)] = existing ? 'stale' : 'error'
        m.lastErrorByYear[String(targetYear)] = msg
        if (result.quote) m.quotesByYear[String(targetYear)] = result.quote
        draft.cmeMarket = m
      })
      syncHmcStoreContracts(targetYear, result, opts)
      return result
    }

    let result
    try {
      result = await desktop.fetchCmeCornQuote({
        year: targetYear,
        provider,
        apiKey: opts.apiKey,
      })
    } catch (err) {
      result = {
        ok: false,
        stale: false,
        year: targetYear,
        symbol: rfvMath.decemberCornContractForYear(targetYear).symbol,
        error: err instanceof Error ? err.message : 'CME fetch failed',
      }
    }

    updateCass((draft) => {
      const m = CmeSync.normalizeCmeMarket(draft.cmeMarket)
      const yrKey = String(targetYear)
      if (result && result.ok && result.quote) {
        m.quotesByYear[yrKey] = result.quote
        m.statusByYear[yrKey] = 'fresh'
        m.lastErrorByYear[yrKey] = ''
      } else if (result && result.manualOnly) {
        m.statusByYear[yrKey] = 'manual'
        m.lastErrorByYear[yrKey] = result.message || 'Manual entry mode'
        if (result.cachedQuote) m.quotesByYear[yrKey] = result.cachedQuote
      } else {
        const existing = result?.cachedQuote || m.quotesByYear[yrKey] || null
        const errMsg = (result && (result.error || result.message)) || 'Unable to reach CME quote feed'
        m.lastErrorByYear[yrKey] = errMsg
        if (existing) {
          m.quotesByYear[yrKey] = {
            ...existing,
            stale: true,
            lastError: errMsg,
            lastFailedAt: new Date().toISOString(),
          }
          m.statusByYear[yrKey] = 'stale'
        } else {
          m.statusByYear[yrKey] = 'error'
        }
      }
      draft.cmeMarket = m
    })

    const syncedResult = result && !result.quote && getCass().cmeMarket?.quotesByYear?.[String(targetYear)]
      ? { ...result, cachedQuote: getCass().cmeMarket.quotesByYear[String(targetYear)] }
      : result

    syncHmcStoreContracts(targetYear, syncedResult, opts)
    return syncedResult
  })()

  inFlightByYear.set(key, run)
  try {
    return await run
  } finally {
    inFlightByYear.delete(key)
  }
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
    const years = CmeSync.collectContractYears(hmcContracts, cass.rfv)

    // First sync any cached quotes to untouched auto/blank tranches cleanly
    for (const yr of years) {
      const cached = market.quotesByYear[String(yr)]
      if (cached && Number(cached.pricePerBu) > 0) {
        syncHmcStoreContracts(yr, { ok: !cached.stale, stale: Boolean(cached.stale), cachedQuote: cached })
      }
    }

    if (!market.autoFetchOnLaunch || market.provider === 'manual') return
    for (const yr of years) {
      await refreshCmeYear(yr)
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
  const currentQuote = market.quotesByYear[String(seasonYear)] || null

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
      const res = await refreshCmeYear(seasonYear, { bypassDedupe: true })
      if (res && res.ok && res.quote) {
        setNote(`Fetched ${res.quote.symbol} = ${fmtQuotePrice(res.quote.pricePerBu)}/bu from ${res.quote.providerLabel}.`)
      } else if (res && res.manualOnly) {
        setNote(res.message)
      } else {
        setError((res && res.error) || 'Fetch failed')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel panel-pad" data-cme-settings="1" style={compact ? { marginTop: 16 } : undefined}>
      <h2 className="section-title">CME Corn Futures quote feed (December contracts)</h2>
      <p className="muted">
        Fetches December CME/CBOT corn futures matching the contract year (for example, <strong>{decContract.symbol}</strong> for {decContract.year}). Settings and optional API keys are saved per installation on this computer — nothing is hardcoded to any company.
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

      <div style={{ marginTop: 12 }}>
        <label className="check-row" style={{ paddingTop: 0, minHeight: 32 }}>
          <input
            type="checkbox"
            checked={market.autoFetchOnLaunch !== false}
            onChange={(e) => void saveCmeSettings({ autoFetchOnLaunch: e.target.checked })}
          />
          Automatically fetch live December CME quote when the app opens
        </label>
        <label className="check-row" style={{ paddingTop: 0, minHeight: 32 }}>
          <input
            type="checkbox"
            checked={market.autoPopulateContracts !== false}
            onChange={(e) => void saveCmeSettings({ autoPopulateContracts: e.target.checked })}
          />
          Auto-populate blank or auto-synced December options on HMC corn contracts (never overwrites hand-entered prices)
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
          {busy ? 'Fetching…' : `Refresh ${decContract.symbol} now`}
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
        Data notice: Default feeds (TradingView Delayed CBOT, CNBC Quote Cache, Yahoo Finance CBOT) provide free ~10–15 minute delayed futures prices with no per-user API key. They are public web endpoints intended for informational / contract-planning pricing; if a feed rate-limits or changes, switch providers above or enter CME $/bu manually.
      </p>
    </section>
  )
}

export function HmcContractCmeBanner({ contract }) {
  const cass = useCass()
  const market = CmeSync.normalizeCmeMarket(cass.cmeMarket)
  const year = CmeSync.contractCmeYear(contract)
  const spec = rfvMath.decemberCornContractForYear(year)
  const quote = market.quotesByYear[String(year)] || null
  const status = market.statusByYear[String(year)] || 'idle'
  const lastErr = market.lastErrorByYear[String(year)] || (quote && quote.lastError) || ''
  const [busy, setBusy] = R.useState(false)

  const hasDecTranche = Boolean(contract && Array.isArray(contract.tranches) && contract.tranches.some(CmeSync.isDecemberCornTranche))

  R.useEffect(() => {
    if (!hasDecTranche) return
    if (!market.autoFetchOnLaunch || market.provider === 'manual') return
    if (!quote && status === 'idle') {
      void refreshCmeYear(year)
    }
  }, [year, hasDecTranche, market.autoFetchOnLaunch, market.provider, Boolean(quote), status])

  if (!contract || !hasDecTranche) return null

  async function handleRefresh() {
    setBusy(true)
    try {
      await refreshCmeYear(year, { bypassDedupe: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={`banner ${quote?.stale || status === 'error' ? 'warn' : quote ? 'ok' : ''}`}
      style={{ marginBottom: 14, display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}
      data-hmc-cme-banner="1"
      data-cme-symbol={spec.symbol}
    >
      <div>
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
            No CME quote fetched yet{lastErr ? ` (${lastErr})` : ''} — December options with no CME $/bu stay <strong>UNPRICED</strong> until a quote loads or you enter one manually.
          </span>
        )}
      </div>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy || status === 'loading' || market.provider === 'manual'}
          onClick={() => void handleRefresh()}
          data-cme-refresh-btn="1"
        >
          {busy || status === 'loading' ? `Refreshing ${spec.symbol}…` : `Refresh ${spec.symbol}`}
        </button>
      </div>
    </div>
  )
}

export function HmcTrancheCmeStatus({ contract, tranche, onPatchTranche }) {
  const cass = useCass()
  const market = CmeSync.normalizeCmeMarket(cass.cmeMarket)
  const year = CmeSync.contractCmeYear(contract, tranche)
  const spec = rfvMath.decemberCornContractForYear(year)
  const quote = market.quotesByYear[String(year)] || null

  if (!tranche || tranche.option === 'opt7_set_offer') return null

  const isDec = CmeSync.isDecemberCornTranche(tranche)
  const price = Number(tranche.cmePrice) || 0
  const isAuto = tranche.cmeSource === 'auto'
  const isManual = tranche.cmeSource === 'manual' || (!isAuto && price > 0)

  if (!isDec) {
    return (
      <p className="muted cass-hint" style={{ marginTop: 6 }} data-tranche-cme-status="non-dec">
        {price > 0
          ? 'Manual contract month price (auto-import tracks December ' + spec.symbol + ').'
          : 'No CME price entered — loads on this option stay UNPRICED until entered.'}
      </p>
    )
  }

  return (
    <div
      className="cass-hint"
      style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
      data-tranche-cme-status={isAuto ? (tranche.cmeStale ? 'auto-stale' : 'auto') : isManual ? 'manual' : 'empty'}
    >
      {isAuto && price > 0 ? (
        <span className="muted">
          Auto ({tranche.cmeSymbol || spec.symbol} · {tranche.cmeProvider || quote?.providerLabel || 'CME'} · Updated{' '}
          {fmtQuoteTime(tranche.cmeUpdatedAt || quote?.fetchedAt)})
          {tranche.cmeStale ? <strong style={{ color: 'var(--warn)', marginLeft: 6 }}>· STALE (kept last good quote)</strong> : null}
        </span>
      ) : isManual && price > 0 ? (
        <span className="muted">Manual override (auto-import will not overwrite)</span>
      ) : isManual && price <= 0 ? (
        <span style={{ color: 'var(--warn)', fontWeight: 600 }}>Cleared manually — loads on this contract are UNPRICED</span>
      ) : (
        <span style={{ color: 'var(--warn)', fontWeight: 600 }}>No CME price — loads on this contract are UNPRICED</span>
      )}

      {isAuto ? (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
          onClick={() => onPatchTranche({ cmeSource: 'manual', cmeStale: false })}
        >
          Lock manual
        </button>
      ) : null}

      {!isAuto && quote && Number(quote.pricePerBu) > 0 ? (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
          onClick={() => onPatchTranche(CmeSync.applyQuoteToTranche(tranche, quote, { manual: false }))}
        >
          Use live {spec.symbol} ({fmtQuotePrice(quote.pricePerBu)})
        </button>
      ) : null}
    </div>
  )
}

export const cmeApi = {
  refreshYear: refreshCmeYear,
  bootstrap: bootstrapCmeMarket,
  saveSettings: saveCmeSettings,
  newTrancheWithQuote: (baseTranche, contract) => CmeSync.newTrancheWithQuote(baseTranche, contract, getCass().cmeMarket),
  contractYear: (contract, tranche) => CmeSync.contractCmeYear(contract, tranche),
  decemberContract: (year) => rfvMath.decemberCornContractForYear(year),
  HmcContractBanner: HmcContractCmeBanner,
  HmcTrancheStatus: HmcTrancheCmeStatus,
  SettingsPanel: CmeSettingsPanel,
}
