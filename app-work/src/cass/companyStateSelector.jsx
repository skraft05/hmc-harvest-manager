import { h, Fragment } from './react.js'
import { D } from './deps.js'
import { updateCass, M } from './store.js'
import States from './cornCheckoffStates.cjs'
import { GoverningStatutes, AssessmentDisclaimer } from './assessmentStatutes.jsx'

/**
 * Company state selector mounted in Company & Access (main bundle Vr()).
 * Stores the 2-letter state code (or 'NONE') on companyProfile.state,
 * defaults to 'CO' for existing companies, and keeps Dry Corn's assessment
 * defaults aligned when the administrator switches states.
 */
export function CompanyStateSelector() {
  const useStore = D.useStore
  const profile = useStore ? useStore((s) => s.companyProfile) : null
  const setCompanyProfile = useStore ? useStore((s) => s.setCompanyProfile) : null
  const code = States.normalizeStateCode(profile?.state)
  const cfg = States.getStateConfig(code)
  const states = States.listStates()

  function onChange(event) {
    const nextCode = States.normalizeStateCode(event.target.value)
    States.setActiveState(nextCode)
    if (setCompanyProfile) setCompanyProfile({ state: nextCode })
    const dcDefaults = States.dryCornAssessmentDefaults(nextCode)
    updateCass((draft) => {
      const prev = M.normalizePricing('dry_corn', draft.pricing?.dry_corn)
      draft.pricing.dry_corn = {
        ...prev,
        dryCorn: {
          ...prev.dryCorn,
          assessment: {
            enabled: dcDefaults.enabled,
            perBu: dcDefaults.perBu,
            rateType: dcDefaults.rateType,
            ratePct: dcDefaults.ratePct,
          },
        },
      }
    })
  }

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
            {cfg.silageRatePerTon ? ` (Corn silage: $${cfg.silageRatePerTon.toFixed(3)}/ton.)` : ''}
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
      <GoverningStatutes cfg={cfg} />
      <AssessmentDisclaimer cfg={cfg} />
    </div>
  )
}
