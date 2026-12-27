import { h, Fragment, R } from './react.js'
import { ScaleImport } from './scaleImport.jsx'
import { PossibleDuplicates } from './scaleHaulers.jsx'
import { D } from './deps.js'
import { NOT_SAVED, saveRecord } from './saveRecord.js'
import { useCass, updateCass, M } from './store.js'
import { Header, Text, Select, Empty } from './ui.jsx'
import { ChopperCompanies, PackerCompanies, FuelBlock, blankFuelUse } from './operators.jsx'

function namesMatch(a, b) {
  const left = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ')
  const right = String(b || '').trim().toLowerCase().replace(/\s+/g, ' ')
  return Boolean(left) && left === right
}

function companyDraft(company, name = '') {
  return {
    id: company?.id || '',
    name: company?.name || name || '',
    contactName: company?.contactName || '',
    phone: company?.phone || '',
    email: company?.email || '',
    address: company?.address || '',
    cityStateZip: company?.cityStateZip || '',
    notes: company?.notes || '',
    active: company ? company.active !== false : true,
    fuelUse: company?.fuelUse || {},
  }
}

function blankCompanyContact() {
  return { contactName: '', phone: '', email: '', address: '', cityStateZip: '', companyNotes: '' }
}

export function useRoster() {
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const drivers = D.useStore((st) => st.drivers) || []
  const growers = D.useStore((st) => st.growers) || []
  const hmcLoads = D.useStore((st) => st.loads) || []
  const cass = useCass()
  const loads = R.useMemo(() => {
    const rows = []
    for (const id of M.CASS_IDS) rows.push(...(cass.harvests?.[id]?.loads || []))
    for (const load of hmcLoads) {
      if (!load?.truckNumber && !load?.driverName && !load?.truckingCompanyName && !load?.haulerName) continue
      rows.push({
        truckNumber: load.truckNumber || '',
        haulerName: load.haulerName || load.truckingCompanyName || '',
        driverName: load.driverName || '',
      })
    }
    return rows
  }, [cass, hmcLoads])
  const gaps = R.useMemo(
    () =>
      M.profileGaps({
        loads,
        growers,
        fields: cass.fields,
        truckingCompanies,
        truckUnits,
        drivers,
        dismissed: cass.profileDismissals,
      }),
    [loads, growers, cass.fields, cass.profileDismissals, truckingCompanies, truckUnits, drivers],
  )
  return { truckingCompanies, truckUnits, drivers, growers, gaps }
}

function saveCompany(draft) {
  const store = D.useStore.getState()
  const name = String(draft.name || '').trim()
  if (!name) return { ok: false, message: 'Enter the hauler company name.' }
  if (!store.addTruckingCompany || !store.updateTruckingCompany) return { ok: false, message: 'Hauler companies cannot be saved in this window.' }
  const fields = {
    name,
    phone: String(draft.phone || '').trim(),
    notes: String(draft.notes || draft.companyNotes || '').trim(),
    contactName: String(draft.contactName || '').trim(),
    email: String(draft.email || '').trim(),
    address: String(draft.address || '').trim(),
    cityStateZip: String(draft.cityStateZip || '').trim(),
    active: draft.active !== false,
    fuelUse: draft.fuelUse || {},
  }
  let id = draft.id || ''
  if (!id) {
    const existing = (store.truckingCompanies || []).find((company) => namesMatch(company.name, name))
    id = existing?.id || ''
  }
  if (id) store.updateTruckingCompany(id, fields)
  else {
    const created = store.addTruckingCompany({ name: fields.name, phone: fields.phone, notes: fields.notes, active: fields.active })
    id = created.id
    store.updateTruckingCompany(id, fields)
  }
  const ready = M.companyProfileReady({ ...fields, active: fields.active })
  return {
    ok: true,
    id,
    message: ready
      ? 'Hauler company saved.'
      : 'Saved. This profile stays flagged until the contact, phone, address, and city are filled in.',
  }
}

