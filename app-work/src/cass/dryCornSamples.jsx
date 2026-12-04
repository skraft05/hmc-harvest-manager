import { h, R } from './react.js'
import { D } from './deps.js'
import { updateCass, getCass, recordGacLabel, M } from './store.js'

const DS = M.DS

function readLabelSettings() {
  if (typeof D.useStore.getState !== 'function') return {}
  return D.useStore.getState().sampleLabelSettings || {}
}

/**
 * Print the sample label for one dry corn load on the same label printer and
 * settings the Harvest Day tab uses. Without a chosen printer it opens the label
 * for printing, as HMC does. Returns the note to show.
 */
export async function printDryCornLabel(line, growerName) {
  const settings = readLabelSettings()
  const model = DS.labelModel({ ...line, growerName }, settings)
  if (!model.sampleId) return 'Enter a ticket number before printing a label.'
  const page = DS.labelPage(model, settings)
  const desk = window.hmcDesktop
  const field = (getCass().fields || []).find((item) => item.id === line.fieldId)
  const note = () =>
    recordGacLabel({
      source: 'gac-dry-corn',
      sampleId: model.sampleId,
      growerId: line.growerId || '',
      growerName: model.growerName,
      fieldId: line.fieldId || '',
      fieldName: line.fieldName || (field && field.name) || '',
      commodity: model.commodity,
      date: model.sampleDate,
      time: model.sampleTime,
      moisture: model.moisture,
      testWeight: model.testWeight,
      temperature: model.temperature,
    })
  if (settings.printerName && desk && desk.printHtmlSilent) {
    const result = await desk.printHtmlSilent({ html: page.html, deviceName: settings.printerName, pageWidthIn: page.widthIn, pageHeightIn: page.heightIn })
    if (!result || result.ok !== false) note()
    return (result && result.message) || `Label sent for Sample ID ${model.sampleId}.`
  }
  if (typeof D.printHtml === 'function') {
    D.printHtml(page.title, DS.labelHtml(model), { kind: 'label', labelWidthIn: page.widthIn, labelHeightIn: page.heightIn })
    note()
    return `Label ready for Sample ID ${model.sampleId}.`
  }
  return 'Printing is available in the desktop app.'
}

function Pill({ on, title, children }) {
  return (
    <span className={`gac-pill${on ? ' is-on' : ''}`} title={title || ''}>
      {children}
    </span>
  )
}

/**
 * Dry corn at the sample bench: the GAC bridge, the GAC-A and GAC-B moisture units,
 * and the sample label printer, shared with the HMC side of Harvest Day. A GAC reading is
 * matched to a scale load by ticket number (Sample ID = ticket), the same rule HMC
 * uses. Typed moisture in the load table always works without any equipment.
 */
