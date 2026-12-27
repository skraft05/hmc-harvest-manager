import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { saveRecord } from './saveRecord.js'
import { saveStep, UndoButton } from './undo.jsx'
import { useCass, getCass, updateCass, M } from './store.js'
import { Header, fmtDate, NoteLine } from './ui.jsx'
import SheetFile from '../../electron/sheetFile.cjs'
import Lab from './labImport.cjs'

const SHOWN = 300
const STATUS = { save: 'Ready to save', already: 'Already saved', aside: 'Set aside', review: 'Needs a match', conflict: 'Different value on the load', settled: 'Load is settled' }

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`
const pct = (value) => (value == null ? '—' : `${value}%`)
const loadName = (load) => `${load.ticketNumber} · ${M.commodityLabel(load.commodity)}${load.at ? ` · ${fmtDate(load.at)}` : ''}${load.customer ? ` · ${load.customer}` : ''}${load.waiting ? ' · waiting for a grower' : ''}`

function ResultCells({ result }) {
  return (
    <Fragment>
      <td>{result.sampleId || '—'}{result.ticket ? <div className="muted">Ticket {result.ticket}</div> : null}</td>
      <td>{result.labNumber || '—'}<div className="muted">{result.fileName}</div></td>
      <td>{result.commodity ? M.commodityLabel(result.commodity) : result.feed || '—'}</td>
      <td>{result.sampledAt ? fmtDate(result.sampledAt) : '—'}</td>
      <td>{pct(result.moisturePct)}</td>
      <td>{result.testWeight ?? '—'}</td>
    </Fragment>
  )
}

const RESULT_HEADS = ['Sample ID', 'Lab number', 'Commodity', 'Sampled', 'Moisture', 'Bushel weight']

/** One result on the review list, with the loads it could go to. */
function ReviewRow({ item, row, reason, loads, onDone, chosen, onChoose }) {
  const [find, setFind] = R.useState('')
  const [pick, setPick] = R.useState('')
  const result = { ...item.result, key: item.key }
  const options = Lab.suggestLoads(result, loads, find)
  const load = options.find((option) => option.id === pick) || null
  const suggested = row?.suggested || []
  const found = load ? Lab.check(result, load) : null

  function match(action, done, target = load) {
    let outcome = { ok: false, message: '' }
    const kept = saveRecord(() => updateCass((draft) => {
      outcome = action(draft, result, target, { updateLoad: D.useStore.getState().updateLoad, replace: true })
    }))
    onDone(!kept.ok ? kept.message : outcome.ok ? done : outcome.message)
  }

  return (
    <tr data-lab-review={item.key}>
      <td><input type="checkbox" aria-label={`Select ${result.sampleId || result.labNumber || result.ticket}`} checked={chosen} onChange={(e) => onChoose(item.key, e.target.checked)} /></td>
      <ResultCells result={result} />
      <td style={{ minWidth: 150 }}>{reason}</td>
      <td style={{ width: 280, minWidth: 220 }}>
        {suggested.length ? (
          <div data-lab-ticket-suggested="1" style={{ marginBottom: 6 }}>
            <span className="muted">{suggested.length > 1 ? 'Could be:' : 'Is it:'}</span>
            {suggested.map((option) => (
              <button key={option.id} type="button" className="btn btn-secondary btn-sm" style={{ display: 'block', marginTop: 4 }} onClick={() => match(Lab.matchByHand, `Saved on ticket ${option.ticketNumber}.`, option)}>
                {option.ticketNumber} · {option.customer}{option.at ? ` · ${fmtDate(option.at)}` : ''}
              </button>
            ))}
          </div>
        ) : null}
        <input type="search" aria-label={`Find a load for ${result.sampleId || result.labNumber}`} placeholder="Find ticket or customer" value={find} onChange={(e) => setFind(e.target.value)} />
        <select aria-label={`Load for ${result.sampleId || result.labNumber}`} style={{ width: '100%', maxWidth: 280, marginTop: 6 }} value={load ? pick : ''} onChange={(e) => setPick(e.target.value)}>
          <option value="">{options.length ? 'Choose a load' : 'No load found'}</option>
          {options.map((option) => <option key={option.id} value={option.id}>{loadName(option)}</option>)}
        </select>
        {found?.reason ? <div className="muted">{found.reason}</div> : null}
        <div className="btn-row" style={{ marginTop: 6 }}>
          <button type="button" className="btn btn-primary btn-sm" disabled={!load || found.status === 'review'} onClick={() => match(Lab.matchByHand, `Saved on ticket ${load.ticketNumber}.`)}>
            {found?.status === 'conflict' ? 'Use lab value' : 'Match'}
          </button>
          {found?.status === 'conflict' ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => match(Lab.keepLoadValues, `Ticket ${load.ticketNumber} keeps its value.`)}>Keep load value</button>
          ) : null}
          {row?.status === 'conflict' && row.customer ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => match((draft) => Lab.replaceFieldResult(draft, result, row.customer), 'The new lab value is saved.')}>Use new value</button>
          ) : null}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => updateCass((draft) => Lab.setAside(draft, [result]))}>Set aside</button>
        </div>
      </td>
    </tr>
  )
}

/** Field names the scale spells another way. A person picks or confirms each once, then it is remembered. */
function FieldNames({ rows, loads, names }) {
  const groups = new Map()
  const picked = new Map()
  for (const row of rows) {
    const key = Lab.nameKey(row.result)
    if (row.status === 'review' && row.field) groups.set(key, { ...row, results: [...(groups.get(key)?.results || []), row.result] })
    else if (row.status === 'save' && names?.[key]) picked.set(key, { result: row.result, customer: names[key] })
  }
  if (!groups.size && !picked.size) return null
  const name = (result, customer) => updateCass((draft) => Lab.nameField(draft, result, customer))
  return (
    <section className="panel panel-pad" data-lab-fields="1">
      <h2 className="section-title">Field names to match{groups.size ? ` (${groups.size})` : ''}</h2>
      <p className="muted">Choose the scale customer each lab name means, or confirm a suggestion. It is remembered for the next file. Each load then takes the nearest result in time from its field.</p>
      {groups.size ? (
        <table className="data-table">
          <thead><tr><th>Name on the lab file</th><th>Commodity</th><th>Results</th><th>Scale customer</th><th /></tr></thead>
          <tbody>
            {[...groups].map(([key, row]) => {
              const customers = Lab.customersOf(loads, row.result.commodity)
              const suggested = Lab.suggestCustomers(row.field, customers)
              return (
                <tr key={key} data-lab-field={row.field}>
                  <td>{row.field}</td>
                  <td>{M.commodityLabel(row.result.commodity)}</td>
                  <td>{row.results.length}</td>
                  <td>
                    {suggested.length ? (
                      <div className="btn-row" style={{ marginBottom: 6 }} data-lab-suggested="1">
                        <span className="muted">{suggested.length > 1 ? 'Could be:' : 'Is it:'}</span>
                        {suggested.map((customer) => <button key={customer} type="button" className="btn btn-secondary btn-sm" onClick={() => name(row.result, customer)}>{customer}</button>)}
                      </div>
                    ) : null}
                    <select aria-label={`Scale customer for ${row.field}`} value="" onChange={(e) => name(row.result, e.target.value)}>
                      <option value="">Choose a customer</option>
                      {customers.map((customer) => <option key={customer} value={customer}>{customer}</option>)}
                    </select>
                  </td>
                  <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => updateCass((draft) => Lab.setAside(draft, row.results))}>Set aside</button></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : null}
      {[...picked].map(([key, { result, customer }]) => (
        <div key={key} className="btn-row" style={{ marginTop: 8 }} data-lab-picked="1">
          <span>{key.split('|')[1]} is {customer}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => name(result, '')}>Undo</button>
        </div>
      ))}
    </section>
  )
}

/** [file name, its results] for each lab file. */
function byFile(results) {
  const files = new Map()
  for (const result of results) files.set(result.fileName || 'Lab file', [...(files.get(result.fileName || 'Lab file') || []), result])
  return [...files]
}

/** Lab Import: any number of files, every commodity. `xlsx` is the main window's SheetJS. */
export function LabImport({ xlsx }) {
  const cass = useCass()
  const hmcLoads = D.useStore((st) => st.loads)
  const growers = D.useStore((st) => st.growers)
  const [busy, setBusy] = R.useState(false)
  const [files, setFiles] = R.useState(null)
  const [error, setError] = R.useState('')
  const [done, setDone] = R.useState([])
  const [note, setNote] = R.useState('')
  const [chosen, setChosen] = R.useState([])
  const [undo, setUndo] = R.useState(null)

  const review = cass.labReview || []
  const plan = R.useMemo(() => Lab.planImport({ results: files?.results, review, names: cass.labNames, cass, hmcLoads, growers }), [files, cass, hmcLoads, growers])
  const planned = new Map(plan.rows.map((row) => [row.result.key, row]))
  const count = (...statuses) => plan.rows.filter((row) => statuses.includes(row.status)).length
  const ready = count('save')
  const preview = files ? plan.rows : plan.rows.filter((row) => row.status === 'save')
  const open = review.filter((item) => !item.dismissed)
  const aside = review.filter((item) => item.dismissed)
  const listed = open.filter((item) => planned.get(item.key)?.status !== 'save')

  const stored = (items) => items.map((item) => ({ ...item.result, key: item.key }))
  const marked = listed.filter((item) => chosen.includes(item.key))
  // A result already on a load is not part of what can be set aside.
  const canSkip = (files ? plan.rows : []).filter((row) => row.status !== 'already' && row.status !== 'aside' && files.results.includes(row.result)).map((row) => row.result)
  const putAside = (results, dismissed = true) => {
    updateCass((draft) => Lab.setAside(draft, results, dismissed))
    setChosen([])
  }

  async function choose(picked) {
    if (!picked.length) return
    setBusy(true)
    setError('')
    setDone([])
    setUndo(null)
    setNote('')
    setFiles(null)
    const lists = []
    const warnings = []
    const problems = []
    for (const file of picked) {
      try {
        const read = Lab.readLabSheets(SheetFile.readSheetFile(xlsx, await file.arrayBuffer()), file.name)
        lists.push(read.results)
        warnings.push(...read.warnings)
      } catch (problem) {
        problems.push(`${file.name} could not be read: ${problem instanceof Error ? problem.message : 'unknown problem'}`)
      }
    }
    const results = Lab.combineResults(lists)
    if (problems.length) setError(problems.join(' '))
    else if (!results.length) setError('No lab results were found.')
    if (results.length) setFiles({ results, warnings, names: picked.map((file) => file.name) })
    else setNote(warnings.join(' '))
    setBusy(false)
  }

  function save() {
    let out = null
    const kept = saveStep(() => updateCass((draft) => {
      const store = D.useStore.getState()
      out = Lab.saveImport(draft, Lab.planImport({ results: files?.results, review: getCass().labReview, names: getCass().labNames, cass: getCass(), hmcLoads: store.loads, growers: store.growers }), { updateLoad: store.updateLoad })
    }))
    setError(kept.ok ? '' : kept.message)
    if (!kept.ok) return
    const notes = Object.entries(out.saved).map(([id, n]) => `${M.commodityLabel(id)}: ${plural(n, 'result')} saved.`)
    if (out.already) notes.push(`${plural(out.already, 'result')} already saved, not added again.`)
    if (out.aside) notes.push(`${plural(out.aside, 'result')} set aside earlier.`)
    if (out.review) notes.push(`${plural(out.review, 'result')} kept below to match to a load.`)
    setDone(notes)
    setUndo(() => (Object.keys(out.saved).length || out.review ? kept.undo : null))
    setFiles(null)
  }

  return (
    <div className="page cass-page" data-lab-import="1">
      <Header kicker="Lab" title="Lab Import" lead="Import lab results for every commodity at once. Each result goes to the load with its ticket number, or to the nearest loads from its field." />
      <section
        className="panel panel-pad"
        data-lab-drop="1"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          if (!busy) void choose([...e.dataTransfer.files])
        }}
      >
        <h2 className="section-title">Choose lab files</h2>
        <p className="muted">
          Accepts <code>.csv</code>, <code>.xls</code>, and <code>.xlsx</code>, one or several at a time. You can also drop them here. The ticket number can be in its own column or in the Sample ID. A silage Sample ID can also be the field name and the time. A value already on a load is never replaced without asking.
        </p>
        <div className="btn-row">
          <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
            {busy ? 'Reading…' : 'Select lab files'}
            <input
              type="file"
              multiple
              accept={SheetFile.SHEET_ACCEPT}
              hidden
              disabled={busy}
              onChange={(e) => {
                const picked = [...(e.target.files || [])]
                e.target.value = ''
                void choose(picked)
              }}
            />
          </label>
          {files || ready ? (
            <button type="button" className="btn btn-accent" data-lab-save="1" onClick={save}>
              {ready ? `Save ${plural(ready, 'matched result')}` : 'Save'}{files && count('review', 'conflict', 'settled') ? ` and keep ${count('review', 'conflict', 'settled')} to match` : ''}
            </button>
          ) : null}
        </div>
        {error ? <div className="banner bad" style={{ marginTop: 16 }}>{error}</div> : null}
        {done.length ? <div className="banner ok" style={{ marginTop: 16 }} data-lab-result="1">{done.map((line) => <div key={line}>{line}</div>)}</div> : null}
        <UndoButton
          undo={undo}
          label="Undo this import"
          doneText="Import undone. The loads are as they were before it."
          onDone={(text, ok) => {
            setUndo(null)
            setDone(ok ? [text] : [])
            setError(ok ? '' : text)
          }}
        />
        {(files?.warnings || []).map((line) => <div key={line} className="banner warn" style={{ marginTop: 8 }}>{line}</div>)}
      </section>

      {preview.length ? (
        <section className="panel panel-pad" data-lab-preview="1">
          <h2 className="section-title">{files ? `Preview of ${files.names.join(', ')}` : 'Results that now have a load'}</h2>
          <p className="muted">
            {[['save'], ['already'], ['aside'], ['review'], ['conflict'], ['settled']].filter(([status]) => count(status)).map(([status]) => `${STATUS[status]}: ${count(status)}`).join(' · ')}
            {preview.length > SHOWN ? ` · Showing the first ${SHOWN}. All of them are saved or kept.` : ''}
          </p>
          {plan.changed ? <div className="banner warn" data-lab-changed="1">{plural(plan.changed, 'load')} already {plan.changed === 1 ? 'has' : 'have'} a lab moisture and will take a nearer result.</div> : null}
          {canSkip.length ? (
            <div className="btn-row" style={{ marginBottom: 12 }}>
              {byFile(canSkip).map(([name, results]) => <button key={name} type="button" className="btn btn-secondary btn-sm" data-lab-skip-file={name} onClick={() => putAside(results)}>Set aside all of {name} ({results.length})</button>)}
            </div>
          ) : null}
          <div className="dairy-table-scroll">
            <table className="data-table">
              <thead><tr>{[...RESULT_HEADS, 'Load', 'Result'].map((name) => <th key={name}>{name}</th>)}</tr></thead>
              <tbody>
                {preview.slice(0, SHOWN).map((row) => (
                  <tr key={row.result.key} data-lab-status={row.status}>
                    <ResultCells result={row.result} />
                    <td>{row.load ? loadName(row.load) : row.customer ? `${row.customer}${row.status === 'save' ? ` · nearest result for ${plural(row.covers || 0, 'load')}` : ''}` : '—'}</td>
                    <td><span className={`flag ${['save', 'already', 'aside'].includes(row.status) ? '' : 'flag-warn'}`}>{STATUS[row.status]}</span>{row.reason ? <div className="muted">{row.reason}</div> : null}{row.suggested?.length ? <div className="muted">Could be ticket {row.suggested.map((load) => load.ticketNumber).join(' or ')}. Save, then confirm it below.</div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <FieldNames rows={plan.rows} loads={plan.loads} names={cass.labNames} />

      {(files ? aside.length : listed.length || aside.length || note) ? (
        <section className="panel panel-pad" data-lab-review-list="1">
          <h2 className="section-title">{files || !listed.length ? 'Lab results set aside' : `Results to match to a load (${listed.length})`}</h2>
          {note ? <NoteLine text={note} data-lab-note="1" /> : null}
          {!files && listed.length ? (
            <div className="btn-row" style={{ marginBottom: 12 }}>
              <button type="button" className="btn btn-secondary btn-sm" disabled={!marked.length} data-lab-aside-chosen="1" onClick={() => putAside(stored(marked))}>Set aside selected{marked.length ? ` (${marked.length})` : ''}</button>
              {byFile(stored(listed)).map(([name, results]) => <button key={name} type="button" className="btn btn-secondary btn-sm" data-lab-aside-file={name} onClick={() => putAside(results)}>Set aside all from {name} ({results.length})</button>)}
            </div>
          ) : null}
          {!files && listed.length ? (
            <div className="dairy-table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th><input type="checkbox" aria-label="Select every result" checked={marked.length === listed.length} onChange={(e) => setChosen(e.target.checked ? listed.map((item) => item.key) : [])} /></th>
                    {[...RESULT_HEADS, 'Why', 'Goes to'].map((name) => <th key={name}>{name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {listed.map((item) => <ReviewRow key={item.key} item={item} row={planned.get(item.key)} reason={planned.get(item.key)?.reason || item.reason} loads={plan.loads} onDone={setNote} chosen={chosen.includes(item.key)} onChoose={(key, on) => setChosen((keys) => (on ? [...keys, key] : keys.filter((other) => other !== key)))} />)}
                </tbody>
              </table>
            </div>
          ) : null}
          {aside.length ? (
            <details data-lab-aside="1">
              <summary>{plural(aside.length, 'result')} set aside</summary>
              {byFile(stored(aside)).map(([name, results]) => (
                <div key={name} style={{ marginTop: 10 }}>
                  <button type="button" className="btn btn-secondary btn-sm" data-lab-put-back-file={name} onClick={() => putAside(results, false)}>Put back all from {name} ({results.length})</button>
                  <div className="btn-row" style={{ marginTop: 6 }}>
                    {results.map((result) => <button key={result.key} type="button" className="chip" onClick={() => putAside([result], false)}>Put back {result.sampleId || result.labNumber || result.ticket}</button>)}
                  </div>
                </div>
              ))}
            </details>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