function saveTruck(draft) {
  const store = D.useStore.getState()
  const truckNumber = String(draft.truckNumber || '').trim()
  if (!truckNumber) return { ok: false, message: 'Enter the truck number.' }
  if (!store.addTruckUnit) return { ok: false, message: 'Trucks cannot be saved in this window.' }
  let companyId = draft.companyId || ''
  if (!companyId && String(draft.newCompanyName || '').trim()) {
    const created = saveCompany({
      name: draft.newCompanyName,
      contactName: draft.contactName,
      phone: draft.phone,
      email: draft.email,
      address: draft.address,
      cityStateZip: draft.cityStateZip,
      notes: draft.companyNotes,
      active: true,
    })
    if (!created.ok) return created
    companyId = created.id
  }
  if (!companyId) return { ok: false, message: 'Choose the hauler company for this truck, or enter a new company name.' }
  const fields = {
    companyId,
    truckNumber,
    notes: String(draft.notes || '').trim(),
    sharedByDrivers: Boolean(draft.sharedByDrivers),
    active: draft.active !== false,
  }
  if (draft.id && store.updateTruckUnit) store.updateTruckUnit(draft.id, fields)
  else store.addTruckUnit(fields)
  return { ok: true, companyId, message: 'Truck saved.' }
}

function saveDriver(draft) {
  const store = D.useStore.getState()
  const name = String(draft.name || '').trim()
  if (!name) return { ok: false, message: 'Enter the driver name.' }
  if (!store.addDriver) return { ok: false, message: 'Drivers cannot be saved in this window.' }
  let companyId = draft.companyId || ''
  if (!companyId && String(draft.newCompanyName || '').trim()) {
    const created = saveCompany({
      name: draft.newCompanyName,
      contactName: draft.contactName,
      phone: draft.companyPhone,
      email: draft.companyEmail,
      address: draft.address,
      cityStateZip: draft.cityStateZip,
      active: true,
    })
    if (!created.ok) return created
    companyId = created.id
  }
  const fields = {
    name,
    companyId,
    truckUnitId: draft.truckUnitId || '',
    phone: String(draft.phone || '').trim(),
    email: String(draft.email || '').trim(),
    active: draft.active !== false,
  }
  if (draft.id && store.updateDriver) store.updateDriver(draft.id, fields)
  else store.addDriver(fields)
  const ready = M.driverProfileReady({ ...fields, active: fields.active })
  return {
    ok: true,
    companyId,
    message: ready ? 'Driver saved.' : 'Saved. This profile stays flagged until the phone and hauler company are filled in.',
  }
}

function saveGrower(draft) {
  const store = D.useStore.getState()
  const name = String(draft.name || '').trim()
  if (!name) return { ok: false, message: 'Enter the grower name.' }
  const fields = {
    name,
    contactName: String(draft.contactName || '').trim(),
    phone: String(draft.phone || '').trim(),
    email: String(draft.email || '').trim(),
    address: String(draft.address || '').trim(),
    cityStateZip: String(draft.cityStateZip || '').trim(),
    landownerSplit: Boolean(draft.landownerSplit),
    active: true,
  }
  if (draft.id && store.updateGrower) {
    store.updateGrower(draft.id, fields)
    return { ok: true, message: 'Grower saved.' }
  }
  if (!D.newGrower || !store.addGrower) return { ok: false, message: 'Growers cannot be saved in this window.' }
  const grower = D.newGrower(name)
  Object.assign(grower, fields)
  store.addGrower(grower)
  if (store.setSelectedGrowerId) store.setSelectedGrowerId(grower.id)
  return { ok: true, message: 'Grower saved.' }
}

function CompanyFields({ draft, set, nameLabel = 'Hauler company' }) {
  return (
    <Fragment>
      <div className="field-grid cols-2">
        <Text label={nameLabel} value={draft.name} onChange={(value) => set('name', value)} />
        <Text label="Contact name" value={draft.contactName} onChange={(value) => set('contactName', value)} />
        <Text label="Phone" value={draft.phone} onChange={(value) => set('phone', value)} />
        <Text label="Email" value={draft.email} onChange={(value) => set('email', value)} />
        <Text label="Address" value={draft.address} onChange={(value) => set('address', value)} />
        <Text label="City, state, ZIP" value={draft.cityStateZip} onChange={(value) => set('cityStateZip', value)} />
      </div>
      <Text label="Notes" value={draft.notes || ''} onChange={(value) => set('notes', value)} />
    </Fragment>
  )
}

