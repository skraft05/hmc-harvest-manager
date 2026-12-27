import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, ensureProgram, programFor, newId, M, F } from './store.js'
import { CommodityPicker, CommodityBar, Header, fmtMoney, fmtTons, Num, Text, Select, Results } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { HiredPackers, TonRateNotice } from './operators.jsx'
import { PerTonField, PerTonInputs } from './perTonUi.jsx'
import forms from './contractForms.cjs'

function setPath(root, path, value) {
  const parts = path.split('.')
  let cursor = root
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]
    if (cursor[key] == null) cursor[key] = /^\d+$/.test(parts[i + 1]) ? [] : {}
    cursor = cursor[key]
  }
  cursor[parts[parts.length - 1]] = value
}

export function useView(screen, fallback) {
  const s = useCass()
  const value = s.views[screen] || fallback
  const set = (id) =>
    updateCass((d) => {
      d.views[screen] = id
    })
  return [value, set]
}

function useProgramEditor(commodity) {
  const s = useCass()
  const program = commodity === 'hmc' ? programFor(s, 'hmc') : F.normalizeProgram(programFor(s, commodity))
  const edit = (path, value) =>
    updateCass((d) => {
      const p = ensureProgram(d, commodity)
      setPath(p, path, value)
      if (/\.unitCount$/.test(path)) setPath(p, path, Math.max(1, Math.round(Number(value) || 1)))
    })
  return [program, edit]
}

/* ------------------------------ parts ------------------------------ */

const PART_LABEL = { cover: 'Saved bunker cover', barrier: 'Saved oxygen barrier', inoculant: 'Saved inoculant' }

function PartPicker({ kind, selectedId, onPick, onSave }) {
  const s = useCass()
  const list = s.parts[kind === 'cover' ? 'covers' : kind === 'barrier' ? 'barriers' : 'inoculants'] || []
  const sorted = list.slice().sort((a, b) => F.partLabel(kind, a).localeCompare(F.partLabel(kind, b)))
  return (
    <div className="cass-part-row">
      <div className="field">
        <label>{PART_LABEL[kind]}</label>
        <select value={selectedId || ''} onChange={(e) => onPick(e.target.value)} data-part-kind={kind}>
          <option value="">Custom numbers</option>
          {sorted.map((part) => (
            <option key={part.id} value={part.id}>
              {F.partLabel(kind, part)}
            </option>
          ))}
        </select>
      </div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onSave}>
        Save part
      </button>
    </div>
  )
}

function draftFrom(program, kind) {
  if (kind === 'inoculant') return { ...program.inoculantDetail, id: program.inoculantDetail?.partId || '' }
  if (kind === 'barrier') return { ...program.plasticDetail.oxygenBarrier, id: program.plasticDetail?.barrierPartId || '' }
  return { ...program.plasticDetail.cover, id: program.plasticDetail?.coverPartId || '' }
}

function savePartFrom(program, kind, link) {
  updateCass((d) => {
    const saved = F.savePart(d.parts, kind, draftFrom(program, kind))
    d.parts = saved.parts
    if (saved.part && link) link(d, saved.part)
  })
}

/** Shared parts on the HMC PGCIL sheet the HMC harvest actually uses. */
function HmcPartsBar() {
  const settings = D.useStore((st) => st.dairySettings)
  const setDairySettings = D.useStore((st) => st.setDairySettings)
  const s = useCass()
  const current = settings.pgcilMath || F.defaultHmcPgcil()
  const program = {
    plasticDetail: { ...F.defaultHmcPgcil().plasticDetail, ...(current.plasticDetail || {}) },
    inoculantDetail: { ...F.defaultHmcPgcil().inoculantDetail, ...(current.inoculantDetail || {}) },
  }
  const links = s.hmcPartLinks || {}
  function pick(kind, id) {
    const part = id ? F.findPart(s.parts, kind, id) : null
    updateCass((d) => {
      d.hmcPartLinks = { ...(d.hmcPartLinks || {}), [kind]: id || '' }
    })
    if (!part) return
    const next = structuredClone(program)
    F.applyPart(next, kind, part)
    setDairySettings({ pgcilMath: kind === 'inoculant' ? { inoculantDetail: next.inoculantDetail } : { plasticDetail: next.plasticDetail } })
  }
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">Saved plastics and inoculant</h2>
      <p className="muted">
        Pick a saved bunker cover, oxygen barrier, or inoculant model to fill the HMC sheet below. The same list is on every commodity. Save part stores what is on the HMC sheet now.
      </p>
      <div className="field-grid cols-3">
        {['cover', 'barrier', 'inoculant'].map((kind) => (
          <PartPicker
            key={kind}
            kind={kind}
            selectedId={links[kind]}
            onPick={(id) => pick(kind, id)}
            onSave={() =>
              savePartFrom(program, kind, (d, part) => {
                d.hmcPartLinks = { ...(d.hmcPartLinks || {}), [kind]: part.id }
              })
            }
          />
        ))}
      </div>
    </section>
  )
}

