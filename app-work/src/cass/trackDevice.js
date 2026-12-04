import { D } from './deps.js'
import { Track } from './store.js'
import { readLabelSettings, printLabelPage } from './labelSend.js'
import { printLabel } from './labelFlow.js'
import Layout from './labelLayout.cjs'
import Commodity from './labelCommodity.cjs'
import { calibrationPage } from './calibrationLabel.cjs'

export { readLabelSettings, printLabelPage }

/**
 * Prints one test label with sample content (no GAC reading needed) and says how many pages
 * the print step sent. `longest` uses the longest realistic names to check the fit.
 */
export async function printTestLabel(saved, longest) {
  const settings = editedCommoditySettings(saved)
  const model = { ...Track.testLabelModel(saved, longest), ...(settings.labelCommodity && !longest ? { commodity: settings.labelCommodity } : {}) }
  const page = Track.labelPage(model, settings, Layout.layoutFor(settings, 'hmc'))
  if (!settings.printerName) return { ok: false, message: 'Set the printer name first, then print the test label.', pages: null }
  const result = await printLabelPage(page, Track.labelHtml(model, Layout.layoutFor(settings, 'hmc')), ` (test label${forWhom(settings)})`, settings)
  const pages = result.pages == null ? 'not reported' : String(result.pages)
  return { ok: result.ok, pages: result.pages, message: `${result.ok ? 'Test label sent' : 'Test label not printed'}. Pages sent: ${pages}. ${result.message}` }
}

/**
 * Prints the calibration label: the page edge, 0.1 in rulers and inset boxes, so the numbers on
 * the paper show how much the printer clips on each side. One page, no fit check.
 */
export async function printCalibrationLabel(saved) {
  const settings = editedCommoditySettings(saved)
  if (!settings.printerName) return { ok: false, message: 'Set the printer name first, then print the calibration label.', pages: null }
  const page = calibrationPage(settings, { isWindows: typeof navigator !== 'undefined' && /Windows/i.test(`${navigator.userAgent || ''} ${navigator.platform || ''}`) })
  const result = await printLabelPage(page, page.html, ` (calibration label${forWhom(settings)})`, settings)
  const pages = result.pages == null ? 'not reported' : String(result.pages)
  return { ok: result.ok, pages: result.pages, message: `${result.ok ? 'Calibration label sent' : 'Calibration label not printed'}. Pages sent: ${pages}. ${result.message}` }
}

/**
 * The label settings for the commodity chosen in the label settings (the test and calibration
 * labels use its margins, shift and fields), or the shared default when none is chosen.
 */
function editedCommoditySettings(raw) {
  const settings = raw || {}
  return Commodity.effectiveSettings(settings, settings.labelEditCommodity, 'hmc')
}

function forWhom(settings) {
  return settings.labelCommodity ? `, ${settings.labelCommodity} setup` : ''
}

/** Prints one Simple Track sample's label, through the preview when the label settings ask for it. */
export async function printSampleLabel(sample) {
  const settings = readLabelSettings()
  const model = Track.labelModel(sample, settings)
  return printLabel({ type: 'track', model, settings, commodity: sample.type, title: `Sample label — ${model.sampleId}`, doneText: ` for Sample ID ${model.sampleId}` })
}

export function downloadText(name, content, type) {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

/** Saves a CSV through the app's folder export when it is the desktop app, else as a download. */
export async function exportCsv(name, content) {
  const desk = window.hmcDesktop
  if (desk && typeof desk.exportToFolder === 'function') {
    const result = await desk.exportToFolder([{ relativePath: name, content }])
    if (result && result.cancelled) return { ok: false, message: 'Export cancelled.' }
    return { ok: Boolean(result && result.ok), message: (result && result.message) || (result && result.ok ? `Saved ${name}.` : 'The file was not saved.') }
  }
  downloadText(name, content, 'text/csv;charset=utf-8')
  return { ok: true, message: `Downloaded ${name}.` }
}