function ActiveRow({ checked, onChange, label }) {
  return (
    <label className="check-row">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  )
}

function seenText(flag) {
  if (flag.kind === 'grower') return `Seen on the scale as ${flag.customers.join(', ')}.`
  const bits = []
  if (flag.haulers?.length) bits.push(`hauler ${flag.haulers.join(', ')}`)
  if (flag.trucks?.length) bits.push(`truck ${flag.trucks.join(', ')}`)
  if (flag.drivers?.length) bits.push(`driver ${flag.drivers.join(', ')}`)
  if (flag.truckNumber) bits.push(`truck ${flag.truckNumber}`)
  return bits.length ? `Seen on the scale with ${bits.join('; ')}.` : ''
}

function companyChoices(companies) {
  return companies.filter((company) => company.active !== false).map((company) => [company.id, company.name])
}

function GrowerFlagForm({ flag, onSaved }) {
  const [draft, setDraft] = R.useState({
    name: flag.name || '',
    contactName: '',
    phone: '',
    email: '',
    address: '',
    cityStateZip: '',
    landownerSplit: false,
  })
  function set(key, value) {
    setDraft((row) => ({ ...row, [key]: value }))
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSaved(saveRecord(() => saveGrower(draft)))
      }}
    >
      <div className="field-grid cols-2">
        <Text label="Grower name" value={draft.name} onChange={(value) => set('name', value)} />
        <Text label="Contact name" value={draft.contactName} onChange={(value) => set('contactName', value)} />
        <Text label="Phone" value={draft.phone} onChange={(value) => set('phone', value)} />
        <Text label="Email" value={draft.email} onChange={(value) => set('email', value)} />
        <Text label="Address" value={draft.address} onChange={(value) => set('address', value)} />
        <Text label="City, state, ZIP" value={draft.cityStateZip} onChange={(value) => set('cityStateZip', value)} />
      </div>
      <ActiveRow checked={draft.landownerSplit} onChange={(value) => set('landownerSplit', value)} label="Landowner split" />
      <div className="btn-row">
        <button type="submit" className="btn btn-primary">Save grower</button>
      </div>
    </form>
  )
}

function HaulerFlagForm({ flag, companies, onSaved }) {
  const existing = companies.find((company) => company.id === flag.companyId) || companies.find((company) => namesMatch(company.name, flag.name))
  const [draft, setDraft] = R.useState(() => companyDraft(existing, flag.name))
  function set(key, value) {
    setDraft((row) => ({ ...row, [key]: value }))
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        const result = saveRecord(() => saveCompany(draft))
        if (result.ok) onSaved(result)
        else onSaved(result)
      }}
    >
      <CompanyFields draft={draft} set={set} />
      <ActiveRow checked={draft.active !== false} onChange={(value) => set('active', value)} label="Active" />
      <div className="btn-row">
        <button type="submit" className="btn btn-primary">Save hauler company</button>
      </div>
    </form>
  )
}

