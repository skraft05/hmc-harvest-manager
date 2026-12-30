import { D } from './deps.js'
import { getCass } from './store.js'
import Rules from './assessmentRules.cjs'

/** Call before the state or the Dry Corn rate is changed: loads paid before rules were saved stay at the rate they were paid at. */
export function keepLegacyAssessment() {
  const { companyProfile: profile, loads, setCompanyProfile } = D.useStore?.getState?.() || {}
  const legacyAssessment = Rules.legacyToKeep({ profile, loads, cass: getCass() })
  if (legacyAssessment && setCompanyProfile) setCompanyProfile({ legacyAssessment })
}
