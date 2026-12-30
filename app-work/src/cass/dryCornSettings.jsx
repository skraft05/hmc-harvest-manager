import { h, Fragment, R } from './react.js'
import { saveRecord } from './saveRecord.js'
import { useCass, updateCass, M } from './store.js'
import { Header, NoteLine } from './ui.jsx'
import Checkoff from './cornCheckoffStates.cjs'
import Rules from './assessmentRules.cjs'
import { keepLegacyAssessment } from './legacyAssessment.js'
import { AssessmentDisclaimer } from './assessmentStatutes.jsx'

const DC = M.DC

/** The assessment as the form shows it. One that follows the state shows what is charged now. */
function assessmentDraft(assessment) {
  const isState = Rules.isStateRate(assessment)
  const rule = isState ? Rules.currentDryRule(assessment, null) : null
  return {
    enabled: isState ? rule.per !== 'none' : assessment.enabled !== false,
    perBu: String(isState ? (rule.per === 'bu' ? rule.rate : 0) : assessment.perBu),
    source: isState ? 'state' : 'custom',
  }
}

/** The assessment to save. It is only marked as typed in when a person changed it. */
function assessmentFrom(draft, saved) {
  const shown = assessmentDraft(saved)
  if (sameDraft(draft, shown)) return saved
  if (draft.source === 'state') return { ...Checkoff.dryCornAssessmentDefaults(Checkoff.getActiveState()), source: 'state' }
  const isPercent = saved.rateType === 'percent_of_value' && draft.perBu === shown.perBu
  return { enabled: draft.enabled, perBu: draft.perBu, source: 'custom', ...(isPercent ? { rateType: saved.rateType, ratePct: saved.ratePct } : {}) }
}

function toDraft(settings) {
  return {
    baseMoisturePct: String(settings.baseMoisturePct),
    shrinkPctPerPoint: String(settings.shrinkPctPerPoint),
    creditBelowBase: settings.creditBelowBase === true,
    maxMoisturePct: String(settings.maxMoisturePct),
    defaultPricePerBu: String(settings.defaultPricePerBu),
    assessment: assessmentDraft(settings.assessment),
    foreignMaterial: { freePct: String(settings.foreignMaterial.freePct), dockPerBuPerPoint: String(settings.foreignMaterial.dockPerBuPerPoint) },
    overnight: { pointsOff: String(settings.overnight.pointsOff) },
    bands: settings.bands.map((band) => ({ id: band.id, label: band.label, minPct: String(band.minPct), maxPct: String(band.maxPct), perBu: String(band.perBu) })),
  }
}

function sameDraft(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function Field({ label, hint, children }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint ? <p className="muted cass-hint">{hint}</p> : null}
    </div>
  )
}

function NumberBox({ value, onChange, step = '0.01', label }) {
  return <input type="number" step={step} value={value} aria-label={label} onChange={(event) => onChange(event.target.value)} />
}

/**
 * Pricing Rules for Dry Corn. Edits are held as a draft and checked as they are
 * typed; Save stays off until every number and range is sane, so a bad or
 * overlapping range is never stored.
 */
