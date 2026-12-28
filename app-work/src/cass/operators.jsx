import { h, Fragment, R } from './react.js'
import { updateCass, useCass, newId, M, F, programFor } from './store.js'
import { Text, Num, Select, fmtMoney } from './ui.jsx'
import { PerTonField } from './perTonUi.jsx'

const FUEL_KEYS = ['redGallons', 'redPricePerGallon', 'clearGallons', 'clearPricePerGallon', 'defGallons', 'defPricePerGallon', 'mobilizationFee']

export function blankFuelUse() {
  return { redGallons: 0, redPricePerGallon: 0, clearGallons: 0, clearPricePerGallon: 0, defGallons: 0, defPricePerGallon: 0, mobilizationFee: 0 }
}

export function blankService() {
  return {
    payBasis: 'ton',
    rate: 0,
    hours: 0,
    tonsOverride: 0,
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

const SERVICE_BASES = [
  ['adjusted_ton', 'Adjusted (pay) ton'],
  ['straight_ton', 'Straight (wet) ton'],
  ['acre', 'Acre'],
]

function serviceRateLabel(basis) {
  if (basis === 'acre') return '$ / acre'
  if (basis === 'straight_ton') return '$ / straight ton'
  return '$ / adjusted ton'
}

function blankCompanyRates(program, chopper, commodity) {
  const described = M.describeChopperRates(program, { operatorType: chopper.operatorType }, commodity)
  const inhouse = chopper.operatorType === 'inhouse'
  return {
    chopping: inhouse ? F.normalizeOwnedCost(described.chopping) : { basis: described.chopping?.basis || 'adjusted_ton', rate: described.chopping?.rate || 0 },
    swathing: F.acreService(described.swathing),
    merging: F.acreService(described.merging),
    support: inhouse ? F.normalizeOwnedCost(described.support) : { rate: Number(described.support?.rate) || 0 },
  }
}

function patchChopperRates(chopper, commodity, recipe) {
  updateCass((draft) => {
    const row = (draft.choppers || []).find((item) => item.id === chopper.id)
    if (!row) return
    const program = programFor(draft, commodity)
    const current = row.rates?.[commodity] ? structuredClone(row.rates[commodity]) : blankCompanyRates(program, row, commodity)
    recipe(current)
    row.rates = { ...(row.rates || {}), [commodity]: current }
  })
}

function BasisRate({ title, service, onChange, commodity }) {
  const basis = service?.basis || 'adjusted_ton'
  return (
    <div className="cass-role" style={{ marginTop: 12 }}>
      <h3 className="cass-subhead">{title}</h3>
      <div className="field-grid cols-4">
        <Select label="Basis" value={basis} onChange={(value) => onChange({ basis: value, rate: service?.rate || 0 })} options={SERVICE_BASES} />
        <Num label={serviceRateLabel(basis)} value={service?.rate || 0} onChange={(value) => onChange({ basis, rate: value })} />
        {basis === 'acre' ? <PerTonField commodity={commodity} kind="acre" rate={service?.rate} /> : null}
      </div>
    </div>
  )
}

/** Flags a swathing or merging rate still saved per ton. Nothing shows once it is per acre. */
export function TonRateNotice({ title, service, fix }) {
  if (!F.needsAcreRate(service)) return null
  return (
    <p className="banner warn" style={{ marginTop: 8 }} data-ton-rate={title}>
      {title} is still saved at {fmtMoney(service.rate)} per {service.basis === 'straight_ton' ? 'straight' : 'adjusted'} ton, and loads are still figured that way. It is paid by the acre. {fix}
    </p>
  )
}

function AcreRate({ title, service, onChange, commodity }) {
  const perTon = F.needsAcreRate(service)
  return (
    <div className="cass-role" style={{ marginTop: 12 }} data-acre-rate={title}>
      <h3 className="cass-subhead">{title}</h3>
      <div className="field-grid cols-4">
        <Num label="$ / acre" value={perTon ? '' : service?.rate || 0} onChange={(value) => onChange({ basis: 'acre', rate: value })} />
        {perTon ? null : <PerTonField commodity={commodity} kind="acre" rate={service?.rate} />}
      </div>
      <TonRateNotice title={title} service={service} fix="Type the $ / acre rate above to replace it." />
    </div>
  )
}

function OwnedRate({ title, service, onChange }) {
  const row = F.normalizeOwnedCost(service)
  const owned = row.costMode === 'owned'
  const perHour = F.depreciationPerHour({
    costMode: 'owned',
    purchasePrice: row.purchasePrice,
    salvageValue: row.salvageValue,
    expectedLifeYears: row.expectedLifeYears,
    annualHoursOfUse: row.annualHoursOfUse,
  })
  const set = (partial) => onChange({ ...row, ...partial })
  return (
    <div className="cass-role" style={{ marginTop: 12 }} data-owned-rate={title}>
      <h3 className="cass-subhead">{title}</h3>
      <div className="field-grid cols-4">
        <Select
          label="Cost mode"
          value={owned ? 'owned' : 'adjusted_ton'}
          onChange={(value) => set({ costMode: value })}
          options={[
            ['owned', 'Owned depreciation'],
            ['adjusted_ton', 'Adjusted ton'],
          ]}
        />
        {owned ? (
          <Fragment>
            <Num label="Purchase price $" step="1" value={row.purchasePrice || 0} onChange={(value) => set({ purchasePrice: value })} />
            <Num label="Salvage value $" step="1" value={row.salvageValue || 0} onChange={(value) => set({ salvageValue: value })} />
            <Num label="Expected life (years)" step="0.1" value={row.expectedLifeYears || 0} onChange={(value) => set({ expectedLifeYears: value })} />
            <Num label="Annual hours of use" step="1" value={row.annualHoursOfUse || 0} onChange={(value) => set({ annualHoursOfUse: value })} />
            <Num label="How many machines" step="1" value={row.unitCount || 1} onChange={(value) => set({ unitCount: value })} />
            <Num label="Hours used this harvest" step="0.1" value={row.hours || 0} onChange={(value) => set({ hours: value })} />
            <Num label="Depreciation $ / hour" readOnly value={perHour.toFixed(2)} />
            <Num label="Cost this harvest" readOnly value={F.ownedCampaignCost(row).toFixed(2)} />
          </Fragment>
        ) : (
          <Num label="$ / adjusted ton" value={row.rate || 0} onChange={(value) => set({ rate: value })} />
        )}
      </div>
    </div>
  )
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
        Each chopper has a profile like a grower. Enter chopping, swathing, merging, and support equipment here. Pricing Rules only chooses which company is used. Swathing and merging are on alfalfa haylage and are paid by the acre. On alfalfa haylage and small grains the adjusted ton is at 30% moisture. An in-house company prices chopping and support equipment by owned depreciation or by the adjusted ton. A custom company prices support equipment as a flat rate per load. Red diesel and DEF are charged back on that chopper’s settlement, and the mobilization fee is added for the trip to and from the job.
      </p>
      <Select label="Rates, fuel, and mobilization for" value={commodity} onChange={setCommodity} options={M.COMMODITIES.map((item) => [item.id, item.label])} />
      {choppers.map((chopper) => {
        const usage = { ...blankFuelUse(), ...(chopper.fuelUse?.[commodity] || {}) }
        const program = programFor(cass, commodity)
        const saved = chopper.rates?.[commodity]
        const rates = saved || blankCompanyRates(program, chopper, commodity)
        const inhouse = chopper.operatorType === 'inhouse'
        const alfalfa = commodity === 'alfalfa_silage'
        const set = (key, value) => patchList('choppers', chopper.id, { [key]: value })
        const patchRates = (recipe) => patchChopperRates(chopper, commodity, recipe)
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
            <div data-chopper-rates="1">
              <h3 className="cass-subhead">Chopping, swathing, merging, and support equipment</h3>
              <p className="muted">
                {saved
                  ? 'These rates are saved on this company and are used when this company chops the commodity.'
                  : 'These are the rates still saved on the commodity. Changing a number saves the breakout on this company.'}
              </p>
              {inhouse ? (
                <OwnedRate title="Chopping" service={rates.chopping} onChange={(next) => patchRates((current) => { current.chopping = next })} />
              ) : (
                <BasisRate commodity={commodity} title="Chopping" service={rates.chopping} onChange={(next) => patchRates((current) => { current.chopping = next })} />
              )}
              {alfalfa ? (
                <div data-alfalfa-rates="1">
                  <AcreRate commodity={commodity} title="Swathing" service={rates.swathing} onChange={(next) => patchRates((current) => { current.swathing = next })} />
                  <AcreRate commodity={commodity} title="Merging" service={rates.merging} onChange={(next) => patchRates((current) => { current.merging = next })} />
                </div>
              ) : null}
              {inhouse ? (
                <OwnedRate title="Support equipment" service={rates.support} onChange={(next) => patchRates((current) => { current.support = next })} />
              ) : (
                <div className="field-grid cols-4" style={{ marginTop: 12 }}>
                  <Num label="Support equipment $ / load" value={rates.support?.rate || 0} onChange={(value) => patchRates((current) => { current.support = { rate: value } })} />
                  <PerTonField commodity={commodity} kind="load" rate={rates.support?.rate} />
                </div>
              )}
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

function patchPackerService(id, commodity, partial) {
  updateCass((draft) => {
    const packer = (draft.packers || []).find((item) => item.id === id)
    if (!packer) return
    const current = { ...blankService(), ...(packer.service?.[commodity] || {}) }
    packer.service = { ...(packer.service || {}), [commodity]: { ...current, ...partial } }
  })
}

export function PackerCompanies() {
  const cass = useCass()
  const [commodity, setCommodity] = R.useState('corn_silage')
  const [name, setName] = R.useState('')
  const packers = cass.packers || []
  return (
    <section className="panel panel-pad cass-section" data-packer-companies="1">
      <h2 className="section-title">Packer companies</h2>
      <p className="muted">
        A packer company is the same kind of profile as a chopper. Pay, hours or tons, come-full leave-full fuel, and mobilization are entered here for each commodity. Pricing Rules chooses Private packer yes or no. Yes adds each custom packer’s rates for the whole campaign. A ton rate uses every ton unless a ton amount is entered. An hourly rate uses the hours entered here. An in-house packer is not added on top of the dairy’s packing equipment.
      </p>
      <Select label="Rates for" value={commodity} onChange={setCommodity} options={M.COMMODITIES.map((item) => [item.id, item.label])} />
      {packers.map((packer) => {
        const set = (key, value) => patchList('packers', packer.id, { [key]: value })
        const service = { ...blankService(), ...(packer.service?.[commodity] || {}) }
        const hourly = service.payBasis === 'hour'
        const setService = (partial) => patchPackerService(packer.id, commodity, partial)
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
            <div data-packer-rates="1">
              <h3 className="cass-subhead">Packing rates</h3>
              <div className="field-grid cols-4">
                <Select
                  label="Operator pay"
                  value={service.payBasis}
                  onChange={(value) => setService({ payBasis: value })}
                  options={[
                    ['hour', 'Flat rate per hour'],
                    ['ton', 'Price per ton'],
                  ]}
                />
                <Num label={hourly ? '$ / hour' : '$ / ton'} value={service.rate} onChange={(value) => setService({ rate: value })} />
                {hourly ? (
                  <Num label="Hours this campaign" step="0.1" value={service.hours} onChange={(value) => setService({ hours: value })} />
                ) : (
                  <Num label="Tons, if not the whole campaign" step="0.1" value={service.tonsOverride} hint="Leave 0 to use every ton in the campaign." onChange={(value) => setService({ tonsOverride: value })} />
                )}
                <Num label="Mobilization fee $" value={service.mobilizationFee} onChange={(value) => setService({ mobilizationFee: value })} />
                <label className="check-row">
                  <input type="checkbox" checked={service.comeFullLeaveFull !== false} onChange={(event) => setService({ comeFullLeaveFull: event.target.checked })} />
                  Come full, leave full — fuel and DEF supplied
                </label>
              </div>
              {service.comeFullLeaveFull === false ? (
                <div className="field-grid cols-4" style={{ marginTop: 8 }}>
                  <Num label="Red diesel gallons" step="0.1" value={service.redGallons} onChange={(value) => setService({ redGallons: value })} />
                  <Num label="Red diesel $ / gallon" value={service.redPricePerGallon} onChange={(value) => setService({ redPricePerGallon: value })} />
                  <Num label="DEF gallons" step="0.1" value={service.defGallons} onChange={(value) => setService({ defGallons: value })} />
                  <Num label="DEF $ / gallon" value={service.defPricePerGallon} onChange={(value) => setService({ defPricePerGallon: value })} />
                </div>
              ) : null}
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

export function HiredPackers({ commodity, tons, tonLabel, enabled, onEnabled }) {
  const cass = useCass()
  const packers = cass.packers || []
  const bills = M.campaignPackerBills(packers, commodity, tons, enabled === true)
  const total = bills.reduce((sum, bill) => sum + bill.net, 0)
  return (
    <section className="panel panel-pad cass-section" data-hired-packers="1">
      <h2 className="section-title">Hired packer tractors</h2>
      <p className="muted">
        Private packer yes adds each custom packer company’s rates for this campaign. A price per ton uses every {tonLabel}{commodity === 'hmc' ? ', except loads rejected for heat,' : ''} unless a ton amount is entered. A rate per hour uses the hours entered on the company. No leaves those rates off. Rates, fuel, and mobilization are entered on the company under CPHT.
      </p>
      <div data-private-packer="1">
        <Select
          label="Private packer"
          value={enabled ? 'yes' : 'no'}
          onChange={(value) => onEnabled(value === 'yes')}
          options={[
            ['no', 'No'],
            ['yes', 'Yes'],
          ]}
        />
      </div>
      {!packers.length ? <p className="muted">Add a packer company on CPHT.</p> : null}
      {packers.map((packer) => {
        const service = { ...blankService(), ...(packer.service?.[commodity] || {}) }
        const included = enabled === true && packer.active !== false && packer.operatorType !== 'inhouse' && packer.privatePacker !== false
        const bill = included ? bills.find((row) => row.companyId === packer.id) : null
        const hourly = service.payBasis === 'hour'
        return (
          <div key={packer.id} className="cass-role" style={{ marginTop: 12 }}>
            <h3 className="cass-subhead">
              {packer.name || 'Packer'} · {packer.operatorType === 'inhouse' ? 'In-house' : 'Custom operator'}
            </h3>
            {packer.operatorType === 'inhouse' ? (
              <p className="muted">In-house packing stays in the dairy’s packing equipment cost and is not added here.</p>
            ) : (
              <Fragment>
                <div className="field-grid cols-4">
                  {hourly ? (
                    <Num label="Hours this campaign" step="0.1" value={service.hours} onChange={(value) => patchPackerService(packer.id, commodity, { hours: value })} />
                  ) : (
                    <Num
                      label={`Tons, if not every ${tonLabel}`}
                      step="0.1"
                      value={service.tonsOverride}
                      hint="Leave 0 to use the whole campaign."
                      onChange={(value) => patchPackerService(packer.id, commodity, { tonsOverride: value })}
                    />
                  )}
                  <Num label="Operator pay" readOnly value={(bill ? bill.pay : 0).toFixed(2)} />
                  <Num label="Fuel deduct" readOnly value={(bill ? bill.fuelDeduct : 0).toFixed(2)} />
                  <Num label="Net added" readOnly value={(bill ? bill.net : 0).toFixed(2)} />
                </div>
                {!enabled ? <p className="muted">Private packer is no, so this rate is not added for the campaign.</p> : null}
              </Fragment>
            )}
          </div>
        )
      })}
      {packers.length ? (
        <p className="muted">
          Private packing added on this commodity, after fuel deducts: {total.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}.
        </p>
      ) : null}
    </section>
  )
}
