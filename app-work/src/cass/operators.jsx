import { h, Fragment, R } from './react.js'
import { updateCass, useCass, newId, M } from './store.js'
import { Text, Num, Select } from './ui.jsx'

const FUEL_KEYS = ['redGallons', 'redPricePerGallon', 'clearGallons', 'clearPricePerGallon', 'defGallons', 'defPricePerGallon', 'mobilizationFee']

export function blankFuelUse() {
  return { redGallons: 0, redPricePerGallon: 0, clearGallons: 0, clearPricePerGallon: 0, defGallons: 0, defPricePerGallon: 0, mobilizationFee: 0 }
}

export function blankService() {
  return {
    payBasis: 'ton',
    rate: 0,
    hours: 0,
    comeFullLeaveFull: true,
    redGallons: 0,
    redPricePerGallon: 0,
    defGallons: 0,
    defPricePerGallon: 0,
    mobilizationFee: 0,
  }
}

function numberPatch(current, key, value) {
  return { ...current, [key]: value }
}

export function FuelBlock({ usage, onChange, fuel }) {
  const row = usage || blankFuelUse()
  const set = (key) => (value) => onChange(numberPatch(row, key, value))
  return (
    <Fragment>
      <h3 className="cass-subhead">Fuel charged back and mobilization</h3>
      <p className="muted">
        {fuel === 'clear'
          ? 'Clear fuel and DEF used by this hauler are charged back at the price per gallon entered here.'
          : 'Red diesel and DEF used by this company are charged back at the price per gallon entered here.'}{' '}
        Mobilization is the fee for transport to and from the location.
      </p>
      <div className="field-grid cols-4">
        {fuel === 'clear' ? (
          <Fragment>
            <Num label="Clear fuel gallons" step="0.1" value={row.clearGallons || 0} onChange={set('clearGallons')} />
            <Num label="Clear fuel $ / gallon" value={row.clearPricePerGallon || 0} onChange={set('clearPricePerGallon')} />
          </Fragment>
        ) : (
          <Fragment>
            <Num label="Red diesel gallons" step="0.1" value={row.redGallons || 0} onChange={set('redGallons')} />
            <Num label="Red diesel $ / gallon" value={row.redPricePerGallon || 0} onChange={set('redPricePerGallon')} />
          </Fragment>
        )}
        <Num label="DEF gallons" step="0.1" value={row.defGallons || 0} onChange={set('defGallons')} />
        <Num label="DEF $ / gallon" value={row.defPricePerGallon || 0} onChange={set('defPricePerGallon')} />
        <Num label="Mobilization fee $" value={row.mobilizationFee || 0} onChange={set('mobilizationFee')} />
      </div>
    </Fragment>
  )
}

function ProfileFields({ row, set, nameLabel }) {
  return (
    <div className="field-grid cols-3">
      <Text label={nameLabel} value={row.name || ''} onChange={(value) => set('name', value)} />
      <Text label="Contact name" value={row.contactName || ''} onChange={(value) => set('contactName', value)} />
      <Text label="Phone" value={row.phone || ''} onChange={(value) => set('phone', value)} />
      <Text label="Email" value={row.email || ''} onChange={(value) => set('email', value)} />
      <Text label="Address" value={row.address || ''} onChange={(value) => set('address', value)} />
      <Text label="City, state, ZIP" value={row.cityStateZip || ''} onChange={(value) => set('cityStateZip', value)} />
    </div>
  )
}

function OperatorType({ value, onChange }) {
  return (
    <Select
      label="Company type"
      value={value === 'inhouse' ? 'inhouse' : 'custom'}
      onChange={onChange}
      options={[
        ['custom', 'Custom operator company'],
        ['inhouse', 'In-house company'],
      ]}
    />
  )
}

function patchList(key, id, partial) {
  updateCass((draft) => {
    const row = (draft[key] || []).find((item) => item.id === id)
    if (row) Object.assign(row, partial)
  })
}

