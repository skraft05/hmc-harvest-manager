import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, programFor, M } from './store.js'
import { useDocument } from './ui.jsx'
import GS from './growerSummary.cjs'

function todayStamp() {
  return new Date().toISOString().slice(0, 10)
}

function downloadText(name, mimeType, text) {
  const blob = new Blob([text], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function useArchivedSeasons() {
  const [archives, setArchives] = R.useState([])
  R.useEffect(() => {
    const api = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (!api || typeof api.seasonArchiveList !== 'function' || typeof api.seasonArchiveRead !== 'function') return undefined
    let live = true
    ;(async () => {
      try {
        const listed = await api.seasonArchiveList()
        const manifests = (listed && listed.ok && Array.isArray(listed.archives) ? listed.archives : []).slice(0, 20)
        const loaded = []
        for (const manifest of manifests) {
          const out = await api.seasonArchiveRead(manifest.id)
          if (out && out.ok) loaded.push({ manifest: out.manifest || manifest, data: out.data })
        }
        if (live) setArchives(loaded)
      } catch {
        if (live) setArchives([])
      }
    })()
    return () => {
      live = false
    }
  }, [])
  return archives
}

export function useGrowerSummary(includeInactive = false) {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const hmcLoads = D.useStore((st) => st.loads) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const company = D.useStore((st) => st.companyProfile) || {}
  const archivedSeasons = useArchivedSeasons()

  const linesByCommodity = R.useMemo(() => {
    const out = {}
    for (const id of M.CASS_SCREEN_IDS) {
      out[id] = M.presentHarvest({
        commodity: id,
        harvest: cass.harvests?.[id],
        program: programFor(cass, id),
        pricing: cass.pricing?.[id],
        contracts: cass.contracts,
        growers,
        fields: cass.fields,
        truckUnits,
        truckingCompanies,
        choppers: cass.choppers,
        pileScales: cass.pileScales,
        homeLocation: cass.homeLocation,
      }).lines
    }
    return out
  }, [cass, growers, truckUnits, truckingCompanies])

  return R.useMemo(
    () =>
      GS.buildGrowerSummary({
        growers,
        hmcContracts,
        cassContracts: cass.contracts || [],
        hmcLoads,
        linesByCommodity,
        archivedSeasons,
        company,
        calculateLoad: D.calculateLoad,
        includeInactive,
        asOf: todayStamp(),
      }),
    [growers, hmcContracts, cass.contracts, hmcLoads, linesByCommodity, archivedSeasons, company, includeInactive],
  )
}

export function GrowerSummaryCard({ style }) {
  const [includeInactive, setIncludeInactive] = R.useState(false)
  const [busy, setBusy] = R.useState(false)
  const [note, setNote] = R.useState('')
  const [error, setError] = R.useState('')
  const [docView, openDoc] = useDocument()
  const summary = useGrowerSummary(includeInactive)
  const desktop = typeof window !== 'undefined' && window.hmcDesktop?.isDesktop && typeof window.hmcDesktop.exportToFolder === 'function'

  function handlePrint() {
    setNote('')
    setError('')
    const html = GS.growerSummaryHtml(summary, { standalone: false })
    openDoc(`Grower Contract Summary — ${summary.asOf}`, html, 'settlement')
  }

  function handleSaveHtml() {
    setNote('')
    setError('')
    const html = GS.growerSummaryHtml(summary, { standalone: true })
    const name = `Grower_Contract_Summary_${summary.asOf}.html`
    downloadText(name, 'text/html;charset=utf-8', html)
    setNote(`Saved ${name}. Open in a browser and use Print → Save as PDF.`)
  }

  function handleSaveCsv() {
    setNote('')
    setError('')
    const csv = GS.growerSummaryCsv(summary)
    const name = `Grower_Contract_Summary_${summary.asOf}.csv`
    downloadText(name, 'text/csv;charset=utf-8', csv)
    setNote(`Saved ${name}. Open in Excel or Google Sheets.`)
  }

  async function handleExportFolder() {
    setBusy(true)
    setNote('')
    setError('')
    try {
      const files = GS.buildGrowerSummaryFiles(summary)
      const result = await window.hmcDesktop.exportToFolder(files)
      if (result?.cancelled) setNote('Export cancelled.')
      else if (result?.ok) setNote(result.message || 'Saved Grower Contract Summary (.html and .csv).')
      else setError(result?.message || 'Export failed.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Fragment>
      {docView}
      <section className="panel panel-pad" style={style} data-grower-summary="1">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
          <h2 className="section-title" style={{ margin: 0 }}>Grower contract summary</h2>
          <label className="check-row" style={{ margin: 0 }}>
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(event) => {
                setIncludeInactive(event.target.checked)
                setNote('')
                setError('')
              }}
            />
            Include inactive growers
          </label>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          Print or save a summary of all growers with their contact info, landowner &amp; split payees, contracted acres and fields per commodity, years contracting, and average tons/bushels per acre.
        </p>
        <p className="muted" style={{ marginTop: 4 }}>
          <strong>{summary.totals.growerCount}</strong> grower{summary.totals.growerCount === 1 ? '' : 's'} ·{' '}
          <strong>{summary.totals.contractCount}</strong> contract{summary.totals.contractCount === 1 ? '' : 's'} ·{' '}
          <strong>{summary.totals.totalAcres.toLocaleString('en-US', { maximumFractionDigits: 1 })}</strong> total acres ·{' '}
          <strong>{summary.totals.totalFields}</strong> field{summary.totals.totalFields === 1 ? '' : 's'}
        </p>
        <div className="btn-row">
          <button type="button" className="btn btn-primary" disabled={busy || !summary.rows.length} onClick={handlePrint}>
            Print / Save PDF
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy || !summary.rows.length} onClick={handleSaveHtml}>
            Save HTML
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy || !summary.rows.length} onClick={handleSaveCsv}>
            Save CSV
          </button>
          {desktop ? (
            <button type="button" className="btn btn-secondary" disabled={busy || !summary.rows.length} onClick={handleExportFolder}>
              {busy ? 'Saving…' : 'Save to folder'}
            </button>
          ) : null}
        </div>
        {error ? <div className="banner bad" style={{ marginTop: 12 }}>{error}</div> : null}
        {note ? <div className="banner ok" style={{ marginTop: 12 }}>{note}</div> : null}
      </section>
    </Fragment>
  )
}
