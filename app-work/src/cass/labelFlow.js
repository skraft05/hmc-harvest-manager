import { D } from './deps.js'
import { Track, Ship } from './store.js'
import { labelLedger } from './labelLedger.js'
import { readLabelSettings, printLabelPage } from './labelSend.js'
import { showLabelPreview } from './labelPreview.js'
import Layout from './labelLayout.cjs'
import FlowCore from './labelFlowCore.cjs'
import Commodity from './labelCommodity.cjs'

/** The page and the plain label markup for one label type, from the arrangement. */
function pageFor(type, model, settings, layout) {
  if (type === 'box') return { page: Ship.boxLabelPage(model, settings, layout), bodyHtml: Ship.boxLabelHtml(model, layout) }
  return { page: Track.labelPage(model, settings, layout), bodyHtml: Track.labelHtml(model, layout) }
}

function saveSettings(patch) {
  const store = D.useStore
  if (!store || typeof store.getState !== 'function') return
  const state = store.getState()
  if (typeof state.setSampleLabelSettings === 'function') state.setSampleLabelSettings(patch(state.sampleLabelSettings || {}))
}

/** Saves an arrangement: to the commodity's own setup, or to the label type's shared default. */
function saveLayout(type, layout, commodity = '') {
  saveSettings((settings) => Commodity.setupPatch(settings, commodity, { layout }, type))
}

function savePlacement(patch, commodity = '') {
  saveSettings((settings) => Commodity.setupPatch(settings, commodity, patch))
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

/**
 * Opens the preview of a sample label to arrange its fields; nothing is printed. Sample labels
 * arrange one commodity (the one chosen in the label settings, or `commodity`); box labels have none.
 */
export function arrangeLabel(type, model, commodity) {
  const raw = readLabelSettings()
  const key = type === 'box' ? '' : Commodity.commodityKey(raw, commodity != null ? commodity : raw.labelEditCommodity)
  const settings = Commodity.effectiveSettings(raw, key, type)
  const named = (m) => (key && type !== 'box' ? { ...m, commodity: key } : m)
  const typical = named(model || sampleModel(type, settings))
  const longest = sampleModel(type, settings, true)
  const typeName = (Layout.LABEL_TYPES[type] || {}).name || 'label'
  return showLabelPreview({
    type,
    title: type === 'box' ? `Arrange fields: ${typeName}` : `Arrange fields: ${key || 'shared default'} (${typeName})`,
    settings,
    layout: Layout.layoutFor(settings, type),
    commodity: key,
    ownSetup: Commodity.hasOwnSetup(raw, key),
    contents: [
      { id: 'typical', label: 'Typical sample', pageFor: (layout, st) => pageFor(type, typical, st || settings, layout) },
      { id: 'longest', label: 'Longest names, every field filled', pageFor: (layout, st) => pageFor(type, longest, st || settings, layout) },
    ],
    onSave: (layout) => saveLayout(type, layout, key),
    onSavePlacement: (patch) => savePlacement(patch, key),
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
