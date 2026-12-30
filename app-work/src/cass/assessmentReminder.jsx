import { h } from './react.js'
import { D } from './deps.js'
import { useCass } from './store.js'
import Rules from './assessmentRules.cjs'

/** Above a corn settlement: the buyer-use question still open, and a Dry Corn rate that was typed in. */
export function AssessmentReminder({ commodity }) {
  const profile = D.useStore((s) => s.companyProfile)
  const cass = useCass()
  const isOpen = Rules.unanswered(profile).some((item) => item.id === commodity)
  const notes = [
    isOpen ? `${Rules.useNote(commodity, { profile }).text} It is under Company & Access, State.` : '',
    commodity === 'dry_corn' ? Rules.customRateNote(cass.pricing?.dry_corn?.dryCorn?.assessment) : '',
  ].filter(Boolean)
  if (!notes.length) return null
  return (
    <div className="banner warn" data-assessment-reminder={commodity} style={{ marginBottom: 12 }}>
      {notes.map((note) => <div key={note}>{note}</div>)}
    </div>
  )
}
