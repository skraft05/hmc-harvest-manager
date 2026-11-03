import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, ensureProgram, programFor, newId, M, F } from './store.js'
import { CommodityPicker, CommodityBar, Header, fmtMoney, fmtTons, Num, Text, Select, Results } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { HiredPackers } from './operators.jsx'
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
  const [program, edit] = useProgramEditor(commodity)
  const { lines } = useHarvestLines(commodity)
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
        ? `pay tons × ${fmtMoney(truck.adjustedTonRate)} + loaded miles × ${fmtMoney(truck.perMile)}`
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
          ['Support vehicles', fmtMoney(totals.supportVehicles)],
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
          Set on Pricing Rules for {M.commodityLabel(commodity)}. Chopping is {fmtMoney(program.chopping.rate)} per{' '}
          {program.chopping.basis === 'acre' ? 'acre' : program.chopping.basis === 'straight_ton' ? 'straight ton' : 'adjusted ton'}.
          {commodity === 'alfalfa_silage'
            ? ` Swathing is ${fmtMoney(program.swathing.rate)} and merging is ${fmtMoney(program.merging.rate)}, on the same kind of basis.`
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
      <HiredPackers commodity={commodity} tons={totals.payTons} tonLabel="pay ton" />
    </Fragment>
  )
}

function HmcPackers() {
  const loads = D.useStore((st) => st.loads) || []
  const tons = loads.reduce((sum, load) => sum + (Number(load.deliveredTons) || 0), 0)
  return <HiredPackers commodity="hmc" tons={tons} tonLabel="delivered ton" />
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
            ? 'Priced per ton of hay at 12% moisture. Pay tons = wet tons × lab dry matter ÷ 88.'
            : 'Priced per ton standing at 30% dry matter. Pay tons = wet tons × lab dry matter ÷ 30.'}{' '}
          A contract price on Growers overrides the default price here. A load over the moisture cap is a harvest stop; it is still paid.
          {commodity === 'alfalfa_silage' ? ' Each cutting can have its own price. A contract uses that price when the cutting is selected and its own price is 0.' : ''}
        </p>
        <div className="field-grid cols-4">
          <Num label="Default grower $ / pay ton" value={pricing.growerPerPayTon} onChange={(v) => setPricing('growerPerPayTon', v)} />
          <Num label={dryHay ? 'Pay basis % DM (88 = 12% moisture hay)' : 'Pay basis % DM'} step="0.1" value={pricing.payTargetDmPct} onChange={(v) => setPricing('payTargetDmPct', v)} />
          <Num label="Harvest stop over moisture %" step="0.1" value={pricing.maxMoisturePct} onChange={(v) => setPricing('maxMoisturePct', v)} />
        </div>
        <div className="field-grid cols-4" style={{ marginTop: 12 }}>
          <Num label="Mileage deduct starts after (miles)" step="1" value={pricing.includedMiles} onChange={(v) => setPricing('includedMiles', v)} hint="Small grains contract: 80 miles from the KFD yard." />
          <Num label="Mileage deduct $ / wet ton / mile" value={pricing.extraMileDeductPerTon} onChange={(v) => setPricing('extraMileDeductPerTon', v)} hint="Small grains contract: $0.15. Leave 0 for none." />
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
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">{commodity === 'alfalfa_silage' ? 'Custom operator — chopping, swathing, merging' : 'Custom operator — chopping'}</h2>
        <p className="muted">
          These rates are used when the chopper company is marked Custom operator. An in-house company uses the chopping rates in the next section.
          {commodity === 'alfalfa_silage' ? ' Swathing and merging are priced on alfalfa haylage only.' : ''}
        </p>
        <FieldWork title="Chopping" path="chopping" service={program.chopping} edit={edit} />
        {commodity === 'alfalfa_silage' ? (
          <Fragment>
            <FieldWork title="Swathing" path="swathing" service={program.swathing} edit={edit} />
            <FieldWork title="Merging" path="merging" service={program.merging} edit={edit} />
          </Fragment>
        ) : null}
        <Select
          label="Default chopper"
          blank="None"
          value={pricing.defaultChopperId}
          onChange={(v) => setPricing('defaultChopperId', v)}
          options={s.choppers.map((c) => [c.id, `${c.name}${c.operatorType === 'inhouse' ? ' (in-house)' : ''}`])}
        />
      </section>
      <SupportVehicles commodity={commodity} program={program} edit={edit} />
      <InhouseCompany commodity={commodity} program={program} edit={edit} />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Trucking</h2>
        <p className="muted">Adjusted ton + miles is the price for the adjusted load plus the mileage: pay tons × $ / adjusted ton + loaded miles × $ / mile, per load.</p>
        <div className="field-grid cols-4">
          <Select
            label="Method"
            value={t.mode}
            onChange={(v) => edit('trucking.mode', v)}
            options={[['adjusted_ton_miles', 'Adjusted ton + miles'], ['straight_ton_miles', 'Straight ton + miles'], ['flat_load', 'Flat rate / load']]}
          />
          {t.mode === 'flat_load' ? (
            <Num label="Flat $ / load" value={t.flatPerLoad} onChange={(v) => edit('trucking.flatPerLoad', v)} />
          ) : (
            <Fragment>
              {t.mode === 'adjusted_ton_miles' ? (
                <Num label="$ / adjusted ton" value={t.adjustedTonRate} onChange={(v) => edit('trucking.adjustedTonRate', v)} />
              ) : (
                <Num label="$ / straight ton" value={t.straightTonRate} onChange={(v) => edit('trucking.straightTonRate', v)} />
              )}
              <Num label="$ / loaded mile" value={t.perMile} onChange={(v) => edit('trucking.perMile', v)} />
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
          Example: a {example.payTons} pay-ton load hauled {example.miles} miles pays {fmtMoney(exampleTruck.trucking)} trucking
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
        </div>
      </section>
      <OtherCharges commodity={commodity} />
    </Fragment>
  )
}

