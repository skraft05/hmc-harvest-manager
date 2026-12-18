import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, programFor, M } from './store.js'
import { CommodityBar, Header } from './ui.jsx'
import { CASS_EXPORT_KINDS, buildCassExport, buildCassExports, storeZip } from './cassExport.js'
import { buildRfvExportFiles } from './rfvExport.js'
import { useArchivedActuals } from './rfvPricing.jsx'
import { GrowerSummaryCard } from './growerSummaryPanel.jsx'
import { QuickBooksIifPanel } from './quickbooksIifPanel.jsx'
import { QuickBooksOnlinePanel } from './quickbooksOnlinePanel.jsx'

const ALL = 'cass'

function todayStamp() {
  return new Date().toISOString().slice(0, 10)
}

function packetInputs(cass, commodity, extras) {
  const ids = commodity === ALL ? M.CASS_SCREEN_IDS : [commodity]
  return ids.map((id) => {
    const presented = M.presentHarvest({
      commodity: id,
      harvest: cass.harvests?.[id],
      program: programFor(cass, id),
      pricing: cass.pricing?.[id],
      contracts: cass.contracts,
      growers: extras.growers,
      fields: cass.fields,
      truckUnits: extras.truckUnits,
      truckingCompanies: extras.truckingCompanies,
      choppers: cass.choppers,
      pileScales: cass.pileScales,
      homeLocation: cass.homeLocation,
    })
    return {
      commodity: id,
      lines: presented.lines,
      contracts: cass.contracts || [],
      growers: extras.growers,
      choppers: cass.choppers || [],
      packers: cass.packers || [],
      privatePacker: presented.pricing.privatePacker === true,
      truckingCompanies: extras.truckingCompanies,
      company: extras.company || {},
      program: presented.program,
      pricing: presented.pricing,
      fields: cass.fields || [],
      dairySettings: extras.dairySettings,
      asOf: todayStamp(),
    }
  })
}