function TruckFlagForm({ flag, companies, units, onSaved }) {
  const named = flag.haulers || []
  const matchedCompany = named.length === 1 ? companies.find((company) => namesMatch(company.name, named[0])) : null
  const existing = units.find((unit) => {
    if (M.truckKey(unit.truckNumber) !== M.truckKey(flag.truckNumber)) return false
    if (!unit.companyId) return true
    return Boolean(matchedCompany && unit.companyId === matchedCompany.id)
  })
  const [draft, setDraft] = R.useState(() => ({
    id: existing?.id || '',
    truckNumber: existing?.truckNumber || flag.truckNumber || '',
    notes: existing?.notes || '',
    sharedByDrivers: Boolean(existing?.sharedByDrivers),
    active: existing ? existing.active !== false : true,
    companyId: existing?.companyId || matchedCompany?.id || '',
    newCompanyName: !existing?.companyId && !matchedCompany && named.length === 1 ? named[0] : '',
    ...blankCompanyContact(),
  }))
  function set(key, value) {
    setDraft((row) => ({ ...row, [key]: value }))
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSaved(saveRecord(() => saveTruck(draft)))
      }}
    >
      <div className="field-grid cols-2">
        <Text label="Truck number" value={draft.truckNumber} onChange={(value) => set('truckNumber', value)} />
        <Text label="Notes" value={draft.notes} onChange={(value) => set('notes', value)} />
      </div>
      <Select
        label="Hauler company"
        value={draft.companyId}
        onChange={(value) => set('companyId', value)}
        options={companyChoices(companies)}
        blank="New hauler company"
      />
      {!draft.companyId ? (
        <Fragment>
          <p className="muted">The company boxes start blank except for a name that was already on the scale ticket.</p>
          <CompanyFields
            nameLabel="New company name"
            draft={{ ...draft, name: draft.newCompanyName, notes: draft.companyNotes }}
            set={(key, value) => set(key === 'name' ? 'newCompanyName' : key === 'notes' ? 'companyNotes' : key, value)}
          />
        </Fragment>
      ) : null}
      <ActiveRow checked={draft.sharedByDrivers} onChange={(value) => set('sharedByDrivers', value)} label="Shared by more than one driver" />
      <ActiveRow checked={draft.active !== false} onChange={(value) => set('active', value)} label="Active" />
      <div className="btn-row">
        <button type="submit" className="btn btn-primary">Save truck</button>
      </div>
    </form>
  )
}

function DriverFlagForm({ flag, companies, units, drivers, onSaved }) {
  const existing = drivers.find((driver) => driver.id === flag.driverId) || drivers.find((driver) => namesMatch(driver.name, flag.name))
  const named = flag.haulers || []
  const matchedCompany = named.length === 1 ? companies.find((company) => namesMatch(company.name, named[0])) : null
  const truck = (flag.trucks || []).length === 1 ? units.find((unit) => M.truckKey(unit.truckNumber) === M.truckKey(flag.trucks[0])) : null
  const [draft, setDraft] = R.useState(() => ({
    id: existing?.id || '',
    name: existing?.name || flag.name || '',
    phone: existing?.phone || '',
    email: existing?.email || '',
    active: existing ? existing.active !== false : true,
    companyId: existing?.companyId || matchedCompany?.id || '',
    truckUnitId: existing?.truckUnitId || truck?.id || '',
    newCompanyName: !existing?.companyId && !matchedCompany && named.length === 1 ? named[0] : '',
    companyPhone: '',
    companyEmail: '',
    address: '',
    cityStateZip: '',
    contactName: '',
  }))
  function set(key, value) {
    setDraft((row) => ({ ...row, [key]: value }))
  }
  const truckOptions = units
    .filter((unit) => unit.active !== false && (!draft.companyId || unit.companyId === draft.companyId))
    .map((unit) => [unit.id, unit.truckNumber])
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSaved(saveRecord(() => saveDriver(draft)))
      }}
    >
      <div className="field-grid cols-2">
        <Text label="Driver name" value={draft.name} onChange={(value) => set('name', value)} />
        <Text label="Phone" value={draft.phone} onChange={(value) => set('phone', value)} />
        <Text label="Email" value={draft.email} onChange={(value) => set('email', value)} />
      </div>
      <Select label="Hauler company" value={draft.companyId} onChange={(value) => set('companyId', value)} options={companyChoices(companies)} blank="New hauler company" />
      {!draft.companyId ? (
        <CompanyFields
          nameLabel="New company name"
          draft={{ name: draft.newCompanyName, contactName: draft.contactName, phone: draft.companyPhone, email: draft.companyEmail, address: draft.address, cityStateZip: draft.cityStateZip, notes: '' }}
          set={(key, value) => {
            const map = { name: 'newCompanyName', phone: 'companyPhone', email: 'companyEmail' }
            set(map[key] || key, value)
          }}
        />
      ) : null}
      <Select label="Truck" value={draft.truckUnitId} onChange={(value) => set('truckUnitId', value)} options={truckOptions} blank="No truck yet" />
      <ActiveRow checked={draft.active !== false} onChange={(value) => set('active', value)} label="Active" />
      <div className="btn-row">
        <button type="submit" className="btn btn-primary">Save driver</button>
      </div>
    </form>
  )
}

