import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { NoteLine, Text, Select, fmtDate, fmtTons, fmtWhen } from './ui.jsx'
import Entry from './harvestDayEntry.cjs'
import Scale from './scaleImport.cjs'
import { saveRecord } from './saveRecord.js'
import { saveStep, UndoButton } from './undo.jsx'
import Arrival from './arrival.cjs'
import Edit from './loadEdit.cjs'
import { moistureProblem } from './moistureLimits.cjs'
import { typedTicket, loadLine, freshLine } from './ticketChoice.js'

export const fieldChoices = Entry.fieldChoices

/** Every field a grower's silage contracts list, then the grower's saved fields. */
export function fieldsOfContracts(contracts, book, growerId) {
  return fieldChoices({ fields: contracts.flatMap((contract) => contract.fields || []) }, book, growerId)
}

/** The one contract that lists a chosen field, or null. */
export function contractOfField(contracts, choice) {
  const listed = M.contractsWithField(contracts, choice?.field)
  return listed.length === 1 ? listed[0] : null
}

function arrivedFrom(date, time) {
  const at = Arrival.stamp(date, time)
  const when = new Date(at.createdAt)
  return {
    arrivedAt: at.createdAt,
    arrivedWall: when.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  }
}

/**
 * `lines` are the loads as the list shows them. `edit` is a request from that
 * list to open one: { ticket }, a new object for each click.
 */
