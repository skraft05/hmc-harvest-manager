import { D } from './deps.js'
import { getCass, recordGacLabel, M } from './store.js'

const DS = M.DS

function readLabelSettings() {
  if (typeof D.useStore.getState !== 'function') return {}
  return D.useStore.getState().sampleLabelSettings || {}
}

/**
 * Print the sample label for one dry corn load on the same label printer and
 * settings the Harvest Day tab uses. Without a chosen printer it opens the label
 * for printing, as HMC does. Returns the note to show.
 */
export async function printDryCornLabel(line, growerName) {
  const settings = readLabelSettings()
  const model = DS.labelModel({ ...line, growerName }, settings)
  if (!model.sampleId) return 'Enter a ticket number before printing a label.'
  const page = DS.labelPage(model, settings)
  const desk = window.hmcDesktop
  const field = (getCass().fields || []).find((item) => item.id === line.fieldId)
  const note = () =>
    recordGacLabel({
      source: 'gac-dry-corn',
      sampleId: model.sampleId,
      growerId: line.growerId || '',
      growerName: model.growerName,
      fieldId: line.fieldId || '',
      fieldName: line.fieldName || (field && field.name) || '',
      commodity: model.commodity,
      date: model.sampleDate,
      time: model.sampleTime,
      moisture: model.moisture,
      testWeight: model.testWeight,
      temperature: model.temperature,
    })
  if (settings.printerName && desk && desk.printHtmlSilent) {
    const result = await desk.printHtmlSilent({ html: page.html, deviceName: settings.printerName, pageWidthIn: page.widthIn, pageHeightIn: page.heightIn })
    if (!result || result.ok !== false) note()
    return (result && result.message) || `Label sent for Sample ID ${model.sampleId}.`
  }
  if (typeof D.printHtml === 'function') {
    D.printHtml(page.title, DS.labelHtml(model), { kind: 'label', labelWidthIn: page.widthIn, labelHeightIn: page.heightIn })
    note()
    return `Label ready for Sample ID ${model.sampleId}.`
  }
  return 'Printing is available in the desktop app.'
}