export function ChopperCompanies() {
  const cass = useCass()
  const [commodity, setCommodity] = R.useState('corn_silage')
  const [name, setName] = R.useState('')
  const choppers = cass.choppers || []
  return (
    <section className="panel panel-pad cass-section" data-chopper-companies="1">
      <h2 className="section-title">Chopper companies</h2>
      <p className="muted">
        Each chopper has a profile like a grower. A custom operator and an in-house company use different chopping, swathing, and merging rates. Those rates are on Pricing Rules. Red diesel and DEF entered here are charged back on that chopper’s settlement, and the mobilization fee is added for the trip to and from the job.
      </p>
      <Select label="Fuel and mobilization for" value={commodity} onChange={setCommodity} options={M.CASS_IDS.map((id) => [id, M.commodityLabel(id)])} />
      {choppers.map((chopper) => {
        const usage = { ...blankFuelUse(), ...(chopper.fuelUse?.[commodity] || {}) }
        const set = (key, value) => patchList('choppers', chopper.id, { [key]: value })
        return (
          <div key={chopper.id} className="cass-role" style={{ marginTop: 12 }}>
            <ProfileFields row={chopper} set={set} nameLabel="Chopper company" />
            <div className="field-grid cols-3" style={{ marginTop: 8 }}>
              <OperatorType value={chopper.operatorType} onChange={(value) => set('operatorType', value)} />
              <label className="check-row">
                <input type="checkbox" checked={chopper.active !== false} onChange={(event) => set('active', event.target.checked)} />
                Active
              </label>
            </div>
            <FuelBlock
              fuel="red"
              usage={usage}
              onChange={(next) => {
                const clean = {}
                for (const key of FUEL_KEYS) clean[key] = next[key] || 0
                patchList('choppers', chopper.id, { fuelUse: { ...(chopper.fuelUse || {}), [commodity]: clean } })
              }}
            />
          </div>
        )
      })}
      <div className="field-grid cols-3" style={{ alignItems: 'end', marginTop: 12 }}>
        <Text label="New chopper company" value={name} onChange={setName} placeholder="Company name" />
        <div className="field">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!name.trim()}
            onClick={() => {
              updateCass((draft) => {
                draft.choppers.push({
                  id: newId('chop'),
                  name: name.trim(),
                  contactName: '',
                  phone: '',
                  email: '',
                  address: '',
                  cityStateZip: '',
                  operatorType: 'custom',
                  fuelUse: {},
                  active: true,
                })
              })
              setName('')
            }}
          >
            Add chopper
          </button>
        </div>
      </div>
    </section>
  )
}

export function PackerCompanies() {
  const cass = useCass()
  const [name, setName] = R.useState('')
  const packers = cass.packers || []
  return (
    <section className="panel panel-pad cass-section" data-packer-companies="1">
      <h2 className="section-title">Packer companies</h2>
      <p className="muted">
        A packer company is the same kind of profile as a chopper. Pay, hours, and the come-full leave-full fuel choice are entered on PGCIL for each commodity. Red diesel and DEF are deducted from the packing bill when fuel is purchased from the main company.
      </p>
      {packers.map((packer) => {
        const set = (key, value) => patchList('packers', packer.id, { [key]: value })
        return (
          <div key={packer.id} className="cass-role" style={{ marginTop: 12 }}>
            <ProfileFields row={packer} set={set} nameLabel="Packer company" />
            <div className="field-grid cols-3" style={{ marginTop: 8 }}>
              <OperatorType value={packer.operatorType} onChange={(value) => set('operatorType', value)} />
              <label className="check-row">
                <input type="checkbox" checked={packer.active !== false} onChange={(event) => set('active', event.target.checked)} />
                Active
              </label>
            </div>
          </div>
        )
      })}
      <div className="field-grid cols-3" style={{ alignItems: 'end', marginTop: 12 }}>
        <Text label="New packer company" value={name} onChange={setName} placeholder="Company name" />
        <div className="field">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!name.trim()}
            onClick={() => {
              updateCass((draft) => {
                if (!Array.isArray(draft.packers)) draft.packers = []
                draft.packers.push({
                  id: newId('pack'),
                  name: name.trim(),
                  contactName: '',
                  phone: '',
                  email: '',
                  address: '',
                  cityStateZip: '',
                  operatorType: 'custom',
                  service: {},
                  active: true,
                })
              })
              setName('')
            }}
          >
            Add packer
          </button>
        </div>
      </div>
    </section>
  )
}