export function DryCornSettings() {
  const cass = useCass()
  const saved = M.normalizePricing('dry_corn', cass.pricing?.dry_corn).dryCorn
  const [draft, setDraft] = R.useState(() => toDraft(saved))
  const [note, setNote] = R.useState('')
  const savedDraft = toDraft(saved)
  const dirty = !sameDraft(draft, savedDraft)
  const { errors, warnings } = DC.validateSettings(draft)
  const set = (key, value) => {
    setNote('')
    setDraft((current) => ({ ...current, [key]: value }))
  }
  const setBand = (index, key, value) => {
    setNote('')
    setDraft((current) => ({ ...current, bands: current.bands.map((band, at) => (at === index ? { ...band, [key]: value } : band)) }))
  }
  const addBand = () => {
    setNote('')
    setDraft((current) => {
      const last = current.bands[current.bands.length - 1]
      const start = last && Number.isFinite(Number(last.maxPct)) ? last.maxPct : '0'
      const id = `dry-${Date.now().toString(36)}-${current.bands.length + 1}`
      return { ...current, bands: [...current.bands, { id, label: '', minPct: start, maxPct: '', perBu: '0' }] }
    })
  }
  const removeBand = (index) => {
    setNote('')
    setDraft((current) => ({ ...current, bands: current.bands.filter((_, at) => at !== index) }))
  }
  function save() {
    if (errors.length) return
    const next = DC.normalizeSettings({ ...draft, assessment: assessmentFrom(draft.assessment, saved.assessment) })
    keepLegacyAssessment()
    const kept = saveRecord(() => updateCass((d) => {
      d.pricing.dry_corn = { ...M.normalizePricing('dry_corn', d.pricing.dry_corn), dryCorn: next, maxMoisturePct: next.maxMoisturePct }
    }))
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    setDraft(toDraft(next))
    setNote('Saved. Every Dry Corn load is figured with these settings. A paid load keeps the assessment it was paid at.')
  }
  const stateCfg = Checkoff.getActiveConfig()
  const example = DC.calculateDryCornLoad({ wetTons: 25, moisturePct: Math.min(100, Number(draft.baseMoisturePct) + 3 || 18), pricePerBu: 5, settings: Rules.withRule(errors.length ? saved : DC.normalizeSettings(draft), Rules.currentDryRule(assessmentFrom(draft.assessment, saved.assessment), null)) })
  const customNote = Rules.customRateNote(saved.assessment)
  return (
    <Fragment>
      <Header
        kicker="Pricing rules"
        title="Pricing Rules — Dry Corn"
        lead={`Dry corn is paid on bushels corrected to the base moisture, then a moisture premium or discount per bushel is added${stateCfg.hasAssessment ? `, and the ${stateCfg.assessmentName} comes off` : ''}. Moisture comes from the GAC units (Sample ID = scale ticket) or is typed on each load.`}
      />
      <section className="panel panel-pad cass-section" data-dry-corn-settings="1">
        <h2 className="section-title">Moisture and shrink</h2>
        <div className="field-grid cols-4">
          <Field label="Base moisture %" hint="Corn at this moisture is paid as delivered. The default is 15.5%, the same as HMC.">
            <NumberBox label="Base moisture %" step="0.1" value={draft.baseMoisturePct} onChange={(v) => set('baseMoisturePct', v)} />
          </Field>
          <Field label="Shrink % per point of moisture" hint="Tons lost for each point over base. The default is 1.0% per point, the same as HMC.">
            <NumberBox label="Shrink % per point of moisture" step="0.05" value={draft.shrinkPctPerPoint} onChange={(v) => set('shrinkPctPerPoint', v)} />
          </Field>
          <Field label="Moisture limit % (harvest stop)" hint="A load over this is flagged on the Dry Corn loads. It is still paid.">
            <NumberBox label="Moisture limit %" step="0.5" value={draft.maxMoisturePct} onChange={(v) => set('maxMoisturePct', v)} />
          </Field>
          <Field label="Default grower $ / bu" hint="Used when the contract has no price. A contract price wins.">
            <NumberBox label="Default grower dollars per bushel" step="0.01" value={draft.defaultPricePerBu} onChange={(v) => set('defaultPricePerBu', v)} />
          </Field>
        </div>
        <label className="check-row" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
          <input type="checkbox" checked={draft.creditBelowBase} onChange={(event) => set('creditBelowBase', event.target.checked)} />
          Credit corn drier than the base (extra tons below the base moisture). Off by default, like HMC.
        </label>
        <h2 className="section-title" style={{ marginTop: 18 }}>{stateCfg.hasAssessment ? stateCfg.assessmentName : `State Corn Assessment (${stateCfg.name} — None)`}</h2>
        <p className="muted">
          {stateCfg.hasAssessment
            ? `Your company state is ${stateCfg.name} (${stateCfg.rateLabel}, remitted to ${stateCfg.councilName}). ${draft.assessment.source === 'state' ? 'Dry Corn follows it. Changing the box or the rate below sets a rate of your own, which stays when the state’s rate changes.' : 'Dry Corn uses the rate below, which someone set by hand.'}`
            : `${stateCfg.name} does not have a statutory state corn checkoff assessment. Change your company state under Company & Access, or enable a custom rate below if needed.`}
        </p>
        {customNote ? <p className="banner warn" data-custom-dry-rate="1">{customNote}</p> : null}
        <AssessmentDisclaimer cfg={stateCfg} />
        <div className="field-grid cols-4">
          <label className="check-row" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={draft.assessment.enabled} onChange={(event) => set('assessment', { ...draft.assessment, enabled: event.target.checked, source: 'custom' })} />
            Take the assessment off dry corn loads
          </label>
          <Field label="Assessment $ / corrected bu">
            <NumberBox label="Assessment dollars per bushel" step="0.001" value={draft.assessment.perBu} onChange={(v) => set('assessment', { ...draft.assessment, perBu: v, source: 'custom' })} />
          </Field>
          {draft.assessment.source === 'custom' ? (
            <button type="button" className="btn btn-secondary" data-use-state-rate="1" onClick={() => set('assessment', assessmentDraft({ ...Checkoff.dryCornAssessmentDefaults(Checkoff.getActiveState()), source: 'state' }))}>Use the state rate</button>
          ) : null}
        </div>
        <h2 className="section-title" style={{ marginTop: 18 }}>Foreign material and overnight loads</h2>
        <p className="muted">Both start at 0, which means no dock: pay is the same whether or not a load is marked overnight or has foreign material. High Moisture Corn uses its own contract’s Exhibit B docks; its overnight rule is fixed at 2 points. Set the numbers here only if your Dry Corn contracts dock these.</p>
        <div className="field-grid cols-4" data-dry-corn-docks="1">
          <Field label="Foreign material allowed %" hint="Foreign material up to this percent is not docked. 2 matches the HMC pass limit.">
            <NumberBox label="Foreign material allowed percent" step="0.1" value={draft.foreignMaterial.freePct} onChange={(v) => set('foreignMaterial', { ...draft.foreignMaterial, freePct: v })} />
          </Field>
          <Field label="FM dock $ / bu per point over" hint="Each point of foreign material over the allowed percent takes this many dollars off every corrected bushel. 0 = no dock.">
            <NumberBox label="Foreign material dock dollars per bushel per point" step="0.001" value={draft.foreignMaterial.dockPerBuPerPoint} onChange={(v) => set('foreignMaterial', { ...draft.foreignMaterial, dockPerBuPerPoint: v })} />
          </Field>
          <Field label="Overnight (night-before) moisture points" hint="A load marked night-before is read in the premium range this many points drier. 0 = no change. HMC uses 2.">
            <NumberBox label="Overnight moisture points" step="0.5" value={draft.overnight.pointsOff} onChange={(v) => set('overnight', { ...draft.overnight, pointsOff: v })} />
          </Field>
        </div>
      </section>
      <section className="panel panel-pad cass-section" data-dry-corn-bands="1">
        <h2 className="section-title">Moisture premium / discount</h2>
        <p className="muted">
          Each range is From (included) up to (not included) a moisture percent, with the dollars per corrected bushel added (+) or taken off (−). Ranges cannot overlap. The starting amounts are placeholders: replace them with your company's schedule.
        </p>
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>From moisture %</th>
              <th>Up to moisture %</th>
              <th>$ / bu (− is a discount)</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {draft.bands.map((band, index) => (
              <tr key={band.id} data-dry-band={index}>
                <td><input type="text" value={band.label} aria-label={`Range ${index + 1} name`} onChange={(event) => setBand(index, 'label', event.target.value)} /></td>
                <td><NumberBox label={`Range ${index + 1} from`} step="0.1" value={band.minPct} onChange={(v) => setBand(index, 'minPct', v)} /></td>
                <td><NumberBox label={`Range ${index + 1} up to`} step="0.1" value={band.maxPct} onChange={(v) => setBand(index, 'maxPct', v)} /></td>
                <td><NumberBox label={`Range ${index + 1} dollars per bushel`} step="0.01" value={band.perBu} onChange={(v) => setBand(index, 'perBu', v)} /></td>
                <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => removeBand(index)}>Remove</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="btn-row">
          <button type="button" className="btn btn-secondary" onClick={addBand} disabled={draft.bands.length >= DC.LIMITS.bands}>Add range</button>
          <button type="button" className="btn btn-secondary" onClick={() => { setNote(''); setDraft(toDraft({ ...DC.defaultSettings(), assessment: { ...Checkoff.dryCornAssessmentDefaults(Checkoff.getActiveState()), source: 'state' } })) }}>Restore starting values</button>
        </div>
      </section>
      <section className="panel panel-pad cass-section">
        {errors.length ? (
          <div className="banner warn" data-dry-errors="1">
            <strong>Fix these before saving:</strong>
            <ul>{errors.map((message) => <li key={message}>{message}</li>)}</ul>
          </div>
        ) : null}
        {warnings.length ? (
          <div className="banner" data-dry-warnings="1">
            <ul>{warnings.map((message) => <li key={message}>{message}</li>)}</ul>
          </div>
        ) : null}
        {example.matched ? (
          <p className="muted" data-dry-example="1">
            Example: 25 delivered tons at {example.moisturePct}% moisture at $5.00 / bu is {example.correctedBushels.toFixed(1)} corrected bushels, {example.band ? `${DC.perBuLabel(example.moisturePerBu)} moisture adjustment (${DC.bandText(example.band)})` : 'no moisture range'}, and ${example.netPay.toFixed(2)} net after the assessment.
          </p>
        ) : null}
        <div className="btn-row">
          <button type="button" className="btn btn-primary" data-save-dry-corn="1" disabled={!dirty || errors.length > 0} onClick={save}>Save Dry Corn settings</button>
          <button type="button" className="btn btn-secondary" disabled={!dirty} onClick={() => { setNote('Changes discarded.'); setDraft(savedDraft) }}>Discard changes</button>
        </div>
        {note ? <NoteLine text={note} data-dry-note="1" /> : dirty ? <p className="muted">You have unsaved changes.</p> : null}
      </section>
    </Fragment>
  )
}
