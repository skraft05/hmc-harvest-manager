import { h, R } from './react.js'
import { ReviewTable } from './contractPage.jsx'
import { applyReview, buildReview, defaultPicks } from './hmcImportReview.cjs'

/**
 * What an uploaded High Moisture Corn contract would change, on the HMC Growers
 * screen. `onApply` gets only the ticked values; until then nothing is saved.
 */
export function HmcImportReview({ scan, grower, contract, onApply, onCancel }) {
  const review = buildReview({ scan, grower, contract })
  const [checked, setAll] = R.useState(() => defaultPicks(review))
  const picks = { checked }
  const setChecked = (id, value) => setAll((current) => ({ ...current, [id]: value }))
  const result = applyReview(review, checked)
  const count = result.labels.length
  const nothing = !review.growerRows.length && !review.contractRows.length
  return (
    <div className="import-review-panel" data-hmc-import-review="1">
      <h3 className="section-title">Review before applying</h3>
      <p className="muted">
        Nothing is saved until you press Apply. Values that would replace what is on file start unticked, and so do the landowner split and the information premium. Values the paper did not show are never written over what you have.
        {review.same ? ` ${review.same} already match.` : ''}
      </p>
      {nothing ? <p>Nothing new was read from the paper.</p> : null}
      <ReviewTable title={`Grower: ${grower.name}`} hint="These are saved on the grower record, which every commodity and season shares." rows={review.growerRows} picks={picks} setChecked={setChecked} />
      <ReviewTable title={`Contract: ${contract.name}`} rows={review.contractRows} picks={picks} setChecked={setChecked} />
      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={!count} onClick={() => onApply(result)}>
          Apply {count} checked change{count === 1 ? '' : 's'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}
