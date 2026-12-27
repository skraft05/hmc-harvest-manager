import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { Header, fmtTons, fmtWhen } from './ui.jsx'
import { saveStep, UndoButton } from './undo.jsx'
import Entry from './harvestDayEntry.cjs'
import Scale from './scaleImport.cjs'
import Commodities from './commodities.cjs'
import Identity from './loadIdentity.cjs'
import Sheet from '../../electron/sheetFile.cjs'
import Haulers from './scaleHaulers.cjs'
import { createScaleProfiles, PossibleDuplicates } from './scaleHaulers.jsx'
import { MissingInfo } from './missingInfo.jsx'
import { openLoads, scrollToList, takeMissingInfoFocus } from './openLoads.js'

const SHOWN = 200
const EMPTY = { file: null, choices: {}, skipped: new Set(), saved: null, place: '', answers: {}, weightChoices: {} }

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
    ...(result.renamed?.length ? [`Saved apart from another load with the number: ${result.renamed.slice(0, 5).join(', ')}${result.renamed.length > 5 ? ` and ${result.renamed.length - 5} more` : ''}`] : []),
    ...count(result.older, 'already on file from before a correction, not changed'),
    ...count(result.elsewhere, `left in ${(result.elsewhereIn || []).map((other) => M.commodityLabel(other)).join(', ')}, where an earlier import put them`),
  ]
}

function Saved({ saved, onUndone }) {
  const box = R.useRef(null)
  R.useEffect(() => scrollToList(box.current), [])
  const rows = Object.entries(saved.results)
  const total = rows.reduce((sum, [, result]) => sum + result.added + result.updated + (result.filled || 0), 0)
  return (
    <section ref={box} className="panel panel-pad" data-import-result="1">
      <div className="banner ok" role="status">{plural(total, 'load')} saved from {saved.name}.</div>
      {saved.profiles ? <div className="banner ok" data-created-profiles="1">{saved.profiles} They are on the loads now. Add each company’s contact, phone, and address under CPHT.</div> : null}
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
      <UndoButton undo={saved.undo} label="Undo this import" doneText={`Import of ${saved.name} undone. The loads are as they were before it.`} onDone={onUndone} />
      {saved.undoProblem ? <div className="banner bad" role="alert">{saved.undoProblem}</div> : null}
      {saved.leftOut ? <p className="muted">{plural(saved.leftOut, 'ticket')} left out: not selected, or no commodity chosen for the product.</p> : null}
      {saved.repeats ? <p className="muted">{plural(saved.repeats, 'row')} repeated another row exactly and counted once.</p> : null}
    </section>
  )
}

const NAMES = { farm: 'Farm', date: 'Date', weight: 'Weight', commodity: 'Commodity' }