function downloadZip(bytes, name) {
  const blob = new Blob([bytes], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function CassExportPanel({ commodity }) {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const company = D.useStore((st) => st.companyProfile)
  const dairySettings = D.useStore((st) => st.dairySettings)
  const [kinds, setKinds] = R.useState(() => Object.fromEntries(CASS_EXPORT_KINDS.map((kind) => [kind.id, true])))
  const [busy, setBusy] = R.useState(false)
  const [note, setNote] = R.useState('')
  const [error, setError] = R.useState('')
  R.useEffect(() => {
    setNote('')
    setError('')
  }, [commodity])
  const selected = CASS_EXPORT_KINDS.map((kind) => kind.id).filter((id) => kinds[id])
  const built = R.useMemo(() => {
    const inputs = packetInputs(cass, commodity, { growers, truckUnits, truckingCompanies, company, dairySettings })
    return commodity === ALL ? buildCassExports(inputs, selected) : buildCassExport({ ...inputs[0], kinds: selected })
  }, [cass, commodity, growers, truckUnits, truckingCompanies, company, dairySettings, selected.join('|')])
  const desktop = typeof window !== 'undefined' && window.hmcDesktop?.isDesktop && typeof window.hmcDesktop.exportToFolder === 'function'
  const label = commodity === ALL ? 'Each CASS commodity' : M.commodityLabel(commodity)

  function toggle(id) {
    setKinds((current) => ({ ...current, [id]: !current[id] }))
    setNote('')
    setError('')
  }

  async function run(mode) {
    if (!selected.length) {
      setError('Select at least one document type.')
      return
    }
    if (built.files.length <= 1) {
      setError('Nothing to export yet — add contracts or loads, then try again.')
      return
    }
    setBusy(true)
    setError('')
    setNote('')
    try {
      if (mode === 'folder') {
        const result = await window.hmcDesktop.exportToFolder(built.files)
        if (result?.cancelled) setNote('Export cancelled.')
        else if (result?.ok) setNote(result.message)
        else setError(result?.message || 'Export failed.')
      } else {
        const stamp = todayStamp()
        const name = commodity === ALL ? `CASS_Export_${stamp}.zip` : `${built.folder.replace(/\s+/g, '_')}_Export_${stamp}.zip`
        downloadZip(storeZip(built.files), name)
        const counts = built.counts
        setNote(
          `Downloaded ZIP with ${built.files.length} files (${counts.contracts} contracts, ${counts.settlements} grower settlements, ${counts.growerLoads} grower load sheets, ${counts.chopperSettlements} chopper settlements, ${counts.haulerSettlements} hauler settlements, ${counts.haulerLoads} hauler load sheets, ${counts.truckSettlements} truck settlements, ${counts.truckLoads} truck load sheets, ${counts.packerSettlements} packer settlements, ${counts.dairyAnalytics} dairy analytics). Unzip anywhere outside the app.`,
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setBusy(false)
    }
  }

  const stats = [
    ['Contracts', built.counts.contracts],
    ['Settlements', built.counts.settlements],
    ['Grower loads', built.counts.growerLoads],
    ['Chopper', built.counts.chopperSettlements],
    ['Hauler settlements', built.counts.haulerSettlements],
    ['Hauler loads', built.counts.haulerLoads],
    ['Truck settlements', built.counts.truckSettlements],
    ['Truck loads', built.counts.truckLoads],
    ['Packer settlements', built.counts.packerSettlements],
    ['Dairy', built.counts.dairyAnalytics],
    ['Files total', Math.max(0, built.files.length - 1)],
  ]

  return (
    <div className="page" data-export-commodity={commodity}>
      <Header
        kicker="Outside the app"
        title="Export"
        lead={
          commodity === ALL
            ? 'Save every CASS commodity in its own folder: contracts, settlement sheets, load sheets, and dairy analytics. Open an HTML file in a browser, then Print → Save as PDF.'
            : `Save ${label} contracts, settlement sheets, load sheets, and dairy analytics as files. Open an HTML file in a browser, then Print → Save as PDF.`
        }
      />
      <section className="panel panel-pad">
        <h2 className="section-title">What to include</h2>
        {commodity === 'dry_corn' ? <p className="muted">Dry Corn exports grower settlement sheets (with the moisture premium or discount on every load), grower load sheets, and dairy analytics. It has no contract form, chopper, hauler, truck, or packer sheets.</p> : null}
        <div className="export-kind-list">
          {CASS_EXPORT_KINDS.map((kind) => (
            <label key={kind.id} className="export-kind-row">
              <input type="checkbox" checked={!!kinds[kind.id]} data-export-kind={kind.id} onChange={() => toggle(kind.id)} />
              <span>
                <strong>{kind.label}</strong>
                <span className="muted"> — {kind.hint}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="dash-season" style={{ marginTop: 24, marginBottom: 0 }}>
          {stats.map(([name, value]) => (
            <div key={name} className="dash-season-stat">
              <span className="dash-season-label">{name}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <div className="btn-row">
          {desktop ? (
            <button type="button" className="btn btn-primary" disabled={busy || !selected.length} onClick={() => run('folder')}>
              {busy ? 'Exporting…' : 'Choose folder & export'}
            </button>
          ) : null}
          <button type="button" className={desktop ? 'btn btn-secondary' : 'btn btn-primary'} disabled={busy || !selected.length} onClick={() => run('zip')}>
            {busy ? 'Preparing…' : 'Download ZIP'}
          </button>
        </div>
        {error ? (
          <div className="banner bad" style={{ marginTop: 16 }}>
            {error}
          </div>
        ) : null}
        {note ? (
          <div className="banner ok" style={{ marginTop: 16 }}>
            {note}
          </div>
        ) : null}
      </section>
      <section className="panel panel-pad" style={{ marginTop: 16 }}>
        <h2 className="section-title">What you get</h2>
        <p className="muted">A dated folder (or ZIP) with one folder per commodity:</p>
        <ul className="export-bullets">
          <li>
            <strong>Contracts</strong> — the filled contract for each grower on this commodity
          </li>
          <li>
            <strong>Settlement sheets</strong> and <strong>grower load sheets</strong> — one file per grower, plus a combined file
          </li>
          <li>
            <strong>Chopper settlement</strong> — chopping only, one sheet per chopper company
          </li>
          <li>
            <strong>Hauler settlement and load sheets</strong> — each company, with its trucks in sections
          </li>
          <li>
            <strong>Truck settlement and load sheets</strong> — one file per truck number
          </li>
          <li>
            <strong>Packer settlement</strong> — one sheet per private packer when Private packer is yes, with operator pay, mobilization, and any fuel deduct
          </li>
          <li>
            <strong>Dairy analytics</strong> — the commodity statement, with shrink and interest from Dairy settings
          </li>
        </ul>
      </section>
    </div>
  )
}

function HmcPackerExport() {
  const cass = useCass()
  const loads = D.useStore((st) => st.loads) || []
  const company = D.useStore((st) => st.companyProfile)
  const [busy, setBusy] = R.useState(false)
  const [note, setNote] = R.useState('')
  const tons = loads.reduce((sum, load) => sum + (Number(load.deliveredTons) || 0), 0)
  const built = R.useMemo(
    () =>
      buildCassExport({
        commodity: 'hmc',
        kinds: ['packerSettlements'],
        packers: cass.packers || [],
        privatePacker: programFor(cass, 'hmc').privatePacker === true,
        packerTons: tons,
        packerTonLabel: 'delivered ton',
        company: company || {},
        lines: [],
      }),
    [cass.packers, tons, company],
  )
  return (
    <section className="panel panel-pad" style={{ margin: 16 }} data-hmc-packer-export="1">
      <h2 className="section-title">Packer settlement sheets</h2>
      <p className="muted">
        One packing settlement for each packer company on high moisture corn. Operator pay uses delivered tons unless the packer is paid by the hour. Come full, leave full leaves fuel off the sheet.
      </p>
      <p className="muted">{built.counts.packerSettlements} packer settlement {built.counts.packerSettlements === 1 ? 'sheet' : 'sheets'}.</p>
      <div className="btn-row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || built.counts.packerSettlements < 1}
          onClick={() => {
            setBusy(true)
            setNote('')
            try {
              downloadZip(storeZip(built.files), `HMC_Packer_Settlements_${todayStamp()}.zip`)
              setNote('Downloaded the high moisture corn packer settlement sheets. Open an HTML file and use Print → Save as PDF.')
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? 'Preparing…' : 'Download packer settlement sheets'}
        </button>
      </div>
      {note ? <div className="banner ok" style={{ marginTop: 16 }}>{note}</div> : null}
    </section>
  )
}

function RfvScheduleExport() {
  const cass = useCass()
  const company = D.useStore((st) => st.companyProfile)
  const [busy, setBusy] = R.useState(false)
  const [note, setNote] = R.useState('')
  const [error, setError] = R.useState('')
  const desktop = typeof window !== 'undefined' && window.hmcDesktop?.isDesktop && typeof window.hmcDesktop.exportToFolder === 'function'
  const archivedActuals = useArchivedActuals()
  const files = R.useMemo(
    () => buildRfvExportFiles({ rfv: cass.rfv, cmeMarket: cass.cmeMarket, company: company || {}, cass, actuals: archivedActuals }),
    [cass.rfv, cass.cmeMarket, cass.programs, cass.pricing, cass.choppers, cass.packers, cass.rfvSource, archivedActuals, company],
  )

  async function run(mode) {
    setBusy(true)
    setNote('')
    setError('')
    try {
      if (mode === 'folder') {
        const result = await window.hmcDesktop.exportToFolder(files)
        if (result?.cancelled) setNote('Export cancelled.')
        else if (result?.ok) setNote(result.message)
        else setError(result?.message || 'Export failed.')
      } else {
        downloadZip(storeZip(files), `RFV_Forage_Pricing_${todayStamp()}.zip`)
        setNote('Downloaded RFV Forage Pricing Schedule (.html and .csv). Open the HTML file and Print -> Save as PDF, or open the CSV in Excel.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel panel-pad" style={{ margin: 16 }} data-rfv-export="1">
      <h2 className="section-title">RFV forage pricing schedule</h2>
      <p className="muted">
        Exports the current RFV Forage Pricing calculator (printable HTML sheet and CSV spreadsheet with the active December CME quote, anchors, and all commodity rows).
      </p>
      <div className="btn-row">
        {desktop ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run('folder')}>
            {busy ? 'Exporting…' : 'Choose folder & export'}
          </button>
        ) : null}
        <button type="button" className={desktop ? 'btn btn-secondary' : 'btn btn-primary'} disabled={busy} onClick={() => run('zip')}>
          {busy ? 'Preparing…' : 'Download RFV schedule (.zip)'}
        </button>
      </div>
      {error ? <div className="banner bad" style={{ marginTop: 12 }}>{error}</div> : null}
      {note ? <div className="banner ok" style={{ marginTop: 12 }}>{note}</div> : null}
    </section>
  )
}

export function ExportScreen({ Hmc }) {
  const [commodity, setCommodity] = R.useState('hmc')
  return (
    <div data-cass-screen="export">
      <div className={commodity === 'hmc' ? '' : 'page cass-page'} style={commodity === 'hmc' ? { padding: '16px 16px 0' } : undefined}>
        <CommodityBar note="High moisture corn keeps the export already on this screen. Pick one CASS commodity, or export each CASS commodity into its own folder.">
          <div className="field cass-commodity-field">
            <label>Commodity</label>
            <select value={commodity} data-export-commodity-select="1" onChange={(event) => setCommodity(event.target.value)}>
              <option value="hmc">High Moisture Corn</option>
              {M.CASS_SCREEN_IDS.map((id) => (
                <option key={id} value={id}>
                  {M.commodityLabel(id)}
                </option>
              ))}
              <option value={ALL}>Each CASS commodity</option>
            </select>
          </div>
        </CommodityBar>
      </div>
      {commodity === 'hmc' ? (
        <Fragment>
          {Hmc ? <Hmc /> : null}
          <QuickBooksIifPanel commodity="hmc" style={{ margin: 16 }} />
          <QuickBooksOnlinePanel commodity="hmc" style={{ margin: 16 }} />
          <HmcPackerExport />
          <RfvScheduleExport />
          <GrowerSummaryCard style={{ margin: 16 }} />
        </Fragment>
      ) : (
        <Fragment>
          <CassExportPanel commodity={commodity} />
          <QuickBooksIifPanel commodity={commodity} style={{ margin: 16 }} />
          <QuickBooksOnlinePanel commodity={commodity} style={{ margin: 16 }} />
          <RfvScheduleExport />
          <GrowerSummaryCard style={{ margin: 16 }} />
        </Fragment>
      )}
    </div>
  )
}
