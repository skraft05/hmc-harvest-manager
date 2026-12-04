import { D } from './deps.js'
import { Track, Ship } from './store.js'
import { labelLedger } from './labelLedger.js'
import { readLabelSettings, printLabelPage } from './labelSend.js'
import { showLabelPreview } from './labelPreview.js'
import Layout from './labelLayout.cjs'
import FlowCore from './labelFlowCore.cjs'

/** The page and the plain label markup for one label type, from the arrangement. */
function pageFor(type, model, settings, layout) {
  if (type === 'box') return { page: Ship.boxLabelPage(model, settings, layout), bodyHtml: Ship.boxLabelHtml(model, layout) }
  return { page: Track.labelPage(model, settings, layout), bodyHtml: Track.labelHtml(model, layout) }
}

function saveLayout(type, layout) {
  const store = D.useStore
  if (!store || typeof store.getState !== 'function') return
  const state = store.getState()
  if (typeof state.setSampleLabelSettings !== 'function') return
  state.setSampleLabelSettings(Layout.layoutsPatch(state.sampleLabelSettings || {}, type, layout))
}

function savePlacement(patch) {
  const store = D.useStore
  if (!store || typeof store.getState !== 'function') return
  const state = store.getState()
  if (typeof state.setSampleLabelSettings === 'function') state.setSampleLabelSettings(patch)
}

const isWindows = () => typeof navigator !== 'undefined' && /Windows/i.test(`${navigator.userAgent || ''} ${navigator.platform || ''}`)

const deps = {
  pageFor,
  saveLayout,
  savePlacement,
  ledger: labelLedger,
  preview: (request) => showLabelPreview({ ...request, isWindows: isWindows() }),
  send: (page, bodyHtml, doneText, settings) => printLabelPage(page, bodyHtml, doneText, settings),
}

/**
 * Prints one label of `type` ('hmc', 'dryCorn', 'track' or 'box'): through the preview in confirm
 * mode, straight away in automatic mode. See labelFlowCore.cjs for the rule.
 */
export function printLabel(request) {
  const settings = request.settings || readLabelSettings()
  return FlowCore.runLabelPrint({ ...request, settings }, deps)
}

/** Opens the preview of a sample label to arrange its fields; nothing is printed. */
export function arrangeLabel(type, model) {
  const settings = readLabelSettings()
  const typical = model || sampleModel(type, settings)
  const longest = sampleModel(type, settings, true)
  return showLabelPreview({
    type,
    title: `Arrange fields: ${(Layout.LABEL_TYPES[type] || {}).name || 'label'}`,
    settings,
    layout: Layout.layoutFor(settings, type),
    contents: [
      { id: 'typical', label: 'Typical sample', pageFor: (layout, st) => pageFor(type, typical, st || settings, layout) },
      { id: 'longest', label: 'Longest names, every field filled', pageFor: (layout, st) => pageFor(type, longest, st || settings, layout) },
    ],
    onSave: (layout) => saveLayout(type, layout),
    onSavePlacement: savePlacement,
    mode: 'arrange',
    isWindows: isWindows(),
  })
}

function sampleModel(type, settings, longest = false) {
  if (type === 'box') {
    return {
      companyName: longest ? 'Hartman Brothers Family Farms and Custom Harvesting LLC' : settings.facilityName || 'Facility',
      boxId: 'BOX-TEST-0001',
      boxNumber: 12,
      boxCount: 12,
      boxText: 'Box 12 of 12',
      datePacked: new Date().toLocaleDateString('en-US'),
    }
  }
  return {
    ...Track.testLabelModel(settings, longest),
    sampleDate: new Date().toLocaleDateString('en-US'),
    sampleTime: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }),
  }
}

export const labelFlow = {
  print: printLabel,
  arrange: arrangeLabel,
}