/* ------------------------------ editors ------------------------------ */

function Equipment({ title, hint, path, eq, edit }) {
  const lease = eq.costMode === 'lease'
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">{title}</h2>
      <p className="muted">
        {hint} Owned: depreciation $/hr = (purchase − salvage) ÷ (life years × annual hours). Lease: lease $/hour. Total $/hr = (capital + maintenance + operating) × machines.
      </p>
      <div className="field-grid cols-4">
        <Text label="Equipment label" value={eq.label} onChange={(v) => edit(`${path}.label`, v)} />
        <Num label="How many machines" step="1" value={eq.unitCount || 1} onChange={(v) => edit(`${path}.unitCount`, v)} />
        <Select label="Cost mode" value={eq.costMode} onChange={(v) => edit(`${path}.costMode`, v)} options={[['owned', 'Owned (depreciation)'], ['lease', 'Lease $/hour']]} />
        {lease ? (
          <Num label="Lease price $/hour" value={eq.leasePricePerHour} onChange={(v) => edit(`${path}.leasePricePerHour`, v)} />
        ) : (
          <Fragment>
            <Num label="Purchase price $" step="1" value={eq.purchasePrice} onChange={(v) => edit(`${path}.purchasePrice`, v)} />
            <Num label="Salvage value $" step="1" value={eq.salvageValue} onChange={(v) => edit(`${path}.salvageValue`, v)} />
            <Num label="Expected life (years)" step="0.1" value={eq.expectedLifeYears} onChange={(v) => edit(`${path}.expectedLifeYears`, v)} />
            <Num label="Annual hours of use" step="1" value={eq.annualHoursOfUse} onChange={(v) => edit(`${path}.annualHoursOfUse`, v)} />
            <Num label="Depreciation $/hour" readOnly value={F.depreciationPerHour(eq).toFixed(2)} />
          </Fragment>
        )}
        <Num label="Maintenance $/hour" value={eq.maintenanceCostPerHour} onChange={(v) => edit(`${path}.maintenanceCostPerHour`, v)} />
        <Num label="Operating / fuel $/hour" value={eq.operatingCostPerHour} onChange={(v) => edit(`${path}.operatingCostPerHour`, v)} />
        <Num label="Total $/hour" readOnly value={F.equipmentPerHour(eq).toFixed(2)} />
      </div>
    </section>
  )
}

function Roll({ title, path, roll, edit }) {
  return (
    <div className="field-grid cols-4">
      <Text label={`${title} product`} value={roll.productName} onChange={(v) => edit(`${path}.productName`, v)} />
      <Num label="Roll width (ft)" step="0.1" value={roll.widthFt} onChange={(v) => edit(`${path}.widthFt`, v)} />
      <Num label="Roll length (ft)" step="0.1" value={roll.lengthFt} onChange={(v) => edit(`${path}.lengthFt`, v)} />
      <Num label="Cost per roll with shipping $" value={roll.costPerRollWithShipping} onChange={(v) => edit(`${path}.costPerRollWithShipping`, v)} />
    </div>
  )
}