export function HandLoad({ commodity, title = 'New load', intro = '', lines = [], edit = null }) {
  const cass = useCass()
  const growers = (D.useStore((state) => state.growers) || []).filter((grower) => grower.active !== false)
  const allGrowers = D.useStore((state) => state.growers) || []
  const companies = (D.useStore((state) => state.truckingCompanies) || []).filter((company) => company.active !== false)
  const harvest = cass.harvests[commodity]
  const contracts = (cass.contracts || []).filter((contract) => contract.commodity === commodity && contract.active !== false)
  const [growerId, setGrowerId] = R.useState('')
  const [contractId, setContractId] = R.useState('')
  const [fieldId, setFieldId] = R.useState('')
  const [ticket, setTicket] = R.useState('')
  // Empty means now. See arrival.cjs.
  const [date, setDate] = R.useState('')
  const [time, setTime] = R.useState('')
  // The saved load being changed: { ticket, start }, where `start` is what the form opened with.
  const [editing, setEditing] = R.useState(null)
  const box = R.useRef(null)
  const dry = M.isDryCorn(commodity)
  const boxes = editing ? { date, time } : Arrival.shown(date, time)
  const year = String(boxes.date).slice(0, 4)
  const allOfGrower = contracts.filter((contract) => contract.growerId === growerId)
  const growerContracts = contractsShown(growerId, year, editing ? contractId : '')
  const chosenContract = growerContracts.find((item) => item.id === contractId) || (growerContracts.length === 1 ? growerContracts[0] : null)
  const fields = fieldsShown(chosenContract, growerContracts, growerId)
  const field = fields.find((item) => item.id === fieldId) || null
  const contract = chosenContract || (dry ? null : contractOfField(growerContracts, field))
  const chooseContractText = field ? `${field.name} does not settle which contract this load belongs to. Choose the contract.` : 'Choose the field, or which contract this load belongs to.'
  const [gross, setGross] = R.useState('')
  const [tare, setTare] = R.useState('')
  const [net, setNet] = R.useState('')
  const [haulerId, setHaulerId] = R.useState('')
  const [truck, setTruck] = R.useState('')
  const [driver, setDriver] = R.useState('')
  const [chopperId, setChopperId] = R.useState('')
  const [moisture, setMoisture] = R.useState('')
  const [note, showNote] = R.useState('')
  const [undo, setUndo] = R.useState(null)
  const setNote = (text, step = null) => {
    showNote(text)
    setUndo(() => step)
  }
  const weights = M.scaleTicket({ grossLb: gross, tareLb: tare, netLb: net })
  // A number two loads can have is asked about; the choice is the full number the load is saved under.
  const [choice, setChoice] = R.useState('')
  const used = typedTicket(commodity, ticket)
  const choices = used ? [...used.loads.map((load) => [load.label, `${(harvest.loads || []).some((row) => String(row.ticketNumber).trim() === load.label) ? 'Edit' : 'Replace'} ${loadLine(load)}`]), ...used.fresh.map((item) => [item.label, freshLine(item)])] : []
  const chosen = choices.find(([label]) => label === choice)?.[0] || ''
  const saveAs = editing ? editing.ticket : used ? chosen : ticket.trim()
  const scalePlace = used?.fresh.find((item) => item.label === chosen)?.place || ''
  const existing = saveAs ? (harvest.loads || []).find((load) => String(load.ticketNumber).trim() === saveAs) : null
  const grower = growers.find((item) => item.id === growerId) || null
  const choppers = (cass.choppers || []).filter((chopper) => chopper.active !== false)
  const form = { growerId, contractId: contract?.id || '', fieldId: field?.id || '', date, time, gross, tare, net, haulerId, truck, driver, chopperId, moisture }
  const settled = (number) => Boolean(harvest.assign?.[number]?.settled || harvest.assign?.[number]?.settledAt)

  R.useEffect(() => {
    if (!edit) return
    if (openEdit(edit.ticket)) box.current?.scrollIntoView({ block: 'start' })
  }, [edit])

  /** The grower's contracts for the load's year, and the one a saved load is already on. */
  function contractsShown(id, forYear, ownId) {
    const all = contracts.filter((item) => item.growerId === id)
    const inYear = M.contractsForYear(all, commodity, forYear)
    return all.filter((item) => inYear.includes(item) || item.id === ownId)
  }

  function fieldsShown(own, list, id) {
    return dry ? fieldChoices(own, cass.fields, id) : fieldsOfContracts(list, cass.fields, id)
  }

  function fill(values) {
    setGrowerId(values.growerId || '')
    setContractId(values.contractId || '')
    setFieldId(values.fieldId || '')
    setDate(values.date || '')
    setTime(values.time || '')
    setGross(values.gross || '')
    setTare(values.tare || '')
    setNet(values.net || '')
    setHaulerId(values.haulerId || '')
    setTruck(values.truck || '')
    setDriver(values.driver || '')
    setChopperId(values.chopperId || '')
    setMoisture(values.moisture || '')
    setChoice('')
  }

  /** Open a saved load in the form, filled in. */
  function openEdit(number) {
    const load = (harvest.loads || []).find((item) => String(item.ticketNumber).trim() === String(number).trim())
    if (!load) return false
    const key = String(load.ticketNumber).trim()
    box.current?.scrollIntoView({ block: 'start' })
    if (settled(key)) {
      setNote(`Ticket ${key} is settled, so its weights cannot be replaced. Unsettle it in Settlements first.`)
      return false
    }
    const assigned = harvest.assign?.[key] || {}
    const line = lines.find((item) => String(item.ticketNumber).trim() === key) || {}
    const saved = (cass.fields || []).find((item) => item.id === (assigned.fieldId || line.fieldId))
    const at = new Date(load.arrivedAt)
    const mine = contractsShown(line.growerId, load.arrivedAt && !Number.isNaN(at.getTime()) ? Arrival.dayOf(at).slice(0, 4) : '', line.contractId)
    const own = mine.find((item) => item.id === line.contractId) || null
    const shown = saved && fieldsShown(own, mine, line.growerId).find((item) => item.id === saved.id || M.fieldNameKey(item.name) === M.fieldNameKey(saved.name))
    const start = Edit.formOf({ load, assigned, line: { ...line, contractId: own?.id || (mine.length === 1 ? mine[0].id : dry ? '' : contractOfField(mine, shown)?.id || '') }, fieldId: shown?.id || '' })
    fill(start)
    setTicket(key)
    setEditing({ ticket: key, start })
    setNote('')
    return true
  }

  function closeEdit() {
    setEditing(null)
    setTicket('')
    fill({})
  }

  function chooseLoad(label) {
    if (!openEdit(label)) setChoice(label)
  }

  function chooseGrower(id) {
    setGrowerId(id)
    const next = contracts.filter((item) => item.growerId === id)
    setContractId(M.isDryCorn(commodity) ? next[0]?.id || '' : '')
    setFieldId('')
  }

  /** With several contracts the field decides, so a contract chosen for another field does not stay behind. */
  function chooseField(id) {
    setFieldId(id)
    if (!dry && growerContracts.length > 1 && (editing || contractOfField(growerContracts, fields.find((item) => item.id === id)))) setContractId('')
  }

  function changeTicket(value) {
    setTicket(value)
    setChoice('')
  }

  function save() {
    const number = saveAs
    if (!ticket.trim()) {
      setNote('Enter the ticket number.')
      return
    }
    if (!number) {
      setNote(`Ticket ${ticket.trim()} is already used. Choose which load this is.`)
      return
    }
    if (existing && settled(number)) {
      setNote(`Ticket ${number} is settled, so its weights cannot be replaced. Unsettle it in Settlements first.`)
      return
    }
    if (editing) {
      saveEdit(number)
      return
    }
    if (existing) {
      setNote(`Nothing was saved. Ticket ${number} is already on the loads list. Press Edit this load to change it, or type another ticket number.`)
      return
    }
    if (grower && growerContracts.length > 1 && !contract) {
      setNote(chooseContractText)
      return
    }
    if (!(weights.wetTons > 0)) {
      setNote('Enter gross and tare, or the net weight. Tons are the net pounds divided by 2,000.')
      return
    }
    const moistureText = String(moisture).trim()
    const moistureValue = Number(moistureText)
    const stop = (dry && moistureProblem(moistureText, commodity)) || Arrival.problem(date, time)
    if (stop) {
      setNote(stop)
      return
    }
    const when = arrivedFrom(date, time)
    const hauler = companies.find((company) => company.id === haulerId)
    if (!grower) {
      const parked = M.Held.hasTicket(harvest, number)
      let result = { ok: false, message: '' }
      const kept = saveRecord(() => updateCass((draft) => {
        result = M.Held.holdLoad(
          draft.harvests[commodity],
          {
            ticketNumber: number,
            growerId: '',
            contractId: '',
            fieldId: '',
            row: {
              ticketNumber: number,
              customer: '',
              arrivedAt: when.arrivedAt,
              arrivedWall: when.arrivedWall,
              wetTons: weights.wetTons,
              grossLb: weights.grossLb,
              tareLb: weights.tareLb,
              netLb: weights.netLb,
              truckNumber: truck.trim(),
              haulerName: hauler?.name || '',
              driverName: driver.trim(),
              handEntered: true,
              ...(scalePlace ? { scalePlace } : {}),
              ...(dry && moistureText !== '' ? { moisturePct: moistureValue } : {}),
            },
            assign: { truckingCompanyId: haulerId, chopperId },
          },
          newId,
        )
      }))
      if (!kept.ok) {
        setNote(kept.message)
        return
      }
      clearLoad()
      setNote(`${parked ? 'Updated' : 'Saved'} ticket ${number}: ${weights.wetTons} tons. No grower yet, so it waits under ${M.Held.FLAG_TEXT} until the office assigns one.`)
      return
    }
    const customer = [grower.name, field?.name].filter(Boolean).join(' ')
    let moved = null
    const kept = saveRecord(() => updateCass((draft) => {
      const hv = draft.harvests[commodity]
      if (!hv.assign) hv.assign = {}
      hv.held = (hv.held || []).filter((item) => String(item.ticketNumber).trim() !== number)
      const bookId = fieldInBook(draft, String(boxes.date).slice(0, 4))
      const row = {
        ticketNumber: number,
        customer,
        arrivedAt: when.arrivedAt,
        arrivedWall: when.arrivedWall,
        wetTons: weights.wetTons,
        grossLb: weights.grossLb,
        tareLb: weights.tareLb,
        netLb: weights.netLb,
        truckNumber: truck.trim(),
        haulerName: hauler?.name || '',
        driverName: driver.trim(),
        handEntered: true,
        ...(scalePlace ? { scalePlace } : {}),
        ...(dry && moistureText !== '' ? { moisturePct: moistureValue } : {}),
      }
      hv.loads = [...(hv.loads || []), row]
      const before = hv.assign[number] || {}
      const placed = {
        ...before,
        contractId: contract?.id || '',
        fieldId: bookId,
        truckingCompanyId: haulerId,
        chopperId,
      }
      const provisional = dry && Boolean(before.auto) && !before.settled
      if (provisional) {
        placed.contractId = before.contractId
        delete placed.split
        placed.provisional = true
      } else if (before.contractId !== placed.contractId) {
        delete placed.split
        delete placed.auto
        delete placed.provisional
      }
      hv.assign[number] = placed
      if (dry) moved = Entry.settleProvisional(draft, { growers: allGrowers })
    }))
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    clearLoad()
    setNote(
      `Saved ticket ${number}: ${weights.wetTons} tons from ${Number(weights.netLb).toLocaleString()} lb net.${weights.netMismatch ? ' The typed net did not match gross minus tare, so the calculated net was used.' : ''}${contract ? '' : allOfGrower.length ? ` No ${year} contract is on this commodity for that grower yet.` : ' No contract is on this commodity for that grower yet.'}${moved && moved.note ? ` ${moved.note}` : ''}`,
    )
  }

  /** What belongs to one load goes; what a run of loads shares stays, and is listed beside Save. */
  function clearLoad() {
    setTicket('')
    setGross('')
    setTare('')
    setNet('')
    setMoisture('')
    setTime('')
    setDate(Arrival.nextDate(date))
  }

  /** The field book's id for the chosen field. A contract's own field is added to the book first. */
  function fieldInBook(draft, year) {
    if (!field || !String(field.id).startsWith('contract:')) return field?.id || ''
    draft.fields = M.rememberFields(draft.fields, grower.id, [field.field], year, () => newId('field'))
    return (draft.fields || []).find((item) => item.growerId === grower.id && M.fieldNameKey(item.name) === M.fieldNameKey(field.name))?.id || ''
  }

  function saveEdit(number) {
    const changed = Edit.changedIn(editing.start, form)
    const has = (...keys) => keys.some((key) => changed.has(key))
    if (!changed.size) {
      setNote(`Nothing was changed on ticket ${number}.`)
      return
    }
    const stop =
      (!grower && has('growerId') && `Choose a grower for ticket ${number}.`) ||
      (has('growerId', ...(dry ? [] : ['fieldId', 'contractId'])) && growerContracts.length > 1 && !contract && chooseContractText) ||
      (has('gross', 'tare', 'net') && !(weights.wetTons > 0) && 'Enter gross and tare, or the net weight. Tons are the net pounds divided by 2,000.') ||
      (has('date', 'time') && ((!date && 'Enter the date this load arrived.') || Arrival.problem(date, time))) ||
      (dry && has('moisture') && moistureProblem(moisture, commodity))
    if (stop) {
      setNote(stop)
      return
    }
    let moved = null
    const kept = saveRecord(() => updateCass((draft) => {
      const hv = draft.harvests[commodity]
      if (!hv.assign) hv.assign = {}
      const use = {
        when: has('date', 'time') ? arrivedFrom(date, time) : null,
        weights,
        customer: [grower?.name, field?.name].filter(Boolean).join(' '),
        haulerName: companies.find((company) => company.id === haulerId)?.name || '',
        bookId: has('growerId', 'fieldId') ? fieldInBook(draft, String(date).slice(0, 4)) : '',
      }
      hv.loads = hv.loads.map((load) => {
        if (String(load.ticketNumber).trim() !== number) return load
        const next = Edit.applied({ load, assigned: hv.assign[number], form, changed, use, dry })
        hv.assign[number] = next.assigned
        return next.row
      })
      if (dry) moved = Entry.settleProvisional(draft, { growers: allGrowers })
    }))
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    closeEdit()
    setNote(`Changed ticket ${number}.${moved && moved.note ? ` ${moved.note}` : ''}`)
  }

  function removeTicket() {
    const number = saveAs
    if (!existing) return
    if (settled(number)) {
      setNote(`Ticket ${number} is settled, so it cannot be removed. Unsettle it in Settlements first.`)
      return
    }
    const about = [existing.customer, fmtWhen(existing.arrivedAt, existing.arrivedWall), `${fmtTons(existing.wetTons)} tons`].filter(Boolean).join(' · ')
    if (!window.confirm(`Remove ticket ${number}?\n\n${about}\n\nYou can undo it right after.`)) return
    const kept = saveStep(() => updateCass((draft) => {
      const hv = draft.harvests[commodity]
      hv.loads = (hv.loads || []).filter((load) => String(load.ticketNumber).trim() !== number)
      Scale.forgetTicket(hv, number)
    }), { blank: true })
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    if (editing) closeEdit()
    else setTicket('')
    setNote(`Removed ticket ${number}.`, kept.undo)
  }

  return (
    <section ref={box} className="panel panel-pad" data-hand-load={editing ? 'edit' : '1'}>
      <h2 className="section-title">{editing ? `Edit ticket ${editing.ticket}` : title}</h2>
      <p className="muted">
        {intro || (dry
          ? 'Enter the ticket, gross, tare, and net. Tons are the net pounds divided by 2,000. Type the moisture from your meter or elevator ticket, or leave it blank: a GAC reading with the same Sample ID as the ticket fills it in later from the sample station.'
          : 'For a scale that is not automatic. Enter the ticket, gross, tare, and net. Tons are the net pounds divided by 2,000. The grower, field, truck, and hauler are saved with the load. Moisture comes from the lab file or from an in-house reading for the load\'s field, not from a GAC import.')}
      </p>
      <div className="field-grid cols-4">
        <Select label="Grower" blank="Choose a grower" value={growerId} onChange={chooseGrower} options={growers.map((item) => [item.id, item.name])} />
        {growerContracts.length > 1 ? (
          <Select label="Contract" blank="Choose a contract" value={contract?.id || ''} onChange={setContractId} options={growerContracts.map((item) => [item.id, item.name || M.commodityLabel(commodity)])} />
        ) : null}
        <Select label="Field" blank="No field yet" value={field?.id || ''} onChange={chooseField} options={fields.map((item) => [item.id, item.name])} />
        {editing ? (
          <div className="field">
            <label>Ticket number</label>
            <input readOnly value={ticket} />
          </div>
        ) : (
          <Text label="Ticket number" value={ticket} onChange={changeTicket} />
        )}
        <Text label="Date" type="date" value={boxes.date} onChange={setDate} />
        <Text label="Time arrived" type="time" value={boxes.time} onChange={setTime} />
        <Text label="Gross weight (lb)" type="number" value={gross} onChange={setGross} />
        <Text label="Tare weight (lb)" type="number" value={tare} onChange={setTare} />
        {weights.fromScale ? (
          <div className="field">
            <label>Net weight (lb)</label>
            <input readOnly value={weights.netLb} />
            <p className="muted cass-hint">Net is gross minus tare.</p>
          </div>
        ) : (
          <Text label="Net weight (lb)" type="number" value={net} onChange={setNet} />
        )}
        <div className="field">
          <label>Tons</label>
          <div className="value" data-hand-tons="1">{weights.wetTons ? weights.wetTons.toLocaleString(undefined, { maximumFractionDigits: 3 }) : '—'}</div>
        </div>
        <Select label="Hauler" blank="No hauler yet" value={haulerId} onChange={setHaulerId} options={companies.map((company) => [company.id, company.name])} />
        <Text label="Truck number" value={truck} onChange={setTruck} />
        <Text label="Driver" value={driver} onChange={setDriver} />
        {dry ? (
          <Text label="Moisture (%)" type="number" value={moisture} onChange={setMoisture} />
        ) : (
          <Select label="Chopper" blank="No chopper yet" value={chopperId} onChange={setChopperId} options={choppers.map((chopper) => [chopper.id, chopper.name])} />
        )}
      </div>
      {used && !editing ? (
        <div className="banner warn" data-ticket-used="1">
          <Select label={`Ticket ${ticket.trim()} is already used. Which load is this?`} blank="Choose a load" value={chosen} onChange={chooseLoad} options={choices} />
        </div>
      ) : null}
      {existing && !editing ? <div className="banner warn" data-ticket-saved="1">Ticket {saveAs} is already on the loads list, so this form will not save over it. Press Edit this load to change it.</div> : null}
      {weights.netMismatch ? <div className="banner warn">The typed net does not match gross minus tare. Save uses the calculated net.</div> : null}
      {editing ? null : (
        <p data-hand-kept="1" style={{ margin: '16px 0 0' }}>
          <strong>This load: {[grower?.name || 'no grower', contract?.name, field?.name, companies.find((company) => company.id === haulerId)?.name, truck.trim() && `truck ${truck.trim()}`, driver.trim(), choppers.find((chopper) => chopper.id === chopperId)?.name, date && fmtDate(`${date}T12:00`)].filter(Boolean).join(' · ')}</strong>
        </p>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" data-save-load="1" onClick={save}>{editing ? 'Save changes' : 'Save load'}</button>
        {existing && !editing ? <button type="button" className="btn btn-primary" data-edit-saved="1" onClick={() => openEdit(saveAs)}>Edit this load</button> : null}
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            if (editing) closeEdit()
            else clearLoad()
            setNote('')
          }}
        >
          {editing ? 'Cancel' : 'Clear weights'}
        </button>
        {existing ? (
          <button type="button" className="btn btn-secondary" onClick={removeTicket}>
            Remove this ticket
          </button>
        ) : null}
      </div>
      {note ? <NoteLine text={note} data-hand-note="1" /> : null}
      <UndoButton undo={undo} doneText="Undone. The ticket is back on the loads list." onDone={(text) => setNote(text)} />
    </section>
  )
}
