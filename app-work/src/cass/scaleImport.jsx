import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, M } from './store.js'
import { Header, fmtTons, fmtWhen } from './ui.jsx'
import { linkScaleHaulers } from './scaleHaulers.js'
import Entry from './harvestDayEntry.cjs'
import Scale from './scaleImport.cjs'

const SHOWN = 200

const pounds = (value) => (value == null ? '—' : Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 }))
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/** Scale Import: one file, every commodity. `xlsx` is the main window's SheetJS. */
export function ScaleImport({ xlsx }) {
  const cass = useCass()
  const hmcLoads = D.useStore((st) => st.loads)
  const growers = D.useStore((st) => st.growers)
  const setScreen = D.useStore((st) => st.setScreen)
  const [busy, setBusy] = R.useState(false)
  const [file, setFile] = R.useState(null)
  const [choices, setChoices] = R.useState({})
  const [view, setView] = R.useState('all')
  const [error, setError] = R.useState('')
  const [done, setDone] = R.useState([])

  const routed = R.useMemo(() => Scale.routeTickets(file?.tickets, choices), [file, choices])
  const onFile = R.useMemo(() => {
    const sets = { hmc: new Set((hmcLoads || []).map((load) => String(load.ticketNumber).trim())) }
    for (const id of M.CASS_IDS) sets[id] = new Set((cass.harvests[id].loads || []).map((load) => String(load.ticketNumber).trim()))
    return sets
  }, [cass, hmcLoads])
  const groups = Object.entries(routed.byCommodity)
  const rows = groups.flatMap(([, tickets]) => tickets)
  const shown = view === 'all' || !routed.byCommodity[view] ? rows : routed.byCommodity[view]
  const waiting = routed.unmatched.filter((row) => !row.commodity).reduce((sum, row) => sum + row.count, 0)

  async function choose(picked) {
    if (!picked) return
    setBusy(true)
    setError('')
    setDone([])
    setFile(null)
    setChoices({})
    setView('all')
    try {
      const read = Scale.readScaleFile(xlsx, await picked.arrayBuffer())
      setFile({ ...read, name: picked.name })
      if (!read.tickets.length) setError('No tickets with weights were found in this file.')
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Scale import failed')
    } finally {
      setBusy(false)
    }
  }

  function importAll() {
    const notes = []
    const hmc = routed.byCommodity.hmc
    if (hmc) notes.push(Scale.hmcText(D.useStore.getState().applyScaleTons(Scale.hmcTonRows(hmc)), hmc.length))
    let results = {}
    updateCass((draft) => {
      results = Scale.importCass(draft, routed.byCommodity, { whenText: fmtWhen, fileName: file.name })
      if (results.dry_corn) Entry.settleProvisional(draft, { growers })
    })
    for (const [id, result] of Object.entries(results)) notes.push(Scale.resultText(id, result))
    linkScaleHaulers(Object.values(results).flatMap((result) => result.loads))
    if (waiting) notes.push(`${plural(waiting, 'ticket')} left out: no commodity chosen for the product.`)
    setDone(notes)
  }

  function openLoads(id) {
    if (M.CASS_SCREEN_IDS.includes(id)) {
      updateCass((draft) => {
        draft.commodity = id
      })
      setScreen('cass')
    } else setScreen('harvest')
  }

  return (
    <div className="page cass-page">
      <Header
        kicker="Scale computer"
        title="Scale Import"
        lead="Import one file from the scale with every commodity in it. Each load goes to the commodity its product names."
      />
      <section className="panel panel-pad">
        <h2 className="section-title">Choose scale file</h2>
        <p className="muted">
          Accepts <code>.xls</code> / <code>.xlsx</code> with ticket time, ticket number, truck, hauler, customer, product, gross, tare, net, and tons. HMC tickets fill tons on the Harvest Day loads with the same ticket number. {M.CASS_IDS.map((id) => M.commodityLabel(id)).join(', ')} tickets are added to their own load lists.
        </p>
        <div className="btn-row">
          <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
            {busy ? 'Reading…' : 'Select scale XLS file'}
            <input
              type="file"
              accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              hidden
              disabled={busy}
              onChange={(e) => {
                const picked = e.target.files?.[0]
                e.target.value = ''
                void choose(picked)
              }}
            />
          </label>
          {rows.length ? (
            <button type="button" className="btn btn-accent" data-import-all="1" onClick={importAll}>
              Import {plural(rows.length, 'ticket')}
            </button>
          ) : null}
        </div>
        {error ? <div className="banner bad" style={{ marginTop: 16 }}>{error}</div> : null}
        {done.length ? (
          <div className="banner ok" style={{ marginTop: 16 }} data-import-result="1">
            {done.map((note) => <div key={note}>{note}</div>)}
          </div>
        ) : null}
        {(file?.warnings || []).map((note) => <div key={note} className="banner warn" style={{ marginTop: 8 }}>{note}</div>)}
      </section>

      {routed.unmatched.length ? (
        <section className="panel panel-pad" data-unmatched-products="1">
          <h2 className="section-title">Products that do not name a commodity</h2>
          <p className="muted">Choose where these tickets go. Leave feed, bedding, and other tickets that are not harvest loads as they are.</p>
          <table className="data-table">
            <thead>
              <tr><th>Product on the scale file</th><th>Tickets</th><th>Goes to</th></tr>
            </thead>
            <tbody>
              {routed.unmatched.map((row) => (
                <tr key={row.key}>
                  <td>{row.product}</td>
                  <td>{row.count.toLocaleString('en-US')}</td>
                  <td>
                    <select aria-label={`Commodity for ${row.product}`} value={row.commodity} onChange={(e) => setChoices({ ...choices, [row.key]: e.target.value })}>
                      <option value="">Leave out</option>
                      {M.COMMODITIES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {rows.length ? (
        <Fragment>
          <section className="panel panel-pad" data-commodity-totals="1">
            <h2 className="section-title">{plural(rows.length, 'ticket')} by commodity</h2>
            <table className="data-table">
              <thead>
                <tr><th>Commodity</th><th>Tickets</th><th>Tons</th><th>Already on file</th><th>Not on file</th><th /></tr>
              </thead>
              <tbody>
                {groups.map(([id, tickets]) => {
                  const known = tickets.filter((ticket) => onFile[id].has(ticket.ticketNumber)).length
                  return (
                    <tr key={id}>
                      <td>{M.commodityLabel(id)}</td>
                      <td>{tickets.length.toLocaleString('en-US')}</td>
                      <td>{fmtTons(tickets.reduce((sum, ticket) => sum + ticket.tons, 0))}</td>
                      <td>{known.toLocaleString('en-US')}</td>
                      <td>{(tickets.length - known).toLocaleString('en-US')}</td>
                      <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => openLoads(id)}>Open loads</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>

          <section className="panel panel-pad">
            <div className="btn-row" style={{ marginTop: 0 }}>
              {[['all', 'All'], ...groups.map(([id]) => [id, M.commodityLabel(id)])].map(([id, label]) => (
                <button key={id} type="button" className={`chip${view === id ? ' is-active' : ''}`} onClick={() => setView(id)}>{label}</button>
              ))}
            </div>
            {shown.length > SHOWN ? <p className="muted">Showing the first {SHOWN} of {plural(shown.length, 'ticket')}. All of them are imported.</p> : null}
            <div className="dairy-table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    {['Ticket time', 'Ticket', 'Truck', 'Hauler', 'Customer', 'Product', 'Commodity', 'Gross', 'Tare', 'Net', 'Tons', 'On file?'].map((name) => <th key={name}>{name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, SHOWN).map((ticket) => (
                    <tr key={`${ticket.commodity}-${ticket.ticketNumber}`}>
                      <td>{fmtWhen(ticket.arrivedAt)}</td>
                      <td>{ticket.ticketNumber}</td>
                      <td>{ticket.truckNumber || '—'}</td>
                      <td>{ticket.haulerName || '—'}</td>
                      <td>{ticket.customer || '—'}</td>
                      <td>{ticket.product || '—'}</td>
                      <td>{M.commodityLabel(ticket.commodity)}</td>
                      <td>{pounds(ticket.grossLb)}</td>
                      <td>{pounds(ticket.tareLb)}</td>
                      <td>{pounds(ticket.netLb)}</td>
                      <td>
                        {fmtTons(ticket.tons, 3)}
                        {ticket.tonsConvertedFromLb ? <div className="muted">from {pounds(ticket.tonsConvertedFromLb)} lb</div> : null}
                      </td>
                      <td>{onFile[ticket.commodity].has(ticket.ticketNumber) ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </Fragment>
      ) : null}
    </div>
  )
}
