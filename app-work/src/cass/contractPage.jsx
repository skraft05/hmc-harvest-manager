import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { saveRecord } from './saveRecord.js'
import { updateCass, newId, useCass, M } from './store.js'
import { Text, Num, Empty, useDocument, fmtMoney, NoteLine } from './ui.jsx'
import forms from './contractForms.cjs'
import { FieldGround } from './fieldGround.jsx'
import { toggleDryContract } from './dryCornContracts.jsx'
import { parseContractText, fileToContract } from './contractImport.cjs'
import { buildReview, applyReview, defaultPicks } from './importReview.cjs'
import { makeEntry, lastImportOf, pushEntry, removeEntry, planUndo, resolveUndo } from './importUndo.cjs'

/** `{year}` is the contract's harvest year. */
const OPS = {
  corn_silage: 'Silage over 68% moisture will not be accepted. Payment terms may be arranged for time of payment, but in no case will final settlement be made before 30 days from the last day of harvest. Base up to 80 miles from the buyer\'s yard, then $.15/ton/mile deduct to the grower. Information Premium CS Form adds $0.50/ton standing at 30% dry matter when returned by April 15th, {year}.',
  sorghum_silage: 'Silage over 68% moisture will not be accepted. Payment terms may be arranged for time of payment, but in no case will final settlement be made before 30 days from the last day of harvest.',
  alfalfa_silage: 'Haylage with a moisture content higher than 66.9% will be refused. Payment terms may be arranged for time of payment, but in no case will final settlement be made before 30 days from the last day of harvest. Pricing is based on dry hay delivered at 12 % moisture. Exhibit B is an example of the pricing formula only.',
  small_grains_silage: 'Silage with a moisture content higher than 66.9% will be refused. Pricing is based on dry Cereal hay delivered at 12 % moisture. Base up to 80 miles from the buyer\'s yard, then .15/ton/mile deduct to the grower. Final settlement will not be made before 30 days from the last day of harvest.',
}

function useContract(contract) {
  const patch = (partial) => {
    updateCass((draft) => {
      const row = draft.contracts.find((item) => item.id === contract.id)
      if (!row) return
      Object.assign(row, partial)
      row.payoutDueDate = forms.primaryDue(row, row.commodity)
    })
  }
  const patchGrower = (partial) => {
    const update = D.useStore.getState().updateGrower
    if (update) update(contract.growerId, partial)
  }
  return [patch, patchGrower]
}

function PartySection({ grower, contract, patch, patchGrower }) {
  const set = (key) => (value) => patchGrower({ [key]: value })
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">Exhibit A — party information</h2>
      <p className="muted">Used on the Word contract and the settlement sheets. One grower record is shared by every commodity.</p>
      <div className="field-grid cols-3">
        <Text label="Grower name" value={grower.name} onChange={set('name')} />
        <Text label="Contract date" type="date" value={contract.contractDate} onChange={(value) => patch({ contractDate: value })} />
        <Text label="Grower contact" value={grower.contactName} onChange={set('contactName')} />
        <Text label="Telephone number" value={grower.phone} onChange={set('phone')} />
        <Text label="Email" value={grower.email} onChange={set('email')} />
        <Text label="Grower address" value={grower.address} onChange={set('address')} />
        <Text label="City / state / ZIP" value={grower.cityStateZip} onChange={set('cityStateZip')} />
        <Text label="Lien holder / lender name" value={grower.lienHolder} onChange={set('lienHolder')} />
        <Text label="Telephone number" value={grower.lienHolderPhone} onChange={set('lienHolderPhone')} />
        <Text label="Lien holder / lender address" value={grower.lienHolderAddress} onChange={set('lienHolderAddress')} />
      </div>
      <label className="check-row" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={Boolean(grower.landownerSplit)} onChange={(event) => patchGrower({ landownerSplit: event.target.checked })} />
        Landowner split — separate checks
      </label>
      {grower.landownerSplit ? (
        <div className="field-grid cols-3" style={{ marginTop: 12 }}>
          <Num label="Landowner percent of each payout" step="0.1" value={grower.landownerSplitPercent || 0} onChange={(value) => patchGrower({ landownerSplitPercent: value })} />
        </div>
      ) : null}
      <div className="field-grid cols-3" style={{ marginTop: 12 }}>
        <Text label="Landowner contact" value={grower.landownerName} onChange={set('landownerName')} />
        <Text label="Telephone number" value={grower.landownerPhone} onChange={set('landownerPhone')} />
        <Text label="Landowner address" value={grower.landownerAddress} onChange={set('landownerAddress')} />
      </div>
    </section>
  )
}

