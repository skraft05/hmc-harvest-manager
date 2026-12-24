import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, programFor, M } from './store.js'
import { CommodityPicker, CommodityBar, Header, Results, fmtMoney, fmtTons, fmtPct, Empty, useDocument } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'
import Analytics from './dairyAnalytics.cjs'
import { commodityStatementSheet, commodityStatementBoard, statementFile } from './docs.js'

function statementOptions(settings) {
  return {
    shrinkPercent: settings?.feedShrinkPercent,
    annualInterestPercent: settings?.interest?.annualRatePercent,
    dayCountBasis: settings?.interest?.dayCountBasis,
    asOf: new Date().toISOString().slice(0, 10),
  }
}

function recipientEmail(company) {
  const office = String(company?.paymentOfficeEmails || '')
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .find((item) => item.includes('@'))
  return office || String(company?.email || '').trim()
}

function fileName(title) {
  return `${title.replace(/[^\w]+/g, '_')}.html`
}

function saveStatement(title, html) {
  const blob = new Blob([html], { type: 'text/html' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName(title)
  link.click()
  URL.revokeObjectURL(url)
}

function sheetCount(sheet) {
  if (sheet.hmc) return (sheet.hmc.loads || []).length
  return (sheet.lines || []).length
}

function statementFor(sheet, dairySettings) {
  const options = statementOptions(dairySettings)
  if (sheet.hmc) {
    return M.hmcCommodityStatement({
      loads: sheet.hmc.loads,
      contracts: sheet.hmc.contracts,
      growers: sheet.hmc.growers,
      settings: dairySettings,
      asOf: options.asOf,
    })
  }
  return M.commodityStatement(sheet.lines || [], options)
}

function StatementActions({ sheets, company, dairySettings }) {
  const [docView, openDoc] = useDocument()
  const [note, setNote] = R.useState('')
  const filled = sheets.filter((sheet) => sheetCount(sheet) > 0)
  const multiple = sheets.length > 1
  function rowsFor(list) {
    return list.map((sheet) => ({ commodity: sheet.commodity, statement: statementFor(sheet, dairySettings) }))
  }
  function eachBody(list) {
    return rowsFor(list)
      .map((row) => commodityStatementSheet({ commodity: row.commodity, company, statement: row.statement }))
      .join('')
  }
  function boardBody(list) {
    return commodityStatementBoard({ company, rows: rowsFor(list) })
  }
  async function send(title, html) {
    const to = recipientEmail(company)
    const file = statementFile(title, html)
    const desk = window.hmcDesktop
    if (!to) {
      saveStatement(title, file)
      setNote('Saved the statement. Add a company email under Company & access to send it.')
      return
    }
    if (!desk?.emailHtml) {
      saveStatement(title, file)
      setNote(`Saved the statement. Send it from the desktop app to ${to}.`)
      return
    }
    const result = await desk.emailHtml({ to, subject: title, bodyText: `${title} is attached.`, html: file, filename: fileName(title) })
    setNote(result?.message || `Opened a mail draft to ${to}.`)
  }
  if (!filled.length) return null
  const togetherTitle = multiple ? 'Commodity statement — all commodities' : `Commodity statement — ${M.commodityLabel(filled[0].commodity)}`
  const separateTitle = 'Commodity statements'
  const togetherHtml = () => (multiple ? boardBody(sheets) : eachBody(filled))
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">Commodity statement</h2>
      <p className="muted">
        Each commodity, including high moisture corn, prints on its own settlement sheet. All commodities also print on one sheet with a total row at the bottom. These sheets list finished loads only, not loads on a waiting list. Shrink and interest come from Dairy settings. Print saves a PDF, Save downloads the sheet, and Send opens a mail draft.
      </p>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={() => openDoc(togetherTitle, togetherHtml(), 'settlement')}>
          {multiple ? 'Print all on one sheet' : 'Print statement'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => saveStatement(togetherTitle, statementFile(togetherTitle, togetherHtml()))}>
          {multiple ? 'Save all on one sheet' : 'Save'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => void send(togetherTitle, togetherHtml())}>
          {multiple ? 'Send all on one sheet' : 'Send'}
        </button>
        {filled.length > 1 ? (
          <button type="button" className="btn btn-primary" onClick={() => openDoc(separateTitle, eachBody(filled), 'settlement')}>
            Print each commodity
          </button>
        ) : null}
        {filled.length > 1 ? (
          <button type="button" className="btn btn-secondary" onClick={() => saveStatement(separateTitle, statementFile(separateTitle, eachBody(filled)))}>
            Save each commodity
          </button>
        ) : null}
        {filled.length > 1 ? (
          <button type="button" className="btn btn-secondary" onClick={() => void send(separateTitle, eachBody(filled))}>
            Send each commodity
          </button>
        ) : null}
      </div>
      {note ? <p className="muted">{note}</p> : null}
      {docView}
    </section>
  )
}

/** A figure with, under it, how many loads it leaves out and why. */
function Figure({ value, of }) {
  const note = Analytics.missingText(of)
  return (
    <Fragment>
      {value}
      {note ? <div className="muted dairy-missing">{note}</div> : null}
    </Fragment>
  )
}

const count = (n) => n.toLocaleString('en-US')
const perPound = (value) => (value == null ? '—' : `$${value.toFixed(4)}`)

function useAnalyticsInput() {
  const s = useCass()
  const hmcLoads = D.useStore((st) => st.loads)
  const hmcContracts = D.useStore((st) => st.contracts)
  const growers = D.useStore((st) => st.growers)
  const dairySettings = D.useStore((st) => st.dairySettings)
  const truckUnits = D.useStore((st) => st.truckUnits)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  return R.useMemo(
    () => ({ cass: s, hmcLoads, hmcContracts, growers, dairySettings, truckUnits, truckingCompanies, programFor: (id) => programFor(s, id), statementOptions: statementOptions(dairySettings) }),
    [s, hmcLoads, hmcContracts, growers, dairySettings, truckUnits, truckingCompanies],
  )
}

function countCells(counts, costs) {
  return [
    ['Loads', <Fragment>{count(counts.loads)}{counts.waiting ? <div className="muted dairy-missing">{count(counts.waiting)} on the waiting list</div> : null}</Fragment>],
    ['Delivered tons', <Figure value={fmtTons(counts.tons.value)} of={counts.tons} />],
    ['Pay tons', <Figure value={fmtTons(counts.payTons.value)} of={counts.payTons} />],
    ['Avg moisture', <Figure value={fmtPct(counts.avgMoisture.value)} of={counts.avgMoisture} />],
    ['Avg dry matter', <Figure value={fmtPct(counts.avgDryMatter.value)} of={counts.avgDryMatter} />],
    ...(counts.grain
      ? [
          ['Corrected bushels', <Figure value={fmtTons(counts.bushels.value, 0)} of={counts.bushels} />],
          ['Avg bushel weight', <Figure value={counts.avgBushelWeight.value == null ? '—' : `${fmtTons(counts.avgBushelWeight.value, 1)} lb`} of={counts.avgBushelWeight} />],
        ]
      : []),
    ...(counts.overCap ? [['Over cap', count(counts.overCap), 'is-warn']] : []),
    ['Grower $', <Figure value={fmtMoney(costs.grower.value)} of={costs.grower} />],
    ['All-in $', <Figure value={fmtMoney(costs.allIn.value)} of={costs.allIn} />],
    ['All-in $ / pay ton', <Figure value={fmtMoney(costs.allIn.perPayTon)} of={costs.allIn} />],
  ]
}

const GROUPS = [
  ['grower', 'Grower'],
  ['field', 'Field'],
  ['hauler', 'Hauler'],
  ['truck', 'Truck'],
  ['day', 'Day'],
]

function GroupTable({ by, label, commodity, loads, input }) {
  const rows = R.useMemo(() => Analytics.groupLoads(commodity, loads, by, input), [commodity, loads, by, input])
  return (
    <section className="panel panel-pad cass-section" data-dairy-group={by}>
      <h2 className="section-title">By {label.toLowerCase()}</h2>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr>{[label, 'Loads', 'Delivered tons', 'Pay tons', 'Avg moisture', 'Grower $', 'All-in $ / pay ton'].map((name) => <th key={name}>{name}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key || 'none'}>
                <td>{row.known ? row.label : <em>{row.label}</em>}</td>
                <td>{count(row.counts.loads)}</td>
                <td><Figure value={fmtTons(row.counts.tons.value)} of={row.counts.tons} /></td>
                <td>{fmtTons(row.counts.payTons.value)}</td>
                <td><Figure value={fmtPct(row.counts.avgMoisture.value)} of={row.counts.avgMoisture} /></td>
                <td><Figure value={fmtMoney(row.costs.grower.value)} of={row.costs.grower} /></td>
                <td><Figure value={fmtMoney(row.costs.allIn.perPayTon)} of={row.costs.allIn} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function CostTable({ loads }) {
  const { lines, allIn } = R.useMemo(() => Analytics.costLines(loads), [loads])
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">Cost per ton</h2>
      <p className="muted">Each line uses the loads its cost is known for. All in uses only loads with every cost known.</p>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr><th>Line</th><th>Total</th><th>$ / pay ton</th><th>$ / wet ton</th><th>Share</th></tr>
          </thead>
          <tbody>
            {lines.filter((line) => !line.optional || line.value).map((line) => (
              <tr key={line.label}>
                <td>{line.label}</td>
                <td><Figure value={fmtMoney(line.value)} of={line} /></td>
                <td>{fmtMoney(line.perPayTon)}</td>
                <td>{fmtMoney(line.perWetTon)}</td>
                <td>{fmtPct(line.share)}</td>
              </tr>
            ))}
            <tr>
              <td><strong>All in</strong></td>
              <td><Figure value={<strong>{fmtMoney(allIn.value)}</strong>} of={allIn} /></td>
              <td><strong>{fmtMoney(allIn.perPayTon)}</strong></td>
              <td><strong>{fmtMoney(allIn.perWetTon)}</strong></td>
              <td>{allIn.value > 0 ? '100%' : '—'}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** One commodity: every load it has, finished or waiting. */
function CommodityAnalytics({ commodity }) {
  const input = useAnalyticsInput()
  const loads = R.useMemo(() => Analytics.loadsOf(commodity, input), [commodity, input])
  const counts = R.useMemo(() => Analytics.countsOf(loads), [loads])
  const costs = R.useMemo(() => Analytics.costsOf(commodity, loads, input), [commodity, loads, input])
  if (!loads.length) return <Empty>No {M.commodityLabel(commodity).toLowerCase()} loads yet.</Empty>
  return (
    <Fragment>
      <Results cells={countCells(counts, costs)} />
      {M.isCass(commodity) ? <CostTable loads={loads} /> : null}
      {GROUPS.map(([by, label]) => <GroupTable key={by} by={by} label={label} commodity={commodity} loads={loads} input={input} />)}
    </Fragment>
  )
}

/** The printed statement of one CASS commodity: finished loads only. */
function CassStatementBar({ commodity }) {
  const { lines } = useHarvestLines(commodity)
  const company = D.useStore((st) => st.companyProfile)
  const dairySettings = D.useStore((st) => st.dairySettings)
  return <StatementActions sheets={[{ commodity, lines }]} company={company} dairySettings={dairySettings} />
}

function AllStatementBar() {
  const s = useCass()
  const hmcLoads = D.useStore((st) => st.loads)
  const contracts = D.useStore((st) => st.contracts)
  const growers = D.useStore((st) => st.growers)
  const company = D.useStore((st) => st.companyProfile)
  const dairySettings = D.useStore((st) => st.dairySettings)
  const truckUnits = D.useStore((st) => st.truckUnits)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const rows = R.useMemo(
    () =>
      M.CASS_SCREEN_IDS.map((id) => {
        const { lines } = M.presentHarvest({
          commodity: id,
          harvest: s.harvests[id],
          program: programFor(s, id),
          pricing: s.pricing[id],
          contracts: s.contracts,
          growers,
          fields: s.fields,
          truckUnits,
          truckingCompanies,
          choppers: s.choppers,
          pileScales: s.pileScales,
          homeLocation: s.homeLocation,
        })
        return { commodity: id, lines }
      }),
    [s, growers, truckUnits, truckingCompanies],
  )
  return <StatementActions sheets={[{ commodity: 'hmc', hmc: { loads: hmcLoads, contracts, growers } }, ...rows]} company={company} dairySettings={dairySettings} />
}

const COST_HEADS = [
  ['grower', 'Grower $'],
  ['chopping', 'Chopping $'],
  ['trucking', 'Trucking $'],
  ['pgcil', 'PGCIL $'],
  ['other', 'Other $'],
  ['shrink', 'Shrink $'],
  ['interest', 'Interest $'],
  ['allIn', 'All-in $'],
]

function MissingCounts({ rows }) {
  const heads = [
    ['Moisture', ({ counts }) => counts.avgMoisture.reasons.moisture],
    ['Bushel weight', ({ counts }) => (counts.grain ? counts.avgBushelWeight.reasons.bushelWeight : null)],
    ['Tons', ({ counts }) => counts.tons.missing],
    ['Grower', ({ counts }) => counts.notEntered.grower],
    ['Field', ({ counts }) => counts.notEntered.field],
    ['Hauler', ({ counts }) => counts.notEntered.hauler],
    ['Truck', ({ counts }) => counts.notEntered.truck],
  ]
  return (
    <section className="panel panel-pad cass-section" data-dairy-missing="1">
      <h2 className="section-title">Loads missing information</h2>
      <p className="muted">These loads still count in loads and tons. Loads missing a value are left out of the averages and dollars that need it, never counted as zero.</p>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead><tr>{['Commodity', 'Loads', ...heads.map(([name]) => name)].map((name) => <th key={name}>{name}</th>)}</tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{M.commodityLabel(row.id)}</td>
                <td>{count(row.counts.loads)}</td>
                {heads.map(([name, read]) => <td key={name}>{read(row) === null ? '—' : count(read(row) || 0)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function AllAnalytics() {
  const input = useAnalyticsInput()
  const { rows, total } = R.useMemo(() => Analytics.analyze(input), [input])
  const cells = ({ counts, costs }, strong) => {
    const show = (value) => (strong ? <strong>{value}</strong> : value)
    return (
      <Fragment>
        <td>{show(count(counts.loads))}{counts.waiting ? <div className="muted dairy-missing">{count(counts.waiting)} on the waiting list</div> : null}</td>
        <td><Figure value={show(fmtTons(counts.tons.value))} of={counts.tons} /></td>
        <td><Figure value={show(fmtPct(counts.avgMoisture.value))} of={counts.avgMoisture} /></td>
        <td>{show(fmtTons(counts.payTons.value))}</td>
        <td>{show(count(counts.days))}</td>
        <td>{show(count(counts.growers))}</td>
        <td>{show(count(counts.trucks))}</td>
        {COST_HEADS.map(([key]) => (
          <td key={key} title={Analytics.missingText(costs[key])}>
            {show(fmtMoney(costs[key].value))}
            {costs[key].missing ? <div className="muted dairy-missing">{count(costs[key].missing)} load{costs[key].missing === 1 ? '' : 's'} left out</div> : null}
          </td>
        ))}
        <td>{show(fmtMoney(costs.allIn.perPayTon))}</td>
        <td>{show(perPound(costs.allIn.perDmPound))}</td>
      </Fragment>
    )
  }
  return (
    <Fragment>
      <Results cells={countCells(total.counts, total.costs)} />
      <section className="panel panel-pad cass-section" data-dairy-all="1">
        <h2 className="section-title">Every commodity together</h2>
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>{['Commodity', 'Loads', 'Delivered tons', 'Avg moisture', 'Pay tons', 'Days', 'Growers', 'Trucks', ...COST_HEADS.map(([, label]) => label), 'All-in $ / pay ton', 'All-in $ / DM lb'].map((name) => <th key={name}>{name}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row) => <tr key={row.id} data-dairy-commodity={row.id}><td>{M.commodityLabel(row.id)}</td>{cells(row)}</tr>)}
              <tr data-dairy-commodity="total"><td><strong>Total</strong></td>{cells(total, true)}</tr>
            </tbody>
          </table>
        </div>
      </section>
      <MissingCounts rows={rows} />
      <AllStatementBar />
    </Fragment>
  )
}

function HmcStatementBar() {
  const loads = D.useStore((st) => st.loads)
  const contracts = D.useStore((st) => st.contracts)
  const growers = D.useStore((st) => st.growers)
  const company = D.useStore((st) => st.companyProfile)
  const dairySettings = D.useStore((st) => st.dairySettings)
  return (
    <StatementActions
      sheets={[{ commodity: 'hmc', hmc: { loads, contracts, growers } }]}
      company={company}
      dairySettings={dairySettings}
    />
  )
}

export function DairyScreen({ Hmc }) {
  const [commodity, setCommodity] = useView('dairy', 'all')
  return (
    <div className="page cass-page">
      <CommodityBar note="Analyze one commodity, or every commodity together. Every load counts, even with information missing.">
        <CommodityPicker value={commodity} onChange={setCommodity} include={M.COMMODITIES.map((item) => item.id)} allowAll label="Analyze" />
      </CommodityBar>
      <Header kicker="Dairy analytics" title={commodity === 'all' ? 'Dairy Analytics — all commodities' : `Dairy Analytics — ${M.commodityLabel(commodity)}`} />
      {commodity === 'all' ? <AllAnalytics /> : <CommodityAnalytics commodity={commodity} />}
      {commodity === 'hmc' ? (
        <Fragment>
          {Hmc ? <Hmc /> : null}
          <HmcStatementBar />
        </Fragment>
      ) : null}
      {M.CASS_SCREEN_IDS.includes(commodity) ? <CassStatementBar commodity={commodity} /> : null}
    </div>
  )
}
