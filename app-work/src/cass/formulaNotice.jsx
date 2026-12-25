import { h, R } from './react.js'
import { useCass } from './store.js'
import { fmtMoney } from './ui.jsx'
import { useMathSources } from './mathSources.js'
import SavedFormulas from './savedFormulas.cjs'

/** Kept outside the company data, so an import or another computer still sees the notice. */
const SEEN_KEY = 'hmc-saved-formula-notice-seen'

function seenKey() {
  try {
    return localStorage.getItem(SEEN_KEY) || ''
  } catch {
    return ''
  }
}

function Notice({ cass, onDismiss }) {
  const sources = useMathSources(cass)
  const notice = R.useMemo(() => SavedFormulas.formulaNotice(sources, cass.mathOverrides), [sources, cass.mathOverrides])
  const many = notice.formulas.length > 1
  return (
    <section className="banner warn" role="status" data-saved-formula-notice="1" style={{ marginBottom: 16 }}>
      <strong>
        {many ? 'Changed formulas are' : 'A changed formula is'} saved with this company and {many ? 'are' : 'is'} no longer used. Every amount now uses the standard formula{many ? 's' : ''}.
      </strong>
      <ul style={{ margin: '6px 0', paddingLeft: 20 }}>
        {notice.formulas.map((row) => (
          <li key={`${row.commodity}-${row.formulaId}`}>
            <strong>{row.label}</strong> ({row.commodityLabel}): changed formula <code>{row.saved}</code>, standard formula <code>{row.standard}</code>
          </li>
        ))}
        {notice.pay.map((row) => (
          <li key={row.commodity}>
            {row.commodityLabel} grower pay on {row.loads} load{row.loads === 1 ? '' : 's'}, before holds and fees: {fmtMoney(row.saved)} with the changed formula{many ? 's' : ''}, <strong>{fmtMoney(row.standard)}</strong> with the standard formula{many ? 's' : ''}
          </li>
        ))}
      </ul>
      Compare any settlement you already printed or paid.{' '}
      <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>
        OK, hide this
      </button>
    </section>
  )
}

/** Says, on every screen, that a changed formula in the saved data is not used and what that does to grower pay. */
export function FormulaNotice() {
  const cass = useCass()
  const [seen, setSeen] = R.useState(seenKey)
  const formulas = SavedFormulas.savedFormulas(cass.mathOverrides)
  if (!formulas.length) return null
  const key = SavedFormulas.noticeKey(formulas)
  if (seen === key) return null
  function dismiss() {
    try {
      localStorage.setItem(SEEN_KEY, key)
    } catch {
      /* the notice comes back next time */
    }
    setSeen(key)
  }
  return <Notice cass={cass} onDismiss={dismiss} />
}
