import { h, Fragment } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, M } from './store.js'
import States from './cornCheckoffStates.cjs'
import Rules from './assessmentRules.cjs'
import { keepLegacyAssessment } from './legacyAssessment.js'
import { GoverningStatutes, AssessmentDisclaimer } from './assessmentStatutes.jsx'

/**
 * Company state selector mounted in Company & Access (main bundle Vr()).
 * Stores the 2-letter state code (or 'NONE') on companyProfile.state,
 * defaults to 'CO' for existing companies, and keeps a Dry Corn assessment at the
 * state's rate aligned when the administrator switches states. A rate a person
 * typed is left alone. What the company does with its corn (companyProfile.buyerUse)
 * is asked here too, because some states charge nothing on corn fed on the farm.
 */
export function CompanyStateSelector() {
  const useStore = D.useStore
  const profile = useStore ? useStore((s) => s.companyProfile) : null
  const setCompanyProfile = useStore ? useStore((s) => s.setCompanyProfile) : null
  const code = States.normalizeStateCode(profile?.state)
  const cfg = States.getStateConfig(code)
  const states = States.listStates()
  const cass = useCass()

  function onChange(event) {
    const nextCode = States.normalizeStateCode(event.target.value)
    keepLegacyAssessment()
    const isTheirs = Rules.isStateRate(M.normalizePricing('dry_corn', cass.pricing?.dry_corn).dryCorn.assessment, code)
    States.setActiveState(nextCode)
    if (setCompanyProfile) setCompanyProfile({ state: nextCode })
    if (!isTheirs) return
    updateCass((draft) => {
      const prev = M.normalizePricing('dry_corn', draft.pricing?.dry_corn)
      draft.pricing.dry_corn = { ...prev, dryCorn: { ...prev.dryCorn, assessment: { ...States.dryCornAssessmentDefaults(nextCode), source: 'state' } } }
    })
  }

  const setUse = (commodity) => (event) => {
    keepLegacyAssessment()
    if (setCompanyProfile) setCompanyProfile({ buyerUse: { ...profile?.buyerUse, [commodity]: event.target.value } })
  }
  const customNote = Rules.customRateNote(cass.pricing?.dry_corn?.dryCorn?.assessment, code)

  return (
    <div className="field" style={{ gridColumn: '1 / -1' }} data-company-state-selector="1">
      <label htmlFor="companyStateSelect">State (Corn Checkoff / Assessment)</label>
      <select id="companyStateSelect" value={code} onChange={onChange}>
        {states.map((s) => (
          <option key={s.code} value={s.code}>
            {s.code === 'NONE'
              ? s.name
              : `${s.name} (${s.code}) — ${s.hasAssessment ? s.rateLabel : 'No state assessment'}`}
          </option>
        ))}
      </select>
      <div className="muted" style={{ marginTop: 6, fontSize: '0.88rem', lineHeight: 1.45 }}>
        {cfg.hasAssessment ? (
          <Fragment>
            <strong>{cfg.assessmentName}:</strong> {cfg.rateLabel} · Remit to{' '}
            <strong>{cfg.remitToName || cfg.councilName}</strong> · {cfg.dueDateDescription}.
            {cfg.timelyFilingRebatePct > 0
              ? ` Timely-filing retention: ${States.formatPct(cfg.timelyFilingRebatePct)}.`
              : ''}
            {cfg.needsVerification ? (
              <div style={{ marginTop: 4 }}>
                <strong>Verify:</strong> {cfg.verificationNote}
              </div>
            ) : null}
          </Fragment>
        ) : (
          <Fragment>
            <strong>No state corn assessment:</strong> {cfg.notes} $0.00 withheld on HMC and Dry Corn loads; no state remittance form required.
          </Fragment>
        )}
      </div>
      {cfg.hasAssessment ? (
        <div data-buyer-use="1" style={{ marginTop: 12 }}>
          <strong>What do you do with the corn you buy?</strong>
          <div className="field-grid cols-4" style={{ marginTop: 6 }}>
            {Rules.USE_COMMODITIES.map(({ id, label }) => {
              const note = Rules.useNote(id, { state: code, profile })
              return (
                <div className="field" key={id} style={{ gridColumn: 'span 2' }}>
                  <label htmlFor={`buyerUse-${id}`}>{label}</label>
                  <select id={`buyerUse-${id}`} data-buyer-use-select={id} value={Rules.useOf(id, profile)} onChange={setUse(id)}>
                    <option value="">Not answered</option>
                    {Rules.USES.map((use) => <option key={use.id} value={use.id}>{use.label}</option>)}
                  </select>
                  {note ? <p className={note.tone === 'warn' ? 'banner warn' : 'muted cass-hint'} data-buyer-use-note={id} style={{ marginTop: 6 }}>{note.text}</p> : null}
                </div>
              )
            })}
          </div>
          <p className="muted cass-hint">A change applies to loads that are not paid yet. A paid or partly paid load keeps the assessment it was paid at.</p>
        </div>
      ) : null}
      {customNote ? <p className="banner warn" data-custom-dry-rate="1" style={{ marginTop: 8 }}>{customNote}</p> : null}
      {cfg.silage?.length ? (
        <p className="muted" data-silage-assessment-note="1" style={{ marginTop: 8 }}>
          <strong>Silage:</strong> {cfg.silage.map((item) => `${item.assessmentName}, ${item.rateLabel}${item.wheatOnly ? ', on contracts whose crop is wheat' : ''}`).join('; ')}. Held on delivered (scale) tons of loads that are not paid yet, fed or resold, and listed on a monthly report of its own.
        </p>
      ) : null}
      <p className="muted" data-sorghum-note="1" style={{ marginTop: 8 }}>{Rules.SORGHUM_NOTE}</p>
      <GoverningStatutes cfg={cfg} />
      <AssessmentDisclaimer cfg={cfg} />
    </div>
  )
}
