import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { Text, Select } from './ui.jsx'
import Entry from './harvestDayEntry.cjs'
import Scale from './scaleImport.cjs'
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

function today() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function nowClock() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`
}

function arrivedFrom(date, time) {
  const day = date || today()
  const clockTime = time || '12:00'
  const stamp = new Date(`${day}T${clockTime}`)
  const when = Number.isNaN(stamp.getTime()) ? new Date() : stamp
  return {
    arrivedAt: when.toISOString(),
    arrivedWall: when.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  }
}

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)

export function HandLoad({ commodity, title = 'New load', intro = '' }) {
  const cass = useCass()
  const growers = (D.useStore((state) => state.growers) || []).filter((grower) => grower.active !== false)
  const allGrowers = D.useStore((state) => state.growers) || []
  const companies = (D.useStore((state) => state.truckingCompanies) || []).filter((company) => company.active !== false)
  const harvest = cass.harvests[commodity]
  const contracts = (cass.contracts || []).filter((contract) => contract.commodity === commodity && contract.active !== false)
  const [growerId, setGrowerId] = R.useState('')
  const [date, setDate] = R.useState(today)
  const year = String(date).slice(0, 4)
  const allOfGrower = contracts.filter((contract) => contract.growerId === growerId)
  const growerContracts = M.contractsForYear(allOfGrower, commodity, year)
  const [contractId, setContractId] = R.useState('')
  const [fieldId, setFieldId] = R.useState('')
  const dry = M.isDryCorn(commodity)
  const chosenContract = growerContracts.find((item) => item.id === contractId) || (growerContracts.length === 1 ? growerContracts[0] : null)
  const fields = dry ? fieldChoices(chosenContract, cass.fields, growerId) : fieldsOfContracts(growerContracts, cass.fields, growerId)
  const field = fields.find((item) => item.id === fieldId) || null
  const contract = chosenContract || (dry ? null : contractOfField(growerContracts, field))
  const [ticket, setTicket] = R.useState('')
  const [time, setTime] = R.useState(nowClock)
  const [gross, setGross] = R.useState('')
  const [tare, setTare] = R.useState('')
  const [net, setNet] = R.useState('')
  const [haulerId, setHaulerId] = R.useState('')
  const [truck, setTruck] = R.useState('')
  const [driver, setDriver] = R.useState('')
  const [chopperId, setChopperId] = R.useState('')
  const [moisture, setMoisture] = R.useState('')
  const [note, setNote] = R.useState('')
  const weights = M.scaleTicket({ grossLb: gross, tareLb: tare, netLb: net })
  // A number two loads can have is asked about; the choice is the full number the load is saved under.
  const [choice, setChoice] = R.useState('')
  const used = typedTicket(commodity, ticket)
  const choices = used ? [...used.loads.map((load) => [load.label, `Replace ${loadLine(load)}`]), ...used.fresh.map((item) => [item.label, freshLine(item)])] : []
  const chosen = choices.find(([label]) => label === choice)?.[0] || ''
  const saveAs = used ? chosen : ticket.trim()
  const scalePlace = used?.fresh.find((item) => item.label === chosen)?.place || ''
  const existing = saveAs ? (harvest.loads || []).find((load) => String(load.ticketNumber).trim() === saveAs) : null
  const grower = growers.find((item) => item.id === growerId) || null
  const choppers = (cass.choppers || []).filter((chopper) => chopper.active !== false)

  function chooseGrower(id) {
    setGrowerId(id)
    const next = contracts.filter((item) => item.growerId === id)
    setContractId(M.isDryCorn(commodity) ? next[0]?.id || '' : '')
    setFieldId('')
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
    if (existing && (harvest.assign || {})[number] && ((harvest.assign || {})[number].settled || (harvest.assign || {})[number].settledAt)) {
      setNote(`Ticket ${number} is settled, so its weights cannot be replaced. Unsettle it in Settlements first.`)
      return
    }
    if (grower && growerContracts.length > 1 && !contract) {
      setNote(field ? `${field.name} does not settle which contract this load belongs to. Choose the contract.` : 'Choose the field, or which contract this load belongs to.')
      return
    }
    if (!(weights.wetTons > 0)) {
      setNote('Enter gross and tare, or the net weight. Tons are the net pounds divided by 2,000.')
      return
    }
    const moistureText = String(moisture).trim()
    const moistureValue = Number(moistureText)
    if (dry && moistureText !== '' && !(Number.isFinite(moistureValue) && moistureValue > 0 && moistureValue <= M.DC.LIMITS.maxMoisturePct.max)) {
      setNote(`Moisture must be a percent between 0 and ${M.DC.LIMITS.maxMoisturePct.max}.`)
      return
    }
    const when = arrivedFrom(date, time)
    const hauler = companies.find((company) => company.id === haulerId)
    if (!grower) {
      if (existing) {
        setNote(`Ticket ${number} is already on the loads list. Choose its grower to replace it, or remove it first.`)
        return
      }
      const parked = M.Held.hasTicket(harvest, number)
      let result = { ok: false, message: '' }
      updateCass((draft) => {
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
      })
      setTicket('')
      setGross('')
      setTare('')
      setNet('')
      setMoisture('')
      setNote(`${parked ? 'Updated' : 'Saved'} ticket ${number}: ${weights.wetTons} tons. No grower yet, so it waits under ${M.Held.FLAG_TEXT} until the office assigns one.`)
      return
    }
    const customer = [grower.name, field?.name].filter(Boolean).join(' ')
    let moved = null
    updateCass((draft) => {
      const hv = draft.harvests[commodity]
      if (!hv.assign) hv.assign = {}
      hv.held = (hv.held || []).filter((item) => String(item.ticketNumber).trim() !== number)
      let bookId = field && !String(field.id).startsWith('contract:') ? field.id : ''
      if (field && String(field.id).startsWith('contract:')) {
        draft.fields = M.rememberFields(draft.fields, grower.id, [field.field], String(date).slice(0, 4), () => newId('field'))
        bookId = (draft.fields || []).find((item) => item.growerId === grower.id && M.fieldNameKey(item.name) === M.fieldNameKey(field.name))?.id || ''
      }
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
      const loads = hv.loads || []
      const index = loads.findIndex((load) => String(load.ticketNumber).trim() === number)
      hv.loads = index >= 0 ? loads.map((load, at) => (at === index ? { ...load, ...row } : load)) : [...loads, row]
      const before = hv.assign[number] || {}
      const placed = {
        ...before,
        contractId: contract?.id || '',
        fieldId: bookId,
        truckingCompanyId: haulerId,
        chopperId,
      }
      const provisional = dry && Boolean(before.auto) && !before.settled && Boolean(before.provisional || !(num(existing && existing.wetTons) > 0))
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
    })
    const replaced = Boolean(existing)
    setTicket('')
    setGross('')
    setTare('')
    setNet('')
    setMoisture('')
    setNote(
      `${replaced ? 'Updated' : 'Saved'} ticket ${number}: ${weights.wetTons} tons from ${Number(weights.netLb).toLocaleString()} lb net.${weights.netMismatch ? ' The typed net did not match gross minus tare, so the calculated net was used.' : ''}${contract ? '' : allOfGrower.length ? ` No ${year} contract is on this commodity for that grower yet.` : ' No contract is on this commodity for that grower yet.'}${moved && moved.note ? ` ${moved.note}` : ''}`,
    )
  }

  function removeTicket() {
    const number = saveAs
    if (!existing) return
    if ((harvest.assign || {})[number] && ((harvest.assign || {})[number].settled || (harvest.assign || {})[number].settledAt)) {
      setNote(`Ticket ${number} is settled, so it cannot be removed. Unsettle it in Settlements first.`)
      return
    }
    updateCass((draft) => {
      const hv = draft.harvests[commodity]
      hv.loads = (hv.loads || []).filter((load) => String(load.ticketNumber).trim() !== number)
      Scale.forgetTicket(hv, number)
    })
    setTicket('')
    setNote(`Removed ticket ${number}.`)
  }

  return (
    <section className="panel panel-pad" data-hand-load="1">
      <h2 className="section-title">{title}</h2>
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
        <Select label="Field" blank="No field yet" value={field?.id || ''} onChange={setFieldId} options={fields.map((item) => [item.id, item.name])} />
        <Text label="Ticket number" value={ticket} onChange={changeTicket} />
        <Text label="Date" type="date" value={date} onChange={setDate} />
        <Text label="Time arrived" type="time" value={time} onChange={setTime} />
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
      {used ? (
        <div className="banner warn" data-ticket-used="1">
          <Select label={`Ticket ${ticket.trim()} is already used. Which load is this?`} blank="Choose a load" value={chosen} onChange={setChoice} options={choices} />
        </div>
      ) : null}
      {existing ? <p className="muted">Ticket {saveAs} is already saved. Save replaces the weights and the assignments.</p> : null}
      {weights.netMismatch ? <div className="banner warn">The typed net does not match gross minus tare. Save uses the calculated net.</div> : null}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" data-save-load="1" onClick={save}>Save load</button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setTicket('')
            setGross('')
            setTare('')
            setNet('')
            setMoisture('')
            setNote('')
          }}
        >
          Clear weights
        </button>
        {existing ? (
          <button type="button" className="btn btn-secondary" onClick={removeTicket}>
            Remove this ticket
          </button>
        ) : null}
      </div>
      {note ? <p className="muted" data-hand-note="1">{note}</p> : null}
    </section>
  )
}