function SilagePgcil({ commodity }) {
  const cass = useCass()
  const [program, edit] = useProgramEditor(commodity)
  const { lines } = useHarvestLines(commodity)
  const pricing = M.normalizePricing(commodity, cass.pricing[commodity])
  const privatePacker = pricing.privatePacker
  const defaultChopper = pricing.defaultChopperId ? (cass.choppers || []).find((c) => c.id === pricing.defaultChopperId) : null
  const activeRates = M.describeChopperRates(program, defaultChopper, commodity)
  const activeChopping = activeRates.chopping
  const setScreen = D.useStore((st) => st.setScreen)
  const live = F.normalizeProgram(program)
  if (live.labourDetail.useActualCampaign) live.campaign = { ...live.campaign, ...F.campaignFromLines(lines) }
  const rates = F.calculateHmcPgcil(live)
  const totals = M.summarize(lines)
  const plastic = program.plasticDetail
  const inoculant = program.inoculantDetail
  const labour = program.labourDetail
  const pick = (kind, id) =>
    updateCass((d) => {
      const p = ensureProgram(d, commodity)
      const part = id ? F.findPart(d.parts, kind, id) : null
      if (part) F.applyPart(p, kind, part)
      else F.clearPartLink(p, kind)
    })
  const save = (kind) =>
    savePartFrom(program, kind, (d, part) => {
      F.applyPart(ensureProgram(d, commodity), kind, part)
    })
  const truck = program.trucking
  const truckText =
    truck.mode === 'flat_load'
      ? `${fmtMoney(truck.flatPerLoad)} per load`
      : truck.mode === 'adjusted_ton_miles'
        ? `${F.contractRule(commodity)?.haulTargetDmPct ? 'tons at 30% moisture' : 'pay tons'} × ${fmtMoney(truck.adjustedTonRate)} + loaded miles × ${fmtMoney(truck.perMile)}`
        : `wet tons × ${fmtMoney(truck.straightTonRate)} + loaded miles × ${fmtMoney(truck.perMile)}`
  return (
    <Fragment>
      <Results
        cells={[
          ['Packing / ton', fmtMoney(rates.packingPerTon)],
          ['Cover / ton', fmtMoney(rates.coveringPerTon)],
          ['Inoculant / ton', fmtMoney(rates.inoculantPerTon)],
          ['Labour / ton', fmtMoney(rates.labourPerTon)],
          ['Chopping (this harvest)', fmtMoney(totals.chopping)],
          ['Support equipment', fmtMoney(totals.supportVehicles)],
          ...(commodity === 'alfalfa_silage'
            ? [
                ['Swathing (this harvest)', fmtMoney(totals.swathing)],
                ['Merging (this harvest)', fmtMoney(totals.merging)],
              ]
            : []),
          ...((program.extras || []).some((row) => row.name || row.rate || row.perMile) || totals.other
            ? [['Other (this harvest)', fmtMoney(totals.other)]]
            : []),
          ['Trucking + fuel', fmtMoney(totals.trucking + totals.fuelSurcharge)],
          ['PGCIL total', fmtMoney(totals.pgcil)],
          ['Campaign', `${rates.periodHours.toFixed(1)} h · ${fmtTons(rates.periodTons, 0)} t`],
        ]}
      />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Chopping and trucking</h2>
        <p className="muted">
          Set on Pricing Rules for {M.commodityLabel(commodity)}. Chopping is {fmtMoney(activeChopping.rate)} per{' '}
          {activeChopping.basis === 'acre' ? 'acre' : activeChopping.basis === 'straight_ton' ? 'straight ton' : 'adjusted ton'}
          {defaultChopper ? ` (${defaultChopper.name || 'default chopper'})` : ''}.
          {F.contractRule(commodity)?.haulTargetDmPct ? ' Truckers and choppers are paid per adjusted ton at 30% moisture.' : ''}
          {commodity === 'alfalfa_silage'
            ? ` Swathing is ${rateText(activeRates.swathing, 'field')} and merging is ${rateText(activeRates.merging, 'field')}.`
            : ''}{' '}
          Trucking is {truckText}.
          {(program.extras || []).some((row) => row.name || row.rate || row.perMile)
            ? ` Other pieces add ${fmtMoney(totals.other)} on this harvest.`
            : ''}
        </p>
        <button type="button" className="btn btn-secondary" onClick={() => setScreen('pricing')}>
          Open Pricing Rules
        </button>
      </section>
      <Equipment title="Packing HP — horsepower hour / ton" hint="Packing tractor / packer." path="packingHp" eq={program.packingHp} edit={edit} />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Cover</h2>
        <p className="muted">Plastic $/ton = roll cost ÷ tons one roll covers. Tons per roll = width × length × bunker density ÷ 2,000.</p>
        <PartPicker kind="cover" selectedId={plastic.coverPartId} onPick={(id) => pick('cover', id)} onSave={() => save('cover')} />
        <Roll title="Bunker cover" path="plasticDetail.cover" roll={plastic.cover} edit={edit} />
        <div className="field-grid cols-4" style={{ marginTop: 12 }}>
          <Num label="Bunker density lb / sq ft" step="1" value={plastic.densityLbPerSqFt} onChange={(v) => edit('plasticDetail.densityLbPerSqFt', v)} />
          <div className="field">
            <label>Oxygen barrier</label>
            <label className="check-row">
              <input type="checkbox" checked={Boolean(plastic.oxygenBarrierEnabled)} onChange={(e) => edit('plasticDetail.oxygenBarrierEnabled', e.target.checked)} /> Use an oxygen barrier
            </label>
          </div>
        </div>
        <PartPicker kind="barrier" selectedId={plastic.barrierPartId} onPick={(id) => pick('barrier', id)} onSave={() => save('barrier')} />
        {plastic.oxygenBarrierEnabled ? <Roll title="Oxygen barrier" path="plasticDetail.oxygenBarrier" roll={plastic.oxygenBarrier} edit={edit} /> : null}
      </section>
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Inoculant</h2>
        <p className="muted">Product $/ton = price per unit ÷ tons covered per unit, doubled for a double dose. One company can have more than one model.</p>
        <PartPicker kind="inoculant" selectedId={inoculant.partId} onPick={(id) => pick('inoculant', id)} onSave={() => save('inoculant')} />
        <div className="field-grid cols-4">
          <Text label="Model" value={inoculant.productName} onChange={(v) => edit('inoculantDetail.productName', v)} />
          <Text label="Company" value={inoculant.company} onChange={(v) => edit('inoculantDetail.company', v)} />
          <Text label="Unit" value={inoculant.unitLabel} onChange={(v) => edit('inoculantDetail.unitLabel', v)} />
          <Num label="Price per unit $" value={inoculant.pricePerUnit} onChange={(v) => edit('inoculantDetail.pricePerUnit', v)} />
          <Num label="Tons covered per unit" step="1" value={inoculant.tonsCoveredPerUnit} onChange={(v) => edit('inoculantDetail.tonsCoveredPerUnit', v)} />
          <Num label="Water gallons per unit" step="1" value={inoculant.waterGallonsPerUnit} onChange={(v) => edit('inoculantDetail.waterGallonsPerUnit', v)} />
          <Num label="Water $ / 1,000 gal" value={inoculant.waterPricePer1000Gallons} onChange={(v) => edit('inoculantDetail.waterPricePer1000Gallons', v)} />
          <Select label="Dose" value={inoculant.doseMode === 'double' ? 'double' : 'single'} onChange={(v) => edit('inoculantDetail.doseMode', v)} options={[['single', 'Single'], ['double', 'Double']]} />
        </div>
      </section>
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Labour</h2>
        <p className="muted">Labour $/ton = crew wages ÷ campaign tons. Loader and mill operators are on the HMC sheet only. Add any other position used on this commodity.</p>
        <div className="field-grid cols-4">
          <Select
            label="Hours basis"
            value={labour.hoursBasis}
            onChange={(v) => edit('labourDetail.hoursBasis', v)}
            options={[['per_day', 'Hours per day'], ['full_campaign', 'Full campaign hours'], ['total_estimate', 'Total hours and tons']]}
          />
          <Num label="Hours per day" step="0.5" value={labour.hoursPerDay} onChange={(v) => edit('labourDetail.hoursPerDay', v)} />
          <Num label="Campaign hours" step="1" value={labour.campaignHours} onChange={(v) => edit('labourDetail.campaignHours', v)} />
          <Num label="Estimated days" step="1" value={labour.estimatedCampaignDays} onChange={(v) => edit('labourDetail.estimatedCampaignDays', v)} />
          <Num label="Estimated total hours" step="1" value={labour.estimatedTotalHours} onChange={(v) => edit('labourDetail.estimatedTotalHours', v)} />
          <Num label="Estimated total tons" step="1" value={labour.estimatedTotalTons} onChange={(v) => edit('labourDetail.estimatedTotalTons', v)} />
          <div className="field">
            <label>Campaign</label>
            <label className="check-row">
              <input type="checkbox" checked={Boolean(labour.useActualCampaign)} onChange={(e) => edit('labourDetail.useActualCampaign', e.target.checked)} /> Use this harvest’s pay tons and days
            </label>
          </div>
        </div>
        {labour.roles.map((role, index) => (
          <div key={role.id || index} className="field-grid cols-4 cass-role">
            <Text label="Position" value={role.label} onChange={(v) => edit(`labourDetail.roles.${index}.label`, v)} />
            <Num label="Headcount" step="1" value={role.headcount} onChange={(v) => edit(`labourDetail.roles.${index}.headcount`, v)} />
            <Num label="Wage $/hour" value={role.wagePerHour} onChange={(v) => edit(`labourDetail.roles.${index}.wagePerHour`, v)} />
            <div className="field">
              <Num label="Hours adjust" step="0.1" min="-1000" value={role.hoursAdjust || 0} onChange={(v) => edit(`labourDetail.roles.${index}.hoursAdjust`, v)} />
              {role.custom ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    updateCass((d) => {
                      const roles = ensureProgram(d, commodity).labourDetail.roles
                      if (roles[index] && roles[index].custom) roles.splice(index, 1)
                    })
                  }
                >
                  Remove position
                </button>
              ) : null}
            </div>
          </div>
        ))}
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() =>
              updateCass((d) => {
                ensureProgram(d, commodity).labourDetail.roles.push(F.newLabourRole())
              })
            }
          >
          Add position
        </button>
        </div>
      </section>
      <HiredPackers
        commodity={commodity}
        tons={totals.payTons}
        tonLabel="pay ton"
        enabled={privatePacker}
        onEnabled={(value) =>
          updateCass((d) => {
            d.pricing[commodity] = { ...M.normalizePricing(commodity, d.pricing[commodity]), privatePacker: value }
          })
        }
      />
    </Fragment>
  )
}

