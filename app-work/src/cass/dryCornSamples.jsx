import { D } from './deps.js'
import { printLabel } from './labelFlow.js'
import { getCass, recordGacLabel, M, Track } from './store.js'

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
  const result = await printLabel({
    type: 'dryCorn',
    model,
    settings,
    title: `Sample label — ${model.sampleId}`,
    doneText: ` for Sample ID ${model.sampleId}`,
    source: 'gac-dry-corn',
    onPrinted: note,
  })
  return result.message
}
