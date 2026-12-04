import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, Track } from './store.js'
import { Header, Empty, Text, Select, useDocument } from './ui.jsx'

const TYPE_OPTIONS = Track.TYPES.map((type) => [type, type])

const SCREEN_CSS = `
.simple-track .st-note{margin:12px 0 0}
.simple-track .st-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;align-items:end;margin:10px 0}
.simple-track .st-actions{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.simple-track .st-count{margin:6px 0;color:var(--muted,#6b665c);font-size:13px}
.simple-track .st-table{width:100%}
.simple-track .st-table td.num,.simple-track .st-table th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.simple-track .st-id{font-family:ui-monospace,Menlo,Consolas,monospace;white-space:nowrap}
.simple-track .st-src{font-size:12px;color:var(--muted,#6b665c)}
.simple-track .st-next{margin:0 0 8px;font-size:13px;color:var(--muted,#6b665c)}
.simple-track .st-row-actions{display:flex;flex-direction:column;gap:4px;align-items:stretch}
.simple-track .st-wide{grid-column:span 2}
`

function readLabelSettings() {
  if (!D.useStore || typeof D.useStore.getState !== 'function') return {}
  return D.useStore.getState().sampleLabelSettings || {}
}

/**
 * Prints one sample's label on the label printer and settings the Harvest Day tab
 * uses (printer name, label size). Without a chosen printer it opens the label for
 * printing, as the Harvest Day tab does. Resolves { ok, message }.
 */
export async function printSampleLabel(sample) {
  const settings = readLabelSettings()
  const model = Track.labelModel(sample, settings)
  const page = Track.labelPage(model, settings)
  const desk = window.hmcDesktop
  if (settings.printerName && desk && desk.printHtmlSilent) {
    const result = await desk.printHtmlSilent({ html: page.html, deviceName: settings.printerName, pageWidthIn: page.widthIn, pageHeightIn: page.heightIn })
    const ok = !result || result.ok !== false
    return { ok, message: (result && result.message) || `Label sent for Sample ID ${model.sampleId}.` }
  }
  if (typeof D.printHtml === 'function') {
    D.printHtml(page.title, Track.labelHtml(model), { kind: 'label', labelWidthIn: page.widthIn, labelHeightIn: page.heightIn })
    return { ok: true, message: `Label ready for Sample ID ${model.sampleId}.` }
  }
  return { ok: false, message: 'Printing is available in the desktop app.' }
}

function noteReprint(id) {
  updateCass((draft) => {
    draft.track = Track.notePrinted(draft.track, id, new Date())
  })
}

/** The fields to offer for a grower: the saved field book plus the fields on the grower's contracts, by name. */
export function fieldsForGrower(cass, growerId) {
  if (!growerId) return []
  const rows = []
  const seen = new Set()
  const add = (field, id) => {
    const name = String((field && field.name) || '').trim()
    const key = name.toLowerCase()
    if (!name || seen.has(key)) return
    seen.add(key)
    rows.push([id, name])
  }
  for (const field of cass.fields || []) {
    if (field.growerId === growerId && field.active !== false) add(field, field.id)
  }
  for (const contract of cass.contracts || []) {
    if (contract.growerId !== growerId || contract.active === false) continue
    for (const field of contract.fields || []) {
      if (field.active !== false) add(field, `contract:${field.id}`)
    }
  }
  return rows
}

function nowInputs() {
  return Track.inputsFor(new Date().toISOString())
}