function HmcPackers() {
  const cass = useCass()
  const loads = D.useStore((st) => st.loads) || []
  const tons = loads.reduce((sum, load) => sum + (Number(load.deliveredTons) || 0), 0)
  const enabled = programFor(cass, 'hmc').privatePacker === true
  return (
    <HiredPackers
      commodity="hmc"
      tons={tons}
      tonLabel="delivered ton"
      enabled={enabled}
      onEnabled={(value) =>
        updateCass((d) => {
          ensureProgram(d, 'hmc').privatePacker = value
        })
      }
    />
  )
}

export function PgcilScreen({ Hmc }) {
  const [commodity, setCommodity] = useView('pgcil', 'hmc')
  return (
    <div className="page cass-page">
      <CommodityBar note={commodity === 'hmc' ? 'HMC keeps the loader and mill operator. Choose a silage commodity to edit its own PGCIL program.' : `This program applies to ${M.commodityLabel(commodity)} loads on CASS, settlements, and Dairy Analytics.`}>
        <CommodityPicker value={commodity} onChange={setCommodity} label="PGCIL for commodity" />
      </CommodityBar>
      {commodity === 'hmc' ? (
        <Fragment>
          <HmcPartsBar />
          {Hmc ? <Hmc /> : null}
          <HmcPackers />
        </Fragment>
      ) : (
        <Fragment>
          <Header kicker="Dairy economics" title={`PGCIL Mathematics — ${M.commodityLabel(commodity)}`} lead="Packing, cover, inoculant, and labour use the same figuring as HMC. Electricity, the loader, and the mill stay on HMC." />
          <SilagePgcil commodity={commodity} />
        </Fragment>
      )}
    </div>
  )
}

