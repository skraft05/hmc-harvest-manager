import { h, Fragment, R } from './react.js'
import { updateCass, useCass } from './store.js'
import { D } from './deps.js'
import M from './cassMath.cjs'
import rfvMath from './rfvMath.cjs'
import rfvCpht from './rfvCpht.cjs'
import CmeSync from './cmeSync.cjs'
import { rfvScheduleCsv, rfvScheduleHtml } from './rfvExport.js'
import { useDocument } from './ui.jsx'
import {
  CmeSettingsPanel,
  fmtQuotePrice,
  fmtQuoteTime,
  refreshCmeYear,
} from './cmeClient.jsx'

function fmtMoneyVal(v, priced = true, digits = 2) {
  if (!priced || v == null || !Number.isFinite(Number(v))) return '—'
  return `$${Number(v).toFixed(digits)}`
}

function fmtNumVal(v, decimals = 1) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  return Number(v).toFixed(decimals)
}

function downloadFile(name, mimeType, text) {
  const blob = new Blob([text], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function NumCell({ value, onChange, step = '0.1', min = 0, max, disabled = false, width = 72, label }) {
  return (
    <input
      type="number"
      className="rfv-cell-input"
      aria-label={label}
      step={step}
      min={min}
      max={max}
      disabled={disabled}
      style={{ width }}
      value={value == null ? '' : value}
      onChange={(e) => {
        const raw = e.target.value
        if (raw === '') return
        const n = Number(raw)
        if (Number.isFinite(n)) onChange(n)
      }}
    />
  )
}

function MultCell({ value, formulaValue, isCustom, onChange, onReset, label, testAttr }) {
  const displayVal = isCustom
    ? value
    : value != null && Number.isFinite(Number(value))
      ? Number(Number(value).toFixed(2))
      : ''
  const formulaText = formulaValue != null && Number.isFinite(Number(formulaValue)) ? Number(formulaValue).toFixed(2) : '—'
  return (
    <div className="rfv-mult-cell">
      <input
        type="number"
        className={`rfv-cell-input${isCustom ? ' rfv-cell-custom' : ''}`}
        aria-label={label}
        step="0.1"
        min={0}
        style={{ width: 66 }}
        title={isCustom ? `Custom multiplier (formula default: ${formulaText})` : `Formula multiplier (${formulaText}) — edit to tune for local market`}
        value={displayVal}
        {...testAttr}
        onChange={(e) => {
          const raw = e.target.value
          if (raw === '') {
            onReset()
            return
          }
          const n = Number(raw)
          if (Number.isFinite(n) && n >= 0) onChange(n)
        }}
      />
      {isCustom ? (
        <button
          type="button"
          className="rfv-mult-reset"
          title={`Reset to formula default (${formulaText})`}
          aria-label={`Reset ${label} to formula default`}
          onClick={onReset}
        >
          ↺
        </button>
      ) : null}
    </div>
  )
}

const SOURCE_OPTIONS = [
  ['auto', 'Automatic'],
  ['saved', 'Saved rates'],
  ['archive', 'Last archived season'],
  ['custom', 'Est. all-in'],
]

/**
 * The latest full archived season per CASS commodity, read from the Season Archive in the
 * desktop app. Empty when there are no archives (or in a browser, which has none).
 */
export function useArchivedActuals() {
  const [actuals, setActuals] = R.useState({})
  R.useEffect(() => {
    const api = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (!api || !api.seasonArchiveList || !api.seasonArchiveRead) return undefined
    let live = true
    ;(async () => {
      try {
        const listed = await api.seasonArchiveList()
        const manifests = (listed && listed.ok ? listed.archives : []).filter((m) => rfvCpht.isSeasonArchive(m)).slice(0, 12)
        const read = []
        for (const manifest of manifests) {
          const out = await api.seasonArchiveRead(manifest.id)
          if (out && out.ok) read.push({ manifest: out.manifest || manifest, data: out.data })
          const found = rfvCpht.latestArchivedActuals(read)
          if (M.CASS_IDS.every((id) => found[id])) break
        }
        if (live) setActuals(rfvCpht.latestArchivedActuals(read))
      } catch {
        if (live) setActuals({})
      }
    })()
    return () => {
      live = false
    }
  }, [])
  return actuals
}

function LoadedPriceCell({ row, loaded, onChoose }) {
  const known = loaded && loaded.value != null
  const title = known ? loaded.hover : loaded.reason
  const selectable = row.priceUnit === 'ton' && row.cassCommodity
  return (
    <td className="num" data-rfv-loaded={row.id} title={title}>
      {known ? (
        <div>
          <strong>{fmtMoneyVal(loaded.value)}</strong>
          <div className="muted" style={{ fontSize: 11 }} data-rfv-loaded-split={row.id}>
            {loaded.source === 'custom'
              ? `+ ${fmtMoneyVal(loaded.customTotal)} est. all-in PGCIL + CPHT`
              : `+ ${fmtMoneyVal(loaded.pgcil)} PGCIL + ${fmtMoneyVal(loaded.cpht)} CPHT`}
          </div>
          <div style={{ fontSize: 11, fontWeight: 600 }} data-rfv-loaded-source={row.id}>
            {loaded.sourceLabel}
          </div>
        </div>
      ) : (
        <div>
          <div>—</div>
          <div className="muted" style={{ fontSize: 11 }} data-rfv-loaded-why={row.id}>
            {loaded.caption}
          </div>
        </div>
      )}
      {selectable ? (
        <div style={{ marginTop: 4, display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
          <select
            aria-label={`${row.name} PGCIL and CPHT source`}
            data-rfv-source={row.id}
            value={loaded.mode}
            style={{ fontSize: 11, maxWidth: 150 }}
            onChange={(e) => onChoose(row.id, { mode: e.target.value })}
          >
            {SOURCE_OPTIONS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          {loaded.mode === 'custom' ? (
            <input
              type="number"
              min={0}
              step="0.25"
              aria-label={`${row.name} est. all-in PGCIL + CPHT $/ton`}
              data-rfv-custom={row.id}
              placeholder="$/ton"
              className="rfv-cell-input"
              style={{ width: 62, fontSize: 11 }}
              value={loaded.custom == null ? '' : loaded.custom}
              onChange={(e) => onChoose(row.id, { mode: 'custom', customPerTon: e.target.value === '' ? null : Number(e.target.value) })}
            />
          ) : null}
        </div>
      ) : null}
    </td>
  )
}

export function RfvPricingScreen() {
  const cass = useCass()
  const company = D.useStore((st) => st.companyProfile) || {}
  const rfv = rfvMath.normalizeRfvState(cass.rfv)
  const market = CmeSync.normalizeCmeMarket(cass.cmeMarket)
  const evaluated = R.useMemo(() => rfvMath.evaluateRfv(rfv, market), [rfv, market])
  const issues = R.useMemo(() => rfvMath.validateRfvState(evaluated), [evaluated])
  const archivedActuals = useArchivedActuals()
  const loadedByRow = R.useMemo(
    () => Object.fromEntries(evaluated.rows.map((row) => [row.id, rfvCpht.loadedPriceForRow(row, cass, archivedActuals)])),
    [evaluated, cass.programs, cass.pricing, cass.choppers, cass.packers, cass.rfvSource, archivedActuals],
  )
  const chooseSource = (rowId, patch) =>
    updateCass((draft) => {
      const current = (draft.rfvSource && draft.rfvSource[rowId]) || {}
      draft.rfvSource = { ...(draft.rfvSource || {}), [rowId]: { ...current, ...patch } }
    })
  const eff = evaluated.effective
  const contract = eff.contract

  const [refreshing, setRefreshing] = R.useState(false)
  const [docView, openDoc] = useDocument()
  const [syncNotice, setSyncNotice] = R.useState('')
  const [customOpen, setCustomOpen] = R.useState(false)
  const [newRowName, setNewRowName] = R.useState('')
  const [newRowMoisture, setNewRowMoisture] = R.useState(65)
  const [newRowCp, setNewRowCp] = R.useState(16)
  const [newRowRfvLow, setNewRowRfvLow] = R.useState(130)
  const [newRowRfvHigh, setNewRowRfvHigh] = R.useState(150)
  const [newRowNotes, setNewRowNotes] = R.useState('')

  const seasonQuote = CmeSync.lookupQuoteForSpec(market, contract)
  const seasonStatus = market.statusBySymbol[contract.symbol] || market.statusByYear[String(contract.year)] || 'idle'

  R.useEffect(() => {
    if (eff.mode !== 'auto') return
    if (!market.autoFetchOnLaunch || market.provider === 'manual') return
    if (!seasonQuote && seasonStatus === 'idle') {
      void refreshCmeYear(contract.year)
    }
  }, [contract.year, eff.mode, market.autoFetchOnLaunch, market.provider, Boolean(seasonQuote), seasonStatus])

  const patchRfv = (fn) => {
    updateCass((draft) => {
      const next = rfvMath.normalizeRfvState(draft.rfv)
      fn(next)
      draft.rfv = next
    })
  }

  const patchRow = (rowId, updater) => {
    patchRfv((next) => {
      next.rows = next.rows.map((r) => {
        if (r.id !== rowId) return r
        return typeof updater === 'function' ? updater(r) : { ...r, ...updater }
      })
    })
  }

  async function handleRefreshQuote() {
    setRefreshing(true)
    try {
      await refreshCmeYear(contract.year, { bypassDedupe: true, bypassCache: true })
    } finally {
      setRefreshing(false)
    }
  }

  function handleLoadWorkbookExample() {
    patchRfv((next) => {
      const def = rfvMath.defaultRfvState({ workbookExample: true })
      next.cornPriceSource = 'manual'
      next.manualCornPricePerBu = rfvMath.WORKBOOK_EXAMPLE_CME_PRICE
      next.anchorMultiplier = def.anchorMultiplier
      next.anchorRfv = def.anchorRfv
      next.anchorDmPct = def.anchorDmPct
      next.demandRating = def.demandRating
      next.rows = def.rows
    })
    setSyncNotice('Loaded exact workbook example ($4.60/bu CME Corn, 8x Anchor Multiplier, 130 Anchor RFV, 30% Anchor DM, Normal demand) in Manual Override mode.')
  }

  function handleRestoreDefaultRows() {
    patchRfv((next) => {
      const def = rfvMath.defaultRfvState()
      next.anchorMultiplier = def.anchorMultiplier
      next.anchorRfv = def.anchorRfv
      next.anchorDmPct = def.anchorDmPct
      next.demandRating = def.demandRating
      next.rows = def.rows
    })
    setSyncNotice('Restored the 9 workbook forage/corn rows, global anchors, and default multipliers.')
  }

  function handleResetCustomMultipliers() {
    patchRfv((next) => {
      next.rows = next.rows.map((r) => ({
        ...r,
        customMultiplierLow: null,
        customMultiplierHigh: null,
      }))
    })
    setSyncNotice('Reset all custom row multipliers back to formula defaults.')
  }

  function handleAddCustomRow(e) {
    e.preventDefault()
    const name = newRowName.trim()
    if (!name) return
    const moisture = Number(newRowMoisture)
    const dm = Number.isFinite(moisture) ? rfvMath.roundPct(Math.max(0.5, Math.min(99.5, 100 - moisture))) : 35
    const row = {
      id: `custom_${Date.now()}`,
      name,
      kind: 'rfv',
      custom: true,
      moisturePct: Number.isFinite(moisture) ? moisture : 65,
      dmPct: dm,
      cpPct: Math.max(0.1, Number(newRowCp) || 12),
      rfvLow: Math.max(1, Number(newRowRfvLow) || 120),
      rfvHigh: Math.max(1, Number(newRowRfvHigh) || Number(newRowRfvLow) || 120),
      notes: newRowNotes.trim(),
    }
    patchRfv((next) => {
      next.rows = [...next.rows, row]
    })
    setNewRowName('')
    setNewRowNotes('')
    setCustomOpen(false)
  }

  function handleApplyToCassPricing() {
    const patch = rfvMath.buildCassPricingPatch(evaluated, cass.pricing)
    if (!patch) {
      setSyncNotice('No priced RFV forage rows are available to apply yet. Fetch or enter a CME corn price first.')
      return
    }
    updateCass((draft) => {
      for (const [commodity, vals] of Object.entries(patch)) {
        const cur = M.normalizePricing(commodity, draft.pricing[commodity])
        const merged = { ...cur, growerPerPayTon: vals.growerPerPayTon }
        if (commodity === 'alfalfa_silage' && vals.cuttings) {
          merged.cuttings = { ...cur.cuttings, ...vals.cuttings }
        }
        draft.pricing[commodity] = merged
      }
      const nextRfv = rfvMath.normalizeRfvState(draft.rfv)
      nextRfv.lastAppliedToPricing = { at: new Date().toISOString(), cornPricePerBu: eff.cornPricePerBu, symbol: contract.symbol }
      draft.rfv = nextRfv
    })
    const updatedParts = []
    if (patch.corn_silage) updatedParts.push(`Corn Silage $${patch.corn_silage.growerPerPayTon.toFixed(2)}/ton`)
    if (patch.sorghum_silage) updatedParts.push(`Sorghum Silage $${patch.sorghum_silage.growerPerPayTon.toFixed(2)}/ton`)
    if (patch.small_grains_silage) updatedParts.push(`Small Grains $${patch.small_grains_silage.growerPerPayTon.toFixed(2)}/ton`)
    if (patch.alfalfa_silage) {
      updatedParts.push(
        `Alfalfa 1st–4th $${patch.alfalfa_silage.cuttings.first?.toFixed(2) || '—'}..$${patch.alfalfa_silage.cuttings.fourth?.toFixed(2) || '—'}/ton`,
      )
    }
    setSyncNotice(`Applied RFV median prices to Contract Pricing Rules: ${updatedParts.join(' · ')}.`)
  }

  const cassPatchPreview = R.useMemo(
    () => rfvMath.buildCassPricingPatch(evaluated, cass.pricing),
    [evaluated, cass.pricing],
  )

  const docHtml = R.useMemo(
    () => rfvScheduleHtml({ evaluated, company, cass, actuals: archivedActuals }),
    [evaluated, company, cass.programs, cass.pricing, cass.choppers, cass.packers, cass.rfvSource, archivedActuals],
  )

  const pricingErrors = issues.filter((i) => i.severity === 'error')
  const demandFactor = evaluated.demandFactor || rfvMath.demandFactorForRating(rfv.demandRating)
  const customMultCount = evaluated.rows.reduce(
    (sum, r) => sum + (r.multiplierLowCustom ? 1 : 0) + (r.multiplierHighCustom ? 1 : 0),
    0,
  )

  return (
    <div className="page cass-page" data-cass-screen="rfv">
      <div className="page-head">
        <div>
          <h1>RFV forage pricing calculator</h1>
          <p className="lead">
            Forage pricing anchored to {contract.label} and Corn Silage Multiplier ({rfv.anchorMultiplier}x at RFV {rfv.anchorRfv} / {rfv.anchorDmPct}% DM). Yellow cells match editable workbook inputs.
          </p>
        </div>
        <div className="btn-row" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => openDoc(`RFV Forage Pricing Calculator — ${contract.label}`, docHtml, 'rfv')}
            data-rfv-print-btn="1"
          >
            Print / Save PDF
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => downloadFile(`RFV_Forage_Pricing_${contract.symbol}.csv`, 'text/csv;charset=utf-8', rfvScheduleCsv({ evaluated, company, cass, actuals: archivedActuals }))}
            data-rfv-csv-btn="1"
          >
            Download CSV
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleLoadWorkbookExample} data-rfv-example-btn="1">
            Load workbook example ($4.60)
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleRestoreDefaultRows}>
            Restore 9 workbook rows
          </button>
        </div>
      </div>

      {syncNotice ? (
        <div className="banner ok" style={{ marginBottom: 14 }} data-rfv-notice="1">
          {syncNotice}
        </div>
      ) : null}

      {pricingErrors.length ? (
        <div className="banner bad" style={{ marginBottom: 14 }}>
          {pricingErrors.map((e, idx) => (
            <div key={idx}>
              <strong>{e.title}:</strong> {e.message}
            </div>
          ))}
        </div>
      ) : null}

      <div className="rfv-top-grid">
        {/* Card 1: CME December Corn Price & Season Year */}
        <section className="panel panel-pad" data-rfv-cme-card="1">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="section-title" style={{ margin: 0 }}>
              December CME Corn Price ({contract.symbol})
            </h2>
            {eff.priced ? (
              <span className={`rfv-badge ${eff.stale ? 'warn' : eff.mode === 'manual' ? '' : 'ok'}`} data-rfv-cme-badge="1">
                {eff.stale ? 'STALE CACHE' : eff.mode === 'manual' ? 'MANUAL OVERRIDE' : 'LIVE / AUTO'}
              </span>
            ) : (
              <span className="rfv-badge bad" data-rfv-cme-badge="1">
                UNPRICED
              </span>
            )}
          </div>

          <div className="field-grid cols-2" style={{ marginTop: 12 }}>
            <div className="field">
              <label>Season / Contract year</label>
              <input
                type="number"
                className="rfv-input-yellow"
                min={2020}
                max={2099}
                step={1}
                value={rfv.seasonYear}
                data-rfv-season-year="1"
                onChange={(e) => {
                  const yr = Number(e.target.value)
                  if (Number.isFinite(yr) && yr >= 2020 && yr <= 2099) {
                    patchRfv((next) => {
                      next.seasonYear = Math.trunc(yr)
                    })
                  }
                }}
              />
              <span className="muted cass-hint">
                Targets <strong>{contract.symbol}</strong> ({contract.label})
              </span>
            </div>

            <div className="field">
              <label>Price input mode</label>
              <select
                value={eff.mode}
                data-rfv-price-mode="1"
                onChange={(e) => {
                  const nextMode = e.target.value === 'manual' ? 'manual' : 'auto'
                  patchRfv((next) => {
                    next.cornPriceSource = nextMode
                    if (nextMode === 'manual' && !(next.manualCornPricePerBu > 0) && seasonQuote && Number(seasonQuote.pricePerBu) > 0) {
                      next.manualCornPricePerBu = Number(seasonQuote.pricePerBu)
                    }
                  })
                }}
              >
                <option value="auto">Auto-import live {contract.symbol}</option>
                <option value="manual">Manual CME $/bu override</option>
              </select>
            </div>
          </div>

          {eff.mode === 'auto' ? (
            <div className="rfv-quote-box" style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    Active {contract.symbol} price
                  </div>
                  <div className="rfv-big-price" data-rfv-active-price="1">
                    {eff.priced ? `${fmtQuotePrice(eff.cornPricePerBu)} /bu` : 'UNPRICED'}
                  </div>
                </div>
                <div className="btn-row" style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={refreshing || seasonStatus === 'loading' || market.provider === 'manual'}
                    onClick={() => void handleRefreshQuote()}
                    data-rfv-refresh-btn="1"
                  >
                    {refreshing || seasonStatus === 'loading' ? `Refreshing ${contract.symbol}…` : `Refresh ${contract.symbol}`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      patchRfv((next) => {
                        next.cornPriceSource = 'manual'
                        if (!(next.manualCornPricePerBu > 0) && eff.priced) {
                          next.manualCornPricePerBu = eff.cornPricePerBu
                        }
                      })
                    }
                  >
                    Override manually
                  </button>
                </div>
              </div>
              <div className="muted cass-hint" style={{ marginTop: 8 }} data-rfv-quote-meta="1">
                {seasonQuote ? (
                  <Fragment>
                    Source: <strong>{seasonQuote.providerLabel}</strong> ({seasonQuote.delayLabel || 'Delayed'}) · Last updated{' '}
                    <strong>{fmtQuoteTime(seasonQuote.fetchedAt)}</strong>
                    {seasonQuote.stale ? (
                      <span style={{ color: 'var(--warn)', fontWeight: 600 }}>
                        {' '}
                        · Offline / refresh failed ({seasonQuote.lastError || 'unreachable'}), showing last saved quote
                      </span>
                    ) : null}
                  </Fragment>
                ) : (
                  <span>
                    No quote cached for {contract.symbol} yet{market.lastErrorByYear?.[String(contract.year)] ? ` (${market.lastErrorByYear[String(contract.year)]})` : ''}. Forage rows remain UNPRICED until a quote arrives or you override manually.
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="rfv-quote-box" style={{ marginTop: 12 }}>
              <div className="field-grid cols-2" style={{ alignItems: 'end' }}>
                <div className="field">
                  <label>Manual CME Corn Price ($ / bu)</label>
                  <input
                    type="number"
                    className="rfv-input-yellow"
                    step="0.0025"
                    min={0}
                    value={rfv.manualCornPricePerBu == null ? '' : rfv.manualCornPricePerBu}
                    placeholder="e.g. 4.60"
                    data-rfv-manual-input="1"
                    onChange={(e) => {
                      const raw = e.target.value
                      patchRfv((next) => {
                        next.manualCornPricePerBu = raw === '' ? null : Math.max(0, Number(raw) || 0)
                      })
                    }}
                  />
                </div>
                <div className="btn-row" style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      patchRfv((next) => {
                        next.cornPriceSource = 'auto'
                      })
                      if (!seasonQuote) void handleRefreshQuote()
                    }}
                    data-rfv-switch-auto-btn="1"
                  >
                    {seasonQuote ? `Use live ${contract.symbol} (${fmtQuotePrice(seasonQuote.pricePerBu)})` : `Fetch live ${contract.symbol}`}
                  </button>
                </div>
              </div>
              <p className="muted cass-hint" style={{ marginTop: 8 }}>
                Manual override is locked against automatic CME refreshes. Clear to blank/$0 to leave rows UNPRICED.
              </p>
            </div>
          )}
        </section>

        {/* Card 2: Workbook global anchors */}
        <section className="panel panel-pad" data-rfv-anchors-card="1">
          <h2 className="section-title">Workbook Anchor Parameters</h2>
          <div className="field-grid cols-2">
            <div className="field">
              <label>Corn Silage Anchor Multiplier</label>
              <input
                type="number"
                className="rfv-input-yellow"
                step="0.1"
                min={0.1}
                value={rfv.anchorMultiplier}
                data-rfv-anchor-mult="1"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v) && v > 0) patchRfv((n) => { n.anchorMultiplier = v })
                }}
              />
            </div>
            <div className="field">
              <label>Corn Silage Anchor RFV</label>
              <input
                type="number"
                className="rfv-input-yellow"
                step="1"
                min={1}
                value={rfv.anchorRfv}
                data-rfv-anchor-rfv="1"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v) && v > 0) patchRfv((n) => { n.anchorRfv = v })
                }}
              />
            </div>
            <div className="field">
              <label>Corn Silage Anchor DM %</label>
              <input
                type="number"
                className="rfv-input-yellow"
                step="0.5"
                min={1}
                max={100}
                value={rfv.anchorDmPct}
                data-rfv-anchor-dm="1"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v) && v > 0 && v <= 100) patchRfv((n) => { n.anchorDmPct = v })
                }}
              />
            </div>
            <div className="field">
              <label>Corn Silage $/lb CP AF (anchor)</label>
              <input
                readOnly
                className="rfv-input-readonly"
                data-rfv-b8-cp="1"
                value={evaluated.anchorCpCostPerLb != null ? `$${evaluated.anchorCpCostPerLb.toFixed(4)} /lb` : '—'}
              />
            </div>
          </div>

          <div className="rfv-demand-box" data-rfv-demand-box="1">
            <div className="rfv-demand-head">
              <label style={{ fontWeight: 600, fontSize: 13 }}>Market Demand Rating (1–5)</label>
              <span className={`rfv-badge${demandFactor.rating > 1 ? ' warn' : ' ok'}`} data-rfv-demand-summary="1">
                {demandFactor.multiplier.toFixed(2)}x ({demandFactor.pctLabel} · {demandFactor.label})
              </span>
            </div>
            <div className="rfv-demand-bar" role="group" aria-label="Market Demand Rating" data-rfv-demand-bar="1">
              {rfvMath.DEMAND_RATING_LEVELS.map((lvl) => {
                const active = demandFactor.rating === lvl.rating
                return (
                  <button
                    key={lvl.rating}
                    type="button"
                    className={`rfv-demand-btn${active ? ' active' : ''}`}
                    aria-pressed={active}
                    data-rfv-demand-btn={lvl.rating}
                    onClick={() => patchRfv((n) => { n.demandRating = lvl.rating })}
                  >
                    <strong>{lvl.rating}</strong>
                    <span>{lvl.label}</span>
                    <small>{lvl.pctLabel}</small>
                  </button>
                )
              })}
            </div>
          </div>

          <p className="muted cass-hint" style={{ marginTop: 10 }}>
            Formula: <code>Multiplier = Anchor Multiplier × (RFV ÷ Anchor RFV) × (DM% ÷ Anchor DM%)</code> (or custom row override), <code>$/ton = CME Corn $/bu × Multiplier × Demand Factor</code>, <code>$/lb CP AF = Median ÷ (2000 × DM% × CP%)</code>.
          </p>
        </section>
      </div>

      {/* Main 14-column pricing table */}
      <section className="panel panel-pad" style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2 className="section-title" style={{ margin: 0 }}>
                Forage &amp; Corn Valuation Schedule
              </h2>
              {demandFactor.rating > 1 ? (
                <span className="rfv-badge warn" data-rfv-demand-badge="1">
                  Demand {demandFactor.rating}/5 · {demandFactor.multiplier.toFixed(2)}x ({demandFactor.pctLabel})
                </span>
              ) : null}
            </div>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Yellow inputs update all multipliers, $/ton ranges, median prices, and $/lb CP AF immediately. Edit <strong>Mult Low / High</strong> directly to tune multipliers for your local market, or click ↺ to revert to formula defaults.
            </p>
          </div>
          <div className="btn-row" style={{ marginTop: 0 }}>
            {customMultCount > 0 ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleResetCustomMultipliers}
                data-rfv-reset-mults-btn="1"
              >
                Reset custom multipliers ({customMultCount})
              </button>
            ) : null}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCustomOpen((o) => !o)}>
              {customOpen ? 'Cancel custom row' : '+ Add custom forage row'}
            </button>
          </div>
        </div>

        {customOpen ? (
          <form className="panel panel-pad" style={{ marginBottom: 14, background: 'var(--paper)' }} onSubmit={handleAddCustomRow}>
            <div className="field-grid cols-4">
              <div className="field">
                <label>Commodity / forage name</label>
                <input value={newRowName} onChange={(e) => setNewRowName(e.target.value)} placeholder="e.g. Triticale Hay" required />
              </div>
              <div className="field">
                <label>Moisture %</label>
                <input type="number" step="0.5" min={1} max={99} value={newRowMoisture} onChange={(e) => setNewRowMoisture(e.target.value)} />
              </div>
              <div className="field">
                <label>CP % DM</label>
                <input type="number" step="0.5" min={1} max={50} value={newRowCp} onChange={(e) => setNewRowCp(e.target.value)} />
              </div>
              <div className="field">
                <label>RFV Low / High</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="number" step="1" min={1} value={newRowRfvLow} onChange={(e) => setNewRowRfvLow(e.target.value)} />
                  <input type="number" step="1" min={1} value={newRowRfvHigh} onChange={(e) => setNewRowRfvHigh(e.target.value)} />
                </div>
              </div>
            </div>
            <div className="field-grid cols-2" style={{ marginTop: 10, alignItems: 'end' }}>
              <div className="field">
                <label>Notes</label>
                <input value={newRowNotes} onChange={(e) => setNewRowNotes(e.target.value)} placeholder="Optional pricing note" />
              </div>
              <div className="btn-row" style={{ marginTop: 0 }}>
                <button type="submit" className="btn btn-primary btn-sm">
                  Add forage row
                </button>
              </div>
            </div>
          </form>
        ) : null}

        <div className="cass-table-wrap rfv-table-wrap">
          <table className="data rfv-table" data-rfv-table="1">
            <thead>
              <tr>
                <th>Commodity</th>
                <th className="num">Moisture %</th>
                <th className="num">DM %</th>
                <th className="num">CP % DM</th>
                <th className="num">RFV Low</th>
                <th className="num">RFV High</th>
                <th className="num">Median RFV</th>
                <th className="num">Mult Low</th>
                <th className="num">Mult High</th>
                <th className="num">Price Low $/ton</th>
                <th className="num">Price High $/ton</th>
                <th className="num">Median Price $/ton</th>
                <th
                  className="num"
                  data-rfv-loaded-head="1"
                  title="Ballpark: Median Price $/ton plus PGCIL and CPHT per ton. Each row names its source: saved rates, last archived season, or est. all-in. Automatic uses saved rates until a season is archived, then the last archived season."
                >
                  Median + PGCIL + CPHT $/ton
                </th>
                <th className="num">$/lb CP AF</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {evaluated.rows.map((row) => (
                <tr key={row.id} data-rfv-row={row.id}>
                  <td>
                    {row.custom ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          className="rfv-cell-input rfv-text-input"
                          value={row.name}
                          onChange={(e) => patchRow(row.id, { name: e.target.value })}
                          style={{ width: 170 }}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ minHeight: 26, padding: '0 7px' }}
                          title="Remove custom row"
                          onClick={() => patchRfv((n) => { n.rows = n.rows.filter((x) => x.id !== row.id) })}
                        >
                          ×
                        </button>
                      </div>
                    ) : (
                      <div>
                        <strong>{row.name}</strong>
                        {row.kind === 'anchor' ? <span className="rfv-badge-sm ok">Anchor</span> : null}
                        {row.kind === 'dry_corn' ? <span className="rfv-badge-sm">Grain</span> : null}
                      </div>
                    )}
                  </td>
                  <td className="num">
                    <NumCell
                      label={`${row.name} Moisture %`}
                      value={row.moisturePct}
                      step="0.5"
                      min={0}
                      max={99}
                      width={64}
                      onChange={(val) =>
                        patchRow(row.id, {
                          moisturePct: val,
                          dmPct: rfvMath.roundPct(Math.max(0.5, 100 - val)),
                        })
                      }
                    />
                  </td>
                  <td className="num">
                    <NumCell
                      label={`${row.name} DM %`}
                      value={row.dmPct}
                      step="0.5"
                      min={1}
                      max={100}
                      width={64}
                      onChange={(val) =>
                        patchRow(row.id, {
                          dmPct: val,
                          moisturePct: rfvMath.roundPct(Math.max(0, 100 - val)),
                        })
                      }
                    />
                  </td>
                  <td className="num">
                    <NumCell
                      label={`${row.name} CP % DM`}
                      value={row.cpPct}
                      step="0.5"
                      min={0.5}
                      max={100}
                      width={62}
                      onChange={(val) => patchRow(row.id, { cpPct: val })}
                    />
                  </td>
                  <td className="num">
                    {row.kind === 'dry_corn' ? (
                      <span className="muted">—</span>
                    ) : (
                      <NumCell
                        label={`${row.name} RFV Low`}
                        value={row.rfvLow}
                        step="1"
                        min={1}
                        width={62}
                        onChange={(val) => patchRow(row.id, { rfvLow: val })}
                      />
                    )}
                  </td>
                  <td className="num">
                    {row.kind === 'dry_corn' ? (
                      <span className="muted">—</span>
                    ) : (
                      <NumCell
                        label={`${row.name} RFV High`}
                        value={row.rfvHigh}
                        step="1"
                        min={1}
                        width={62}
                        onChange={(val) => patchRow(row.id, { rfvHigh: val })}
                      />
                    )}
                  </td>
                  <td className="num" data-rfv-med-rfv={row.id}>
                    {row.kind === 'dry_corn' ? '—' : fmtNumVal(row.medianRfv, 1)}
                  </td>
                  <td className="num" data-rfv-mult-low={row.id}>
                    {row.kind === 'dry_corn' ? (
                      <span className="muted">—</span>
                    ) : (
                      <MultCell
                        label={`${row.name} Mult Low`}
                        value={row.multiplierLow}
                        formulaValue={row.formulaMultiplierLow}
                        isCustom={row.multiplierLowCustom}
                        testAttr={{ 'data-rfv-mult-low-input': row.id }}
                        onChange={(val) => patchRow(row.id, { customMultiplierLow: val })}
                        onReset={() => patchRow(row.id, { customMultiplierLow: null })}
                      />
                    )}
                  </td>
                  <td className="num" data-rfv-mult-high={row.id}>
                    {row.kind === 'dry_corn' ? (
                      <span className="muted">—</span>
                    ) : (
                      <MultCell
                        label={`${row.name} Mult High`}
                        value={row.multiplierHigh}
                        formulaValue={row.formulaMultiplierHigh}
                        isCustom={row.multiplierHighCustom}
                        testAttr={{ 'data-rfv-mult-high-input': row.id }}
                        onChange={(val) => patchRow(row.id, { customMultiplierHigh: val })}
                        onReset={() => patchRow(row.id, { customMultiplierHigh: null })}
                      />
                    )}
                  </td>
                  <td className="num" data-rfv-low={row.id}>
                    {row.kind === 'dry_corn' ? '—' : fmtMoneyVal(row.priceLow, row.priced)}
                  </td>
                  <td className="num" data-rfv-high={row.id}>
                    {row.kind === 'dry_corn' ? '—' : fmtMoneyVal(row.priceHigh, row.priced)}
                  </td>
                  <td className="num" style={{ fontWeight: 700 }} data-rfv-med={row.id}>
                    {row.kind === 'dry_corn'
                      ? row.priced
                        ? `$${row.medianPrice.toFixed(2)}/bu`
                        : '—'
                      : fmtMoneyVal(row.medianPrice, row.priced)}
                  </td>
                  <LoadedPriceCell row={row} loaded={loadedByRow[row.id]} onChoose={chooseSource} />
                  <td className="num" data-rfv-cp-af={row.id}>
                    {row.priced && row.pricePerLbCpAf != null ? `$${row.pricePerLbCpAf.toFixed(3)}` : '—'}
                  </td>
                  <td>
                    <input
                      className="rfv-cell-input rfv-text-input"
                      style={{ width: 210 }}
                      value={row.notes || ''}
                      onChange={(e) => patchRow(row.id, { notes: e.target.value })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted cass-hint" style={{ marginTop: 8 }} data-rfv-loaded-note="1">
          Median + PGCIL + CPHT is a ballpark: Median $/ton is the baseline for grower contract prices. Per-acre, per-loaded-mile and flat-per-load charges are converted to $/ton with tons per acre, miles per load and tons per load. Set them per commodity on Pricing Rules under Per-ton conversion inputs; an unset input uses a labeled assumption.
        </p>

        <div className="rfv-notes-box">
          <strong>Notes</strong>
          <ul>
            {rfvMath.WORKBOOK_NOTES.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      </section>

      {/* Bridge to CASS Contract Pricing Rules */}
      <section className="panel panel-pad" style={{ marginTop: 16 }} data-rfv-cass-bridge="1">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 className="section-title" style={{ margin: 0 }}>
              Sync with Contract Pricing Rules
            </h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Compare calculated RFV median prices (matched to each commodity&apos;s pay DM% target) against your active CASS grower rates. Nothing changes in Contract Pricing Rules until you click Apply.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 13 }}>
              Sorghum row:{' '}
              <select
                value={rfv.sorghumSyncSource}
                onChange={(e) => patchRfv((n) => { n.sorghumSyncSource = e.target.value })}
              >
                <option value="grain_sorghum_silage">Grain Sorghum Silage</option>
                <option value="forage_sorghum_silage">Forage Sorghum Silage</option>
              </select>
            </label>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!cassPatchPreview}
              onClick={handleApplyToCassPricing}
              data-rfv-apply-pricing-btn="1"
            >
              Apply RFV prices to Contract Pricing Rules
            </button>
          </div>
        </div>

        <div className="cass-table-wrap" style={{ marginTop: 12 }}>
          <table className="data">
            <thead>
              <tr>
                <th>App Contract Pricing Rule</th>
                <th className="num">Pay Basis DM%</th>
                <th className="num">Current App Rate ($/pay ton)</th>
                <th className="num">RFV Calculator Median</th>
                <th>RFV Source Row</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Corn Silage default rate</td>
                <td className="num">{Number(cass.pricing?.corn_silage?.payTargetDmPct || 30)}%</td>
                <td className="num">${Number(cass.pricing?.corn_silage?.growerPerPayTon || 0).toFixed(2)}</td>
                <td className="num">{cassPatchPreview?.corn_silage ? `$${cassPatchPreview.corn_silage.growerPerPayTon.toFixed(2)}` : 'UNPRICED'}</td>
                <td>Corn Silage (Anchor)</td>
              </tr>
              <tr>
                <td>Sorghum Silage default rate</td>
                <td className="num">{Number(cass.pricing?.sorghum_silage?.payTargetDmPct || 30)}%</td>
                <td className="num">${Number(cass.pricing?.sorghum_silage?.growerPerPayTon || 0).toFixed(2)}</td>
                <td className="num">{cassPatchPreview?.sorghum_silage ? `$${cassPatchPreview.sorghum_silage.growerPerPayTon.toFixed(2)}` : 'UNPRICED'}</td>
                <td>{cassPatchPreview?.sorghum_silage?.sourceName || 'Sorghum Silage'}</td>
              </tr>
              <tr>
                <td>Small Grains Silage default rate</td>
                <td className="num">{Number(cass.pricing?.small_grains_silage?.payTargetDmPct || 88)}%</td>
                <td className="num">${Number(cass.pricing?.small_grains_silage?.growerPerPayTon || 0).toFixed(2)}</td>
                <td className="num">{cassPatchPreview?.small_grains_silage ? `$${cassPatchPreview.small_grains_silage.growerPerPayTon.toFixed(2)}` : 'UNPRICED'}</td>
                <td>Small Grains Silage (12% moisture basis)</td>
              </tr>
              <tr>
                <td>Alfalfa Silage (1st / 2nd / 3rd / 4th cutting)</td>
                <td className="num">{Number(cass.pricing?.alfalfa_silage?.payTargetDmPct || 88)}%</td>
                <td className="num">
                  {['first', 'second', 'third', 'fourth']
                    .map((k) => `$${Number(cass.pricing?.alfalfa_silage?.cuttings?.[k] || 0).toFixed(2)}`)
                    .join(' / ')}
                </td>
                <td className="num">
                  {cassPatchPreview?.alfalfa_silage
                    ? ['first', 'second', 'third', 'fourth']
                        .map((k) => `$${Number(cassPatchPreview.alfalfa_silage.cuttings[k] || 0).toFixed(2)}`)
                        .join(' / ')
                    : 'UNPRICED'}
                </td>
                <td>Alfalfa Haylage 1st–4th (12% moisture / 88% DM basis)</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <div style={{ marginTop: 16 }}>
        <CmeSettingsPanel />
      </div>

      {docView}
    </div>
  )
}