function ExhibitSection({ commodity, contract, patch }) {
  const cass = useCass()
  const acresOnFields = forms.fieldAcres(contract)
  const pricing = commodity === 'alfalfa_silage' ? M.normalizePricing(commodity, cass.pricing[commodity]) : null
  const cuttings = forms.contractCuttings(contract)
  function setCutting(id, partial) {
    patch({ cuttings: { ...cuttings, [id]: { ...cuttings[id], ...partial } } })
  }
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">Exhibit A — contracted acres</h2>
      <div className="field-grid cols-3">
        <Text label="Contract name" value={contract.name} onChange={(value) => patch({ name: value })} />
        <Text label="Harvest year" value={contract.harvestYear} onChange={(value) => patch({ harvestYear: value })} />
        <Num label="Number of acres contracted" step="0.1" value={contract.acres} onChange={(value) => patch({ acres: value })} />
        <Num label="Number of tons contracted (estimate)" step="1" value={contract.contractedTons} onChange={(value) => patch({ contractedTons: value })} />
        <Text label="Scale customer names" value={contract.scaleNames} onChange={(value) => patch({ scaleNames: value })} placeholder="Names as they print on the scale" />
        {forms.isStanding(commodity) || commodity === 'alfalfa_silage' ? (
          <Text label="Varieties planted" value={contract.varieties} onChange={(value) => patch({ varieties: value })} />
        ) : null}
        {forms.isHay(commodity) ? <Text label="Year planted" value={contract.yearPlanted} onChange={(value) => patch({ yearPlanted: value })} /> : null}
        {commodity === 'small_grains_silage' ? (
          <Fragment>
            <Text label="Crop planted" value={contract.crop} onChange={(value) => patch({ crop: value })} placeholder="Triticale, Rye, or Wheat" />
            <div className="field">
              <label>Spring or fall planted</label>
              <select value={contract.plantedSeason || ''} onChange={(event) => patch({ plantedSeason: event.target.value })}>
                <option value="">—</option>
                <option value="Spring">Spring</option>
                <option value="Fall">Fall</option>
              </select>
            </div>
          </Fragment>
        ) : null}
      </div>
      {commodity === 'alfalfa_silage' ? (
        <div style={{ marginTop: 12 }}>
          <h3 className="section-title">Cuttings</h3>
          <p className="muted">Select each cutting on this contract. Acres can differ by cutting. A price of 0 uses the agreed dry hay price below. The cutting’s price in Pricing Rules is used only when this contract has neither.</p>
          {forms.CUTTINGS.map((cutting) => {
            const row = cuttings[cutting.id]
            const rule = Number(pricing?.cuttings?.[cutting.id]) || 0
            return (
              <div key={cutting.id} className="field-grid cols-3" style={{ marginTop: 8, alignItems: 'start' }}>
                <label className="check-row">
                  <input type="checkbox" checked={row.on} onChange={(event) => setCutting(cutting.id, { on: event.target.checked })} />
                  {cutting.label}
                </label>
                <Num label="Acres this cutting" step="0.1" value={row.acres} onChange={(value) => setCutting(cutting.id, { acres: value })} />
                <Num
                  label="$ / dry ton"
                  value={row.price}
                  onChange={(value) => setCutting(cutting.id, { price: value })}
                  hint={Number(contract.pricePerPayTon) > 0 || !(rule > 0) ? '0 uses the agreed dry hay price.' : `0 uses the Pricing Rules price, ${fmtMoney(rule)}. This contract has no agreed price.`}
                />
              </div>
            )
          })}
          <p className="muted cass-hint">Acres here cover the whole cutting. If one field is smaller on that cutting, put that field’s acres on the field below and harvest charges use the field.</p>
        </div>
      ) : null}
      {acresOnFields > 0 ? (
        <p className="muted">
          Fields below total {acresOnFields} acres.{' '}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => patch({ acres: Math.round(acresOnFields * 100) / 100 })}>
            Use the field acres
          </button>
        </p>
      ) : null}
      <div className="field" style={{ marginTop: 12 }}>
        <label>Special recitals (extra notes)</label>
        <textarea rows="3" value={contract.specialRecitals || ''} onChange={(event) => patch({ specialRecitals: event.target.value })} />
      </div>
    </section>
  )
}

function WriterSection({ commodity, contract, patch }) {
  const [note, setNote] = R.useState('')
  const setScreen = D.useStore((state) => state.setScreen)
  function sync() {
    if (!contract.contractAdditions) patch({ contractAdditions: (OPS[commodity] || '').replace('{year}', forms.contractYear(contract)) })
    setNote('Filled in the operations notes where they were blank. The grower’s address, phone and email and the contract’s own wording are unchanged.')
  }
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">Contract writer / updater</h2>
      <p className="muted">Party details follow Company &amp; Access. The written contract keeps the wording from the commodity’s Word file. Additions print after that contract; they do not replace it.</p>
      <div className="field">
        <label>Contract additions / extra requirements</label>
        <textarea rows="4" value={contract.contractAdditions || ''} placeholder="Additional requirements beyond the base Word contract…" onChange={(event) => patch({ contractAdditions: event.target.value })} />
      </div>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={sync}>Sync from company / ops notes</button>
        <button type="button" className="btn btn-secondary" onClick={() => setScreen('pricing')}>Pricing rules</button>
        <button type="button" className="btn btn-secondary" onClick={() => setScreen('archive')}>Season archive</button>
      </div>
      {note ? <NoteLine text={note} className="banner ok" style={{ marginTop: 12 }} /> : null}
    </section>
  )
}