const DISMISS = { grower: 'Not a grower', hauler: 'Not our hauler', truck: 'Not our truck', driver: 'Not a driver' }
const KIND = { grower: 'Grower', hauler: 'Hauler company', truck: 'Truck', driver: 'Driver' }

function dismissFlag(key) {
  updateCass((draft) => {
    const list = new Set(draft.profileDismissals || [])
    list.add(key)
    draft.profileDismissals = [...list]
  })
}

function openHaulers(flag) {
  updateCass((draft) => {
    draft.profileFocus = {
      kind: flag.kind,
      name: flag.name || '',
      companyId: flag.companyId || '',
      truckNumber: flag.truckNumber || '',
      driverId: flag.driverId || '',
      haulers: flag.haulers || [],
      trucks: flag.trucks || [],
      truckUnitId: flag.truckUnitId || '',
    }
  })
  const setScreen = D.useStore.getState().setScreen
  if (setScreen) setScreen('haulers')
}

export function ProfileFlags({ kinds }) {
  const { gaps, truckingCompanies, truckUnits, drivers } = useRoster()
  const [open, setOpen] = R.useState('')
  const [notice, setNotice] = R.useState('')
  const all = ['growers', 'haulers', 'trucks', 'drivers'].flatMap((bucket) => {
    const kind = bucket === 'growers' ? 'grower' : bucket === 'haulers' ? 'hauler' : bucket === 'trucks' ? 'truck' : 'driver'
    if (kinds && !kinds.includes(kind)) return []
    return gaps[bucket]
  })
  if (!all.length) return null
  return (
    <section className="panel panel-pad profile-flags" data-profile-flags="1">
      <h2 className="section-title">Profiles needed ({all.length})</h2>
      <p>
        These growers, hauler companies, trucks, and drivers do not have a profile built. Please complete all of the information needed.
        The name or truck number from the scale is filled in. Address, phone, and contact are left blank.
      </p>
      {notice ? <div className={`banner ${notice.ok ? 'ok' : notice.message.startsWith(NOT_SAVED) ? 'bad' : 'warn'}`}>{notice.message}</div> : null}
      <div className="profile-flag-list">
        {all.map((flag) => (
          <article key={flag.key} className="profile-flag">
            <div className="profile-flag-head">
              <div>
                <strong>{KIND[flag.kind]}</strong>
                <span> — {flag.message}</span>
                {seenText(flag) ? <p className="muted">{seenText(flag)}</p> : null}
              </div>
              <div className="btn-row">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(open === flag.key ? '' : flag.key)}>
                  {open === flag.key ? 'Close' : 'Complete profile'}
                </button>
                {flag.kind !== 'grower' ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => openHaulers(flag)}>
                    Open in CPHT
                  </button>
                ) : null}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => dismissFlag(flag.key)}>
                  {DISMISS[flag.kind]}
                </button>
              </div>
            </div>
            {open === flag.key && flag.kind === 'grower' ? <GrowerFlagForm flag={flag} onSaved={setNotice} /> : null}
            {open === flag.key && flag.kind === 'hauler' ? <HaulerFlagForm flag={flag} companies={truckingCompanies} onSaved={setNotice} /> : null}
            {open === flag.key && flag.kind === 'truck' ? <TruckFlagForm flag={flag} companies={truckingCompanies} units={truckUnits} onSaved={setNotice} /> : null}
            {open === flag.key && flag.kind === 'driver' ? <DriverFlagForm flag={flag} companies={truckingCompanies} units={truckUnits} drivers={drivers} onSaved={setNotice} /> : null}
          </article>
        ))}
      </div>
    </section>
  )
}

