import { D } from './deps.js'
import { allowBlank, saveNow, savePoint } from './recordGate.js'
import { getCass, putBackCass } from './store.js'

/** What a screen shows when a save did not reach the disk starts with this. */
export const NOT_SAVED = 'Not saved.'

/**
 * Make a change that ends in "Saved", and put it on the disk before saying so.
 * When the disk does not take it, the change is taken back out, so the screen
 * shows what is really kept and the form still has what was typed.
 * @param {() => ({ ok: boolean, message?: string } | void)} change
 * @param {{ blank?: boolean }} [options] `blank` when the change moves records elsewhere and may leave a store empty
 * @returns {{ ok: boolean, message?: string }} what `change` returned, or why it was not saved
 */
export function saveRecord(change, { blank = false } = {}) {
  const before = { cass: getCass(), hmc: D.useStore?.getState?.() }
  const point = savePoint()
  const run = () => {
    const result = change()
    saveNow()
    return result
  }
  const result = blank ? allowBlank(run) : run()
  const problem = point.problem()
  if (!problem) return typeof result?.ok === 'boolean' ? result : { ok: true }
  allowBlank(() => {
    if (before.cass !== getCass()) putBackCass(before.cass)
    if (before.hmc && before.hmc !== D.useStore.getState()) D.useStore.setState(before.hmc, true)
  })
  point.takenBack()
  return { ok: false, message: `${NOT_SAVED} ${problem}, then try again. Nothing you entered was cleared.` }
}