function FieldsSection({ commodity, contract, patch }) {
  const book = useCass()
  const fields = contract.fields?.length ? contract.fields : [forms.blankField()]
  const MapView = D.FieldMap
  const [note, setNote] = R.useState('')
  function setFields(next) {
    patch({ fields: next })
  }
  function fieldHasDetail(field) {
    return Boolean(String(field.name || '').trim() && field.name !== 'Field 1') || field.location || field.crossroads || field.latitude != null || Number(field.acres) > 0 || field.landownerName
  }
  function remember() {
    const kept = saveRecord(() => updateCass((draft) => {
      draft.fields = M.rememberFields(draft.fields, contract.growerId, fields, contract.harvestYear, () => newId('field'))
    }))
    setNote(!kept.ok ? kept.message : 'Saved these fields under this grower. A later contract can add them back by the same field names.')
  }
  function recall() {
    const saved = M.contractFieldsFromBook(book.fields, contract.growerId, () => newId('field'))
    if (!saved.length) {
      setNote('No saved fields for this grower yet. Remember this contract’s fields first.')
      return
    }
    const names = new Set(fields.filter(fieldHasDetail).map((field) => String(field.name || '').trim().toLowerCase()))
    const fresh = saved.filter((field) => !names.has(String(field.name || '').trim().toLowerCase()))
    const kept = fields.filter(fieldHasDetail)
    setFields([...(kept.length ? kept : []), ...fresh])
    setNote(fresh.length ? `Added ${fresh.length} saved field${fresh.length === 1 ? '' : 's'}.` : 'Those saved fields are already on this contract.')
  }
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">Field location(s)</h2>
      <p className="muted">Pin each field on the satellite map, or enter the crossroads, GPS lat/long, or physical address. The field identifier below is what stops the same ground from being contracted twice. Acres on each field print on Exhibit A.</p>
      <p className="muted">When this grower has more than one contract for the year, each load is paid on the contract that lists its field. Use the same field name as the scale ticket or the saved fields.</p>
      {fields.map((field, index) => (
        <div key={field.id} style={{ marginBottom: 20, paddingBottom: 16, borderBottom: index < fields.length - 1 ? '1px solid var(--line, #d4cdc0)' : undefined }}>
          {MapView ? (
            <MapView
              title={`Field ${index + 1} entrance`}
              value={{ label: field.name || '', address: field.location || '', crossroads: field.crossroads || '', latitude: field.latitude ?? null, longitude: field.longitude ?? null }}
              onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, name: value.label || item.name, location: value.address, crossroads: value.crossroads, latitude: value.latitude, longitude: value.longitude } : item)))}
            />
          ) : null}
          <FieldGround
            field={field}
            commodity={commodity}
            contractId={contract.id}
            growerId={contract.growerId}
            harvestYear={contract.harvestYear}
            onChange={(partial) => setFields(fields.map((item) => (item.id === field.id ? { ...item, ...partial } : item)))}
          />
          {!MapView ? (
            <div className="field-grid cols-2">
              <Text label="Field name" value={field.name} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, name: value } : item)))} />
              <Text label="Address or directions" value={field.location} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, location: value } : item)))} />
              <Text label="Crossroads" value={field.crossroads} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, crossroads: value } : item)))} />
              <Num label="Latitude" step="0.000001" min="-90" value={field.latitude ?? ''} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, latitude: value || null } : item)))} />
              <Num label="Longitude" step="0.000001" min="-180" value={field.longitude ?? ''} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, longitude: value || null } : item)))} />
            </div>
          ) : null}
          <div className="field-grid cols-3" style={{ marginTop: 12 }}>
            <Num label="Acres" step="0.1" value={field.acres} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, acres: value } : item)))} />
            <Text label="Varieties" value={field.varieties} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, varieties: value } : item)))} />
            <Text label="Landowner" value={field.landownerName || ''} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, landownerName: value } : item)))} />
            <Text label="Landowner phone" value={field.landownerPhone || ''} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, landownerPhone: value } : item)))} />
            <Text label="Landowner address" value={field.landownerAddress || ''} onChange={(value) => setFields(fields.map((item) => (item.id === field.id ? { ...item, landownerAddress: value } : item)))} />
          </div>
          {commodity === 'alfalfa_silage' ? (
            <div className="field-grid cols-4" style={{ marginTop: 12 }}>
              {forms.CUTTINGS.map((cutting) => (
                <Num
                  key={cutting.id}
                  label={`${cutting.mark} cutting acres`}
                  step="0.1"
                  value={field.acresByCutting?.[cutting.id] ?? ''}
                  onChange={(value) =>
                    setFields(fields.map((item) => (item.id === field.id ? { ...item, acresByCutting: { ...(item.acresByCutting || {}), [cutting.id]: value } } : item)))
                  }
                />
              ))}
            </div>
          ) : null}
          {index > 0 ? (
            <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => setFields(fields.filter((item) => item.id !== field.id))}>
              Remove field
            </button>
          ) : null}
        </div>
      ))}
      <div className="btn-row">
        <button type="button" className="btn btn-secondary" onClick={() => setFields([...fields, forms.blankField(`Field ${fields.length + 1}`)])}>
          + Add field
        </button>
        <button type="button" className="btn btn-primary" onClick={remember}>Remember these fields</button>
        <button type="button" className="btn btn-secondary" onClick={recall}>Add from saved fields</button>
      </div>
      {note ? <NoteLine text={note} /> : null}
      <p className="muted cass-hint">The pin is the field entrance. The legal piece is what locks the ground. Saved fields stay with this grower and come back on a later contract under the same field name, with the entrance, the legal piece, and the landowner.</p>
    </section>
  )
}

/**
 * The last day of each harvest window, taken from the loads. Typing a date
 * corrects it, and clearing the box goes back to the loads.
 */
function HarvestEnds({ commodity, contract, loads, patch }) {
  const from = (typed, lines) => {
    const last = forms.harvestEnd({}, lines)
    if (typed) return last && last !== typed ? `Typed here. The last load came in ${forms.formatLong(last)}. Clear this to use it.` : 'Typed here.'
    return last ? `From the last load. Type a date to correct it.` : 'Fills in from the last load.'
  }
  const cuttings = forms.contractCuttings(contract)
  const shown = commodity === 'alfalfa_silage' ? forms.CUTTINGS.filter(({ id }) => cuttings[id].on || loads.some((line) => line.cutting === id)) : []
  return (
    <Fragment>
      {!shown.length || contract.lastHarvestDate ? (
        <Text
          label={shown.length ? 'Last day of harvest, every cutting' : 'Last day of harvest'}
          type="date"
          value={forms.harvestEnd(contract, loads)}
          onChange={(value) => patch({ lastHarvestDate: value })}
          hint={from(contract.lastHarvestDate, loads)}
        />
      ) : null}
      {shown.map(({ id, mark }) => {
        const mine = loads.filter((line) => line.cutting === id)
        return (
          <Text
            key={id}
            label={`Last day of harvest, ${mark} cutting`}
            type="date"
            value={forms.harvestEnd(contract, mine, id)}
            onChange={(value) => patch({ cuttings: { ...cuttings, [id]: { ...cuttings[id], lastHarvestDate: value } } })}
            hint={from(cuttings[id].lastHarvestDate || contract.lastHarvestDate, mine)}
          />
        )
      })}
    </Fragment>
  )
}

