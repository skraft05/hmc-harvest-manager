import { h, R } from './react.js'
import { D } from './deps.js'
import { saveRecord } from './saveRecord.js'
import { updateCass, Track, Ship } from './store.js'
import { Empty, Text, useDocument } from './ui.jsx'
import { readLabelSettings, exportCsv } from './trackDevice.js'
import { printLabel } from './labelFlow.js'

/** A short tone so a person scanning does not have to look at the screen: one high beep when added, two low ones for a warning. */
function beep(ok) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const tones = ok ? [[880, 0, 0.09]] : [[300, 0, 0.14], [300, 0.2, 0.14]]
    for (const [freq, at, length] of tones) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      gain.gain.value = 0.08
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(ctx.currentTime + at)
      osc.stop(ctx.currentTime + at + length)
    }
    setTimeout(() => ctx.close && ctx.close(), 800)
  } catch {
    /* no sound is fine */
  }
}

/** Runs a flow step on the live catalog and keeps the result when it worked. */
function step(run, keep = (result) => result.ok) {
  let result
  const kept = saveRecord(() => updateCass((draft) => {
    result = run(draft.track)
    if (keep(result)) draft.track = result.track
  }))
  return kept.ok ? result : kept
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`
}

function whenShort(iso) {
  const when = new Date(iso)
  return Number.isNaN(when.getTime()) ? '' : when.toLocaleString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
}

const SCREEN_CSS = `
.simple-track .sh-count{font-size:28px;font-weight:700;margin:4px 0}
.simple-track .sh-scan{display:flex;gap:8px;align-items:end;margin:8px 0}
.simple-track .sh-scan .field{flex:1 1 auto;margin:0}
.simple-track .sh-box{border:1px solid var(--line,#d8d2c4);border-radius:10px;padding:12px;margin:10px 0}
.simple-track .sh-sub{margin:14px 0 0}
.simple-track textarea{width:100%;font:inherit;padding:8px;border:1px solid var(--line,#d8d2c4);border-radius:8px;box-sizing:border-box}
`

/* ------------------------------------- the details form ------------------------------------- */

function DetailsForm({ track, values, setValues }) {
  const set = (key) => (value) => setValues((current) => ({ ...current, [key]: value }))
  return (
    <div className="sh-box" data-track-details="1">
      <h3 className="section-title" style={{ fontSize: '1rem', marginTop: 0 }}>Manifest details</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        Asked before a manifest is printed or the CSV is exported. The contact and result emails are remembered from the last manifest; the tests comment is not.
      </p>
      <div className="field">
        <label>Tests to be run (comment)</label>
        <textarea rows={3} maxLength={Ship.COMMENT_MAX} value={values.testsComment} data-track-tests="1" onChange={(event) => set('testsComment')(event.target.value)} />
      </div>
      <div className="field-grid cols-2">
        <Text label="Contact name" value={values.contactName} onChange={set('contactName')} />
        <Text label="Contact phone" value={values.contactPhone} onChange={set('contactPhone')} />
      </div>
      <div className="field">
        <label>Result emails (one or more, separated by commas or new lines)</label>
        <textarea rows={2} value={values.emails} data-track-emails="1" onChange={(event) => set('emails')(event.target.value)} />
      </div>
    </div>
  )
}

/* ------------------------------------- packing an open shipment ------------------------------------- */

function PackingPanel({ shipment, onOpenBox, setNote }) {
  const box = Ship.openBox(shipment)
  const inputRef = R.useRef(null)
  const [code, setCode] = R.useState('')
  const [last, setLast] = R.useState(null)
  const closed = shipment.boxes.filter((item) => item.status === 'closed')

  R.useEffect(() => {
    if (box && inputRef.current) inputRef.current.focus()
  }, [box && box.id])

  function focusScan() {
    if (inputRef.current) inputRef.current.focus()
  }

  function submit(event) {
    event.preventDefault()
    const value = code.trim()
    setCode('')
    focusScan()
    if (!value) return
    const result = step((track) => Ship.scanCode(track, value, new Date()))
    if (result.kind === 'box-label' && result.found && result.found.shipment.status === 'finished') {
      beep(true)
      setNote(result.message, false)
      onOpenBox(result.found.shipment.id, result.found.box.id)
      return
    }
    beep(result.ok)
    setLast({ ok: result.ok, message: result.message, kind: result.kind })
  }

  function startBox() {
    const result = step((track) => Ship.startBox(track, new Date()))
    setNote(result.message, !result.ok)
    setLast(null)
  }

  function stopBox() {
    const result = step((track) => Ship.stopBox(track, new Date()))
    setNote(result.message, !result.ok)
    setLast(null)
  }

  function removeItem(item) {
    const result = step((track) => Ship.removeFromBox(track, box.id, item.ref))
    setLast({ ok: result.ok, message: result.message, kind: 'removed' })
    focusScan()
  }

  function finish() {
    const samples = Ship.sampleCount(shipment)
    if (!samples) {
      setNote('Scan at least one sample into a box before finishing the shipment.', true)
      return
    }
    if (typeof window.confirm === 'function' && !window.confirm(`Finish shipment ${shipment.shipmentId}? That sets the box count${box ? ' and stops the open box' : ''}. ${plural(samples, 'sample', 'samples')} in all.`)) return
    const result = step((track) => Ship.finishShipment(track, new Date()))
    setNote(result.message, !result.ok)
  }

  const items = box ? box.items.slice().reverse() : []
  return (
    <section className="panel panel-pad" data-track-packing="1">
      <h2 className="section-title">Shipment {shipment.shipmentId} (packing)</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Started {whenShort(shipment.startedAt)}. {closed.length ? `${plural(closed.length, 'box', 'boxes')} done, ${plural(closed.reduce((sum, item) => sum + item.items.length, 0), 'sample', 'samples')}.` : 'No boxes done yet.'}
      </p>
      {closed.length ? (
        <ul className="muted" style={{ margin: '0 0 8px', paddingLeft: 18 }} data-track-closed-boxes="1">
          {closed.map((item) => (
            <li key={item.id}>
              Box {item.number}: {plural(item.items.length, 'sample', 'samples')}
            </li>
          ))}
        </ul>
      ) : null}
      {box ? (
        <div className="sh-box" data-track-open-box="1">
          <strong>Box {box.number}</strong>
          <div className="sh-count" data-track-box-count="1">
            {plural(box.items.length, 'sample', 'samples')}
          </div>
          <form className="sh-scan" onSubmit={submit}>
            <div className="field">
              <label>Scan a sample QR code</label>
              <input ref={inputRef} type="text" autoFocus autoComplete="off" autoCapitalize="off" spellCheck="false" value={code} placeholder="Click here, then scan" data-track-scan="1" onChange={(event) => setCode(event.target.value)} />
            </div>
            <button type="submit" className="btn btn-secondary">
              Add
            </button>
          </form>
          {last ? (
            <div className={`banner ${last.ok ? 'ok' : 'warn'}`} data-track-scan-result={last.kind}>
              {last.message}
            </div>
          ) : null}
          {items.length ? (
            <table className="data-table st-table" style={{ marginTop: 8 }}>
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
                {items.map((item) => (
                  <tr key={item.ref} data-track-box-item={item.sampleId}>
                    <td className="st-id">{item.sampleId}</td>
                    <td>{Track.typeLine(item)}</td>
                    <td>{item.growerName || '—'}</td>
                    <td>{item.fieldName || '—'}</td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => removeItem(item)}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>Nothing scanned into this box yet.</Empty>
          )}
          <div className="btn-row">
            <button type="button" className="btn btn-primary" data-track-stop-box="1" onClick={stopBox}>
              Stop box
            </button>
          </div>
        </div>
      ) : (
        <div className="btn-row">
          <button type="button" className="btn btn-primary" data-track-start-box="1" onClick={startBox}>
            Start box {shipment.boxes.length ? Math.max(...shipment.boxes.map((item) => item.number)) + 1 : 1}
          </button>
        </div>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-accent" data-track-finish="1" onClick={finish}>
          Finish shipment
        </button>
      </div>
    </section>
  )
}

/* ------------------------------------- a finished shipment and a box ------------------------------------- */

function SamplesTable({ items }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="data-table st-table" data-track-box-table="1">
        <thead>
          <tr>
            <th>Sample ID</th>
            <th>Type</th>
            <th>Grower</th>
            <th>Field</th>
            <th>Date and time</th>
            <th className="num">Moisture %</th>
            <th className="num">BU test wt</th>
            <th className="num">Temp °F</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.ref}>
              <td className="st-id">{item.sampleId}</td>
              <td>{Track.typeLine(item)}</td>
              <td>{item.growerName || '—'}</td>
              <td>{item.fieldName || '—'}</td>
              <td>{Track.whenText(item.at)}</td>
              <td className="num">{item.moisturePct != null ? item.moisturePct : '—'}</td>
              <td className="num">{item.testWeightLbsBu != null ? item.testWeightLbsBu : '—'}</td>
              <td className="num">{item.temperatureF != null ? item.temperatureF : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ShipmentView({ cass, shipment, boxId, companyName, onBack, onOpenBox, setNote }) {
  const track = cass.track
  const [docView, openDoc] = useDocument()
  const [values, setValues] = R.useState(() => Ship.formDefaults(track))
  const only = boxId ? shipment.boxes.find((box) => box.id === boxId) : null
  const boxes = only ? [only] : shipment.boxes
  const settings = readLabelSettings()
  const desk = window.hmcDesktop
  const canBatch = Boolean(settings.printerName && desk && desk.printHtmlSilent)

  function checked() {
    const result = Ship.validateDetails(values)
    if (!result.ok) setNote(result.message, true)
    return result.ok ? result.details : null
  }

  function remember(details) {
    updateCass((draft) => {
      draft.track = Ship.rememberDetails(draft.track, shipment.id, details, new Date())
    })
  }

  function printManifest() {
    const details = checked()
    if (!details) return
    openDoc(Ship.manifestTitle(shipment, boxes), Ship.manifestHtml(shipment, boxes, details, companyName), 'default')
    remember(details)
    setNote(`Manifest ready: ${plural(boxes.length, 'box', 'boxes')}.`, false)
  }

  async function csv() {
    const details = checked()
    if (!details) return
    const result = await exportCsv(Ship.csvName(shipment), Ship.shipmentCsv(shipment, details, companyName))
    if (result.ok) remember(details)
    setNote(result.message, !result.ok)
  }

  async function printBoxLabel(box) {
    const settingsNow = readLabelSettings()
    const model = Ship.boxLabelModel(shipment, box, companyName || settingsNow.facilityName)
    const result = await printLabel({ type: 'box', model, settings: settingsNow, title: `Box label — ${model.boxText}`, doneText: ` for ${model.boxText}` })
    setNote(result.message, !result.ok && !result.cancelled)
    return result
  }

  async function printAllLabels() {
    for (const box of shipment.boxes) {
      const result = await printBoxLabel(box)
      if (!result.ok) return
    }
    setNote(`Sent ${plural(shipment.boxes.length, 'box label', 'box labels')} to the printer.`, false)
  }

  function removeShipment() {
    if (typeof window.confirm === 'function' && !window.confirm(`Remove shipment ${shipment.shipmentId} from the list? Its samples can then be scanned into a new box.`)) return
    updateCass((draft) => {
      draft.track = Ship.removeShipment(draft.track, shipment.id)
    })
    onBack()
  }

  const total = Ship.sampleCount(shipment)
  return (
    <section className="panel panel-pad" data-track-shipment-view={shipment.shipmentId}>
      {docView}
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={only ? () => onOpenBox(shipment.id, '') : onBack} data-track-back="1">
          {only ? `Back to shipment ${shipment.shipmentId}` : 'Back to shipments'}
        </button>
      </div>
      <h2 className="section-title">{only ? `${Ship.boxLabelText(only, shipment)} — shipment ${shipment.shipmentId}` : `Shipment ${shipment.shipmentId}`}</h2>
      <p className="muted" style={{ marginTop: 0 }} data-track-shipment-summary="1">
        {only ? `${plural(only.items.length, 'sample', 'samples')} · packed ${Ship.boxLabelModel(shipment, only, '').datePacked} · ${only.boxId}` : `${plural(shipment.boxCount, 'box', 'boxes')} · ${plural(total, 'sample', 'samples')} · finished ${whenShort(shipment.finishedAt)}`}
      </p>
      {shipment.manifest ? (
        <p className="muted" data-track-last-manifest="1">
          Last manifest: {shipment.manifest.contactName}, {shipment.manifest.contactPhone}, {shipment.manifest.emails.join(', ')}
          {shipment.manifest.testsComment ? ` · Tests: ${shipment.manifest.testsComment}` : ''}
        </p>
      ) : null}
      <DetailsForm track={track} values={values} setValues={setValues} />
      <div className="st-actions">
        <button type="button" className="btn btn-primary" data-track-print-manifest="1" onClick={printManifest}>
          {only ? 'Print this box manifest' : 'Print manifest (all boxes)'}
        </button>
        {only ? (
          <button type="button" className="btn btn-secondary" data-track-print-box-label="1" onClick={() => printBoxLabel(only)}>
            Print box label
          </button>
        ) : null}
        <button type="button" className="btn btn-primary" data-track-shipment-csv="1" onClick={csv}>
          Export shipment CSV
        </button>
        {!only && canBatch ? (
          <button type="button" className="btn btn-secondary" data-track-print-all-labels="1" onClick={printAllLabels}>
            Print all box labels
          </button>
        ) : null}
        {!only ? (
          <button type="button" className="btn btn-secondary" onClick={removeShipment} data-track-remove-shipment="1">
            Remove shipment
          </button>
        ) : null}
      </div>
      {only ? (
        <SamplesTable items={only.items} />
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table st-table" data-track-boxes="1">
            <thead>
              <tr>
                <th>Box</th>
                <th>Box ID</th>
                <th className="num">Samples</th>
                <th>Packed</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shipment.boxes.map((box) => (
                <tr key={box.id} data-track-box-row={box.boxId}>
                  <td>{Ship.boxLabelText(box, shipment)}</td>
                  <td className="st-id">{box.boxId}</td>
                  <td className="num">{box.items.length}</td>
                  <td>{Ship.boxLabelModel(shipment, box, '').datePacked}</td>
                  <td>
                    <div className="btn-row" style={{ margin: 0 }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpenBox(shipment.id, box.id)}>
                        View
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => printBoxLabel(box)}>
                        Print label
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!canBatch && !only ? <p className="muted">Choose a label printer in Harvest Day settings to print every box label at once; or print each from its row.</p> : null}
    </section>
  )
}

/* ------------------------------------- the tab ------------------------------------- */

export function ShipmentsPanel({ cass }) {
  const company = D.useStore((state) => state.companyProfile) || {}
  const companyName = company.shortName || company.legalName || ''
  const track = cass.track
  const [view, setView] = R.useState({ shipmentId: '', boxId: '' })
  const [note, setNoteText] = R.useState('')
  const [problem, setProblem] = R.useState(false)
  const [code, setCode] = R.useState('')
  const open = Ship.openShipment(track)
  const past = (track.shipments || []).filter((shipment) => shipment.status === 'finished').slice().reverse()
  const shown = view.shipmentId ? (track.shipments || []).find((shipment) => shipment.id === view.shipmentId && shipment.status === 'finished') : null

  const setNote = (message, bad) => {
    setNoteText(message)
    setProblem(Boolean(bad))
  }

  function openBox(shipmentKey, boxKey) {
    setView({ shipmentId: shipmentKey, boxId: boxKey })
  }

  function startShipment() {
    const result = step((current) => Ship.startShipment(current, new Date()))
    setNote(result.message, !result.ok)
  }

  function lookup(event) {
    event.preventDefault()
    const value = code.trim()
    setCode('')
    if (!value) return
    const found = Ship.findBox(track, value)
    if (found && found.shipment.status === 'finished') {
      beep(true)
      openBox(found.shipment.id, found.box.id)
      setNote(`Opened ${Ship.boxLabelText(found.box, found.shipment)} of shipment ${found.shipment.shipmentId}.`, false)
      return
    }
    beep(false)
    setNote(Ship.looksLikeBoxCode(value) ? `${value} is not a box the app knows, or its shipment is not finished yet.` : `${value} is not a box code. Sample codes are scanned into a box while a shipment is open.`, true)
  }

  return (
    <div data-track-shipments="1">
      <style>{SCREEN_CSS}</style>
      {note ? (
        <div className={`banner ${problem ? 'warn' : 'ok'}`} data-track-ship-note="1">
          {note}
        </div>
      ) : null}
      {shown ? (
        <ShipmentView key={shown.id + view.boxId} cass={cass} shipment={shown} boxId={view.boxId} companyName={companyName} onBack={() => openBox('', '')} onOpenBox={openBox} setNote={setNote} />
      ) : (
        <div>
          {open ? (
            <PackingPanel shipment={open} onOpenBox={openBox} setNote={setNote} />
          ) : (
            <section className="panel panel-pad">
              <h2 className="section-title">Shipments</h2>
              <p className="muted" style={{ marginTop: 0 }}>
                Start a shipment, start a box, scan each sample's QR code into it, then stop the box. Finish the shipment to set the box count and print the box labels and the manifest.
              </p>
              <div className="btn-row">
                <button type="button" className="btn btn-primary" data-track-start-shipment="1" onClick={startShipment}>
                  Start shipment
                </button>
              </div>
            </section>
          )}
          <section className="panel panel-pad" style={{ marginTop: 14 }} data-track-past="1">
            <h2 className="section-title">Past shipments</h2>
            <form className="sh-scan" onSubmit={lookup}>
              <div className="field">
                <label>Scan a box label to open that box</label>
                <input type="text" autoComplete="off" spellCheck="false" value={code} placeholder="Click here, then scan a box QR" data-track-lookup="1" onChange={(event) => setCode(event.target.value)} />
              </div>
              <button type="submit" className="btn btn-secondary">
                Open
              </button>
            </form>
            {!past.length ? <Empty>No finished shipments yet.</Empty> : null}
            {past.length ? (
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table st-table" data-track-past-table="1">
                  <thead>
                    <tr>
                      <th>Shipment</th>
                      <th>Finished</th>
                      <th className="num">Boxes</th>
                      <th className="num">Samples</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {past.map((shipment) => (
                      <tr key={shipment.id} data-track-past-row={shipment.shipmentId}>
                        <td className="st-id">{shipment.shipmentId}</td>
                        <td>{whenShort(shipment.finishedAt)}</td>
                        <td className="num">{shipment.boxCount}</td>
                        <td className="num">{Ship.sampleCount(shipment)}</td>
                        <td>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openBox(shipment.id, '')}>
                            Open
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        </div>
      )}
    </div>
  )
}
