import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { Header, fmtTons, fmtWhen } from './ui.jsx'
import Entry from './harvestDayEntry.cjs'
import Scale from './scaleImport.cjs'
import Commodities from './commodities.cjs'
import Sheet from '../../electron/sheetFile.cjs'
import { MissingInfo } from './missingInfo.jsx'
import { openLoads, scrollToList, takeMissingInfoFocus } from './openLoads.js'

const SHOWN = 200
const EMPTY = { file: null, choices: {}, skipped: new Set(), saved: null }

/** The open file outlives the screen, so leaving and coming back does not lose it. */
let kept = EMPTY

const pounds = (value) => (value == null ? '—' : Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 }))
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/** Ask before leaving Scale Import, or closing the window, with loads that are not saved. */
function useUnsavedGuard(name) {
  R.useEffect(() => {
    if (!name) return undefined
    const real = D.useStore.getState().setScreen
    const guarded = (screen) => {
      if (screen === 'import' || window.confirm(`The loads in ${name} are not saved yet. Leave without saving them?`)) real(screen)
    }
    const hold = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    D.useStore.setState({ setScreen: guarded })
    window.addEventListener('beforeunload', hold)
    return () => {
      D.useStore.setState({ setScreen: real })
      window.removeEventListener('beforeunload', hold)
    }
  }, [name])
}

/** A checkbox that also shows "some". */
function Pick({ all, some, label, onChange, ...rest }) {
  return <input type="checkbox" aria-label={label} checked={all} ref={(node) => { if (node) node.indeterminate = !all && some }} onChange={(e) => onChange(e.target.checked)} {...rest} />
}

function resultLines(id, result) {
  const count = (n, words) => (n ? [`${n.toLocaleString('en-US')} ${words}`] : [])
  const listed = Commodities.commodityById(id).cass
  return [
    ...count(result.added, listed ? 'new' : 'new on the waiting list'),
    ...count(result.updated, listed ? 'already on the list, updated' : 'already on the waiting list, updated'),
    ...count(result.filled, 'filled in tons on a saved load'),
    ...count(result.kept, 'already had different tons, kept as they are'),
    ...count(result.settled, 'settled, not changed'),
    ...count(result.elsewhere, `left in ${(result.elsewhereIn || []).map((other) => M.commodityLabel(other)).join(', ')}, where an earlier import put them`),
  ]
}

function createdLine(created) {
  const companies = created?.companies?.length || 0
  const units = created?.units?.length || 0
  if (!companies && !units) return ''
  const parts = []
  if (companies) parts.push(`${companies.toLocaleString('en-US')} new hauler ${companies === 1 ? 'company' : 'companies'}`)
  if (units) parts.push(`${units.toLocaleString('en-US')} new ${units === 1 ? 'truck' : 'trucks'}`)
  return `Created ${parts.join(' and ')} from the file.`
}

