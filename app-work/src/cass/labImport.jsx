import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, getCass, updateCass, M } from './store.js'
import { Header, fmtDate } from './ui.jsx'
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
function ReviewRow({ item, row, reason, loads, onDone }) {
  const [find, setFind] = R.useState('')
  const [pick, setPick] = R.useState('')
  const result = { ...item.result, key: item.key }
  const options = Lab.suggestLoads(result, loads, find)
  const load = options.find((option) => option.id === pick) || null
  const found = load ? Lab.check(result, load) : null

  function match(action, done) {
    let outcome = { ok: false, message: '' }
    updateCass((draft) => {
      outcome = action(draft, result, load, { updateLoad: D.useStore.getState().updateLoad, replace: true })
    })
    onDone(outcome.ok ? done : outcome.message)
  }

  return (
    <tr data-lab-review={item.key}>
      <ResultCells result={result} />
      <td style={{ minWidth: 150 }}>{reason}</td>
      <td style={{ width: 280, minWidth: 220 }}>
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
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => updateCass((draft) => Lab.setAside(draft, item.key))}>Set aside</button>
        </div>
      </td>
    </tr>
  )
}

/** Field names the scale spells another way. Picked once, then remembered. */
function FieldNames({ rows, loads }) {
  const groups = new Map()
  for (const row of rows) {
    if (row.status !== 'review' || !row.field) continue
    const key = Lab.nameKey(row.result)
    groups.set(key, { ...row, count: (groups.get(key)?.count || 0) + 1 })
  }
  if (!groups.size) return null
  return (
    <section className="panel panel-pad" data-lab-fields="1">
      <h2 className="section-title">Field names to match ({groups.size})</h2>
      <p className="muted">Choose the scale customer each lab name means. It is remembered for the next file. Each load then takes the nearest result in time from its field.</p>
      <table className="data-table">
        <thead><tr><th>Name on the lab file</th><th>Commodity</th><th>Results</th><th>Scale customer</th></tr></thead>
        <tbody>
          {[...groups].map(([key, row]) => (
            <tr key={key}>
              <td>{row.field}</td>
              <td>{M.commodityLabel(row.result.commodity)}</td>
              <td>{row.count}</td>
              <td>
                <select aria-label={`Scale customer for ${row.field}`} value="" onChange={(e) => updateCass((draft) => Lab.nameField(draft, row.result, e.target.value))}>
                  <option value="">Choose a customer</option>
                  {Lab.customersOf(loads, row.result.commodity).map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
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

  const review = cass.labReview || []
  const plan = R.useMemo(() => Lab.planImport({ results: files?.results, review, names: cass.labNames, cass, hmcLoads, growers }), [files, cass, hmcLoads, growers])
  const planned = new Map(plan.rows.map((row) => [row.result.key, row]))
  const count = (...statuses) => plan.rows.filter((row) => statuses.includes(row.status)).length
  const ready = count('save')
  const preview = files ? plan.rows : plan.rows.filter((row) => row.status === 'save')
  const open = review.filter((item) => !item.dismissed)
  const aside = review.filter((item) => item.dismissed)
  const listed = open.filter((item) => planned.get(item.key)?.status !== 'save')

  async function choose(picked) {
    if (!picked.length) return
    setBusy(true)
    setError('')
    setDone([])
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
    updateCass((draft) => {
      const store = D.useStore.getState()
      out = Lab.saveImport(draft, Lab.planImport({ results: files?.results, review: getCass().labReview, names: getCass().labNames, cass: getCass(), hmcLoads: store.loads, growers: store.growers }), { updateLoad: store.updateLoad })
    })
    const notes = Object.entries(out.saved).map(([id, n]) => `${M.commodityLabel(id)}: ${plural(n, 'result')} saved.`)
    if (out.already) notes.push(`${plural(out.already, 'result')} already saved, not added again.`)
    if (out.aside) notes.push(`${plural(out.aside, 'result')} set aside earlier.`)
    if (out.review) notes.push(`${plural(out.review, 'result')} kept below to match to a load.`)
    setDone(notes)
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
          <div className="dairy-table-scroll">
            <table className="data-table">
              <thead><tr>{[...RESULT_HEADS, 'Load', 'Result'].map((name) => <th key={name}>{name}</th>)}</tr></thead>
              <tbody>
                {preview.slice(0, SHOWN).map((row) => (
                  <tr key={row.result.key} data-lab-status={row.status}>
                    <ResultCells result={row.result} />
                    <td>{row.load ? loadName(row.load) : row.customer ? `${row.customer}${row.status === 'save' ? ` · nearest result for ${plural(row.covers || 0, 'load')}` : ''}` : '—'}</td>
                    <td><span className={`flag ${['save', 'already', 'aside'].includes(row.status) ? '' : 'flag-warn'}`}>{STATUS[row.status]}</span>{row.reason ? <div className="muted">{row.reason}</div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <FieldNames rows={plan.rows} loads={plan.loads} />

      {!files && (listed.length || aside.length || note) ? (
        <section className="panel panel-pad" data-lab-review-list="1">
          <h2 className="section-title">Results to match to a load{listed.length ? ` (${listed.length})` : ''}</h2>
          {note ? <p className="muted" data-lab-note="1">{note}</p> : null}
          {listed.length ? (
            <div className="dairy-table-scroll">
              <table className="data-table">
                <thead><tr>{[...RESULT_HEADS, 'Why', 'Goes to'].map((name) => <th key={name}>{name}</th>)}</tr></thead>
                <tbody>
                  {listed.map((item) => <ReviewRow key={item.key} item={item} row={planned.get(item.key)} reason={planned.get(item.key)?.reason || item.reason} loads={plan.loads} onDone={setNote} />)}
                </tbody>
              </table>
            </div>
          ) : null}
          {aside.length ? (
            <details>
              <summary>{plural(aside.length, 'result')} set aside</summary>
              <div className="btn-row">
                {aside.map((item) => <button key={item.key} type="button" className="chip" onClick={() => updateCass((draft) => Lab.setAside(draft, item.key, false))}>Put back {item.result.sampleId || item.result.labNumber || item.result.ticket}</button>)}
              </div>
            </details>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