export function SampleStation({ commodity, lines, growerName, note, setNote }) {
  const readings = D.useStore((st) => st.gacReadings) || []
  const labelSettings = D.useStore((st) => st.sampleLabelSettings) || {}
  const [status, setStatus] = R.useState(null)
  const pending = R.useMemo(() => DS.pendingForLoads(readings, lines), [readings, lines])
  const elsewhere = R.useMemo(() => DS.pendingElsewhere(readings, lines).length, [readings, lines])

  R.useEffect(() => {
    const desk = window.hmcDesktop
    if (!desk || !desk.onGacReading) return undefined
    const stop = desk.onGacReading((reading) => {
      const store = D.useStore.getState()
      if (store.ingestGacReading && store.ingestGacReading({ ...reading, status: 'pending' })) {
        setNote(`${reading.gacUnit}: Sample ${reading.sampleId} → ${reading.moisturePct}% / ${reading.testWeightLbsBu} lb/bu`)
      }
    })
    const poll = () => {
      if (desk.getGacStatus) desk.getGacStatus().then((value) => setStatus(value))
    }
    poll()
    const timer = window.setInterval(poll, 4000)
    return () => {
      if (stop) stop()
      window.clearInterval(timer)
    }
  }, [])

  function applyOne(reading) {
    const key = DS.ticketKey(reading.sampleId)
    let applied = null
    updateCass((d) => {
      const hv = d.harvests[commodity]
      hv.loads = (hv.loads || []).map((load) => {
        if (DS.ticketKey(load.ticketNumber) !== key) return load
        applied = DS.applyReading(load, reading)
        return applied
      })
    })
    const store = D.useStore.getState()
    if (store.setGacReadingStatus) store.setGacReadingStatus(reading.id, 'applied')
    setNote(`Loaded ${reading.gacUnit} Sample ${reading.sampleId} into ticket ${reading.sampleId}: ${reading.moisturePct}% moisture, ${reading.testWeightLbsBu} lb/bu.`)
    if (labelSettings.autoPrintOnSample && applied) {
      const line = lines.find((item) => DS.ticketKey(item.ticketNumber) === key) || applied
      printDryCornLabel({ ...line, ...applied }, growerName(line.growerId)).then(setNote)
    }
  }

  async function importCsv() {
    const desk = window.hmcDesktop
    if (!desk || !desk.importGacCsv) {
      setNote('Importing a readings file is available in the desktop app.')
      return
    }
    const result = await desk.importGacCsv()
    if (result.cancelled) return
    if (!result.ok) {
      setNote(result.message)
      return
    }
    const store = D.useStore.getState()
    const count = store.ingestGacReadings ? store.ingestGacReadings(result.readings || []) : 0
    setNote(`Imported ${count} new GAC reading${count === 1 ? '' : 's'}.`)
  }

  const desk = window.hmcDesktop || {}
  return (
    <section className="panel panel-pad" aria-label="Dry corn sample station" data-dry-station>
      <h2 className="section-title">Sample station</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        The GAC units and the sample label printer are the same equipment the Harvest Day tab uses. A GAC reading fills a load when its Sample ID is the scale ticket number. You can still type the moisture on any load.
      </p>
      <div className="gac-status-strip" aria-label="GAC status">
        <Pill on={status && status.bridgeRunning} title={(status && status.bridgeLog) || ''}>
          Bridge {status && status.bridgeRunning ? 'on' : '—'}
        </Pill>
        <Pill on={status && status.A}>GAC-A {status && status.A ? 'online' : '—'}</Pill>
        <Pill on={status && status.B}>GAC-B {status && status.B ? 'online' : '—'}</Pill>
        <span className="muted gac-status-hint">
          {(status && status.lastError) || (status && status.bridgeRunning ? 'GAC bridge running in app · Sample ID = ticket' : 'GAC bridge starts with the desktop app · Sample ID = ticket')}
        </span>
        {desk.restartGacBridge ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() =>
              desk.restartGacBridge().then((result) => {
                setNote(result.message)
                if (desk.getGacStatus) desk.getGacStatus().then((value) => setStatus(value))
              })
            }
          >
            Restart bridge
          </button>
        ) : null}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void importCsv()}>
          Import readings.csv
        </button>
        {desk.revealGacFolder ? (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void desk.revealGacFolder()}>
            Open bridge folder
          </button>
        ) : null}
      </div>
      <p className="muted" style={{ marginBottom: 0 }}>
        {labelSettings.printerName ? `Label printer: ${labelSettings.printerName}. ` : 'No label printer is chosen yet, so a label opens for printing. Choose the printer under Company & Access, Sample label printer, the same setting HMC uses. '}
        {labelSettings.autoPrintOnSample ? 'A label prints when a reading is applied.' : 'Use Print label on a load to print its label.'}
      </p>
      {note ? <div className="banner ok" style={{ marginTop: 12 }}>{note}</div> : null}
      {pending.length ? (
        <div style={{ marginTop: 12 }} aria-label="Pending GAC samples for dry corn loads" data-dry-pending>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <strong>Pending GAC samples for these loads ({pending.length})</strong>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-apply-all-gac
              onClick={() => {
                for (const reading of pending) applyOne(reading)
              }}
            >
              Apply all
            </button>
          </div>
          <div className="gac-pending-list">
            {pending.map((reading) => (
              <div className="gac-pending-row" key={reading.id}>
                <div>
                  <strong>
                    {reading.gacUnit} · Sample {reading.sampleId}
                  </strong>
                  <div className="muted">
                    {reading.moisturePct}% moist · {reading.testWeightLbsBu} lb/bu
                    {reading.receivedAt ? ` · ${String(reading.receivedAt).replace('T', ' ').slice(0, 19)}` : ''}
                  </div>
                </div>
                <div className="gac-pending-actions">
                  <button type="button" className="btn btn-primary btn-sm" data-apply-gac={reading.sampleId} onClick={() => applyOne(reading)}>
                    Apply
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {elsewhere ? (
        <p className="muted" style={{ marginBottom: 0 }}>
          {elsewhere} other pending GAC sample{elsewhere === 1 ? '' : 's'} {elsewhere === 1 ? 'has' : 'have'} no matching dry corn ticket here. They stay in the HMC pending inbox on Harvest Day.
        </p>
      ) : null}
    </section>
  )
}