function PricingSection({ commodity, contract, loads, patch }) {
  const options = forms.payoutOptions(commodity, contract)
  const windows = M.harvestWindows(contract, loads, commodity)
  const tranches = contract.tranches?.length ? contract.tranches : [forms.blankTranche(commodity)]
  const total = tranches.reduce((sum, row) => sum + (Number(row.percentOfTons) || 0), 0)
  const example = (forms.BODIES[commodity] || []).filter((paragraph) => /Exhibit B|Pricing formula|0\.03977|1760 lbs|28\.63|79\.54/.test(paragraph))
  function setRows(next) {
    patch({ tranches: next })
  }
  function add(id) {
    const option = forms.payoutOption(commodity, id, contract)
    updateCass((draft) => {
      const row = draft.contracts.find((item) => item.id === contract.id)
      if (!row) return
      const current = row.tranches?.length ? row.tranches : [forms.blankTranche(commodity)]
      if (option.locked && current.some((item) => item.option === id)) return
      row.tranches = [
        ...current,
        { ...forms.blankTranche(commodity), option: id, label: option.label, percentOfTons: current.length ? 0 : 1, payoutDueDate: option.due || '' },
      ]
      row.payoutDueDate = forms.primaryDue(row, row.commodity || commodity)
    })
  }
  const template = forms.templateDefaults(commodity)
  const dryMatter = !forms.isHay(commodity) && Number(contract.payTargetDmPct) > 0 ? Number(contract.payTargetDmPct) : template.payTargetDmPct
  const moistureCap = Number(contract.maxMoisturePct) > 0 ? Number(contract.maxMoisturePct) : template.maxMoisturePct
  const priceLabel = forms.isStanding(commodity) ? `$ / ton, standing at ${dryMatter}% dry matter` : commodity === 'alfalfa_silage' ? 'Agreed dry hay base price $ / dry ton' : 'Agreed dry cereal hay base price $ / dry ton'
  const worked = forms.isHay(commodity) && Number(contract.pricePerPayTon) > 0 ? forms.wetTonFromDryHay(contract.pricePerPayTon, 36) : null
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">Pricing options (Exhibit A)</h2>
      <p className="muted">Dry matter basis {dryMatter}%. Moisture cap {moistureCap}%. A value this contract does not set stays on the starting setup.</p>
      {forms.isStanding(commodity) ? (
        <p className="muted">One standing price. Each option below is a payout date from the contract, and the percent of tons paid on that date. Dates printed on the contract stay locked.</p>
      ) : (
        <p className="muted">Priced from dry hay delivered at 12% moisture (88% dry matter). Exhibit B in the contract is an example only. Final settlement is not before 30 days from the last day of harvest.</p>
      )}
      <div className="field-grid cols-3">
        <Num label={priceLabel} value={contract.pricePerPayTon} onChange={(value) => patch({ pricePerPayTon: value })} />
        {tranches.some((row) => row.option === 'days_30') ? (
          <HarvestEnds commodity={commodity} contract={contract} loads={loads} patch={patch} />
        ) : null}
        {forms.isHay(commodity) ? null : <Num label="Dry matter basis, % (from the contract)" step="0.1" value={contract.payTargetDmPct || ''} onChange={(value) => patch({ payTargetDmPct: value })} hint={`Blank uses ${template.payTargetDmPct}%.`} />}
        <Num label="Moisture cap, % (from the contract)" step="0.1" value={contract.maxMoisturePct || ''} onChange={(value) => patch({ maxMoisturePct: value })} hint={`Blank uses ${template.maxMoisturePct}%.`} />
      </div>
      <div className="grower-picker" style={{ margin: '12px 0' }}>
        {options.map((option) => (
          <button key={option.id} type="button" className="chip" onClick={() => add(option.id)}>
            + {option.label}
          </button>
        ))}
      </div>
      {Math.abs(total - 1) > 0.0005 ? (
        <div className="banner warn" data-payout-total="1">
          Payout % totals {Math.round(total * 10000) / 100}%. It must be 100%. {total < 1 ? 'The rest is still owed, with no due date.' : 'Each payment is scaled down so the grower is not paid more than is owed.'}
        </div>
      ) : null}
      {tranches.map((row) => {
        const option = forms.payoutOption(commodity, row.option, contract)
        const dues = windows.map(({ cutting, end }) => ({ cutting, due: forms.trancheDue(contract, row, commodity, end) })).filter((item) => item.due)
        const due = dues[0]?.due || ''
        const warning = windows.map(({ end }) => forms.payoutWarning(contract, row, commodity, end)).find(Boolean)
        const markOf = (id) => forms.CUTTINGS.find((cutting) => cutting.id === id)?.mark
        const paysOn = [...new Set(dues.map((item) => `${forms.formatLong(item.due)}${dues.length > 1 && item.cutting ? ` for the ${markOf(item.cutting)} cutting` : ''}`))].join(', ')
        return (
          <div key={row.id} className="panel panel-pad" style={{ marginBottom: 12, background: 'var(--paper)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
              <strong>{option.label}</strong>
              <button type="button" className="btn btn-secondary btn-sm" disabled={tranches.length <= 1} onClick={() => setRows(tranches.filter((item) => item.id !== row.id))}>
                Remove
              </button>
            </div>
            <div className="field-grid cols-3">
              <div className="field">
                <label>Option</label>
                <select
                  value={row.option}
                  onChange={(event) => {
                    const next = forms.payoutOption(commodity, event.target.value, contract)
                    setRows(tranches.map((item) => (item.id === row.id ? { ...item, option: next.id, label: next.label, payoutDueDate: next.locked ? next.due : item.payoutDueDate } : item)))
                  }}
                >
                  {(option.custom ? [...options, option] : options).map((item) => (
                    <option key={item.id} value={item.id}>{item.label}</option>
                  ))}
                </select>
              </div>
              <Num label="Payout % of tons" step="1" value={Math.round((Number(row.percentOfTons) || 0) * 100)} onChange={(value) => setRows(tranches.map((item) => (item.id === row.id ? { ...item, percentOfTons: (Number(value) || 0) / 100 } : item)))} />
              <div className="field">
                <label>Payout due date</label>
                <input type="date" value={option.locked ? option.due : row.payoutDueDate || due} readOnly={option.locked} onChange={(event) => setRows(tranches.map((item) => (item.id === row.id ? { ...item, payoutDueDate: event.target.value } : item)))} />
              </div>
            </div>
            {option.locked ? <p className="muted">{option.board ? 'A CME board month for this harvest year.' : 'This date is the one printed on the contract.'}</p> : null}
            {!option.locked && due ? <p className="muted">Pays {paysOn}. The contract will not settle sooner than 30 days after the last day of harvest.</p> : null}
            {warning ? <div className="banner warn">{warning}</div> : null}
          </div>
        )
      })}
      {forms.isHay(commodity) ? (
        <Fragment>
          <h3 className="cass-subhead">Exhibit B — pricing formula example</h3>
          <pre className="cass-example">{example.join('\n')}</pre>
          {worked != null ? (
            <p className="muted">
              This contract at the same example moisture (36% dry matter): {fmtMoney(contract.pricePerPayTon)} / dry ton → {forms.dryHayPerLb(contract.pricePerPayTon)} per pound of dry matter → {fmtMoney(worked)} per wet ton. The $70 example in the contract is not changed.
            </p>
          ) : null}
          {commodity === 'small_grains_silage' ? (
            <p className="muted">Base up to 80 miles from the buyer's yard, then $.15/ton/mile deduct to the grower. That deduct comes off the grower check.</p>
          ) : null}
        </Fragment>
      ) : null}
      {commodity === 'corn_silage' ? (
        <Fragment>
          <p className="muted">Base up to 80 miles from the buyer's yard, then $.15/ton/mile deduct to the grower. That deduct comes off the grower check.</p>
          <label className="check-row" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={Boolean(contract.infoPremiumAddon)} onChange={(event) => patch({ infoPremiumAddon: event.target.checked })} />
            Information Premium CS Form returned — add $0.50/ton standing at 30% dry matter. Return the form by April 15th, {forms.contractYear(contract)}.
          </label>
        </Fragment>
      ) : null}
    </section>
  )
}

export function ReviewTable({ title, hint, rows, picks, setChecked }) {
  if (!rows.length) return null
  return (
    <div className="import-review-group">
      <h3 className="section-title">{title}</h3>
      {hint ? <p className="muted">{hint}</p> : null}
      <table className="import-review">
        <thead>
          <tr><th>Field</th><th>On file now</th><th>Read from the paper</th><th>Use the paper&apos;s value</th></tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className={row.differs ? 'is-different' : ''}>
              <td>{row.label}{row.differs ? <span className="import-tag">Different</span> : null}</td>
              <td>{row.current || <span className="muted">(blank)</span>}</td>
              <td>{row.paper}</td>
              <td>
                <input type="checkbox" aria-label={`Use the paper's value for ${row.label}`} checked={Boolean(picks.checked[row.id])} onChange={(event) => setChecked(row.id, event.target.checked)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function UndoConfirm({ undoing, setUndoing, onUndo }) {
  const { plan, ticked, entry } = undoing
  const untouched = Object.keys(plan.restore.grower).length + Object.keys(plan.restore.contract).length
  return (
    <div className="import-review-panel import-undo-confirm">
      <h3 className="section-title">Some values were changed since the import</h3>
      <p className="muted">
        These were edited by hand after the import of {new Date(entry.at).toLocaleString()}, so they are not put back unless you tick them.
        {untouched ? ` ${untouched} other value${untouched === 1 ? '' : 's'} not changed since the import will be put back.` : ''}
      </p>
      <table className="import-review">
        <thead>
          <tr><th>Field</th><th>Current value</th><th>Before the import</th><th>The import wrote</th><th>Restore the old value</th></tr>
        </thead>
        <tbody>
          {plan.conflicts.map((row) => (
            <tr key={row.id} className="is-different">
              <td>{row.label}{row.scope === 'grower' ? <span className="import-tag">Grower</span> : null}</td>
              <td>{row.current || <span className="muted">(blank)</span>}</td>
              <td>{row.before || <span className="muted">(blank)</span>}</td>
              <td>{row.wrote || <span className="muted">(blank)</span>}</td>
              <td>
                <input type="checkbox" aria-label={`Restore the old value of ${row.label}`} checked={Boolean(ticked[row.id])} onChange={(event) => setUndoing((current) => ({ ...current, ticked: { ...current.ticked, [row.id]: event.target.checked } }))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={onUndo}>Undo selected</button>
        <button type="button" className="btn btn-secondary" onClick={() => setUndoing(null)}>Cancel</button>
      </div>
    </div>
  )
}

function ReviewPanel({ review, picks, setChecked, setPicks, onApply, onCancel }) {
  if (!picks) return null
  const fieldAndPayout = [...review.fieldRows, ...(review.payoutRow ? [review.payoutRow] : [])]
  const count = Object.values(picks.checked).filter(Boolean).length + (picks.removeFields && review.removable.length ? 1 : 0)
  const nothing = !review.growerRows.length && !review.contractRows.length && !fieldAndPayout.length && !review.removable.length
  return (
    <div className="import-review-panel">
      <h3 className="section-title">Review before applying</h3>
      {review.mismatch.length ? (
        <div className="banner warn" data-import-mismatch="1">{review.mismatch.join(' ')} Nothing is ticked. Tick a row only if it belongs on this contract.</div>
      ) : null}
      <p className="muted">Nothing is saved until you press Apply. Rows already matching what is on file are left out{review.same ? ` (${review.same} matched)` : ''}. Values the paper did not show are never written over what you have.</p>
      {nothing ? <p>Everything the paper says is already on the form.</p> : null}
      <ReviewTable title="Contract" rows={review.contractRows} picks={picks} setChecked={setChecked} />
      <ReviewTable
        title="Changes the grower for every commodity"
        hint="These are saved on the grower record, which every commodity and season shares."
        rows={review.growerRows}
        picks={picks}
        setChecked={setChecked}
      />
      <ReviewTable
        title="Fields and payout options"
        hint="Fields on the paper are added. A field with the same name only has its blanks filled in. A payout choice here replaces the contract's payout options only if you tick it."
        rows={fieldAndPayout}
        picks={picks}
        setChecked={setChecked}
      />
      {review.removable.length ? (
        <label className="check-row" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={picks.removeFields} onChange={(event) => setPicks((current) => ({ ...current, removeFields: event.target.checked }))} />
          Remove fields not on the paper ({review.removable.map((row) => row.name).join(', ')})
        </label>
      ) : null}
      {review.kept.length ? <p className="muted">Kept as they are: {review.kept.join('; ')}.</p> : null}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={!count} onClick={onApply}>Apply {count} checked change{count === 1 ? '' : 's'}</button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}

function ImportSection({ commodity, grower, contract, patch, patchGrower }) {
  const [reading, setReading] = R.useState(false)
  const [scan, setScan] = R.useState(null)
  const [shots, setShots] = R.useState([])
  const [note, setNote] = R.useState('')
  const [paste, setPaste] = R.useState('')
  const [picks, setPicks] = R.useState(null)
  const review = scan ? buildReview({ scan, grower, contract, commodity }) : null
  const history = (useCass().importHistory || {})[contract.id] || []
  const saved = history[0] || null
  const [undoing, setUndoing] = R.useState(null)
  async function readFile(file) {
    if (!file) return
    setReading(true)
    setShots([])
    setNote(/\.pdf$/i.test(file.name) || file.type === 'application/pdf' ? 'Reading the file. A scan from the printer takes a moment.' : '')
    try {
      const loaded = await fileToContract(file)
      const parsed = parseContractText(loaded.text)
      startReview(parsed)
      setShots(loaded.snippets || [])
      setNote(parsed.notes.length ? `Read the file — check these: ${parsed.notes.join(' ')}` : 'Read the file. Review what it found below, then apply the values you want.')
    } catch (error) {
      setNote(error instanceof Error ? error.message : 'Could not read that file.')
    } finally {
      setReading(false)
    }
  }
  function startReview(parsed) {
    setScan(parsed)
    setPicks(defaultPicks(buildReview({ scan: parsed, grower, contract, commodity })))
  }
  function setChecked(id, value) {
    setPicks((current) => ({ ...current, checked: { ...current.checked, [id]: value } }))
  }
  function cancelReview() {
    setScan(null)
    setPicks(null)
    setNote('Import cancelled. Nothing was changed.')
  }
  function apply() {
    if (!scan || !review || !picks) return
    const result = applyReview(review, picks, { grower, contract, commodity })
    if (!result.labels.length) return
    const kept = saveRecord(() => {
      if (Object.keys(result.growerPatch).length) patchGrower(result.growerPatch)
      patch(result.contractPatch)
      const entry = makeEntry(result, { contract, grower })
      updateCass((draft) => { draft.importHistory = pushEntry(draft.importHistory, entry) })
    })
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    setScan(null)
    setPicks(null)
    setNote(`Applied ${result.labels.length} change${result.labels.length === 1 ? '' : 's'} from the contract.`)
  }
  function undo() {
    if (!saved) return
    const plan = planUndo(saved, { grower, contract })
    if (plan.conflicts.length) setUndoing({ entry: saved, plan, ticked: {} })
    else finishUndo(saved, plan, {})
  }
  function finishUndo(entry, plan, ticked) {
    const { restore, kept } = resolveUndo(plan, ticked)
    const rest = history.filter((item) => item.id !== entry.id)
    const saving = saveRecord(() => {
      if (Object.keys(restore.grower).length) patchGrower(restore.grower)
      patch({ ...restore.contract, lastImport: lastImportOf(rest[0]) })
      updateCass((draft) => { draft.importHistory = removeEntry(draft.importHistory, contract.id, entry.id) })
    })
    if (!saving.ok) {
      setNote(saving.message)
      return
    }
    setUndoing(null)
    setNote(kept.length ? `Undid the import. Left as they are now: ${kept.join(', ')}.` : 'Undid the import. The grower and contract are back to what they were before.')
  }
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">Import this commodity's contract</h2>
      <p className="muted">The Word files in the app are starting templates, not this customer's live contract. Upload their contract for this commodity as a Word file, a PDF, or a scan. A price, dry matter, payment schedule, or moisture named in the file is what the app uses. Anything the file leaves out stays on the starting setup. Handwritten blanks are shown as pictures so you can type those in below.</p>
      <div className="btn-row">
        <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
          {reading ? 'Reading…' : 'Upload Word or PDF'}
          <input type="file" accept=".docx,.pdf,.txt,application/pdf,text/plain" hidden disabled={reading} onChange={(event) => readFile(event.target.files?.[0])} />
        </label>
      </div>
      <div className="field" style={{ marginTop: 12 }}>
        <label>Or paste the contract text</label>
        <textarea rows="4" value={paste} onChange={(event) => setPaste(event.target.value)} />
      </div>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        disabled={!paste.trim()}
        onClick={() => {
          const parsed = parseContractText(paste)
          startReview(parsed)
          setNote(parsed.notes.length ? parsed.notes.join(' ') : 'Read the pasted text. Review what it found below, then apply the values you want.')
        }}
      >
        Read pasted text
      </button>
      {note ? <NoteLine text={note} className="banner ok" style={{ marginTop: 12 }} /> : null}
      {saved ? (
        <div className="banner ok import-undo" style={{ marginTop: 12 }}>
          Imported {saved.labels.length} change{saved.labels.length === 1 ? '' : 's'} on {new Date(saved.at).toLocaleString()}: {saved.labels.join(', ')}.{' '}
          <button type="button" className="btn btn-secondary btn-sm" onClick={undo}>Undo this import</button>
          {history.length > 1 ? <span className="muted"> {history.length - 1} earlier import{history.length === 2 ? '' : 's'} on record.</span> : null}
        </div>
      ) : contract.lastImport ? (
        <p className="muted" style={{ marginTop: 12 }}>This contract was last changed by an import on {new Date(contract.lastImport.at).toLocaleString()}.</p>
      ) : null}
      {undoing ? <UndoConfirm undoing={undoing} setUndoing={setUndoing} onUndo={() => finishUndo(undoing.entry, undoing.plan, undoing.ticked)} /> : null}
      {review ? <ReviewPanel review={review} picks={picks} setChecked={setChecked} setPicks={setPicks} onApply={apply} onCancel={cancelReview} /> : null}
      {shots.length ? (
        <div className="scan-shots">
          <h3 className="section-title">Handwritten parts</h3>
          <p className="muted">Each picture is the handwritten blank and the printed words around it. Use it to type the name, date, phone, address, or field that was left blank. These stay up after you apply the printed values.</p>
          {shots.map((shot, index) => (
            <figure key={`${shot.page}-${index}`} className="scan-shot">
              <figcaption>Page {shot.page}: {shot.title}</figcaption>
              <img src={shot.dataUrl} alt={shot.title} />
            </figure>
          ))}
        </div>
      ) : null}
      {scan?.rawText ? (
        <details style={{ marginTop: 12 }}>
          <summary className="muted">Show extracted text</summary>
          <pre className="cass-example">{scan.rawText}</pre>
        </details>
      ) : null}
    </section>
  )
}

function WordSection({ commodity, grower, contract }) {
  const [view, openDoc] = useDocument()
  const [note, setNote] = R.useState('')
  const company = D.useStore((state) => state.companyProfile) || {}
  const model = { grower, contract: { ...contract, commodity }, company }
  async function wordFile(open) {
    const desktop = window.hmcDesktop
    if (!desktop?.fillSilageContract) {
      setNote('The Word file is filled in the desktop app. View contract shows the same wording here.')
      return
    }
    const result = await desktop.fillSilageContract(model)
    if (!result?.ok) {
      setNote(result?.message || 'Could not fill the Word contract.')
      return
    }
    if (open && desktop.openTempFile) {
      const opened = await desktop.openTempFile({ fileName: result.fileName, base64: result.base64 })
      setNote(opened?.ok ? `Opened ${result.fileName}.` : opened?.message || 'Could not open Word.')
      return
    }
    const bytes = Uint8Array.from(atob(result.base64), (char) => char.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
    const link = document.createElement('a')
    link.href = url
    link.download = result.fileName
    link.click()
    URL.revokeObjectURL(url)
    setNote(`Downloaded ${result.fileName}.`)
  }
  return (
    <section className="panel panel-pad">
      <h2 className="section-title">Starting template</h2>
      <p className="muted">This is the starting template for this commodity, with the information from this page filled in. Exhibit B stays the example printed in the file. The template file itself is not deleted.</p>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={() => openDoc(`${contract.name || 'Contract'}`, forms.contractHtml(commodity, model), 'letter')}>
          View contract
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => openDoc(`${contract.name || 'Contract'}`, forms.contractHtml(commodity, model), 'letter')}>
          Print / save PDF contract
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => wordFile(true)}>Open in Word</button>
        <button type="button" className="btn btn-secondary" onClick={() => wordFile(false)}>Download Word (.docx)</button>
      </div>
      {note ? <NoteLine text={note} className="banner ok" style={{ marginTop: 12 }} /> : null}
      {view}
    </section>
  )
}

export function ContractPage({ commodity, lines }) {
  const growers = D.useStore((state) => state.growers)
  const addGrower = D.useStore((state) => state.addGrower)
  const book = useCass()
  const contracts = book.contracts.filter((row) => row.commodity === commodity)
  const [selectedGrower, setSelectedGrower] = R.useState('')
  const [selectedContract, setSelectedContract] = R.useState('')
  const [newName, setNewName] = R.useState('')
  const [showInactive, setShowInactive] = R.useState(false)
  const [switched, setSwitched] = R.useState(null)
  const list = (growers || []).filter((grower) => showInactive || grower.active !== false)
  const growerId = selectedGrower && list.some((grower) => grower.id === selectedGrower) ? selectedGrower : list[0]?.id || ''
  const grower = (growers || []).find((item) => item.id === growerId)
  const mine = contracts.filter((contract) => contract.growerId === growerId)
  const contractId = selectedContract && mine.some((contract) => contract.id === selectedContract) ? selectedContract : mine[0]?.id || ''
  const contract = mine.find((item) => item.id === contractId)
  const [patch, patchGrower] = useContract(contract || { id: '', growerId, commodity })

  function addGrowerAndContract() {
    const name = newName.trim()
    if (!name || !D.newGrower) return
    const created = D.newGrower(name)
    addGrower(created)
    const row = forms.blankSilageContract(created.id, commodity, 0, newId('sc'))
    updateCass((draft) => { draft.contracts.push(row) })
    setSelectedGrower(created.id)
    setSelectedContract(row.id)
    setNewName('')
  }
  function toggleActive() {
    if (M.isDryCorn(commodity)) setSwitched({ id: contract.id, text: toggleDryContract(contract, growers) })
    else patch({ active: contract.active === false })
  }
  function addContract() {
    if (!grower) return
    const row = forms.blankSilageContract(grower.id, commodity, mine.length, newId('sc'))
    updateCass((draft) => { draft.contracts.push(row) })
    setSelectedContract(row.id)
  }

  const unmatched = [...new Set((lines || []).filter((line) => !line.contractId && !line.contractProblem).map((line) => line.customer))]
  const proposals = M.proposeGrowers(unmatched, growers, book.fields)
  function addProposed() {
    if (!proposals.length || !D.newGrower) return
    const created = proposals.map((proposal) => ({ proposal, grower: D.newGrower(proposal.name) }))
    created.forEach((item) => addGrower(item.grower))
    updateCass((draft) => {
      created.forEach((item, index) => {
        draft.contracts.push(forms.blankSilageContract(item.grower.id, commodity, index, newId('sc')))
      })
    })
    setSelectedGrower(created[0].grower.id)
    setNewName('')
  }
  return (
    <div className="split-layout grower-workspace">
      <section className="panel">
        <div className="panel-pad" style={{ borderBottom: '1px solid var(--line)' }}>
          <div className="field-grid cols-2" style={{ alignItems: 'end' }}>
            <Text label="Add grower" value={newName} onChange={setNewName} placeholder="Farm or grower name" />
            <button type="button" className="btn btn-primary" disabled={!newName.trim()} onClick={addGrowerAndContract}>Add</button>
          </div>
          <label className="check-row" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} /> Show inactive growers
          </label>
        </div>
        <div>
          {list.map((item) => {
            const count = contracts.filter((contractRow) => contractRow.growerId === item.id).length
            return (
              <button key={item.id} type="button" className={`list-item${item.id === growerId ? ' is-active' : ''}`} onClick={() => { setSelectedGrower(item.id); setSelectedContract('') }}>
                <div className="list-title">{item.name}</div>
                <div className="list-meta">{count} contract{count === 1 ? '' : 's'}</div>
              </button>
            )
          })}
          {!list.length ? <Empty>No growers yet.</Empty> : null}
        </div>
      </section>
      <div className="stack">
        {grower && contract ? (
          <Fragment>
            {contract.live === false && M.contractIsLive(contract) ? (
              <div className="banner ok">This contract is in use at the price typed here. Import the customer's file to check the rest against it.</div>
            ) : contract.live === false ? (
              <div className="banner warn">This is a starting template, not a live contract. Import this customer's own contract for {M.commodityLabel(commodity)}. Until it has a price, from that file or typed below, loads are not paid from it.</div>
            ) : contract.live === true ? (
              <div className="banner ok">This is the live contract. Numbers the customer's file set are in use. Anything it left out stays on the starting setup.</div>
            ) : null}
            <section className="panel panel-pad">
              <h2 className="section-title">Contracts for this grower</h2>
              <div className="btn-row" style={{ marginTop: 0 }}>
                {mine.map((item) => (
                  <button key={item.id} type="button" className={`btn ${item.id === contract.id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSelectedContract(item.id)}>
                    {item.name}{item.harvestYear ? ` (${item.harvestYear})` : ''}{item.active === false ? ' (inactive)' : ''}
                  </button>
                ))}
                <button type="button" className="btn btn-secondary" onClick={addContract}>+ Add contract</button>
                <button type="button" className="btn btn-secondary" onClick={toggleActive}>
                  {contract.active === false ? 'Activate contract' : 'Deactivate contract'}
                </button>
              </div>
              {switched && switched.id === contract.id ? <p className="banner ok" role="status">{switched.text}</p> : null}
            </section>
            <ImportSection key={contract.id} commodity={commodity} grower={grower} contract={contract} patch={patch} patchGrower={patchGrower} />
            <PartySection grower={grower} contract={contract} patch={patch} patchGrower={patchGrower} />
            <ExhibitSection commodity={commodity} contract={contract} patch={patch} />
            <WriterSection commodity={commodity} contract={contract} patch={patch} />
            <FieldsSection commodity={commodity} contract={contract} patch={patch} />
            <PricingSection commodity={commodity} contract={contract} loads={(lines || []).filter((line) => line.contractId === contract.id)} patch={patch} />
            <WordSection commodity={commodity} grower={grower} contract={contract} />
          </Fragment>
        ) : grower ? (
          <section className="panel panel-pad">
            <h2 className="section-title">{grower.name}</h2>
            <p className="muted">No live contract on this commodity yet. Adding one starts from the starting template. It is used for pay once a price is typed on it or the customer's own contract is imported.</p>
            <button type="button" className="btn btn-primary" onClick={addContract}>+ Add contract</button>
          </section>
        ) : (
          <Empty>Select or add a grower to enter their information and contract.</Empty>
        )}
        {unmatched.length ? (
          <section className="panel panel-pad">
            <h2 className="section-title">Scale customers without a contract</h2>
            <p className="muted">These scale names did not match a grower closely enough. Adding them creates the grower and a contract, and later loads with that grower’s name in the scale customer go to that contract. A shared name such as Nick Meeks stays one grower when the field changes.</p>
            <p className="muted">{proposals.map((proposal) => `${proposal.name} (${proposal.customers.join(', ')})`).join(' · ')}</p>
            <button type="button" className="btn btn-primary" onClick={addProposed}>Add these growers</button>
          </section>
        ) : null}
      </div>
    </div>
  )
}