function downloadText(name, content, type) {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

/** Saves a CSV through the app's folder export when it is the desktop app, else as a download. */
async function exportCsv(name, content) {
  const desk = window.hmcDesktop
  if (desk && typeof desk.exportToFolder === 'function') {
    const result = await desk.exportToFolder([{ relativePath: name, content }])
    if (result && result.cancelled) return { ok: false, message: 'Export cancelled.' }
    return { ok: Boolean(result && result.ok), message: (result && result.message) || (result && result.ok ? `Saved ${name}.` : 'The file was not saved.') }
  }
  downloadText(name, content, 'text/csv;charset=utf-8')
  return { ok: true, message: `Downloaded ${name}.` }
}

function dateStamp() {
  return Track.inputsFor(new Date().toISOString()).date
}

/* ------------------------------------- samples ------------------------------------- */

function SamplesPanel({ cass }) {
  const growers = (D.useStore((state) => state.growers) || []).filter((grower) => grower.active !== false)
  const [type, setType] = R.useState('')
  const [typeOther, setTypeOther] = R.useState('')
  const [growerId, setGrowerId] = R.useState('')
  const [fieldId, setFieldId] = R.useState('')
  const [moisture, setMoisture] = R.useState('')
  const [weight, setWeight] = R.useState('')
  const [temp, setTemp] = R.useState('')
  const [when, setWhen] = R.useState(nowInputs)
  const [note, setNote] = R.useState('')
  const [problem, setProblem] = R.useState(false)
  const [busy, setBusy] = R.useState(false)
  const fields = fieldsForGrower(cass, growerId)
  const next = Track.nextSampleId(cass.track).sampleId
  const recent = Track.filterSamples((cass.track && cass.track.samples) || [], {}).filter((sample) => sample.source === 'track').slice(0, 5)

  function chooseGrower(id) {
    setGrowerId(id)
    setFieldId('')
  }

  function lookups() {
    return {
      growerName: (id) => (growers.find((item) => item.id === id) || {}).name || '',
      fieldName: (id, fieldKey) => (fieldsForGrower(cass, id).find(([key]) => key === fieldKey) || [])[1] || '',
    }
  }

  async function save(print) {
    if (busy) return
    const built = Track.buildSample({ type, typeOther, growerId, fieldId, date: when.date, time: when.time, moisturePct: moisture, testWeightLbsBu: weight, temperatureF: temp }, cass.track, lookups(), new Date())
    if (!built.ok) {
      setProblem(true)
      setNote(built.message)
      return
    }
    updateCass((draft) => {
      draft.track = Track.addSample(draft.track, built)
    })
    setMoisture('')
    setWeight('')
    setTemp('')
    setWhen(nowInputs())
    if (!print) {
      setProblem(false)
      setNote(`Saved sample ${built.sample.sampleId}.`)
      return
    }
    setBusy(true)
    try {
      const result = await printSampleLabel(built.sample)
      if (result.ok) noteReprint(built.sample.id)
      setProblem(!result.ok)
      setNote(result.ok ? `Saved sample ${built.sample.sampleId}. ${result.message}` : `Saved sample ${built.sample.sampleId}, but the label did not print: ${result.message}`)
    } catch (error) {
      setProblem(true)
      setNote(`Saved sample ${built.sample.sampleId}, but the label did not print: ${error instanceof Error ? error.message : 'print failed'}`)
    } finally {
      setBusy(false)
    }
  }

  async function reprint(sample) {
    const result = await printSampleLabel(sample)
    if (result.ok) noteReprint(sample.id)
    setProblem(!result.ok)
    setNote(result.message)
  }

  return (
    <section className="panel panel-pad" data-track-samples="1">
      <h2 className="section-title">New sample</h2>
      <p className="st-next">
        The app gives each sample its own Sample ID when you save it. The next one is <strong className="st-id" data-track-next="1">{next}</strong>.
      </p>
      <div className="field-grid cols-4">
        <Select label="Sample type" blank="Choose a type" value={type} onChange={setType} options={TYPE_OPTIONS} />
        {type === Track.OTHER ? (
          <div className="field">
            <label>Type (write in)</label>
            <input type="text" value={typeOther} maxLength={Track.OTHER_MAX} placeholder="For example Wheat" data-track-other="1" onChange={(event) => setTypeOther(event.target.value)} />
          </div>
        ) : null}
        <Select label="Grower" blank="No grower" value={growerId} onChange={chooseGrower} options={growers.map((item) => [item.id, item.name])} />
        <Select label="Field" blank={growerId ? 'No field' : 'Choose a grower first'} value={fieldId} onChange={setFieldId} options={fields} />
        <Text label="Date" type="date" value={when.date} onChange={(value) => setWhen({ ...when, date: value })} />
        <Text label="Time" type="time" value={when.time} onChange={(value) => setWhen({ ...when, time: value })} />
        <Text label="Moisture (%), optional" type="number" value={moisture} onChange={setMoisture} />
        <Text label="BU test wt (lb/bu), optional" type="number" value={weight} onChange={setWeight} />
        <Text label="Temperature (°F), optional" type="number" value={temp} onChange={setTemp} />
      </div>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={busy} data-track-save-print="1" onClick={() => save(true)}>
          Save and print label
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} data-track-save="1" onClick={() => save(false)}>
          Save without printing
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setWhen(nowInputs())}>
          Use the time now
        </button>
      </div>
      {note ? (
        <div className={`banner ${problem ? 'warn' : 'ok'} st-note`} data-track-note="1">
          {note}
        </div>
      ) : null}
      {recent.length ? (
        <div style={{ marginTop: 16 }}>
          <h3 className="section-title" style={{ fontSize: '1rem' }}>Saved just now</h3>
          <table className="data-table st-table">
            <thead>
              <tr>
                <th>Sample ID</th>
                <th>Type</th>
                <th>Grower</th>
                <th>Field</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {recent.map((sample) => (
                <tr key={sample.id}>
                  <td className="st-id">{sample.sampleId}</td>
                  <td>{Track.typeLine(sample)}</td>
                  <td>{sample.growerName || '—'}</td>
                  <td>{sample.fieldName || '—'}</td>
                  <td>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => reprint(sample)}>
                      Print label
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  )
}

/* ------------------------------------- catalog ------------------------------------- */

const BLANK_FILTERS = { text: '', from: '', to: '', type: '', grower: '', field: '' }

function CatalogPanel({ cass }) {
  const company = D.useStore((state) => state.companyProfile) || {}
  const [filters, setFilters] = R.useState(BLANK_FILTERS)
  const [note, setNote] = R.useState('')
  const [problem, setProblem] = R.useState(false)
  const [docView, openDoc] = useDocument()
  const all = (cass.track && cass.track.samples) || []
  const rows = R.useMemo(() => Track.filterSamples(all, filters), [all, filters])
  const growerNames = Track.distinct(all, 'growerName')
  const fieldNames = Track.distinct(all, 'fieldName')
  const filtered = Track.filterSummary(filters) !== 'all samples'
  const set = (key) => (value) => setFilters((current) => ({ ...current, [key]: value }))
  const companyName = company.shortName || company.legalName || ''

  function printView(list, summary) {
    openDoc('Simple Track samples', Track.catalogHtml(list, { company: companyName, summary, generatedAt: new Date() }), 'default')
  }

  async function csv(list, label) {
    const result = await exportCsv(`Simple_Track_Samples${label}_${dateStamp()}.csv`, Track.toCsv(list))
    setProblem(!result.ok)
    setNote(result.message)
  }

  async function reprint(sample) {
    const result = await printSampleLabel(sample)
    if (result.ok) noteReprint(sample.id)
    setProblem(!result.ok)
    setNote(result.message)
  }

  function remove(sample) {
    if (typeof window.confirm === 'function' && !window.confirm(`Remove sample ${sample.sampleId} from the catalog? Its label will still scan, but the app will no longer list it.`)) return
    updateCass((draft) => {
      draft.track = Track.removeSample(draft.track, sample.id)
    })
    setProblem(false)
    setNote(`Removed sample ${sample.sampleId} from the catalog.`)
  }

  return (
    <section className="panel panel-pad" data-track-catalog="1">
      {docView}
      <h2 className="section-title">Catalog</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Every sample made here, and every label printed from the Harvest Day GAC flow, is listed. Search any text, or narrow by date and time, type, grower and field.
      </p>
      <div className="st-filters">
        <div className="field st-wide">
          <label>Search</label>
          <input type="search" value={filters.text} placeholder="Sample ID, grower, field, type, moisture, date…" data-track-search="1" onChange={(event) => set('text')(event.target.value)} />
        </div>
        <div className="field">
          <label>From (date and time)</label>
          <input type="datetime-local" value={filters.from} data-track-from="1" onChange={(event) => set('from')(event.target.value)} />
        </div>
        <div className="field">
          <label>To (date and time)</label>
          <input type="datetime-local" value={filters.to} data-track-to="1" onChange={(event) => set('to')(event.target.value)} />
        </div>
        <Select label="Sample type" blank="All types" value={filters.type} onChange={set('type')} options={TYPE_OPTIONS} />
        <Select label="Grower" blank="All growers" value={filters.grower} onChange={set('grower')} options={growerNames.map((name) => [name, name])} />
        <Select label="Field" blank="All fields" value={filters.field} onChange={set('field')} options={fieldNames.map((name) => [name, name])} />
      </div>
      <div className="st-actions">
        <button type="button" className="btn btn-secondary btn-sm" disabled={!filtered} onClick={() => setFilters(BLANK_FILTERS)} data-track-clear="1">
          Clear filters
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={!rows.length} onClick={() => printView(rows, Track.filterSummary(filters))} data-track-print-view="1">
          {filtered ? 'Print this view' : 'Print catalog'}
        </button>
        {filtered ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={!all.length} onClick={() => printView(Track.filterSamples(all, {}), 'all samples')} data-track-print-all="1">
            Print all samples
          </button>
        ) : null}
        <button type="button" className="btn btn-primary btn-sm" disabled={!rows.length} onClick={() => csv(rows, filtered ? '_filtered' : '')} data-track-csv-view="1">
          {filtered ? 'Export CSV (this view)' : 'Export CSV'}
        </button>
        {filtered ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={!all.length} onClick={() => csv(Track.filterSamples(all, {}), '')} data-track-csv-all="1">
            Export CSV (all samples)
          </button>
        ) : null}
      </div>
      {note ? (
        <div className={`banner ${problem ? 'warn' : 'ok'}`} data-track-catalog-note="1">
          {note}
        </div>
      ) : null}
      <p className="st-count" data-track-count="1">
        Showing {rows.length} of {all.length} sample{all.length === 1 ? '' : 's'}.
      </p>
      {!all.length ? <Empty>No samples yet. Save one on the Samples tab, or print a label from Harvest Day.</Empty> : null}
      {all.length && !rows.length ? <Empty>No samples match.</Empty> : null}
      {rows.length ? (
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table st-table" data-track-table="1">
            <thead>
              <tr>
                <th>Sample ID</th>
                <th>Date and time</th>
                <th>Type</th>
                <th>Grower</th>
                <th>Field</th>
                <th className="num">Moisture %</th>
                <th className="num">BU test wt</th>
                <th className="num">Temp °F</th>
                <th>Source</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((sample) => (
                <tr key={sample.id} data-track-row={sample.sampleId}>
                  <td className="st-id">{sample.sampleId}</td>
                  <td>{Track.whenText(sample.at)}</td>
                  <td>{Track.typeLine(sample)}</td>
                  <td>{sample.growerName || '—'}</td>
                  <td>{sample.fieldName || '—'}</td>
                  <td className="num">{sample.moisturePct != null ? sample.moisturePct : '—'}</td>
                  <td className="num">{sample.testWeightLbsBu != null ? sample.testWeightLbsBu : '—'}</td>
                  <td className="num">{sample.temperatureF != null ? sample.temperatureF : '—'}</td>
                  <td className="st-src">{Track.SOURCES[sample.source] || ''}</td>
                  <td>
                    <div className="st-row-actions">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => reprint(sample)}>
                        Print label
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => remove(sample)}>
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  )
}

/* ------------------------------------- screen ------------------------------------- */

const SECTIONS = [
  ['samples', 'Samples'],
  ['catalog', 'Catalog'],
]

export function SimpleTrackScreen() {
  const cass = useCass()
  const [section, setSection] = R.useState('samples')
  const count = ((cass.track && cass.track.samples) || []).length
  return (
    <div className="page cass-page simple-track" data-cass-screen="track">
      <style>{SCREEN_CSS}</style>
      <Header kicker="Samples" title="Simple Track" lead="Make a sample, print its label with a QR code, and keep a catalog of every sample you have taken." />
      <div className="chips" role="tablist" aria-label="Simple Track sections" style={{ margin: '12px 0' }}>
        {SECTIONS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={section === id} data-track-tab={id} className={`chip${section === id ? ' is-active' : ''}`} onClick={() => setSection(id)}>
            {label}
            {id === 'catalog' ? ` (${count})` : ''}
          </button>
        ))}
      </div>
      {section === 'samples' ? <SamplesPanel cass={cass} /> : <CatalogPanel cass={cass} />}
    </div>
  )
}