const SERVICE_BASES = [
  ['adjusted_ton', 'Adjusted (pay) ton'],
  ['straight_ton', 'Straight (wet) ton'],
  ['acre', 'Acre'],
]

const EXTRA_METHODS = [
  ['adjusted_ton', 'Adjusted (pay) ton'],
  ['straight_ton', 'Straight (wet) ton'],
  ['acre', 'Acre'],
  ['adjusted_ton_miles', 'Adjusted ton + miles'],
  ['straight_ton_miles', 'Straight ton + miles'],
  ['flat_load', 'Flat $ / load'],
  ['mile', '$ / mile'],
  ['percent_trucking', '% of trucking'],
]

function serviceRateLabel(basis) {
  if (basis === 'acre') return '$ / acre'
  if (basis === 'straight_ton') return '$ / straight ton'
  return '$ / adjusted ton'
}

function extraRateLabel(method) {
  if (method === 'percent_trucking') return '%'
  if (method === 'flat_load') return 'Flat $ / load'
  if (method === 'mile') return '$ / mile'
  if (method === 'acre') return '$ / acre'
  if (method === 'straight_ton') return '$ / straight ton'
  if (method === 'straight_ton_miles') return '$ / straight ton'
  return '$ / adjusted ton'
}

function payTonsFor(commodity) {
  const { lines } = useHarvestLines(commodity === 'hmc' ? 'corn_silage' : commodity)
  const hmcLoads = D.useStore((st) => st.loads) || []
  if (commodity === 'hmc') return { tons: hmcLoads.reduce((sum, load) => sum + (Number(load.deliveredTons) || 0), 0), loads: hmcLoads.length, tonLabel: 'delivered ton' }
  const totals = M.summarize(lines)
  return { tons: totals.payTons, loads: totals.loads, tonLabel: 'adjusted ton' }
}

function SupportVehicles({ commodity, program, edit }) {
  const { loads } = payTonsFor(commodity)
  const rate = program.supportVehicles?.rate || 0
  return (
    <section className="panel panel-pad cass-section" data-support-vehicles="1">
      <h2 className="section-title">Support vehicles</h2>
      <p className="muted">A flat rate on every load of this commodity. It is the same on corn silage, alfalfa haylage, sorghum, small grains, and high moisture corn.</p>
      <div className="field-grid cols-4">
        <Num label="Flat rate $ / load" value={rate} onChange={(value) => edit('supportVehicles.rate', value)} />
        <Num label="Loads this harvest" readOnly value={loads} />
        <Num label="Support vehicles this harvest" readOnly value={(rate * loads).toFixed(2)} />
      </div>
    </section>
  )
}