/** A ticket whose number another load has: both side by side, and the two answers. */
function Conflict({ item, onAnswer, onLeaveOut }) {
  const { ticket, others } = item
  const cell = (load, name, shown) => <td key={load.ref} className={load.differs.includes(name) ? 'is-different' : ''}>{shown || '—'}</td>
  const several = others.length > 1
  const rows = [
    ['location', 'Location', item.location || 'Not recorded', (load) => load.location || 'Not recorded'],
    ['farm', NAMES.farm, ticket.customer, (load) => load.customer || load.grower],
    ['date', NAMES.date, fmtWhen(ticket.arrivedAt), (load) => (load.at ? fmtWhen(load.at) : '')],
    ['weight', NAMES.weight, `${fmtTons(ticket.tons, 3)} tons`, (load) => (load.tons ? `${fmtTons(load.tons, 3)} tons` : '')],
    ['commodity', NAMES.commodity, M.commodityLabel(ticket.commodity), (load) => M.commodityLabel(load.commodity)],
    ['truck', 'Truck', ticket.truckNumber, (load) => load.truck],
  ]
  const every = (name) => others.some((load) => load.differs.includes(name))
  return (
    <div className="ticket-conflict" data-ticket-conflict={item.number}>
      <h3 className="cass-subhead">Ticket {item.number}: different {[...new Set(others.flatMap((load) => load.differs))].map((name) => NAMES[name].toLowerCase()).join(', ')}</h3>
      <table className="data-table">
        <thead>
          <tr><th /><th>In this file</th>{others.map((load) => <th key={load.ref}>{load.inFile ? 'Earlier in this file' : 'Already saved'}{several || load.label !== item.number ? ` as ${load.label}` : ''}{load.settled ? ' (settled)' : ''}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(([name, title, here, there]) => (
            <tr key={name}>
              <th scope="row">{title}</th>
              <td className={every(name) ? 'is-different' : ''}>{here || '—'}</td>
              {others.map((load) => cell(load, name, there(load)))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="btn-row">
        {others.map((load) => (
          <button key={load.ref} type="button" className="btn btn-secondary" data-answer="same" onClick={() => onAnswer(load.ref)}>
            {load.settled ? 'Same load, keep as settled' : 'Same load, corrected'}{several ? ` (${load.label})` : ''}
          </button>
        ))}
        <button type="button" className="btn btn-secondary" data-answer="different" onClick={() => onAnswer('different')}>Different load (scale numbering restarted)</button>
        <button type="button" className="btn btn-secondary" onClick={onLeaveOut}>Leave out this ticket</button>
      </div>
    </div>
  )
}

/** A ticket whose weights and typed tons disagree: show both and ask which to use. */
function WeightMismatch({ ticket, onChoose, onLeaveOut }) {
  return (
    <div className="ticket-conflict" data-weight-mismatch={ticket.ticketNumber}>
      <h3 className="cass-subhead">Ticket {ticket.ticketNumber}: weights and typed tons do not match</h3>
      <table className="data-table">
        <thead>
          <tr><th>Customer</th><th>Product</th><th>Gross / Tare / Net (lb)</th><th>From weights</th><th>Typed tons</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>{ticket.customer || '—'}</td>
            <td>{ticket.product || '—'}</td>
            <td>{pounds(ticket.grossLb)} / {pounds(ticket.tareLb)} / {pounds(ticket.netLb)}</td>
            <td className="is-different"><strong>{fmtTons(ticket.weightTons, 3)} tons</strong></td>
            <td className="is-different"><strong>{fmtTons(ticket.tons, 3)} tons</strong></td>
          </tr>
        </tbody>
      </table>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" data-weight-choice="weights" onClick={() => onChoose('weights')}>
          Use {fmtTons(ticket.weightTons, 3)} tons (from weights)
        </button>
        <button type="button" className="btn btn-secondary" data-weight-choice="typed" onClick={() => onChoose('typed')}>
          Use {fmtTons(ticket.tons, 3)} tons (typed)
        </button>
        <button type="button" className="btn btn-secondary" onClick={onLeaveOut}>Leave out this ticket</button>
      </div>
    </div>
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
  const growers = D.useStore((st) => st.growers) || []
  const { file, choices, skipped, saved, answers, weightChoices } = state
  const change = (patch) => {
    kept = { ...kept, ...patch }
    setState(kept)
  }

  const routed = R.useMemo(() => Scale.routeTickets(file?.tickets, choices), [file, choices])
  const resolvedByCommodity = R.useMemo(() => Scale.resolveWeightChoices(routed.byCommodity, weightChoices), [routed, weightChoices])
  const chosen = R.useMemo(() => Scale.selectedTickets(resolvedByCommodity, skipped), [resolvedByCommodity, skipped])
  const mismatches = R.useMemo(() => Scale.weightMismatches(chosen), [chosen])
  const places = R.useMemo(() => Identity.locationsOf(cass), [cass])
  const asksPlace = Boolean(file) && Identity.asksLocation(cass, file.tickets)
  const guessed = R.useMemo(() => (file ? Identity.locationOfFile(cass, file.tickets, { hmcLoads, growers }) : ''), [cass, file, hmcLoads, growers])
  const place = (asksPlace && state.place) || guessed
  const known = { hmcLoads, growers, place, answers }
  const all = R.useMemo(() => Identity.planTickets(cass, resolvedByCommodity, known), [cass, resolvedByCommodity, hmcLoads, growers, place, answers])
  const plan = R.useMemo(() => (skipped.size ? Identity.planTickets(cass, chosen, known) : all), [all, chosen])
  const needsPlace = asksPlace && !place
  const conflicts = needsPlace ? [] : plan.conflicts
  const answerEach = (answer) => change({ answers: Identity.answerAll(cass, chosen, known, answer) })
  const isOnFile = (ticket) => all.onFile.has(ticket)

  const groups = Object.entries(resolvedByCommodity)
  const rows = groups.flatMap(([, tickets]) => tickets)
  const picked = Object.values(chosen).reduce((sum, tickets) => sum + tickets.length, 0)
  const words = search.trim().toLowerCase()
  const inView = (view === 'all' || !resolvedByCommodity[view] ? rows : resolvedByCommodity[view]).filter(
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
    let out = { results: {}, fill: [], saved: new Set() }
    let profiles = ''
    const kept = saveStep(() => {
      updateCass((draft) => {
        out = Scale.saveTickets(draft, chosen, { hmcLoads: store.loads, growers: store.growers, newId, whenText: fmtWhen, fileName: file.name, place, answers, weightChoices })
        Entry.settleProvisional(draft, { growers: store.growers })
      })
      if (out.fill.length) store.applyScaleTons(out.fill)
      const corrected = Scale.correctedLoads(D.useStore.getState().loads, out)
      if (corrected !== D.useStore.getState().loads) D.useStore.setState({ loads: corrected })
      profiles = Haulers.createdText(createScaleProfiles(out.saved, out.hmcTickets))
    })
    setError(kept.ok ? '' : kept.message)
    if (!kept.ok) return
    change({ ...EMPTY, saved: { undo: kept.undo, name: file.name, results: out.results, profiles, leftOut: file.tickets.length - routed.repeats - picked, repeats: routed.repeats } })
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
          Drop a CSV, XLS, or XLSX file here, or choose one. It can have ticket time, ticket number, truck, hauler, customer, field, location, product, gross, tare, net, and tons.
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

      {asksPlace ? (
        <section className="panel panel-pad" data-scale-place="1">
          <h2 className="section-title">Which location is this file from?</h2>
          <p className="muted">{guessed && !state.place ? 'Loads from this file are already saved from this location.' : 'Two locations can use the same ticket number, and the file does not say where it was weighed.'}</p>
          <div className="field" style={{ maxWidth: 360 }}>
            <label htmlFor="scale-place">Location</label>
            <select id="scale-place" value={place} onChange={(e) => change({ place: e.target.value, answers: {} })}>
              <option value="">Choose a location</option>
              {places.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
        </section>
      ) : null}
      {saved ? <Saved saved={saved} onUndone={(text, ok) => change(ok ? { ...EMPTY, undone: text } : { saved: { ...saved, undo: null, undoProblem: text } })} /> : null}
      {state.undone ? <section className="panel panel-pad"><div className="banner ok" role="status" data-import-undone="1">{state.undone}</div></section> : null}
      {file ? null : <PossibleDuplicates />}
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

      {mismatches.length ? (
        <section className="panel panel-pad" data-weight-mismatches={mismatches.length}>
          <h2 className="section-title">{mismatches.length === 1 ? 'A ticket’s tons do not match its weights' : `${mismatches.length.toLocaleString('en-US')} tickets have tons that do not match their weights`}</h2>
          <p className="muted">Check the scale weights and the typed tons below, and pick which one to save before importing.</p>
          {mismatches.slice(0, 25).map((ticket) => (
            <WeightMismatch
              key={Scale.selectionKey(ticket)}
              ticket={ticket}
              onChoose={(choice) => change({ weightChoices: { ...weightChoices, [Scale.selectionKey(ticket)]: choice } })}
              onLeaveOut={() => pick([ticket], false)}
            />
          ))}
          {mismatches.length > 25 ? <p className="muted">Showing 25 of {mismatches.length.toLocaleString('en-US')}.</p> : null}
        </section>
      ) : null}

      {conflicts.length ? (
        <section className="panel panel-pad" data-ticket-conflicts={conflicts.length}>
          <h2 className="section-title">{conflicts.length === 1 ? 'A ticket number is used twice' : `${conflicts.length.toLocaleString('en-US')} ticket numbers are used twice`}</h2>
          <p className="muted">Compare the loads and say what each one is. A corrected load takes this file’s values. A different load is saved as its own load and shares no grower, contract, or moisture with the other.</p>
          {conflicts.length > 1 ? (
            <div className="btn-row">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => answerEach('same')}>All are the same loads, corrected</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => answerEach('different')}>All are different loads (scale numbering restarted)</button>
            </div>
          ) : null}
          {conflicts.slice(0, 25).map((item) => (
            <Conflict key={item.key} item={item} onAnswer={(answer) => change({ answers: { ...answers, [item.key]: answer } })} onLeaveOut={() => pick([item.ticket], false)} />
          ))}
          {conflicts.length > 25 ? <p className="muted">Showing 25 of {conflicts.length.toLocaleString('en-US')}.</p> : null}
        </section>
      ) : null}
      {rows.length && Object.keys(answers).length ? (
        <div className="btn-row" data-ticket-answers="1">
          <span className="muted">{plural(Object.keys(answers).length, 'repeated ticket number')} answered.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ answers: {} })}>Start the answers over</button>
        </div>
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
                        {ticket.weightMismatch ? <div className="muted">weights say {fmtTons(ticket.weightTons, 3)}</div> : null}
                        {ticket.tonsConvertedFromLb ? <div className="muted">from {pounds(ticket.tonsConvertedFromLb)} lb</div> : null}
                      </td>
                      <td>{needsPlace ? '—' : all.asked.has(ticket) ? 'Number used' : isOnFile(ticket) ? 'Yes' : 'No'}</td>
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
              {error ? <div className="banner bad" role="alert" data-save-error="1">{error}</div> : null}
              <strong>{picked.toLocaleString('en-US')} of {plural(rows.length, 'load')} selected</strong>
              <div>{needsPlace ? 'Choose the location of this file first.' : mismatches.length ? `${plural(mismatches.length, 'ticket')} with mismatched weights to review above first.` : conflicts.length ? `${plural(conflicts.length, 'repeated ticket number')} to answer above first.` : 'Nothing is saved until you click Save.'}</div>
            </div>
            <button type="button" className="btn btn-primary" data-save-all="1" disabled={!picked || needsPlace || mismatches.length > 0 || conflicts.length > 0} onClick={save}>
              Save {plural(picked, 'load')}
            </button>
          </div>
        </Fragment>
      ) : null}
    </div>
  )
}
