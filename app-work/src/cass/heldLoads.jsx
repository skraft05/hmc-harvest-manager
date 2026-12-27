import { h, R } from './react.js'
import { D } from './deps.js'
import { saveRecord } from './saveRecord.js'
import { saveStep, UndoButton } from './undo.jsx'
import { useCass, updateCass, newId, M } from './store.js'
import { fieldChoices, fieldsOfContracts, contractOfField } from './handLoad.jsx'
import { fmtTons, fmtWhen, NoteLine } from './ui.jsx'
import Info from './missingInfo.cjs'
import Commodities from './commodities.cjs'
import { moistureProblem } from './moistureLimits.cjs'
import { openLoads, scrollToList, takeLoadsFocus } from './openLoads.js'

const Held = M.Held
const SHOWN = 50

function heldRows(cass, commodity) {
  return Held.heldList(cass.harvests?.[commodity])
}

export function useHeldCount(commodity) {
  const cass = useCass()
  return heldRows(cass, commodity).length
}

/** On the Load audit, which lists only finished HMC loads: where the rest are. */
export function HmcWaiting() {
  const count = useHeldCount('hmc')
  if (!count) return null
  return (
    <div className="page cass-page" style={{ paddingBottom: 16 }}>
      <div className="banner warn missing-strip" data-hmc-waiting={count}>
        <span>{count.toLocaleString('en-US')} HMC ticket{count === 1 ? ' is' : 's are'} on the Harvest Day waiting list and not in this audit yet.</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => openLoads('hmc')}>Open the waiting list</button>
      </div>
    </div>
  )
}

/**
 * Loads keyed in before a grower or field was chosen. They sit here, flagged,
 * and stay out of settlements, exports, Audit all, Math Check, and the dashboard
 * until a grower is assigned. An HMC ticket from the scale file waits here for its
 * moisture and bushel weight as well.
 */
