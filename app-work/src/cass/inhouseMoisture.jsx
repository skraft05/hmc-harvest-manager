import { h, R } from './react.js'
import { saveRecord } from './saveRecord.js'
import { useCass, updateCass, newId, M } from './store.js'
import { D } from './deps.js'
import { fmtPct, fmtWhen, Text, Select, Empty, NoteLine } from './ui.jsx'

const Moist = M.Moist

function pad(n) {
  return String(n).padStart(2, '0')
}

function localStamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function blankForm() {
  return { fieldKey: '', moisture: '', testedAt: localStamp(new Date()), scope: 'range', ticket: '', testedBy: '', note: '' }
}

function statusText(reading) {
  if (reading.status === 'blocked') return 'Not applied'
  if (reading.status === 'unused') return 'No loads'
  if (reading.status === 'covered') return 'Covered by another source'
  return `Applied to ${reading.used.length} load${reading.used.length === 1 ? '' : 's'}`
}

/** In-house moisture readings: entered here, assigned to one truck or to all trucks until the next test in that field. */
export function InhouseMoisture({ commodity, lines, moisture }) {
  const s = useCass()
  const harvest = s.harvests[commodity]
  const [form, setForm] = R.useState(blankForm)
  const [editing, setEditing] = R.useState('')
  const [note, setNote] = R.useState('')
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value, ...(key === 'fieldKey' ? { ticket: '' } : {}) }))

  const fields = []
  const byKey = new Map()
  for (const line of lines) {
    if (!line.moistureFieldKey) continue
    if (!byKey.has(line.moistureFieldKey)) {
      const row = { key: line.moistureFieldKey, label: line.moistureFieldLabel || line.customer, aliases: [], loads: 0, lab: 0, inhouse: 0, needed: 0, tickets: [] }
      byKey.set(line.moistureFieldKey, row)
      fields.push(row)
    }
    const row = byKey.get(line.moistureFieldKey)
    for (const alias of line.moistureFieldAliases || []) if (!row.aliases.includes(alias)) row.aliases.push(alias)
    row.loads += 1
    row.tickets.push(line)
    if (line.moistureNeeded) row.needed += 1
    else if (line.moistureSource === 'lab') row.lab += 1
    else row.inhouse += 1
  }
  const readings = (moisture?.readings || []).slice().sort((a, b) => String(b.testedAt).localeCompare(String(a.testedAt)))
  const picked = byKey.get(form.fieldKey)
  const loadInfo = lines.map((line) => ({ ticketNumber: line.ticketNumber, fieldKey: line.moistureFieldKey, fieldLabel: line.moistureFieldLabel, fieldAliases: line.moistureFieldAliases || [] }))
  const log = (harvest.readingLog || []).slice().reverse()
  const rangeHours = moisture?.rangeMaxHours ?? Moist.DEFAULT_RANGE_HOURS
  const setScreen = D.useStore((st) => st.setScreen)
  const neededTotal = fields.reduce((sum, row) => sum + row.needed, 0)

  function reset() {
    setForm(blankForm())
    setEditing('')
  }

  function save() {
    const field = byKey.get(form.fieldKey)
    const input = {
      scope: form.scope,
      moisturePct: form.moisture,
      testedAt: form.testedAt ? new Date(form.testedAt).toISOString() : '',
      fieldKey: form.fieldKey,
      fieldAliases: field ? field.aliases : [],
      fieldLabel: field ? field.label : '',
      ticketNumber: form.scope === 'truck' ? form.ticket : '',
      testedBy: form.testedBy,
      note: form.note,
    }
    let result = { ok: false, message: '' }
    const kept = saveRecord(() => updateCass((d) => {
      const hv = d.harvests[commodity]
      const ctx = { loads: loadInfo, newId }
      result = editing ? Moist.updateReading(hv, editing, input, ctx) : Moist.addReading(hv, input, ctx)
    }))
    setNote(kept.ok ? result.message : kept.message)
    if (kept.ok && result.ok) reset()
  }

  function edit(reading) {
    setEditing(reading.id)
    const row = Moist.matchFieldRow(reading, fields)
    setForm({
      fieldKey: row ? row.key : reading.fieldKey,
      moisture: String(reading.moisturePct),
      testedAt: localStamp(new Date(reading.testedAt)),
      scope: reading.scope,
      ticket: reading.ticketNumber,
      testedBy: reading.testedBy,
      note: reading.note,
    })
    setNote('')
  }

  function remove(reading) {
    const loads = reading.covers.length
    const ok = window.confirm(`Delete the ${fmtPct(reading.moisturePct)} reading for ${reading.fieldLabel}? ${loads} load${loads === 1 ? '' : 's'} will be recalculated and may show Moisture needed.`)
    if (!ok) return
    let result = { message: '' }
    const kept = saveRecord(() => updateCass((d) => {
      result = Moist.deleteReading(d.harvests[commodity], reading.id, { newId })
    }))
    if (kept.ok && editing === reading.id) reset()
    setNote(kept.ok ? result.message : kept.message)
  }

  return (
    <section className="panel panel-pad cass-section" data-inhouse-moisture="1">
      <h2 className="section-title">In-house moisture</h2>
      <p className="muted">
        For a company that reads its own moisture samples. Each reading is for one field. Assign it to one truck (by ticket), or to all trucks until the next test in that field: every load from that field that arrives at or after the test time, up to the next in-house reading for the same field (and never longer than the range limit below). A reading never applies to another field, and it stays with its field if that field is mapped to a field record later. A load with no lab test and no reading for its own field shows Moisture needed and is not figured. A lab import keeps working as before; if a load has both, an in-house reading assigned to that truck wins, then the lab test, then an in-house range reading. You can pick a source on a load, and every change is listed in the audit trail below.
      </p>
      <p className="muted" data-range-limit="1">
        Range limit: <strong>{Moist.hoursText(rangeHours)}</strong>. An all-trucks reading stops covering loads that arrive more than this long after the test, and those loads show Moisture needed. The limit is a company setting on Pricing Rules (default {Moist.DEFAULT_RANGE_HOURS} hours, from {Moist.MIN_RANGE_HOURS} to {Moist.MAX_RANGE_HOURS}).{' '}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setScreen('pricing')}>Pricing Rules</button>
      </p>
      {neededTotal ? <div className="banner warn" data-moisture-needed="1">{neededTotal} load{neededTotal === 1 ? '' : 's'} need moisture. They are not figured into pay until a lab test or an in-house reading for their own field exists.</div> : null}
      {fields.length ? (
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Field</th>
                <th>Loads</th>
                <th>Lab import</th>
                <th>In-house</th>
                <th>Moisture needed</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((row) => (
                <tr key={row.key} className={row.needed ? 'cass-row-over' : ''}>
                  <td>{row.label}</td>
                  <td>{row.loads}</td>
                  <td>{row.lab}</td>
                  <td>{row.inhouse}</td>
                  <td>{row.needed ? <span className="flag flag-warn">{row.needed} need moisture</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">Load scale tickets first. Fields come from the scale customer or the field set on each load.</p>
      )}

      <h3 className="cass-subhead">{editing ? 'Change reading' : 'New reading'}</h3>
      <div className="field-grid cols-4">
        <Select label="Field" blank="Choose a field" value={form.fieldKey} onChange={set('fieldKey')} options={fields.map((row) => [row.key, `${row.label} (${row.loads} load${row.loads === 1 ? '' : 's'})`])} />
        <Text label="Moisture %" type="number" value={form.moisture} onChange={set('moisture')} />
        <Text label="Tested (date and time)" type="datetime-local" value={form.testedAt} onChange={set('testedAt')} />
        <Select
          label="Applies to"
          value={form.scope}
          onChange={set('scope')}
          options={[
            ['range', Moist.SCOPE_LABEL.range],
            ['truck', Moist.SCOPE_LABEL.truck],
          ]}
        />
        {form.scope === 'truck' ? (
          <Select label="Ticket" blank={picked ? 'Choose a ticket' : 'Choose a field first'} value={form.ticket} onChange={set('ticket')} options={(picked ? picked.tickets : []).map((line) => [line.ticketNumber, `${line.ticketNumber} · ${fmtWhen(line.arrivedAt, line.arrivedWall)}${line.truckNumber ? ` · truck ${line.truckNumber}` : ''}`])} />
        ) : null}
        <Text label="Tested by or meter (optional)" value={form.testedBy} onChange={set('testedBy')} placeholder="Example: scale house meter 2" />
        <Text label="Note (optional)" value={form.note} onChange={set('note')} />
      </div>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" data-save-reading="1" onClick={save}>{editing ? 'Save change' : 'Save reading'}</button>
        {editing ? (
          <button type="button" className="btn btn-secondary" onClick={reset}>Cancel</button>
        ) : null}
      </div>
      {note ? <NoteLine text={note} data-reading-note="1" /> : null}

      <h3 className="cass-subhead">Readings</h3>
      {readings.length ? (
        <div className="dairy-table-scroll">
          <table className="data-table" data-readings="1">
            <thead>
              <tr>
                <th>Tested</th>
                <th>Field</th>
                <th>Moisture</th>
                <th>Applies to</th>
                <th>Loads</th>
                <th>Tested by</th>
                <th>Note</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {readings.map((reading) => (
                <tr key={reading.id} className={reading.status === 'blocked' ? 'cass-row-over' : ''}>
                  <td>{fmtWhen(reading.testedAt)}</td>
                  <td>{reading.fieldLabel || '—'}</td>
                  <td>{fmtPct(reading.moisturePct)}</td>
                  <td>{reading.scope === 'truck' ? `Ticket ${reading.ticketNumber}` : Moist.SCOPE_LABEL.range}</td>
                  <td>{reading.covers.length}</td>
                  <td>{reading.testedBy || '—'}</td>
                  <td>{reading.note || '—'}</td>
                  <td>
                    <span className={`flag ${reading.status === 'blocked' || reading.status === 'unused' ? 'flag-warn' : ''}`}>{statusText(reading)}</span>
                    {reading.statusNote && (reading.status === 'blocked' || reading.status === 'unused') ? <div className="muted cass-hint">{reading.statusNote}</div> : null}
                  </td>
                  <td>
                    <div className="btn-row" style={{ marginTop: 0 }}>
                      <button type="button" className="btn btn-secondary btn-sm" data-edit-reading={reading.id} onClick={() => edit(reading)}>Edit</button>
                      <button type="button" className="btn btn-secondary btn-sm" data-delete-reading={reading.id} onClick={() => remove(reading)}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No in-house readings for this commodity yet.</Empty>
      )}

      <details style={{ marginTop: 12 }}>
        <summary>Audit trail ({log.length})</summary>
        {log.length ? (
          <ul className="muted" data-reading-log="1">
            {log.slice(0, 100).map((entry) => (
              <li key={entry.id}>{fmtWhen(entry.at)} — {entry.summary}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing has been changed yet.</p>
        )}
      </details>
    </section>
  )
}