/* ------------------------------ pricing ------------------------------ */

function SilagePricing({ commodity }) {
  const s = useCass()
  const [program, edit] = useProgramEditor(commodity)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const pricing = M.normalizePricing(commodity, s.pricing[commodity])
  const setPricing = (key, value) =>
    updateCass((d) => {
      d.pricing[commodity] = { ...M.normalizePricing(commodity, d.pricing[commodity]), [key]: value }
    })
  const setRangeHours = (value) =>
    updateCass((d) => {
      const hours = M.Moist.normalizeRangeHours(value)
      for (const id of M.CASS_IDS) d.pricing[id] = { ...M.normalizePricing(id, d.pricing[id]), inhouseRangeHours: hours }
    })
  const dryHay = F.contractRule(commodity)?.pricing === 'dry_hay'
  const t = program.trucking
  const example = { payTons: 25, miles: 10 }
  const exampleTruck = F.calculateSilagePgcil({ adjustedTons: example.payTons, straightTons: example.payTons, miles: example.miles }, program)
  return (
    <Fragment>
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Grower pay</h2>
        <p className="muted">
          {dryHay
            ? 'Priced per ton of hay at 12% moisture. Pay tons = wet tons × lab dry matter ÷ 88. Truckers and choppers are paid at 30% moisture: wet tons × lab dry matter ÷ 70.'
            : 'Priced per ton standing at 30% dry matter. Pay tons = wet tons × lab dry matter ÷ 30.'}{' '}
          A contract price on Growers overrides the default price here. A load over the moisture cap is a harvest stop; it is still paid.
          {commodity === 'alfalfa_silage' ? ' Each cutting can have its own price. A contract uses that price when the cutting is selected and its own price is 0.' : ''}
        </p>
        <div className="field-grid cols-4">
          <Num label="Default grower $ / pay ton" value={pricing.growerPerPayTon} onChange={(v) => setPricing('growerPerPayTon', v)} />
          <Num label={dryHay ? 'Pay basis % DM (88 = 12% moisture hay)' : 'Pay basis % DM'} step="0.1" value={pricing.payTargetDmPct} onChange={(v) => setPricing('payTargetDmPct', v)} />
          <Num label="Harvest stop over moisture %" step="0.1" value={pricing.maxMoisturePct} onChange={(v) => setPricing('maxMoisturePct', v)} />
          <Num
            label="In-house range reading limit (hours)"
            step="0.5"
            min={String(M.Moist.MIN_RANGE_HOURS)}
            value={pricing.inhouseRangeHours}
            onChange={setRangeHours}
            hint={`Company setting for every silage commodity. An in-house reading assigned to all trucks stops covering loads after this long, and those loads show Moisture needed. Default ${M.Moist.DEFAULT_RANGE_HOURS} hours; held between ${M.Moist.MIN_RANGE_HOURS} and ${M.Moist.MAX_RANGE_HOURS}.`}
          />
        </div>
        <div className="field-grid cols-4" style={{ marginTop: 12 }}>
          <Num
            label="Mileage deduct starts after (miles)"
            step="1"
            value={pricing.includedMiles}
            onChange={(v) => setPricing('includedMiles', v)}
            hint={
              commodity === 'corn_silage'
                ? 'Corn silage contract: 80 miles from the buyer\'s yard. The deduct applies only to a field more than this far from the home location (CASS, Fields).'
                : commodity === 'small_grains_silage'
                  ? 'Small grains contract: 80 miles from the buyer\'s yard. The deduct applies only to a field more than this far from the home location (CASS, Fields).'
                  : 'Distance allowance before mileage deduction applies (only to a field farther than this from the home location in CASS, Fields).'
            }
          />
          <Num
            label="Mileage deduct $ / wet ton / mile"
            value={pricing.extraMileDeductPerTon}
            onChange={(v) => setPricing('extraMileDeductPerTon', v)}
            hint={
              commodity === 'corn_silage'
                ? 'Corn silage contract: $0.15. Leave 0 for none.'
                : commodity === 'small_grains_silage'
                  ? 'Small grains contract: $0.15. Leave 0 for none.'
                  : 'Per-mile deduct above included miles. Leave 0 for none.'
            }
          />
          {commodity === 'corn_silage' ? (
            <Num label="Information premium $ / pay ton" step="0.01" value={pricing.infoPremiumPerPayTon} onChange={(v) => setPricing('infoPremiumPerPayTon', v)} hint="Added to the price when the contract has the Information Premium add-on. The contract form says $0.50." />
          ) : null}
        </div>
        {commodity === 'alfalfa_silage' ? (
          <div className="field-grid cols-4" style={{ marginTop: 12 }}>
            {forms.CUTTINGS.map((cutting) => (
              <Num
                key={cutting.id}
                label={`${cutting.label} $ / dry ton`}
                value={pricing.cuttings?.[cutting.id] || 0}
                onChange={(value) =>
                  updateCass((d) => {
                    const current = M.normalizePricing(commodity, d.pricing[commodity])
                    d.pricing[commodity] = { ...current, cuttings: { ...current.cuttings, [cutting.id]: value } }
                  })
                }
              />
            ))}
          </div>
        ) : null}
      </section>
      <ChopperChoice
        commodity={commodity}
        program={program}
        choppers={s.choppers || []}
        chopperId={pricing.defaultChopperId}
        onChange={(value) => setPricing('defaultChopperId', value)}
      />
      <PrivatePackerChoice value={pricing.privatePacker} onChange={(value) => setPricing('privatePacker', value)} />
      <PerTonInputs commodity={commodity} />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Trucking</h2>
        <p className="muted">Adjusted ton + miles is the price for the adjusted load plus the mileage: {dryHay ? 'tons at 30% moisture' : 'pay tons'} × $ / adjusted ton + loaded miles × $ / mile, per load.</p>
        <div className="field-grid cols-4">
          <Select
            label="Method"
            value={t.mode}
            onChange={(v) => edit('trucking.mode', v)}
            options={[['adjusted_ton_miles', 'Adjusted ton + miles'], ['straight_ton_miles', 'Straight ton + miles'], ['flat_load', 'Flat rate / load']]}
          />
          {t.mode === 'flat_load' ? (
            <Fragment>
              <Num label="Flat $ / load" value={t.flatPerLoad} onChange={(v) => edit('trucking.flatPerLoad', v)} />
              <PerTonField commodity={commodity} kind="load" rate={t.flatPerLoad} />
            </Fragment>
          ) : (
            <Fragment>
              {t.mode === 'adjusted_ton_miles' ? (
                <Num label="$ / adjusted ton" value={t.adjustedTonRate} onChange={(v) => edit('trucking.adjustedTonRate', v)} />
              ) : (
                <Num label="$ / straight ton" value={t.straightTonRate} onChange={(v) => edit('trucking.straightTonRate', v)} />
              )}
              <Num label="$ / loaded mile" value={t.perMile} onChange={(v) => edit('trucking.perMile', v)} />
              <PerTonField commodity={commodity} kind="mile" rate={t.perMile} />
            </Fragment>
          )}
          <Select
            label="Default hauler"
            blank="None"
            value={pricing.defaultTruckingCompanyId}
            onChange={(v) => setPricing('defaultTruckingCompanyId', v)}
            options={truckingCompanies.map((c) => [c.id, c.name])}
          />
        </div>
        <p className="muted cass-hint">
          Example: a load of {example.payTons} {dryHay ? 'tons at 30% moisture' : 'pay tons'} hauled {example.miles} miles pays {fmtMoney(exampleTruck.trucking)} trucking
          {exampleTruck.fuelSurcharge ? ` + ${fmtMoney(exampleTruck.fuelSurcharge)} fuel` : ''}.
        </p>
      </section>
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Fuel surcharge</h2>
        <div className="field-grid cols-4">
          <Select
            label="Basis"
            value={program.fuelSurcharge.basis}
            onChange={(v) => edit('fuelSurcharge.basis', v)}
            options={[['none', 'None'], ['percent_trucking', '% of trucking'], ['adjusted_ton', '$ / adjusted ton'], ['straight_ton', '$ / straight ton'], ['mile', '$ / mile'], ['flat', 'Flat $ / load']]}
          />
          <Num label={program.fuelSurcharge.basis === 'percent_trucking' ? '%' : '$'} value={program.fuelSurcharge.rate} onChange={(v) => edit('fuelSurcharge.rate', v)} />
          {program.fuelSurcharge.basis === 'mile' || program.fuelSurcharge.basis === 'flat' ? (
            <PerTonField commodity={commodity} kind={program.fuelSurcharge.basis === 'mile' ? 'mile' : 'load'} rate={program.fuelSurcharge.rate} />
          ) : null}
        </div>
      </section>
      <OtherCharges commodity={commodity} />
    </Fragment>
  )
}