function CompanyEditor({ company, initialName = '', units, drivers, onNotice, onSelectCompany }) {
  const [draft, setDraft] = R.useState(() => companyDraft(company, initialName))
  const [truckDraft, setTruckDraft] = R.useState(null)
  const [driverDraft, setDriverDraft] = R.useState(null)
  const [fuelCommodity, setFuelCommodity] = R.useState('corn_silage')
  R.useEffect(() => {
    setDraft(companyDraft(company, initialName))
    setTruckDraft(null)
    setDriverDraft(null)
  }, [company?.id, initialName])
  function set(key, value) {
    setDraft((row) => ({ ...row, [key]: value }))
  }
  const mine = units.filter((unit) => company?.id && unit.companyId === company.id)
  const myDrivers = drivers.filter((driver) => company?.id && driver.companyId === company.id)
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">{company?.id ? draft.name || 'Hauler company' : 'New hauler company'}</h2>
      {!M.companyProfileReady(draft) ? <p className="banner warn">This hauler company does not have a profile built. Please complete all of the information needed.</p> : null}
      <CompanyFields draft={draft} set={set} />
      <ActiveRow checked={draft.active !== false} onChange={(value) => set('active', value)} label="Active" />
      <Select
        label="Fuel and mobilization for"
        value={fuelCommodity}
        onChange={setFuelCommodity}
        options={M.COMMODITIES.map((item) => [item.id, item.label])}
      />
      <FuelBlock
        fuel="clear"
        usage={{ ...blankFuelUse(), ...(draft.fuelUse?.[fuelCommodity] || {}) }}
        onChange={(next) => set('fuelUse', { ...(draft.fuelUse || {}), [fuelCommodity]: next })}
      />
      <div className="btn-row">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            const result = saveRecord(() => saveCompany(draft))
            onNotice(result)
            if (result.ok && result.id) {
              setDraft((row) => ({ ...row, id: result.id }))
              onSelectCompany(result.id)
            }
          }}
        >
          Save hauler company
        </button>
      </div>
      {company?.id ? (
        <Fragment>
          <h3 className="cass-subhead">Trucks</h3>
          {mine.length ? (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Truck</th>
                  <th>Notes</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {mine.map((unit) => (
                  <tr key={unit.id}>
                    <td>
                      {unit.truckNumber}
                      {unit.active === false ? <span className="muted"> inactive</span> : null}
                      {unit.sharedByDrivers ? <span className="muted"> · shared</span> : null}
                    </td>
                    <td>{unit.notes || '—'}</td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTruckDraft({ ...unit, active: unit.active !== false })}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>No trucks saved for this company yet.</Empty>
          )}
          {truckDraft ? (
            <div className="cass-role">
              <div className="field-grid cols-2">
                <Text label="Truck number" value={truckDraft.truckNumber || ''} onChange={(value) => setTruckDraft((row) => ({ ...row, truckNumber: value }))} />
                <Text label="Notes" value={truckDraft.notes || ''} onChange={(value) => setTruckDraft((row) => ({ ...row, notes: value }))} />
              </div>
              <ActiveRow checked={Boolean(truckDraft.sharedByDrivers)} onChange={(value) => setTruckDraft((row) => ({ ...row, sharedByDrivers: value }))} label="Shared by more than one driver" />
              <ActiveRow checked={truckDraft.active !== false} onChange={(value) => setTruckDraft((row) => ({ ...row, active: value }))} label="Active" />
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onNotice(saveRecord(() => saveTruck({ ...truckDraft, companyId: company.id })))}
                >
                  Save truck
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTruckDraft(null)}>
                  Close
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={() => setTruckDraft({ truckNumber: '', notes: '', sharedByDrivers: false, active: true, companyId: company.id })}>
              Add truck
            </button>
          )}
          <h3 className="cass-subhead">Drivers</h3>
          {myDrivers.length ? (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Driver</th>
                  <th>Phone</th>
                  <th>Truck</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {myDrivers.map((driver) => (
                  <tr key={driver.id}>
                    <td>
                      {driver.name}
                      {driver.active === false ? <span className="muted"> inactive</span> : null}
                      {!M.driverProfileReady(driver) ? <span className="muted"> · profile needed</span> : null}
                    </td>
                    <td>{driver.phone || '—'}</td>
                    <td>{units.find((unit) => unit.id === driver.truckUnitId)?.truckNumber || '—'}</td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDriverDraft({ ...driver, active: driver.active !== false })}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>No drivers saved for this company yet.</Empty>
          )}
          {driverDraft ? (
            <div className="cass-role">
              <div className="field-grid cols-2">
                <Text label="Driver name" value={driverDraft.name || ''} onChange={(value) => setDriverDraft((row) => ({ ...row, name: value }))} />
                <Text label="Phone" value={driverDraft.phone || ''} onChange={(value) => setDriverDraft((row) => ({ ...row, phone: value }))} />
                <Text label="Email" value={driverDraft.email || ''} onChange={(value) => setDriverDraft((row) => ({ ...row, email: value }))} />
              </div>
              <Select
                label="Truck"
                value={driverDraft.truckUnitId || ''}
                onChange={(value) => setDriverDraft((row) => ({ ...row, truckUnitId: value }))}
                options={mine.filter((unit) => unit.active !== false).map((unit) => [unit.id, unit.truckNumber])}
                blank="No truck yet"
              />
              <ActiveRow checked={driverDraft.active !== false} onChange={(value) => setDriverDraft((row) => ({ ...row, active: value }))} label="Active" />
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onNotice(saveRecord(() => saveDriver({ ...driverDraft, companyId: company.id })))}
                >
                  Save driver
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDriverDraft(null)}>
                  Close
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={() => setDriverDraft({ name: '', phone: '', email: '', truckUnitId: '', active: true, companyId: company.id })}>
              Add driver
            </button>
          )}
        </Fragment>
      ) : (
        <p className="muted">Save the company first, then add its trucks and drivers.</p>
      )}
    </section>
  )
}

