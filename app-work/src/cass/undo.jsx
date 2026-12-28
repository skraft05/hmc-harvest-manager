import { h } from './react.js'
import { D } from './deps.js'
import { getCass, updateCass } from './store.js'
import { saveRecord } from './saveRecord.js'
import Step from './undoStep.cjs'

const records = () => ({ cass: getCass(), hmc: D.useStore.getState() })

/** saveRecord for a delete or an import: a kept change also comes back with `undo()`. */
export function saveStep(change, options) {
  const before = records()
  const kept = saveRecord(change, options)
  if (!kept.ok) return kept
  const after = records()
  return { ...kept, undo: () => takeBack(before, after) }
}

function takeBack(before, after) {
  const back = Step.rollback(before, after, records())
  if (!back) return { ok: false, message: 'This can’t be undone any more, because those records were changed since. Nothing was changed now.' }
  return saveRecord(() => {
    let hmc = {}
    updateCass((draft) => {
      hmc = Step.putBack(draft, back)
    })
    if (Object.keys(hmc).length) D.useStore.setState(hmc)
  }, { blank: true })
}

/** Shows only while there is a step to take back. `onDone(message)` gets what happened, and the step is spent. */
export function UndoButton({ undo, label = 'Undo', doneText = 'Undone.', onDone }) {
  if (!undo) return null
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      data-undo-step="1"
      onClick={() => {
        const result = undo()
        onDone(result.ok ? doneText : result.message, result.ok)
      }}
    >
      {label}
    </button>
  )
}
