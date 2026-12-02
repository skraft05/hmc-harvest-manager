import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { fieldChoices } from './handLoad.jsx'
import { fmtTons, fmtWhen } from './ui.jsx'

const Held = M.Held

function heldRows(cass, commodity) {
  return Held.heldList(cass.harvests?.[commodity])
}

export function useHeldCount(commodity) {
  const cass = useCass()
  return heldRows(cass, commodity).length
}

/**
 * Loads keyed in before a grower or field was chosen. They sit here, flagged,
 * and stay out of settlements, exports, Audit all, Math Check, and the dashboard
 * until a grower is assigned.
 */
export function HeldLoads({ commodity }) {
  const cass = useCass()
  const hmc = commodity === 'hmc'
  const rows = heldRows(cass, commodity)
  const growers = (D.useStore((st) => st.growers) || []).filter((grower) => grower.active !== false)
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const [pick, setPick] = R.useState({})
  const [note, setNote] = R.useState('')
  if (!rows.length && !note) return null

  const contractsOf = (growerId) =>
    (hmc ? hmcContracts : cass.contracts || []).filter((contract) => contract.growerId === growerId && contract.active !== false && (hmc || contract.commodity === commodity))
  const choiceFor = (entry) => {
    const mine = pick[entry.id] || {}
    const growerId = mine.growerId ?? entry.growerId ?? ''
    const options = growerId ? contractsOf(growerId) : []
    const contract = options.find((item) => item.id === mine.contractId) || (options.length === 1 ? options[0] : null)
    const fields = hmc ? (contract?.fields || []).filter((item) => item.active !== false).map((item) => ({ id: item.id, name: item.name, field: item })) : fieldChoices(contract, cass.fields, growerId)
    const field = fields.find((item) => item.id === (mine.fieldId ?? entry.fieldId)) || null
    return { growerId, options, contract, fields, field }
  }
  const change = (entry, patch) => {
    setNote('')
    setPick((current) => {
      const before = current[entry.id] || {}
      const next = { ...before, ...patch }
      if (patch.growerId !== undefined && patch.growerId !== before.growerId) {
        delete next.contractId
        delete next.fieldId
      }
      return { ...current, [entry.id]: next }
    })
  }

  function assign(entry) {
    const { growerId, contract, field } = choiceFor(entry)
    const grower = growers.find((item) => item.id === growerId)
    if (!grower) {
      setNote(`Choose a grower for ticket ${entry.ticketNumber}.`)
      return
    }
    if (hmc) {
      if (!contract) {
        setNote(`${grower.name} has no active High Moisture Corn contract yet. Add one on the Growers tab, then assign ticket ${entry.ticketNumber}.`)
        return
      }
      const store = D.useStore.getState()
      const result = store.addLoad(Held.hmcLoadFrom(entry, { growerId: grower.id, contractId: contract.id, fieldId: field ? field.id : '' }))
      if (!result.ok) {
        setNote(result.message)
        return
      }
      updateCass((draft) => Held.removeHeld(draft.harvests.hmc, entry.id))
      setNote(`Ticket ${entry.ticketNumber} assigned to ${grower.name} and added to the loads.`)
      return
    }
    let result = { ok: false, message: '' }
    updateCass((draft) => {
      let bookId = field && !String(field.id).startsWith('contract:') ? field.id : ''
      if (field && String(field.id).startsWith('contract:')) {
        draft.fields = M.rememberFields(draft.fields, grower.id, [field.field], String(entry.row?.arrivedAt || '').slice(0, 4), () => newId('field'))
        bookId = (draft.fields || []).find((item) => item.growerId === grower.id && M.fieldNameKey(item.name) === M.fieldNameKey(field.name))?.id || ''
      }
      result = Held.releaseCassLoad(draft.harvests[commodity], entry.id, {
        customer: [grower.name, field?.name].filter(Boolean).join(' '),
        contractId: contract?.id || '',
        fieldId: bookId,
      })
    })
    setNote(result.ok ? `Ticket ${entry.ticketNumber} assigned to ${grower.name}.${contract ? '' : ' No contract is on this commodity for that grower yet.'}` : result.message)
  }

  function remove(entry) {
    updateCass((draft) => Held.removeHeld(draft.harvests[commodity], entry.id))
    setNote(`Removed ticket ${entry.ticketNumber}.`)
  }

  return (
    <section className="panel panel-pad cass-held" data-held-loads={commodity}>
      <h2 className="section-title">
        {Held.FLAG_TEXT} <span className="flag flag-warn" data-held-count={rows.length}>{rows.length}</span>
      </h2>
      <p className="muted" style={{ marginTop: 0 }}>
        These loads were saved before a grower or field was chosen. They are left out of settlements, exports, Audit all, Math Check, Dairy Analytics, and the dashboard until a grower is assigned. Pick the grower and field, then Assign.
      </p>
      {rows.length ? (
        <div className="dairy-table-scroll cass-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Ticket</th>
                <th>When</th>
                <th>Tons</th>
                <th>Moisture</th>
                <th>Truck</th>
                <th>Grower</th>
                <th>Contract</th>
                <th>Field</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((entry) => {
                const { growerId, options, contract, fields, field } = choiceFor(entry)
                const source = hmc ? entry.load || {} : entry.row || {}
                const tons = hmc ? source.deliveredTons : source.wetTons
                const moisture = hmc ? source.testedMoisture : source.moisturePct
                return (
                  <tr key={entry.id} data-held-ticket={entry.ticketNumber}>
                    <td>
                      <strong>{entry.ticketNumber}</strong>
                      <div><span className="flag flag-warn" data-held-flag="1">{Held.FLAG_TEXT}</span></div>
                    </td>
                    <td>{hmc ? fmtWhen(source.createdAt, '') : fmtWhen(source.arrivedAt, source.arrivedWall)}</td>
                    <td>{tons ? fmtTons(tons, 3) : '—'}</td>
                    <td>{moisture != null && moisture !== '' ? `${moisture}%` : '—'}</td>
                    <td>{[source.truckingCompanyName || source.haulerName, source.truckNumber].filter(Boolean).join(' · ') || '—'}</td>
                    <td>
                      <select aria-label={`Grower for ticket ${entry.ticketNumber}`} data-held-grower={entry.ticketNumber} value={growerId} onChange={(e) => change(entry, { growerId: e.target.value })}>
                        <option value="">Choose a grower</option>
                        {growers.map((grower) => (
                          <option key={grower.id} value={grower.id}>{grower.name}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {options.length > 1 ? (
                        <select aria-label={`Contract for ticket ${entry.ticketNumber}`} value={contract?.id || ''} onChange={(e) => change(entry, { contractId: e.target.value })}>
                          <option value="">Choose a contract</option>
                          {options.map((item) => (
                            <option key={item.id} value={item.id}>{item.name || 'Contract'}</option>
                          ))}
                        </select>
                      ) : contract ? (
                        contract.name || 'Contract'
                      ) : growerId ? (
                        <span className="muted">No contract yet</span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <select aria-label={`Field for ticket ${entry.ticketNumber}`} data-held-field={entry.ticketNumber} value={field?.id || ''} onChange={(e) => change(entry, { fieldId: e.target.value })}>
                        <option value="">{fields.length ? 'No field yet' : growerId ? 'No fields on file' : 'Choose a grower first'}</option>
                        {fields.map((item) => (
                          <option key={item.id} value={item.id}>{item.name}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <div className="btn-row" style={{ marginTop: 0 }}>
                        <button type="button" className="btn btn-primary btn-sm" data-held-assign={entry.ticketNumber} onClick={() => assign(entry)}>Assign</button>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => remove(entry)}>Remove</button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {note ? <p className="muted" data-held-note="1" style={{ marginBottom: 0 }}>{note}</p> : null}
    </section>
  )
}
