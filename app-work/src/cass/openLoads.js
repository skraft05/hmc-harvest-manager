import { D } from './deps.js'
import { updateCass } from './store.js'
import Commodities from './commodities.cjs'

/** The commodity whose load list the next screen should scroll to. Read once, then cleared. */
let pending = ''
let resume = false

/** Open one commodity's loads at the list. `saved` opens where its finished loads are kept instead. */
export function openLoads(id, { saved = false } = {}) {
  const item = Commodities.commodityById(id)
  const to = (saved && item.savedIn) || item.opens || { screen: 'cass' }
  updateCass((draft) => {
    Object.assign(draft.views, to.views || {})
    if (to.screen === 'cass') draft.commodity = id
  })
  pending = id
  D.useStore.getState().setScreen(to.screen)
}

export function takeLoadsFocus(id) {
  if (pending !== id) return false
  pending = ''
  return true
}

/** Scroll once the list is drawn. Sections above it can still be measuring themselves on the first frame. */
export function scrollToList(node) {
  requestAnimationFrame(() => requestAnimationFrame(() => node?.scrollIntoView({ block: 'start' })))
}

/** Open Scale Import at the missing-information steps. */
export function openMissingInfo() {
  resume = true
  D.useStore.getState().setScreen('import')
}

export function takeMissingInfoFocus() {
  const wanted = resume
  resume = false
  return wanted
}