export function HeldLoads({ commodity }) {
  const cass = useCass()
  const hmc = commodity === 'hmc'
  const rows = heldRows(cass, commodity)
  const growers = (D.useStore((st) => st.growers) || []).filter((grower) => grower.active !== false)
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const [pick, setPick] = R.useState({})
  const [note, showNote] = R.useState('')
  const [undo, setUndo] = R.useState(null)
  const setNote = (text, step = null) => {
    showNote(text)
    setUndo(() => step)
  }
  const [search, setSearch] = R.useState('')
  const [shown, setShown] = R.useState(SHOWN)
  const box = R.useRef(null)
  R.useEffect(() => {
    if (hmc && takeLoadsFocus(commodity)) scrollToList(box.current)
  }, [])
  if (!rows.length && !note) return null

  const contractsOf = (growerId, year) => {
    const mine = (hmc ? hmcContracts : cass.contracts || []).filter((contract) => contract.growerId === growerId && contract.active !== false && (hmc || contract.commodity === commodity))
    return hmc ? mine : M.contractsForYear(mine, commodity, year)
  }
  const choiceFor = (entry) => {
    const mine = pick[entry.id] || {}
    const known = entry.growerId || (entry.fromScale ? M.bestGrower(entry.load?.scaleCustomer, growers)?.id : '')
    const growerId = mine.growerId ?? known ?? ''
    const options = growerId ? contractsOf(growerId, M.yearOf(entry.row || {})) : []
    const chosen = options.find((item) => item.id === mine.contractId) || (options.length === 1 ? options[0] : null)
    const byField = !hmc && !M.isDryCorn(commodity)
    const fields = hmc ? (chosen?.fields || []).filter((item) => item.active !== false).map((item) => ({ id: item.id, name: item.name, field: item })) : byField ? fieldsOfContracts(options, cass.fields, growerId) : fieldChoices(chosen, cass.fields, growerId)
    const wanted = entry.load?.scaleFieldName || entry.load?.fieldName || ''
    const named = mine.fieldId == null && wanted ? fields.find((item) => M.fieldNameKey(item.name) === M.fieldNameKey(wanted)) : null
    const field = fields.find((item) => item.id === (mine.fieldId ?? entry.fieldId)) || named || null
    const contract = chosen || (byField ? contractOfField(options, field) : null)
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

  const moveHmc = (entry, { growerId, contract, field }) => {
    const impossible = moistureProblem(entry.load?.testedMoisture, 'hmc')
    if (impossible) return `Ticket ${entry.ticketNumber}: ${impossible}`
    const store = D.useStore.getState()
    const result = store.addLoad(Held.hmcLoadFrom(entry, { growerId, contractId: contract.id, fieldId: field ? field.id : '' }))
    return result.ok ? '' : result.message
  }
  const isReady = (entry) => {
    const { growerId, contract } = choiceFor(entry)
    return hmc && Boolean(growerId && contract) && !Held.missingTests(entry).length
  }
  const ready = hmc ? rows.filter(isReady) : []

  function assignReady() {
    const moved = []
    const problems = []
    const kept = saveRecord(() => {
      for (const entry of ready) {
        const problem = moveHmc(entry, choiceFor(entry))
        if (problem) problems.push(problem)
        else moved.push(entry.id)
      }
      updateCass((draft) => {
        for (const id of moved) Held.removeHeld(draft.harvests.hmc, id)
      })
    }, { blank: true })
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    setNote([`${moved.length} ticket${moved.length === 1 ? '' : 's'} assigned and added to the loads.`, ...problems].join(' '))
  }

  function saveTest(entry, ask, input) {
    const problem = Info.valueProblem(ask, input.value)
    setNote(problem && `Ticket ${entry.ticketNumber}: ${problem}`)
    if (problem || input.value === input.defaultValue) return
    const kept = saveRecord(() => updateCass((draft) => Info.setValue(draft, commodity, entry.ticketNumber, ask, input.value)))
    if (!kept.ok) setNote(kept.message)
  }

  function assign(entry) {
    const { growerId, options, contract, field } = choiceFor(entry)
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
      const missing = Held.testFlagText(entry)
      if (missing) {
        setNote(`Ticket ${entry.ticketNumber} ${missing.toLowerCase()} before it can be added to the loads.`)
        return
      }
      const kept = saveRecord(() => {
        const problem = moveHmc(entry, { growerId: grower.id, contract, field })
        if (problem) return { ok: false, message: problem }
        updateCass((draft) => Held.removeHeld(draft.harvests.hmc, entry.id))
        return { ok: true }
      }, { blank: true })
      setNote(!kept.ok ? kept.message : `Ticket ${entry.ticketNumber} assigned to ${grower.name} and added to the loads.`)
      return
    }
    if (options.length > 1 && !contract && !M.isDryCorn(commodity)) {
      setNote(`Choose the field or the contract for ticket ${entry.ticketNumber}. ${field ? `${field.name} does not settle which contract it belongs to.` : 'It has no field yet.'}`)
      return
    }
    let result = { ok: false, message: '' }
    const kept = saveRecord(() => updateCass((draft) => {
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
    }))
    setNote(!kept.ok ? kept.message : result.ok ? `Ticket ${entry.ticketNumber} assigned to ${grower.name}.${contract ? '' : ' No contract is on this commodity for that grower yet.'}` : result.message)
  }

  function remove(entry) {
    const source = entry.load || entry.row || {}
    const tons = source.deliveredTons || source.wetTons
    if (!window.confirm(`Remove ticket ${entry.ticketNumber}${tons ? ` (${fmtTons(tons)} tons)` : ''} from the waiting list? You can undo it right after.`)) return
    const kept = saveStep(() => updateCass((draft) => Held.removeHeld(draft.harvests[commodity], entry.id)), { blank: true })
    setNote(!kept.ok ? kept.message : `Removed ticket ${entry.ticketNumber}.`, kept.undo)
  }

  const words = search.trim().toLowerCase()
  const found = words
    ? rows.filter((entry) => `${entry.ticketNumber} ${entry.load?.scaleCustomer || ''} ${entry.load?.truckNumber || ''} ${entry.row?.truckNumber || ''} ${growers.find((grower) => grower.id === entry.growerId)?.name || ''}`.toLowerCase().includes(words))
    : rows
  const asks = hmc ? Commodities.commodityById(commodity).asks : []

  return (
    <section ref={box} className="panel panel-pad cass-held" data-held-loads={commodity}>
      <h2 className="section-title">
        {hmc ? 'Waiting list' : Held.FLAG_TEXT} <span className="flag flag-warn" data-held-count={rows.length}>{rows.length}</span>
      </h2>
      <p className="muted" style={{ marginTop: 0 }}>
        {hmc
          ? 'These tickets are saved but not finished. Scale tickets with no Harvest Day load wait here for moisture and bushel weight, and loads saved without a grower or field wait here too. They are left out of settlements, exports, Audit all, Math Check, Dairy Analytics, and the dashboard until they are assigned. Fill in what is flagged, then Assign.'
          : 'These loads were saved before a grower or field was chosen. They are left out of settlements, exports, Audit all, Math Check, Dairy Analytics, and the dashboard until a grower is assigned. Pick the grower and field, then Assign.'}
      </p>
      {rows.length > SHOWN || ready.length > 1 ? (
        <div className="cass-toolbar">
          <div className="field" style={{ minWidth: 240 }}>
            <label>Ticket, customer, truck, or grower</label>
            <input type="search" value={search} placeholder="Filter" onChange={(e) => { setSearch(e.target.value); setShown(SHOWN) }} />
          </div>
          {ready.length > 1 ? <button type="button" className="btn btn-primary btn-sm" data-held-assign-all="1" onClick={assignReady}>Assign all {ready.length} ready loads</button> : null}
        </div>
      ) : null}
      {rows.length ? (
        <div className="dairy-table-scroll cass-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Ticket</th>
                <th>When</th>
                <th>Tons</th>
                <th>Moisture</th>
                {hmc ? <th>Bushel weight</th> : null}
                <th>Truck</th>
                <th>Grower</th>
                <th>Contract</th>
                <th>Field</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {found.slice(0, shown).map((entry) => {
                const { growerId, options, contract, fields, field } = choiceFor(entry)
                const needs = !hmc || !growerId ? Held.FLAG_TEXT : !contract ? 'Needs contract' : fields.length && !field ? 'Needs field' : ''
                const source = hmc ? entry.load || {} : entry.row || {}
                const tons = hmc ? source.deliveredTons : source.wetTons
                const moisture = hmc ? source.testedMoisture : source.moisturePct
                return (
                  <tr key={entry.id} data-held-ticket={entry.ticketNumber}>
                    <td>
                      <strong>{entry.ticketNumber}</strong>
                      {needs ? <div><span className="flag flag-warn" data-held-flag="1">{needs}</span></div> : null}
                      {hmc && Held.testFlagText(entry) ? <div><span className="flag flag-warn" data-held-tests="1">{Held.testFlagText(entry)}</span></div> : null}
                    </td>
                    <td>{hmc ? fmtWhen(source.createdAt, '') : fmtWhen(source.arrivedAt, source.arrivedWall)}</td>
                    <td>{tons ? fmtTons(tons, 3) : '—'}</td>
                    {hmc ? (
                      asks.map((ask) => (
                        <td key={ask.key}>
                          <input
                            key={`${ask.key}-${source[ask.key] ?? ''}`}
                            type="number"
                            step="0.1"
                            min="0"
                            className="cass-moisture-input"
                            aria-label={`${ask.label} for ticket ${entry.ticketNumber}`}
                            defaultValue={source[ask.key] || ''}
                            onBlur={(e) => saveTest(entry, ask, e.currentTarget)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur()
                            }}
                          />
                          <span className="muted"> {ask.unit}</span>
                        </td>
                      ))
                    ) : (
                      <td>{moisture != null && moisture !== '' ? `${moisture}%` : '—'}</td>
                    )}
                    <td>{[source.truckingCompanyName || source.haulerName, source.truckNumber].filter(Boolean).join(' · ') || '—'}</td>
                    <td>
                      <select aria-label={`Grower for ticket ${entry.ticketNumber}`} data-held-grower={entry.ticketNumber} value={growerId} onChange={(e) => change(entry, { growerId: e.target.value })}>
                        <option value="">Choose a grower</option>
                        {growers.map((grower) => (
                          <option key={grower.id} value={grower.id}>{grower.name}</option>
                        ))}
                      </select>
                      {source.scaleCustomer ? <div className="muted">Scale: {source.scaleCustomer}</div> : null}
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
                      {hmc && !field && (source.scaleFieldName || source.fieldName) ? <div className="muted">Named {source.scaleFieldName || source.fieldName}</div> : null}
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
          {found.length > shown ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShown(shown + SHOWN)}>Show more ({(found.length - shown).toLocaleString('en-US')} left)</button> : null}
        </div>
      ) : null}
      {note ? <NoteLine text={note} data-held-note="1" style={{ marginBottom: 0 }} /> : null}
      <UndoButton undo={undo} doneText="Undone. The ticket is back on the waiting list." onDone={(text) => setNote(text)} />
    </section>
  )
}