function InhouseCompany({ commodity, program, edit }) {
  const { tons, tonLabel } = payTonsFor(commodity)
  return (
    <section className="panel panel-pad cass-section" data-inhouse-costs="1">
      <h2 className="section-title">In-house company — chopping and support vehicles</h2>
      <p className="muted">
        Used when the chopper company is marked In-house. Choose adjusted ton or owned depreciation, the same kind of choice as hired packer pay. Owned depreciation is (purchase − salvage) ÷ (life years × annual hours), then that hourly amount × machines × hours used this harvest.
        {commodity === 'alfalfa_silage' ? ' Alfalfa haylage still prices in-house swathing and merging below.' : ''}
      </p>
      <InhouseCost title="Chopping" path="choppingInhouse" service={program.choppingInhouse} edit={edit} tons={tons} tonLabel={tonLabel} />
      <InhouseCost title="Support vehicles" path="supportVehiclesInhouse" service={program.supportVehiclesInhouse} edit={edit} tons={tons} tonLabel={tonLabel} />
      {commodity === 'alfalfa_silage' ? (
        <Fragment>
          <FieldWork title="Swathing" path="swathingInhouse" service={program.swathingInhouse} edit={edit} />
          <FieldWork title="Merging" path="mergingInhouse" service={program.mergingInhouse} edit={edit} />
        </Fragment>
      ) : null}
    </section>
  )
}

function InhouseCost({ title, path, service, edit, tons, tonLabel }) {
  const row = service || F.blankOwnedCost()
  const owned = row.costMode === 'owned'
  const perHour = F.depreciationPerHour({
    costMode: 'owned',
    purchasePrice: row.purchasePrice,
    salvageValue: row.salvageValue,
    expectedLifeYears: row.expectedLifeYears,
    annualHoursOfUse: row.annualHoursOfUse,
  })
  const campaign = owned ? F.ownedCampaignCost(row) : (Number(tons) || 0) * (Number(row.rate) || 0)
  return (
    <div className="cass-role" style={{ marginTop: 12 }} data-inhouse-cost={path}>
      <h3 className="cass-subhead">{title}</h3>
      <div className="field-grid cols-4">
        <Select
          label="Cost mode"
          value={owned ? 'owned' : 'adjusted_ton'}
          onChange={(value) => edit(`${path}.costMode`, value)}
          options={[
            ['adjusted_ton', 'Adjusted ton'],
            ['owned', 'Owned depreciation'],
          ]}
        />
        {owned ? (
          <Fragment>
            <Num label="Purchase price $" step="1" value={row.purchasePrice || 0} onChange={(value) => edit(`${path}.purchasePrice`, value)} />
            <Num label="Salvage value $" step="1" value={row.salvageValue || 0} onChange={(value) => edit(`${path}.salvageValue`, value)} />
            <Num label="Expected life (years)" step="0.1" value={row.expectedLifeYears || 0} onChange={(value) => edit(`${path}.expectedLifeYears`, value)} />
            <Num label="Annual hours of use" step="1" value={row.annualHoursOfUse || 0} onChange={(value) => edit(`${path}.annualHoursOfUse`, value)} />
            <Num label="How many machines" step="1" value={row.unitCount || 1} onChange={(value) => edit(`${path}.unitCount`, value)} />
            <Num label="Hours used this harvest" step="0.1" value={row.hours || 0} onChange={(value) => edit(`${path}.hours`, value)} />
            <Num label="Depreciation $ / hour" readOnly value={perHour.toFixed(2)} />
          </Fragment>
        ) : (
          <Fragment>
            <Num label="$ / adjusted ton" value={row.rate || 0} onChange={(value) => edit(`${path}.rate`, value)} />
            <Num label={tonLabel} readOnly value={Number(tons || 0).toFixed(1)} />
          </Fragment>
        )}
        <Num label="Cost this harvest" readOnly value={campaign.toFixed(2)} />
      </div>
    </div>
  )
}