export function HiredPackers({ commodity, tons, tonLabel }) {
  const cass = useCass()
  const packers = cass.packers || []
  const bills = packers.filter((packer) => packer.active !== false).map((packer) => M.packerBill(packer, commodity, tons))
  const total = bills.reduce((sum, bill) => sum + bill.net, 0)
  function patchService(id, partial) {
    updateCass((draft) => {
      const packer = (draft.packers || []).find((item) => item.id === id)
      if (!packer) return
      const current = { ...blankService(), ...(packer.service?.[commodity] || {}) }
      packer.service = { ...(packer.service || {}), [commodity]: { ...current, ...partial } }
    })
  }
  return (
    <section className="panel panel-pad cass-section" data-hired-packers="1">
      <h2 className="section-title">Hired packer tractors</h2>
      <p className="muted">
        Operator pay is either a flat rate per hour or a price per ton. Come full, leave full means the fuel and DEF used on location are supplied by the main company, so they are not deducted. If that fuel is purchased from the main company, enter the gallons and the price per gallon. That amount is deducted from the private packer company’s packing bill.
      </p>
      {!packers.length ? <p className="muted">Add a packer company under Haulers and trucks, or on CASS.</p> : null}
      {packers.map((packer) => {
        const service = { ...blankService(), ...(packer.service?.[commodity] || {}) }
        const bill = M.packerBill(packer, commodity, tons)
        const set = (key, value) => patchService(packer.id, { [key]: value })
        return (
          <div key={packer.id} className="cass-role" style={{ marginTop: 12 }}>
            <h3 className="cass-subhead">
              {packer.name || 'Packer'} · {packer.operatorType === 'inhouse' ? 'In-house' : 'Custom operator'}
            </h3>
            <div className="field-grid cols-4">
              <Select
                label="Operator pay"
                value={service.payBasis}
                onChange={(value) => set('payBasis', value)}
                options={[
                  ['hour', 'Flat rate per hour'],
                  ['ton', 'Price per ton'],
                ]}
              />
              <Num label={service.payBasis === 'hour' ? '$ / hour' : `$ / ${tonLabel}`} value={service.rate} onChange={(value) => set('rate', value)} />
              {service.payBasis === 'hour' ? <Num label="Hours" step="0.1" value={service.hours} onChange={(value) => set('hours', value)} /> : <Num label={tonLabel} readOnly value={Number(tons || 0).toFixed(1)} />}
              <label className="check-row">
                <input type="checkbox" checked={service.comeFullLeaveFull !== false} onChange={(event) => set('comeFullLeaveFull', event.target.checked)} />
                Come full, leave full — fuel and DEF supplied
              </label>
            </div>
            {service.comeFullLeaveFull === false ? (
              <div className="field-grid cols-4" style={{ marginTop: 8 }}>
                <Num label="Red diesel gallons" step="0.1" value={service.redGallons} onChange={(value) => set('redGallons', value)} />
                <Num label="Red diesel $ / gallon" value={service.redPricePerGallon} onChange={(value) => set('redPricePerGallon', value)} />
                <Num label="DEF gallons" step="0.1" value={service.defGallons} onChange={(value) => set('defGallons', value)} />
                <Num label="DEF $ / gallon" value={service.defPricePerGallon} onChange={(value) => set('defPricePerGallon', value)} />
              </div>
            ) : null}
            <div className="field-grid cols-4" style={{ marginTop: 8 }}>
              <Num label="Mobilization fee $" value={service.mobilizationFee} onChange={(value) => set('mobilizationFee', value)} />
              <Num label="Operator pay" readOnly value={bill.pay.toFixed(2)} />
              <Num label="Fuel deduct" readOnly value={bill.fuelDeduct.toFixed(2)} />
              <Num label="Net to packer" readOnly value={bill.net.toFixed(2)} />
            </div>
          </div>
        )
      })}
      {packers.length ? <p className="muted">Hired packing on this commodity, after fuel deducts: {total.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}.</p> : null}
    </section>
  )
}