function focusSelection(focus) {
  if (!focus) return null
  if (focus.kind === 'hauler') return { type: focus.companyId ? 'company' : 'new', id: focus.companyId || '', name: focus.name || '' }
  if (focus.kind === 'truck') return { type: 'truck', truckNumber: focus.truckNumber || '', haulers: focus.haulers || [] }
  if (focus.kind === 'driver') {
    return {
      type: 'driver',
      name: focus.name || '',
      driverId: focus.driverId || '',
      companyId: focus.companyId || '',
      truckUnitId: focus.truckUnitId || '',
      haulers: focus.haulers || [],
      trucks: focus.trucks || [],
    }
  }
  return null
}

export function HaulersScreen() {
  const cass = useCass()
  const { truckingCompanies, truckUnits, drivers, gaps } = useRoster()
  const [selection, setSelection] = R.useState(null)
  const [notice, setNotice] = R.useState('')
  const active = focusSelection(cass.profileFocus) || selection
  const ordered = truckingCompanies.filter((company) => !company.mergedInto).sort((a, b) => {
    const rank = (company) => (M.companyProfileReady(company) ? 1 : 0)
    return rank(a) - rank(b) || String(a.name || '').localeCompare(String(b.name || ''))
  })
  function choose(next) {
    setSelection(next)
    if (cass.profileFocus) {
      updateCass((draft) => {
        draft.profileFocus = null
      })
    }
  }
  const selectedCompany = active?.type === 'company' ? truckingCompanies.find((company) => company.id === active.id) || null : null
  return (
    <div className="page cass-page" data-cass-screen="haulers">
      <Header
        kicker="CPHT"
        title="Choppers, packers, haulers, and trucks"
        lead="Chopper and packer rates live on each company. Hauler companies, trucks, and drivers are entered here too. A scale import that names someone without a finished profile is flagged until the rest of the information is filled in."
      />
      {notice ? <div className={`banner ${notice.ok ? 'ok' : notice.message.startsWith(NOT_SAVED) ? 'bad' : 'warn'}`}>{notice.message}</div> : null}
      <PossibleDuplicates />
      <div className="hauler-layout">
        <section className="panel panel-pad">
          <button type="button" className="btn btn-primary" onClick={() => choose({ type: 'new', name: '' })}>
            Add hauler company
          </button>
          <h2 className="cass-subhead">Hauler companies</h2>
          {ordered.length ? (
            <div className="hauler-list">
              {ordered.map((company) => (
                <button
                  key={company.id}
                  type="button"
                  className={`nav-btn${active?.type === 'company' && active.id === company.id ? ' is-active' : ''}`}
                  onClick={() => choose({ type: 'company', id: company.id })}
                >
                  {company.name || 'Unnamed company'}
                  {!M.companyProfileReady(company) ? <span className="nav-lock-tag">Profile needed</span> : null}
                </button>
              ))}
            </div>
          ) : (
            <Empty>No hauler companies yet.</Empty>
          )}
          {gaps.trucks.length ? (
            <Fragment>
              <h2 className="cass-subhead">Trucks from the scale</h2>
              <div className="hauler-list">
                {gaps.trucks.map((flag) => (
                  <button key={flag.key} type="button" className="nav-btn" onClick={() => choose({ type: 'truck', truckNumber: flag.truckNumber, haulers: flag.haulers })}>
                    Truck {flag.truckNumber}
                    <span className="nav-lock-tag">Profile needed</span>
                  </button>
                ))}
              </div>
            </Fragment>
          ) : null}
          {gaps.drivers.length ? (
            <Fragment>
              <h2 className="cass-subhead">Drivers from the scale</h2>
              <div className="hauler-list">
                {gaps.drivers.map((flag) => (
                  <button
                    key={flag.key}
                    type="button"
                    className="nav-btn"
                    onClick={() => choose({ type: 'driver', name: flag.name, driverId: flag.driverId, companyId: flag.companyId, truckUnitId: flag.truckUnitId, haulers: flag.haulers, trucks: flag.trucks })}
                  >
                    {flag.name}
                    <span className="nav-lock-tag">Profile needed</span>
                  </button>
                ))}
              </div>
            </Fragment>
          ) : null}
        </section>
        <div>
          {active?.type === 'company' || active?.type === 'new' ? (
            <CompanyEditor
              key={active.type === 'company' ? active.id : `new:${active.name || ''}`}
              company={active.type === 'company' ? selectedCompany : null}
              initialName={active.type === 'new' ? active.name || '' : ''}
              units={truckUnits}
              drivers={drivers}
              onNotice={setNotice}
              onSelectCompany={(id) => choose({ type: 'company', id })}
            />
          ) : null}
          {active?.type === 'truck' ? (
            <section className="panel panel-pad">
              <h2 className="section-title">Truck {active.truckNumber}</h2>
              <TruckFlagForm
                flag={{ truckNumber: active.truckNumber, haulers: active.haulers || [] }}
                companies={truckingCompanies}
                units={truckUnits}
                onSaved={(result) => {
                  setNotice(result)
                  if (result.ok && result.companyId) choose({ type: 'company', id: result.companyId })
                }}
              />
            </section>
          ) : null}
          {active?.type === 'driver' ? (
            <section className="panel panel-pad">
              <h2 className="section-title">{active.name || 'Driver'}</h2>
              <DriverFlagForm
                flag={{ name: active.name, driverId: active.driverId, haulers: active.haulers || [], trucks: active.trucks || [] }}
                companies={truckingCompanies}
                units={truckUnits}
                drivers={drivers}
                onSaved={(result) => {
                  setNotice(result)
                  if (result.ok && result.companyId) choose({ type: 'company', id: result.companyId })
                }}
              />
            </section>
          ) : null}
          {!active ? (
            <section className="panel panel-pad">
              <h2 className="section-title">Choose a hauler</h2>
              <p className="muted">Add a company, or pick one to edit its address, contact, trucks, and drivers. Scale tickets that name a missing company, truck, or driver stay listed on the left until the profile is saved.</p>
            </section>
          ) : null}
        </div>
      </div>
      <ChopperCompanies />
      <PackerCompanies />
    </div>
  )
}

export function ScaleImportScreen({ xlsx }) {
  return <ScaleImport xlsx={xlsx} />
}