function HmcOwnedRules() {
  const [program, edit] = useProgramEditor('hmc')
  return (
    <Fragment>
      <SupportVehicles commodity="hmc" program={program} edit={edit} />
      <InhouseCompany commodity="hmc" program={program} edit={edit} />
    </Fragment>
  )
}

function FieldWork({ title, path, service, edit }) {
  const basis = service?.basis || 'adjusted_ton'
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">{title}</h2>
      <div className="field-grid cols-4">
        <Select label="Basis" value={basis} onChange={(v) => edit(`${path}.basis`, v)} options={SERVICE_BASES} />
        <Num label={serviceRateLabel(basis)} value={service?.rate || 0} onChange={(v) => edit(`${path}.rate`, v)} />
      </div>
      <p className="muted cass-hint">Same bases as chopping. Acre uses the field size from CASS, split across that field’s loads by pay tons.</p>
    </section>
  )
}

function OtherCharges({ commodity }) {
  const [program, edit] = useProgramEditor(commodity)
  const rows = Array.isArray(program.extras) ? program.extras : []
  const add = () =>
    updateCass((d) => {
      const p = ensureProgram(d, commodity)
      if (!Array.isArray(p.extras)) p.extras = []
      p.extras.push({ id: newId('other'), name: '', method: 'adjusted_ton', rate: 0, perMile: 0 })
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
        Add a named piece and price it the same ways as chopping, trucking, and fuel: adjusted ton, straight ton, acre, ton plus miles, a flat amount per load, dollars per mile, or a percent of trucking.
        {commodity === 'hmc'
          ? ' The piece is saved with these HMC rules. High moisture corn ticket dollars stay on the figuring above. Open a silage commodity to price that same kind of piece on every silage load.'
          : ' Each load of this commodity is priced from the method you pick. An acre piece uses the field size and is split across that field’s loads.'}
      </p>
      {rows.map((row, index) => {
        const method = row.method || 'adjusted_ton'
        const miles = method === 'adjusted_ton_miles' || method === 'straight_ton_miles'
        return (
          <div key={row.id || index} className="field-grid cols-4" style={{ marginTop: index ? 12 : 0 }}>
            <Text label="Name" value={row.name || ''} placeholder="Raking, bagging, wait time…" onChange={(v) => edit(`extras.${index}.name`, v)} />
            <Select label="Method" value={method} onChange={(v) => edit(`extras.${index}.method`, v)} options={EXTRA_METHODS} />
            <Num label={extraRateLabel(method)} value={row.rate || 0} onChange={(v) => edit(`extras.${index}.rate`, v)} />
            {miles ? <Num label="$ / mile" value={row.perMile || 0} onChange={(v) => edit(`extras.${index}.perMile`, v)} /> : null}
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
      <CommodityBar note={commodity === 'hmc' ? 'HMC pricing rules below. Support vehicles are a flat rate, and in-house chopping can be priced by the adjusted ton or by owned depreciation.' : commodity === 'alfalfa_silage' ? 'Alfalfa haylage prices swathing and merging. Every commodity has a flat support-vehicle rate.' : `These rules apply to every ${M.commodityLabel(commodity)} load. Swathing and merging are on alfalfa haylage only.`}>
        <CommodityPicker value={commodity} onChange={setCommodity} label="Pricing for commodity" />
      </CommodityBar>
      {commodity === 'hmc' ? (
        <Fragment>
          {Hmc ? <Hmc /> : null}
          <HmcOwnedRules />
          <OtherCharges commodity="hmc" />
        </Fragment>
      ) : (
        <Fragment>
          <Header kicker="Pricing rules" title={`Pricing Rules — ${M.commodityLabel(commodity)}`} lead="What the grower, chopper, and hauler are paid on each load. Swathing and merging are on alfalfa haylage only. Support vehicles are a flat rate on every commodity. An in-house company prices chopping and its support vehicles by the adjusted ton or by owned depreciation." />
          <SilagePricing commodity={commodity} />
        </Fragment>
      )}
    </div>
  )
}
