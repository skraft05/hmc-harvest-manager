import { R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { useHarvestLines } from './cass.jsx'
import Entry from './harvestDayEntry.cjs'
import Arrival from './arrival.cjs'

const chosenGrower = {}

/**
 * The grower on the load form. Nobody is chosen when the app opens, so a load is
 * never saved to a grower no one picked. The choice stays while the app is open.
 */
export function useHarvestGrower(commodity) {
  const [id, setId] = R.useState(chosenGrower[commodity] || null)
  const choose = (next) => {
    chosenGrower[commodity] = next
    setId(next)
  }
  return [id, choose]
}

/**
 * Called by the Harvest Day load form (the HMC screen in the main bundle) on
 * every render, whatever the crop, so its hooks run in the same order. Returns
 * null for High Moisture Corn, which keeps reading the HMC store; for Dry Corn
 * it returns what the form reads and saves instead.
 */
export function useHarvestDayEntry(commodity) {
  const dry = commodity === Entry.DRY
  const cass = useCass()
  const { lines } = useHarvestLines(dry ? Entry.DRY : 'hmc')
  const [growerId, setGrowerId] = useHarvestGrower(Entry.DRY)
  const settings = M.normalizePricing(Entry.DRY, cass.pricing[Entry.DRY]).dryCorn
  const harvest = cass.harvests[Entry.DRY]
  const contracts = R.useMemo(() => (dry ? Entry.entryContracts(cass, lines) : []), [dry, cass.contracts, cass.fields, lines])
  const filled = R.useMemo(() => M.Alloc.filledByContract(dry ? lines : []), [dry, lines])
  const loads = R.useMemo(() => (dry ? Entry.entryLoads(lines, harvest) : []), [dry, lines, harvest])
  if (!dry) return null
  return {
    commodity: Entry.DRY,
    contracts,
    loads,
    selectedGrowerId: growerId,
    setSelectedGrowerId: setGrowerId,
    contractPrice: (contract) => Entry.contractPrice(contract, settings),
    calculate: (input) => Entry.calculate(input, settings, null, lines.find((line) => line.ticketNumber && line.ticketNumber === String(input?.assessmentLoad?.ticketNumber || ''))),
    calculateNew: (input) => Entry.calculateFor(cass, growerId, filled, input, settings),
    findLoad: (ticket) => Entry.findLoad(harvest, ticket),
    save(load) {
      const store = typeof D.useStore.getState === 'function' ? D.useStore.getState() : {}
      let result = { ok: false, message: 'Could not save the load.' }
      updateCass((draft) => {
        result = Entry.saveLoad(draft, load, { growers: store.growers || [], readings: store.gacReadings || [], newId, now: new Date(Arrival.stamp(load.date, load.timeArrived).createdAt) })
      })
      return result
    },
    labelCommodity: Entry.LABEL_COMMODITY,
    labelCommodities: Entry.labelCommodities,
    labelSource: Entry.LABEL_SOURCE,
    labelExtra: (fieldId, contract) => Entry.labelExtra(cass, fieldId, contract),
    header: Entry.HEADER,
    text: Entry.textFor(settings),
  }
}