const EXTRA_METHODS = [
  ['campaign_total', 'Actual cost for the harvest'],
  ['campaign_hours', 'Hours × $ / hour'],
  ['adjusted_ton', 'Adjusted (pay) ton'],
  ['straight_ton', 'Straight (wet) ton'],
  ['acre', 'Acre'],
  ['adjusted_ton_miles', 'Adjusted ton + miles'],
  ['straight_ton_miles', 'Straight ton + miles'],
  ['flat_load', 'Flat $ / load'],
  ['mile', '$ / mile'],
  ['percent_trucking', '% of trucking'],
]

function extraRateLabel(method) {
  if (method === 'campaign_total') return 'Actual cost this harvest $'
  if (method === 'campaign_hours') return '$ / hour'
  if (method === 'percent_trucking') return '%'
  if (method === 'flat_load') return 'Flat $ / load'
  if (method === 'mile') return '$ / mile'
  if (method === 'acre') return '$ / acre'
  if (method === 'straight_ton') return '$ / straight ton'
  if (method === 'straight_ton_miles') return '$ / straight ton'
  return '$ / adjusted ton'
}

function rateText(service, kind) {
  if (kind === 'flat') return `${fmtMoney(service?.rate || 0)} / load`
  if (service?.costMode === 'owned') return `Owned depreciation, ${fmtMoney(F.ownedCampaignCost(service))} this harvest`
  const basis = service?.basis === 'acre' ? 'acre' : service?.basis === 'straight_ton' ? 'straight ton' : 'adjusted ton'
  return `${fmtMoney(service?.rate || 0)} / ${basis}`
}

