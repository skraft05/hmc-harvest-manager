/**
 * The one rule for printing a label, whatever the label type and whatever the screen asked.
 *
 *   1. In "confirm" mode the preview opens first; Cancel stops here and nothing is sent.
 *   2. The label is built from the arrangement (the one just confirmed, or the saved one).
 *   3. One print is sent. A label that was claimed in the labelOnce ledger (an automatic print
 *      from Apply or Save) is marked printed, or released when it failed so it can be tried
 *      again, or marked declined when the preview was cancelled so Save does not ask again.
 *
 * The parts that touch the screen and the printer are handed in (`deps`), so the same rule is
 * tested here without a window. src/cass/labelFlow.js hands in the real ones.
 */

const Layout = require('./labelLayout.cjs')

/**
 * req: { type, model, settings, title, source, claimed, onPrinted, doneText, forcePreview }
 * deps: { pageFor(type, model, settings, layout) -> { page, bodyHtml }, preview(request) -> Promise,
 *         send(page, bodyHtml, doneText, settings) -> Promise<{ ok, message, pages }>, saveLayout(type, layout), savePlacement(patch), ledger }
 * Resolves { ok, message, pages, cancelled, busy }.
 */
async function runLabelPrint(req, deps) {
  const { type, model, source, claimed } = req
  let settings = req.settings
  const ledger = deps.ledger
  const key = source && model ? String(model.sampleId == null ? '' : model.sampleId) : ''
  const release = () => {
    if (claimed && ledger && source) ledger.release(source, key)
  }
  try {
    let layout = Layout.layoutFor(settings, type)
    const mode = Layout.printModeFor(settings, type)
    if (mode === 'confirm' || req.forcePreview) {
      const choice = await deps.preview({
        type,
        title: req.title || (Layout.LABEL_TYPES[type] || {}).name || 'Label',
        settings,
        layout,
        pageFor: (next, st) => deps.pageFor(type, model, st || settings, next),
        onSave: (next) => deps.saveLayout(type, next),
        onSavePlacement: (patch) => deps.savePlacement && deps.savePlacement(patch),
      })
      if (choice && choice.busy) {
        release()
        return { ok: false, cancelled: true, busy: true, message: 'A label preview is already open. Print or cancel it first.' }
      }
      if (!choice || choice.action !== 'print') {
        if (claimed && ledger && source) ledger.decline(source, key)
        return { ok: false, cancelled: true, message: 'Label not printed: cancelled in the preview.' }
      }
      layout = Layout.normalizeLayout(type, choice.layout)
      if (!sameLayout(type, layout, Layout.layoutFor(settings, type))) deps.saveLayout(type, layout)
      if (choice.placement && typeof choice.placement === 'object') {
        settings = { ...settings, ...choice.placement }
        if (deps.savePlacement) deps.savePlacement(choice.placement)
      }
    }
    const { page, bodyHtml } = deps.pageFor(type, model, settings, layout)
    const result = await deps.send(page, bodyHtml, req.doneText || '', settings)
    if (result && result.ok !== false) {
      if (ledger && source) ledger.done(source, key)
      if (typeof req.onPrinted === 'function') req.onPrinted(result)
      return { ...result, ok: true, cancelled: false }
    }
    release()
    return { ...result, ok: false, cancelled: false }
  } catch (error) {
    release()
    throw error
  }
}

function sameLayout(type, a, b) {
  const left = Layout.normalizeLayout(type, a)
  const right = Layout.normalizeLayout(type, b)
  return left.order.join('|') === right.order.join('|') && [...left.hidden].sort().join('|') === [...right.hidden].sort().join('|')
}

module.exports = { runLabelPrint, sameLayout }
