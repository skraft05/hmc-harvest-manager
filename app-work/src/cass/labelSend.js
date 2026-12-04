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
export async function printLabelPage(page, bodyHtml, doneText, labelSettings) {
  const settings = labelSettings || readLabelSettings()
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