function ChopperChoice({ commodity, program, choppers, chopperId, onChange }) {
  const selected = (choppers || []).find((item) => item.id === chopperId) || null
  const rates = M.describeChopperRates(program, selected, commodity)
  const described = selected ? rates : null
  const fix = selected ? `Enter the $ / acre rate on ${selected.name || 'this company'} under CPHT.` : 'Choose a chopper company here and enter its $ / acre rate under CPHT.'
  return (
    <section className="panel panel-pad cass-section" data-chopper-choice="1">
      <h2 className="section-title">Chopper company</h2>
      <p className="muted">
        Choose the chopper company for this commodity, or an in-house company. Chopping, swathing, merging, and support equipment are entered on that company under CPHT. A load can still name a different chopper.
      </p>
      <Select
        label="Chopper company"
        blank="None"
        value={chopperId || ''}
        onChange={onChange}
        options={(choppers || []).map((company) => [company.id, `${company.name || 'Chopper'}${company.operatorType === 'inhouse' ? ' (in-house)' : ' (custom)'}`])}
      />
      {selected && described ? (
        <div className="cass-role" style={{ marginTop: 12 }}>
          <p className="muted">
            {described.source === 'company'
              ? `${selected.name || 'This company'} uses the rates saved on its CPHT profile.`
              : `${selected.name || 'This company'} is still using the rates saved on this commodity. Enter the breakout on the company under CPHT to replace them.`}
          </p>
          <div className="field-grid cols-4">
            <div className="field"><label>Chopping</label><p>{rateText(described.chopping, described.inhouse ? 'inhouse' : 'field')}</p></div>
            {described.swathing ? <div className="field"><label>Swathing</label><p>{rateText(described.swathing, 'field')}</p></div> : null}
            {described.merging ? <div className="field"><label>Merging</label><p>{rateText(described.merging, 'field')}</p></div> : null}
            <div className="field"><label>Support equipment</label><p>{rateText(described.support, described.supportKind)}</p></div>
          </div>
        </div>
      ) : (
        <p className="muted">No company selected. Loads without their own chopper keep the rates still saved on this commodity.</p>
      )}
      <TonRateNotice title="Swathing" service={rates.swathing} fix={fix} />
      <TonRateNotice title="Merging" service={rates.merging} fix={fix} />
    </section>
  )
}

function PrivatePackerChoice({ value, onChange }) {
  return (
    <section className="panel panel-pad cass-section" data-private-packer="1">
      <h2 className="section-title">Private packer</h2>
      <p className="muted">
        Yes adds each private packer company’s rates for the whole campaign. Paid by the ton uses every ton unless a ton amount is entered on the company. Paid by the hour uses the hours entered on the company. No leaves those rates off. In-house packing stays in the dairy’s packing equipment cost.
      </p>
      <Select
        label="Private packer"
        value={value ? 'yes' : 'no'}
        onChange={(next) => onChange(next === 'yes')}
        options={[
          ['no', 'No'],
          ['yes', 'Yes'],
        ]}
      />
    </section>
  )
}

