import { D } from './deps.js'
import { Track } from './store.js'

export function readLabelSettings() {
  if (!D.useStore || typeof D.useStore.getState !== 'function') return {}
  return D.useStore.getState().sampleLabelSettings || {}
}

/**
 * Sends a label page ({ title, html, widthIn, heightIn }) to the label printer the Harvest Day
 * tab uses, at the label size from its settings. Without a chosen printer it opens the label
 * for printing, as the Harvest Day tab does. Resolves { ok, message }.
 */
export async function printLabelPage(page, bodyHtml, doneText) {
  const settings = readLabelSettings()
  const desk = window.hmcDesktop
  if (settings.printerName && desk && desk.printHtmlSilent) {
    const result = await desk.printHtmlSilent(Track.printPayload(page, settings.printerName))
    const ok = !result || result.ok !== false
    return { ok, message: (result && result.message) || `Label sent${doneText}.`, pages: result && result.pdfPages != null ? result.pdfPages : null }
  }
  if (typeof D.printHtml === 'function') {
    D.printHtml(page.title, bodyHtml, { kind: 'label', labelWidthIn: page.widthIn, labelHeightIn: page.heightIn })
    return { ok: true, message: `Label ready${doneText}.` }
  }
  return { ok: false, message: 'Printing is available in the desktop app.' }
}

/**
 * Prints one test label with sample content (no GAC reading needed) and says how many pages
 * the print step sent. `longest` uses the longest realistic names to check the fit.
 */
export async function printTestLabel(settings, longest) {
  const model = Track.testLabelModel(settings, longest)
  const page = Track.labelPage(model, settings)
  if (!settings.printerName) return { ok: false, message: 'Set the printer name first, then print the test label.', pages: null }
  const result = await printLabelPage(page, Track.labelHtml(model), ' (test label)')
  const pages = result.pages == null ? 'not reported' : String(result.pages)
  return { ok: result.ok, pages: result.pages, message: `${result.ok ? 'Test label sent' : 'Test label not printed'}. Pages sent: ${pages}. ${result.message}` }
}

/** Prints one sample's label. */
export async function printSampleLabel(sample) {
  const settings = readLabelSettings()
  const model = Track.labelModel(sample, settings)
  const page = Track.labelPage(model, settings)
  return printLabelPage(page, Track.labelHtml(model), ` for Sample ID ${model.sampleId}`)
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
