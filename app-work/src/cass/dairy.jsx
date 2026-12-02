import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, programFor, M } from './store.js'
import { CommodityPicker, CommodityBar, Header, Results, fmtMoney, fmtTons, fmtPct, Empty, useDocument } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'
import { commodityStatementSheet, commodityStatementBoard, statementFile } from './docs.js'

function perTon(value, tons) {
  return tons > 0 ? value / tons : null
}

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
        Each commodity, including high moisture corn, prints on its own settlement sheet. All commodities also print on one sheet with a total row at the bottom. Shrink and interest come from Dairy settings. Print saves a PDF, Save downloads the sheet, and Send opens a mail draft.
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

function CommodityAnalytics({ commodity }) {
  const { lines, program } = useHarvestLines(commodity)
  const growers = D.useStore((st) => st.growers)
  const company = D.useStore((st) => st.companyProfile)
  const dairySettings = D.useStore((st) => st.dairySettings)
  const t = M.summarize(lines)
  const byGrower = [...M.groupBy(lines, (l) => l.growerId || `?${l.customer}`).entries()]
    .map(([key, list]) => ({
      key,
      name: key.startsWith('?') ? `${key.slice(1)} (no contract)` : growers.find((g) => g.id === key)?.name || key,
      t: M.summarize(list),
    }))
    .sort((a, b) => b.t.payTons - a.t.payTons)
  const byDay = [...M.groupBy(lines, (l) => String(l.arrivedAt).slice(0, 10)).entries()]
    .map(([day, list]) => ({ day, t: M.summarize(list) }))
    .sort((a, b) => a.day.localeCompare(b.day))
  const costRows = [
    ['Grower', t.growerTotal],
    ['Chopping', t.chopping],
  ]
  if (commodity === 'alfalfa_silage') {
    costRows.push(['Swathing', t.swathing], ['Merging', t.merging])
  }
  if ((program.extras || []).some((row) => row.name || row.rate || row.perMile) || t.other) costRows.push(['Other', t.other])
  costRows.push(
    ['Trucking', t.trucking],
    ['Fuel surcharge', t.fuelSurcharge],
    ['Packing', t.packing],
    ['Cover', t.cover],
    ['Inoculant', t.inoculant],
    ['Labour', t.labour],
  )
  if (!lines.length) return <Empty>No {M.commodityLabel(commodity).toLowerCase()} loads on CASS yet.</Empty>
  return (
    <Fragment>
      <StatementActions sheets={[{ commodity, lines }]} company={company} dairySettings={dairySettings} />
      <Results
        cells={[
          ['Loads', String(t.loads)],
          ['Wet tons', fmtTons(t.wetTons)],
          ['Pay tons', fmtTons(t.payTons)],
          ['Avg moisture', fmtPct(t.avgMoisturePct)],
          ['Over cap', String(t.overCap), t.overCap ? 'is-warn' : ''],
          ['All-in cost', fmtMoney(t.allIn)],
          ['$ / pay ton', fmtMoney(t.perPayTon)],
          ['$ / wet ton', fmtMoney(t.perWetTon)],
        ]}
      />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Cost per ton</h2>
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>Total</th>
                <th>$ / pay ton</th>
                <th>$ / wet ton</th>
                <th>Share</th>
              </tr>
            </thead>
            <tbody>
              {costRows.map(([label, value]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td>{fmtMoney(value)}</td>
                  <td>{fmtMoney(perTon(value, t.payTons))}</td>
                  <td>{fmtMoney(perTon(value, t.wetTons))}</td>
                  <td>{t.allIn > 0 ? fmtPct((value / t.allIn) * 100) : '—'}</td>
                </tr>
              ))}
              <tr>
                <td><strong>All in</strong></td>
                <td><strong>{fmtMoney(t.allIn)}</strong></td>
                <td><strong>{fmtMoney(t.perPayTon)}</strong></td>
                <td><strong>{fmtMoney(t.perWetTon)}</strong></td>
                <td>100%</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">By grower</h2>
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Grower</th>
                <th>Loads</th>
                <th>Wet tons</th>
                <th>Pay tons</th>
                <th>Avg moisture</th>
                <th>Over cap</th>
                <th>Grower $</th>
                <th>All-in $ / pay ton</th>
              </tr>
            </thead>
            <tbody>
              {byGrower.map((row) => (
                <tr key={row.key}>
                  <td>{row.name}</td>
                  <td>{row.t.loads}</td>
                  <td>{fmtTons(row.t.wetTons)}</td>
                  <td>{fmtTons(row.t.payTons)}</td>
                  <td>{fmtPct(row.t.avgMoisturePct)}</td>
                  <td>{row.t.overCap}</td>
                  <td>{fmtMoney(row.t.growerTotal)}</td>
                  <td>{fmtMoney(row.t.perPayTon)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">By day</h2>
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Loads</th>
                <th>Wet tons</th>
                <th>Pay tons</th>
                <th>Avg moisture</th>
                <th>Over cap</th>
                <th>All-in $</th>
              </tr>
            </thead>
            <tbody>
              {byDay.map((row) => (
                <tr key={row.day}>
                  <td>{row.day || '—'}</td>
                  <td>{row.t.loads}</td>
                  <td>{fmtTons(row.t.wetTons)}</td>
                  <td>{fmtTons(row.t.payTons)}</td>
                  <td>{fmtPct(row.t.avgMoisturePct)}</td>
                  <td>{row.t.overCap}</td>
                  <td>{fmtMoney(row.t.allIn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Fragment>
  )
}

function AllAnalytics() {
  const s = useCass()
  const hmcLoads = D.useStore((st) => st.loads)
  const contracts = D.useStore((st) => st.contracts)
  const growers = D.useStore((st) => st.growers)
  const company = D.useStore((st) => st.companyProfile)
  const dairySettings = D.useStore((st) => st.dairySettings)
  const truckUnits = D.useStore((st) => st.truckUnits)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const asOf = new Date().toISOString().slice(0, 10)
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
        return { id, lines, statement: M.commodityStatement(lines, statementOptions(dairySettings)) }
      }),
    [s, growers, truckUnits, truckingCompanies, dairySettings],
  )
  const hmc = R.useMemo(
    () => M.hmcCommodityStatement({ loads: hmcLoads, contracts, growers, settings: dairySettings, asOf }),
    [hmcLoads, contracts, growers, dairySettings, asOf],
  )
  const total = M.combineCommodityStatements([hmc, ...rows.map((row) => row.statement)])
  const sheets = [
    { commodity: 'hmc', hmc: { loads: hmcLoads, contracts, growers } },
    ...rows.map((row) => ({ commodity: row.id, lines: row.lines })),
  ]
  const tableRows = [{ id: 'hmc', statement: hmc }, ...rows.map((row) => ({ id: row.id, statement: row.statement }))]
  return (
    <Fragment>
      <Results
        cells={[
          ['Loads, every commodity', String(total.loads)],
          ['Delivered tons', fmtTons(total.wetTons)],
          ['Pay tons', fmtTons(total.payTons)],
          ['Grower $', fmtMoney(total.grower.total)],
          ['Chopping $', fmtMoney(total.chopping.total)],
          ['Trucking $', fmtMoney(total.trucking.total)],
          ['PGCIL $', fmtMoney(total.pgcil.total)],
          ['All-in $', fmtMoney(total.allIn.total)],
        ]}
      />
      <StatementActions sheets={sheets} company={company} dairySettings={dairySettings} />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Every commodity together</h2>
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Commodity</th>
                <th>Loads</th>
                <th>Days</th>
                <th>Growers</th>
                <th>Trucks</th>
                <th>Wet tons</th>
                <th>Pay tons</th>
                <th>Avg moisture</th>
                <th>Grower $</th>
                <th>Chopping $</th>
                <th>Trucking $</th>
                <th>PGCIL $</th>
                <th>Other $</th>
                <th>Shrink $</th>
                <th>Interest $</th>
                <th>All-in $</th>
                <th>$ / pay ton</th>
                <th>$ / DM lb</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => (
                <tr key={row.id}>
                  <td>{M.commodityLabel(row.id)}</td>
                  <td>{row.statement.loads}</td>
                  <td>{row.statement.days}</td>
                  <td>{row.statement.growers}</td>
                  <td>{row.statement.trucks}</td>
                  <td>{fmtTons(row.statement.wetTons)}</td>
                  <td>{fmtTons(row.statement.payTons)}</td>
                  <td>{fmtPct(row.statement.avgMoisturePct)}</td>
                  <td>{fmtMoney(row.statement.grower.total)}</td>
                  <td>{fmtMoney(row.statement.chopping.total)}</td>
                  <td>{fmtMoney(row.statement.trucking.total)}</td>
                  <td>{fmtMoney(row.statement.pgcil.total)}</td>
                  <td>{fmtMoney(row.statement.other.total)}</td>
                  <td>{fmtMoney(row.statement.shrink.total)}</td>
                  <td>{fmtMoney(row.statement.interest.total)}</td>
                  <td>{fmtMoney(row.statement.allIn.total)}</td>
                  <td>{fmtMoney(row.statement.allIn.perPayTon)}</td>
                  <td>{row.statement.allIn.perDmPound == null ? '—' : `$${row.statement.allIn.perDmPound.toFixed(4)}`}</td>
                </tr>
              ))}
              <tr>
                <td><strong>Total</strong></td>
                <td><strong>{total.loads}</strong></td>
                <td><strong>{total.days}</strong></td>
                <td><strong>{total.growers}</strong></td>
                <td><strong>{total.trucks}</strong></td>
                <td><strong>{fmtTons(total.wetTons)}</strong></td>
                <td><strong>{fmtTons(total.payTons)}</strong></td>
                <td><strong>{fmtPct(total.avgMoisturePct)}</strong></td>
                <td><strong>{fmtMoney(total.grower.total)}</strong></td>
                <td><strong>{fmtMoney(total.chopping.total)}</strong></td>
                <td><strong>{fmtMoney(total.trucking.total)}</strong></td>
                <td><strong>{fmtMoney(total.pgcil.total)}</strong></td>
                <td><strong>{fmtMoney(total.other.total)}</strong></td>
                <td><strong>{fmtMoney(total.shrink.total)}</strong></td>
                <td><strong>{fmtMoney(total.interest.total)}</strong></td>
                <td><strong>{fmtMoney(total.allIn.total)}</strong></td>
                <td><strong>{fmtMoney(total.allIn.perPayTon)}</strong></td>
                <td><strong>{total.allIn.perDmPound == null ? '—' : `$${total.allIn.perDmPound.toFixed(4)}`}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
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
      <CommodityBar note="Analyze one commodity, or every commodity together.">
        <CommodityPicker value={commodity} onChange={setCommodity} allowAll label="Analyze" />
      </CommodityBar>
      {commodity === 'hmc' ? (
        <Fragment>
          {Hmc ? <Hmc /> : null}
          <HmcStatementBar />
        </Fragment>
      ) : (
        <Fragment>
          <Header kicker="Dairy analytics" title={commodity === 'all' ? 'Dairy Analytics — all commodities' : `Dairy Analytics — ${M.commodityLabel(commodity)}`} />
          {commodity === 'all' ? <AllAnalytics /> : <CommodityAnalytics commodity={commodity} />}
        </Fragment>
      )}
    </div>
  )
}