function HmcCompanyChoices() {
  const cass = useCass()
  const [program, edit] = useProgramEditor('hmc')
  return (
    <Fragment>
      <ChopperChoice
        commodity="hmc"
        program={program}
        choppers={cass.choppers || []}
        chopperId={program.defaultChopperId || ''}
        onChange={(value) => edit('defaultChopperId', value)}
      />
      <PrivatePackerChoice value={program.privatePacker === true} onChange={(value) => edit('privatePacker', value)} />
    </Fragment>
  )
}

function OtherCharges({ commodity }) {
  const [program, edit] = useProgramEditor(commodity)
  const rows = Array.isArray(program.extras) ? program.extras : []
  const add = () =>
    updateCass((d) => {
      const p = ensureProgram(d, commodity)
      if (!Array.isArray(p.extras)) p.extras = []
      p.extras.push({ id: newId('other'), name: '', method: 'campaign_total', rate: 0, perMile: 0, hours: 0 })
    })
  const remove = (id) =>
    updateCass((d) => {
      const p = ensureProgram(d, commodity)
      p.extras = (p.extras || []).filter((row) => row.id !== id)
    })
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">Other</h2>
      <p className="muted">
        Add a named piece and enter what it actually cost this harvest, or its hours and $ / hour. It can also be priced the same ways as chopping, trucking, and fuel: adjusted ton, straight ton, acre, ton plus miles, a flat amount per load, dollars per mile, or a percent of trucking.
        {commodity === 'hmc'
          ? ' The piece is saved with these HMC rules. High moisture corn ticket dollars stay on the figuring above. Open a silage commodity to price that same kind of piece on every silage load.'
          : ' An actual or hourly cost is shared across this harvest’s loads by pay tons. The other methods price each load. An acre piece uses the field size and is split across that field’s loads.'}
      </p>
      {rows.map((row, index) => {
        const method = row.method || 'adjusted_ton'
        const miles = method === 'adjusted_ton_miles' || method === 'straight_ton_miles'
        return (
          <div key={row.id || index} className="field-grid cols-4" style={{ marginTop: index ? 12 : 0 }}>
            <Text label="Name" value={row.name || ''} placeholder="Raking, bagging, wait time…" onChange={(v) => edit(`extras.${index}.name`, v)} />
            <Select label="Method" value={method} onChange={(v) => edit(`extras.${index}.method`, v)} options={EXTRA_METHODS} />
            {method === 'campaign_hours' ? <Num label="Hours this harvest" step="0.1" value={row.hours || 0} onChange={(v) => edit(`extras.${index}.hours`, v)} /> : null}
            <Num label={extraRateLabel(method)} value={row.rate || 0} onChange={(v) => edit(`extras.${index}.rate`, v)} />
            {method === 'campaign_hours' ? <Num label="Cost this harvest" readOnly value={F.extraCampaignCost(row).toFixed(2)} /> : null}
            {method === 'acre' || method === 'flat_load' || method === 'mile' ? (
              <PerTonField commodity={commodity} kind={method === 'acre' ? 'acre' : method === 'mile' ? 'mile' : 'load'} rate={row.rate} />
            ) : null}
            {miles ? <Num label="$ / mile" value={row.perMile || 0} onChange={(v) => edit(`extras.${index}.perMile`, v)} /> : null}
            {miles ? <PerTonField commodity={commodity} kind="mile" rate={row.perMile} /> : null}
            <div className="field">
              <label>Piece</label>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => remove(row.id)}>
                Remove
              </button>
            </div>
          </div>
        )
      })}
      <div className="btn-row">
        <button type="button" className="btn btn-secondary" onClick={add}>
          Add other piece
        </button>
      </div>
    </section>
  )
}

export function PricingScreen({ Hmc }) {
  const [commodity, setCommodity] = useView('pricing', 'hmc')
  return (
    <div className="page cass-page">
      <CommodityBar note="Choose the chopper company and whether a private packer is used. Chopping, swathing, merging, support equipment, and packer rates are entered on CPHT.">
        <CommodityPicker value={commodity} onChange={setCommodity} label="Pricing for commodity" />
      </CommodityBar>
      {commodity === 'hmc' ? (
        <Fragment>
          {Hmc ? <Hmc /> : null}
          <HmcCompanyChoices />
          <OtherCharges commodity="hmc" />
        </Fragment>
      ) : (
        <Fragment>
          <Header kicker="Pricing rules" title={`Pricing Rules — ${M.commodityLabel(commodity)}`} lead="Choose the chopper company for this commodity, and choose whether a private packer’s rates are added for the campaign. The rate breakout is on each company under CPHT." />
          <SilagePricing commodity={commodity} />
        </Fragment>
      )}
    </div>
  )
}
