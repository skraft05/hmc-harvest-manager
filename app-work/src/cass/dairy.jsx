import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, programFor, M } from './store.js'
import { CommodityPicker, CommodityBar, Header, Results, fmtMoney, fmtTons, fmtPct, Empty, useDocument } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'
import { commodityStatementSheet, statementFile } from './docs.js'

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

function StatementActions({ sheets, company, dairySettings }) {
  const [docView, openDoc] = useDocument()
  const [note, setNote] = R.useState('')
  const ready = sheets.filter((sheet) => sheet.lines.length)
  function bodyFor(list) {
    return list
      .map((sheet) =>
        commodityStatementSheet({
          commodity: sheet.commodity,
          company,
          statement: M.commodityStatement(sheet.lines, statementOptions(dairySettings)),
        }),
      )
      .join('')
  }
  async function send(title, list) {
    const to = recipientEmail(company)
    const html = statementFile(title, bodyFor(list))
    const desk = window.hmcDesktop
    if (!to) {
      saveStatement(title, html)
      setNote('Saved the statement. Add a company email under Company & access to send it.')
      return
    }
    if (!desk?.emailHtml) {
      saveStatement(title, html)
      setNote(`Saved the statement. Send it from the desktop app to ${to}.`)
      return
    }
    const result = await desk.emailHtml({ to, subject: title, bodyText: `${title} is attached.`, html, filename: fileName(title) })
    setNote(result?.message || `Opened a mail draft to ${to}.`)
  }
  if (!ready.length) return null
  const together = [{ commodity: ready.length > 1 ? 'all' : ready[0].commodity, lines: ready.flatMap((sheet) => sheet.lines) }]
  const togetherTitle = ready.length > 1 ? 'Commodity statement — all commodities' : `Commodity statement — ${M.commodityLabel(ready[0].commodity)}`
  const separateTitle = 'Commodity statements'
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">Commodity statement</h2>
      <p className="muted">Same sheet layout as a grower settlement. Shrink and interest use the feed shrink and annual interest rate from Dairy settings. Print saves a PDF, Save downloads the sheet, and Send opens a mail draft.</p>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={() => openDoc(togetherTitle, bodyFor(together), 'settlement')}>
          {ready.length > 1 ? 'Print all together' : 'Print statement'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => saveStatement(togetherTitle, statementFile(togetherTitle, bodyFor(together)))}>
          {ready.length > 1 ? 'Save all together' : 'Save'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => void send(togetherTitle, together)}>
          {ready.length > 1 ? 'Send all together' : 'Send'}
        </button>
        {ready.length > 1 ? (
          <button type="button" className="btn btn-primary" onClick={() => openDoc(separateTitle, bodyFor(ready), 'settlement')}>
            Print each commodity
          </button>
        ) : null}
        {ready.length > 1 ? (
          <button type="button" className="btn btn-secondary" onClick={() => saveStatement(separateTitle, statementFile(separateTitle, bodyFor(ready)))}>
            Save each commodity
          </button>
        ) : null}
        {ready.length > 1 ? (
          <button type="button" className="btn btn-secondary" onClick={() => void send(separateTitle, ready)}>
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

function hmcSummary(loads) {
  const list = loads || []
  const tons = list.reduce((sum, l) => sum + M.num(l.deliveredTons), 0)
  const withMoisture = list.filter((l) => Number.isFinite(Number(l.moisturePct ?? l.testedMoisture)) && M.num(l.deliveredTons) > 0)
  const mTons = withMoisture.reduce((sum, l) => sum + M.num(l.deliveredTons), 0)
  const moisture = mTons > 0 ? withMoisture.reduce((sum, l) => sum + Number(l.moisturePct ?? l.testedMoisture) * M.num(l.deliveredTons), 0) / mTons : null
  const days = new Set(list.map((l) => String(l.date || l.receivedAt || '').slice(0, 10)).filter(Boolean))
  return { loads: list.length, wetTons: tons, avgMoisturePct: moisture, days: days.size }
}

function AllAnalytics() {
  const s = useCass()
  const hmcLoads = D.useStore((st) => st.loads)
  const growers = D.useStore((st) => st.growers)
  const company = D.useStore((st) => st.companyProfile)
  const dairySettings = D.useStore((st) => st.dairySettings)
  const truckUnits = D.useStore((st) => st.truckUnits)
  const rows = R.useMemo(
    () =>
      M.CASS_IDS.map((id) => {
        const { lines } = M.presentHarvest({
          commodity: id,
          harvest: s.harvests[id],
          program: programFor(s, id),
          pricing: s.pricing[id],
          contracts: s.contracts,
          growers,
          fields: s.fields,
          truckUnits,
        })
        return { id, lines, t: M.summarize(lines) }
      }),
    [s, growers, truckUnits],
  )
  const hmc = hmcSummary(hmcLoads)
  const cassTotals = rows.reduce(
    (acc, r) => {
      acc.loads += r.t.loads
      acc.wetTons += r.t.wetTons
      acc.payTons += r.t.payTons
      acc.allIn += r.t.allIn
      acc.grower += r.t.growerTotal
      acc.chopping += r.t.chopping
      acc.otherWork += r.t.swathing + r.t.merging + r.t.other
      acc.trucking += r.t.trucking + r.t.fuelSurcharge
      acc.pgcil += r.t.pgcil
      return acc
    },
    { loads: 0, wetTons: 0, payTons: 0, allIn: 0, grower: 0, chopping: 0, otherWork: 0, trucking: 0, pgcil: 0 },
  )
  return (
    <Fragment>
      <Results
        cells={[
          ['Loads, every commodity', String(cassTotals.loads + hmc.loads)],
          ['Delivered tons', fmtTons(cassTotals.wetTons + hmc.wetTons)],
          ['HMC delivered tons', fmtTons(hmc.wetTons)],
          ['Silage pay tons', fmtTons(cassTotals.payTons)],
          ['Silage grower $', fmtMoney(cassTotals.grower)],
          ['Silage chopping $', fmtMoney(cassTotals.chopping)],
          ['Silage trucking $', fmtMoney(cassTotals.trucking)],
          ['Silage all-in $', fmtMoney(cassTotals.allIn)],
        ]}
      />
      <StatementActions sheets={rows.map((row) => ({ commodity: row.id, lines: row.lines }))} company={company} dairySettings={dairySettings} />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Every commodity together</h2>
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Commodity</th>
                <th>Loads</th>
                <th>Days</th>
                <th>Delivered (wet) tons</th>
                <th>Pay tons</th>
                <th>Avg moisture</th>
                <th>Grower $</th>
                <th>Chopping $</th>
                <th>Other work $</th>
                <th>Trucking $</th>
                <th>PGCIL $</th>
                <th>All-in $ / pay ton</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>High Moisture Corn</td>
                <td>{hmc.loads}</td>
                <td>{hmc.days}</td>
                <td>{fmtTons(hmc.wetTons)}</td>
                <td className="muted">HMC view</td>
                <td>{fmtPct(hmc.avgMoisturePct)}</td>
                <td className="muted" colSpan={6}>
                  Pick High Moisture Corn above for HMC pricing, PGCIL, and payouts.
                </td>
              </tr>
              {rows.map(({ id, t }) => (
                <tr key={id}>
                  <td>{M.commodityLabel(id)}</td>
                  <td>{t.loads}</td>
                  <td>{t.days}</td>
                  <td>{fmtTons(t.wetTons)}</td>
                  <td>{fmtTons(t.payTons)}</td>
                  <td>{fmtPct(t.avgMoisturePct)}</td>
                  <td>{fmtMoney(t.growerTotal)}</td>
                  <td>{fmtMoney(t.chopping)}</td>
                  <td>{fmtMoney(t.swathing + t.merging + t.other)}</td>
                  <td>{fmtMoney(t.trucking + t.fuelSurcharge)}</td>
                  <td>{fmtMoney(t.pgcil)}</td>
                  <td>{fmtMoney(t.perPayTon)}</td>
                </tr>
              ))}
              <tr>
                <td><strong>Total</strong></td>
                <td><strong>{cassTotals.loads + hmc.loads}</strong></td>
                <td />
                <td><strong>{fmtTons(cassTotals.wetTons + hmc.wetTons)}</strong></td>
                <td><strong>{fmtTons(cassTotals.payTons)}</strong></td>
                <td />
                <td><strong>{fmtMoney(cassTotals.grower)}</strong></td>
                <td><strong>{fmtMoney(cassTotals.chopping)}</strong></td>
                <td><strong>{fmtMoney(cassTotals.otherWork)}</strong></td>
                <td><strong>{fmtMoney(cassTotals.trucking)}</strong></td>
                <td><strong>{fmtMoney(cassTotals.pgcil)}</strong></td>
                <td><strong>{fmtMoney(cassTotals.payTons > 0 ? cassTotals.allIn / cassTotals.payTons : null)}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </Fragment>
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
        Hmc ? <Hmc /> : null
      ) : (
        <Fragment>
          <Header kicker="Dairy analytics" title={commodity === 'all' ? 'Dairy Analytics — all commodities' : `Dairy Analytics — ${M.commodityLabel(commodity)}`} />
          {commodity === 'all' ? <AllAnalytics /> : <CommodityAnalytics commodity={commodity} />}
        </Fragment>
      )}
    </div>
  )
}