function Saved({ saved }) {
  const box = R.useRef(null)
  R.useEffect(() => scrollToList(box.current), [])
  const rows = Object.entries(saved.results)
  const total = rows.reduce((sum, [, result]) => sum + result.added + result.updated + (result.filled || 0), 0)
  const profiles = createdLine(saved.created)
  return (
    <section ref={box} className="panel panel-pad" data-import-result="1">
      <div className="banner ok" role="status">{plural(total, 'load')} saved from {saved.name}.</div>
      {profiles ? <p className="muted" data-created-profiles="1">{profiles}</p> : null}
      <table className="data-table">
        <thead><tr><th>Commodity</th><th>Loads saved</th><th>What happened</th><th /></tr></thead>
        <tbody>
          {rows.map(([id, result]) => {
            const item = Commodities.commodityById(id)
            const onList = result.added + result.updated
            return (
              <tr key={id} data-saved-commodity={id}>
                <td><strong>{item.label}</strong></td>
                <td data-saved-count={id}>{(onList + (result.filled || 0)).toLocaleString('en-US')}</td>
                <td>{resultLines(id, result).map((line) => <div key={line}>{line}</div>)}</td>
                <td>
                  <div className="btn-row" style={{ marginTop: 0 }}>
                    {onList || !result.filled ? <button type="button" className="btn btn-secondary btn-sm" data-open-loads={id} onClick={() => openLoads(id)}>{item.cass ? `Open ${item.label} loads` : `Open ${item.short} waiting list`}</button> : null}
                    {result.filled && item.savedIn ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => openLoads(id, { saved: true })}>Open {item.short} loads in {item.savedIn.label}</button> : null}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {saved.leftOut ? <p className="muted">{plural(saved.leftOut, 'ticket')} left out: not selected, or no commodity chosen for the product.</p> : null}
    </section>
  )
}

/** Scale Import: one file, every commodity, one save. `xlsx` is the main window's SheetJS. */
export function ScaleImport({ xlsx }) {
  const cass = useCass()
  const hmcLoads = D.useStore((st) => st.loads) || []
  const [state, setState] = R.useState(kept)
  const [busy, setBusy] = R.useState(false)
  const [over, setOver] = R.useState(false)
  const [view, setView] = R.useState('all')
  const [search, setSearch] = R.useState('')
  const [shown, setShown] = R.useState(SHOWN)
  const [error, setError] = R.useState('')
  const [resume] = R.useState(takeMissingInfoFocus)
  const { file, choices, skipped, saved } = state
  const change = (patch) => {
    kept = { ...kept, ...patch }
    setState(kept)
  }

  const routed = R.useMemo(() => Scale.routeTickets(file?.tickets, choices), [file, choices])
  const chosen = R.useMemo(() => Scale.selectedTickets(routed.byCommodity, skipped), [routed, skipped])
  const onFile = R.useMemo(() => {
    const sets = {}
    for (const { id, cass: listed } of Commodities.COMMODITIES) {
      const harvest = cass.harvests[id]
      const loads = listed ? harvest.loads : [...hmcLoads, ...(harvest.held || [])]
      sets[id] = new Set((loads || []).map((load) => (listed ? String(load.ticketNumber).trim() : Scale.hmcKey(load.ticketNumber))))
    }
    return sets
  }, [cass, hmcLoads])
  const isOnFile = (ticket) => onFile[ticket.commodity].has(Commodities.commodityById(ticket.commodity).cass ? ticket.ticketNumber : Scale.hmcKey(ticket.ticketNumber))

  const groups = Object.entries(routed.byCommodity)
  const rows = groups.flatMap(([, tickets]) => tickets)
  const picked = Object.values(chosen).reduce((sum, tickets) => sum + tickets.length, 0)
  const words = search.trim().toLowerCase()
  const inView = (view === 'all' || !routed.byCommodity[view] ? rows : routed.byCommodity[view]).filter(
    (ticket) => !words || `${ticket.ticketNumber} ${ticket.customer} ${ticket.truckNumber} ${ticket.haulerName}`.toLowerCase().includes(words),
  )
  useUnsavedGuard(file && rows.length ? file.name : '')

  const pickedIn = (tickets) => tickets.filter((ticket) => !skipped.has(Scale.selectionKey(ticket))).length
  function pick(tickets, on) {
    const next = new Set(skipped)
    for (const ticket of tickets) {
      if (on) next.delete(Scale.selectionKey(ticket))
      else next.add(Scale.selectionKey(ticket))
    }
    change({ skipped: next })
  }

  async function open(source) {
    if (!source || busy) return
    if (!Sheet.isSheetFileName(source.name)) {
      setError(`${source.name} is not a CSV, XLS, or XLSX file.`)
      return
    }
    if (picked && !window.confirm(`The loads in ${file.name} are not saved yet. Open ${source.name} instead?`)) return
    setBusy(true)
    setError('')
    setView('all')
    setSearch('')
    setShown(SHOWN)
    try {
      const read = Scale.readScaleFile(xlsx, new Uint8Array(await source.arrayBuffer()))
      change({ ...EMPTY, file: { ...read, name: source.name } })
      if (!read.tickets.length) setError('No tickets with weights were found in this file.')
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The scale file could not be read.')
    } finally {
      setBusy(false)
    }
  }

  function save() {
    const store = D.useStore.getState()
    const created = Scale.ensureScaleHaulers(Object.values(chosen).flat(), {
      companies: store.truckingCompanies,
      units: store.truckUnits,
      addCompany: store.addTruckingCompany,
      addUnit: store.addTruckUnit,
      updateUnit: store.updateTruckUnit,
    })
    const fresh = D.useStore.getState()
    let out = { results: {}, fill: [] }
    updateCass((draft) => {
      out = Scale.saveTickets(draft, chosen, {
        hmcLoads: fresh.loads,
        growers: fresh.growers,
        companies: fresh.truckingCompanies,
        units: fresh.truckUnits,
        newId,
        whenText: fmtWhen,
        fileName: file.name,
      })
      Entry.settleProvisional(draft, { growers: fresh.growers })
    })
    if (out.fill.length) fresh.applyScaleTons(out.fill)
    change({ ...EMPTY, saved: { name: file.name, results: out.results, created, leftOut: file.tickets.length - picked } })
  }

  const drop = {
    onDragOver: (event) => {
      event.preventDefault()
      setOver(true)
    },
    onDragLeave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOver(false)
    },
    onDrop: (event) => {
      event.preventDefault()
      setOver(false)
      void open(event.dataTransfer.files?.[0])
    },
  }

  return (
    <div className="page cass-page" {...drop}>
      <Header
        kicker="Scale computer"
        title="Scale Import"
        lead="Open one file from the scale with every commodity in it, check the loads, and save them all at once. Each load goes to its own commodity’s loads."
      />
      <section className={`panel panel-pad scale-drop${over ? ' is-over' : ''}`} data-scale-drop="1">
        <h2 className="section-title">{file ? file.name : 'Choose scale file'}</h2>
        <p className="muted">
          Drop a CSV, XLS, or XLSX file here, or choose one. It can have ticket time, ticket number, truck, hauler, customer, field, product, gross, tare, net, and tons.
        </p>
        <div className="btn-row">
          <label className={`btn ${file ? 'btn-secondary' : 'btn-primary'}`} style={{ cursor: 'pointer' }}>
            {busy ? 'Reading…' : file ? 'Choose another file' : 'Choose scale file'}
            <input
              type="file"
              accept={Sheet.SHEET_ACCEPT}
              hidden
              disabled={busy}
              onChange={(e) => {
                const source = e.target.files?.[0]
                e.target.value = ''
                void open(source)
              }}
            />
          </label>
        </div>
        {error ? <div className="banner bad" role="alert" style={{ marginTop: 16 }}>{error}</div> : null}
        {(file?.warnings || []).map((note) => <div key={note} className="banner warn" style={{ marginTop: 8 }}>{note}</div>)}
      </section>

      {saved ? <Saved saved={saved} /> : null}
      {file ? null : <MissingInfo key={saved ? 'saved' : 'later'} startOpen={Boolean(saved) || resume} scrollTo={resume && !saved} />}

      {routed.unmatched.length ? (
        <section className="panel panel-pad" data-unmatched-products="1">
          <h2 className="section-title">Products that do not name a commodity</h2>
          <p className="muted">Check where these tickets go, and change any that are wrong. Leave out feed, bedding, and other tickets that are not harvest loads.</p>
          <table className="data-table">
            <thead>
              <tr><th>Product on the scale file</th><th>Tickets</th><th>Goes to</th></tr>
            </thead>
            <tbody>
              {routed.unmatched.map((row) => {
                const name = `${row.product}${row.stated ? `, customer says ${M.commodityLabel(row.stated)}` : ''}`
                return (
                  <tr key={row.key}>
                    <td>{name}</td>
                    <td>{row.count.toLocaleString('en-US')}</td>
                    <td>
                      <select aria-label={`Commodity for ${name}`} value={row.commodity} onChange={(e) => change({ choices: { ...choices, [row.key]: e.target.value } })}>
                        <option value="">Leave out</option>
                        {M.COMMODITIES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                      </select>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      {rows.length ? (
        <Fragment>
          <section className="panel panel-pad" data-commodity-totals="1">
            <h2 className="section-title">{plural(rows.length, 'load')} by commodity</h2>
            <table className="data-table">
              <thead>
                <tr>
                  <th><Pick all={picked === rows.length} some={picked > 0} label="Select all loads" data-select-all="1" onChange={(on) => pick(rows, on)} /></th>
                  <th>Commodity</th><th>Selected</th><th>Tons</th><th>Already on file</th><th>New</th>
                </tr>
              </thead>
              <tbody>
                {groups.map(([id, tickets]) => {
                  const known = tickets.filter(isOnFile).length
                  const some = pickedIn(tickets)
                  return (
                    <tr key={id}>
                      <td><Pick all={some === tickets.length} some={some > 0} label={`Select all ${M.commodityLabel(id)} loads`} data-select-commodity={id} onChange={(on) => pick(tickets, on)} /></td>
                      <td>{M.commodityLabel(id)}</td>
                      <td>{some.toLocaleString('en-US')} of {tickets.length.toLocaleString('en-US')}</td>
                      <td>{fmtTons((chosen[id] || []).reduce((sum, ticket) => sum + ticket.tons, 0))}</td>
                      <td>{known.toLocaleString('en-US')}</td>
                      <td>{(tickets.length - known).toLocaleString('en-US')}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>

          <section className="panel panel-pad">
            <div className="cass-toolbar">
              <div className="btn-row" style={{ marginTop: 0 }}>
                {[['all', 'All'], ...groups.map(([id]) => [id, M.commodityLabel(id)])].map(([id, label]) => (
                  <button key={id} type="button" className={`chip${view === id ? ' is-active' : ''}`} onClick={() => { setView(id); setShown(SHOWN) }}>{label}</button>
                ))}
              </div>
              <div className="field" style={{ minWidth: 240 }}>
                <label>Ticket, customer, truck, or hauler</label>
                <input type="search" value={search} placeholder="Filter" onChange={(e) => { setSearch(e.target.value); setShown(SHOWN) }} />
              </div>
            </div>
            <div className="dairy-table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th><Pick all={inView.length > 0 && pickedIn(inView) === inView.length} some={pickedIn(inView) > 0} label="Select the loads in this list" onChange={(on) => pick(inView, on)} /></th>
                    {['Ticket time', 'Ticket', 'Truck', 'Hauler', 'Customer', 'Product', 'Commodity', 'Gross', 'Tare', 'Net', 'Tons', 'On file?'].map((name) => <th key={name}>{name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {inView.slice(0, shown).map((ticket) => (
                    <tr key={Scale.selectionKey(ticket)}>
                      <td><Pick all={!skipped.has(Scale.selectionKey(ticket))} label={`Select ticket ${ticket.ticketNumber}`} onChange={(on) => pick([ticket], on)} /></td>
                      <td>{fmtWhen(ticket.arrivedAt)}</td>
                      <td>{ticket.ticketNumber}</td>
                      <td>{ticket.truckNumber || '—'}</td>
                      <td>{ticket.haulerName || '—'}</td>
                      <td>{ticket.customer || '—'}{ticket.fieldName ? <div className="muted">{ticket.fieldName}</div> : null}</td>
                      <td>{ticket.product || '—'}</td>
                      <td>{M.commodityLabel(ticket.commodity)}</td>
                      <td>{pounds(ticket.grossLb)}</td>
                      <td>{pounds(ticket.tareLb)}</td>
                      <td>{pounds(ticket.netLb)}</td>
                      <td>
                        {fmtTons(ticket.tons, 3)}
                        {ticket.tonsConvertedFromLb ? <div className="muted">from {pounds(ticket.tonsConvertedFromLb)} lb</div> : null}
                      </td>
                      <td>{isOnFile(ticket) ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {inView.length > shown ? (
              <div className="btn-row">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShown(shown + SHOWN)}>Show more</button>
                <span className="muted">Showing {shown.toLocaleString('en-US')} of {plural(inView.length, 'load')}.</span>
              </div>
            ) : null}
          </section>

          <div className="scale-save" data-scale-save="1">
            <div>
              <strong>{picked.toLocaleString('en-US')} of {plural(rows.length, 'load')} selected</strong>
              <div>Nothing is saved until you click Save.</div>
            </div>
            <button type="button" className="btn btn-primary" data-save-all="1" disabled={!picked} onClick={save}>
              Save {plural(picked, 'load')}
            </button>
          </div>
        </Fragment>
      ) : null}
    </div>
  )
}
