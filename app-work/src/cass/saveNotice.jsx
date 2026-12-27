import { h, R } from './react.js'
import { getSaveProblem, subscribeSaves } from './recordGate.js'

/** On every screen while the last changes are not on the disk. It goes away by itself once they are. */
export function SaveNotice() {
  const problem = R.useSyncExternalStore(subscribeSaves, getSaveProblem)
  if (!problem) return null
  return (
    <section className="banner bad save-notice" role="alert" data-not-saved="1">
      <strong>Some changes are not saved.</strong> {problem}. They are only on this screen, so keep the app open. It keeps trying, and this bar goes away once they are saved.
    </section>
  )
}
