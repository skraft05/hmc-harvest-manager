import { R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'
import Entry from './harvestDayEntry.cjs'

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
  const [growerId, setGrowerId] = useView('harvestDayDryCornGrower', null)
  const growers = D.useStore((state) => state.growers) || []
  const settings = M.normalizePricing(Entry.DRY, cass.pricing[Entry.DRY]).dryCorn
  const harvest = cass.harvests[Entry.DRY]
  const contracts = R.useMemo(() => (dry ? Entry.entryContracts(cass, lines) : []), [dry, cass.contracts, cass.fields, lines])
  const filled = R.useMemo(() => M.Alloc.filledByContract(dry ? lines : []), [dry, lines])
  const shownGrower = growerId ?? growers.find((grower) => grower.active !== false)?.id ?? growers[0]?.id ?? null
  const loads = R.useMemo(() => (dry ? Entry.entryLoads(lines, harvest) : []), [dry, lines, harvest])
  if (!dry) return null
  return {
    commodity: Entry.DRY,
    contracts,
    loads,
    selectedGrowerId: growerId,
    setSelectedGrowerId: setGrowerId,
    contractPrice: (contract) => Entry.contractPrice(contract, settings),
    calculate: (input) => Entry.calculate(input, settings),
    calculateNew: (input) => Entry.calculateFor(cass, shownGrower, filled, input, settings),
    findLoad: (ticket) => Entry.findLoad(harvest, ticket),
    save(load) {
      const store = typeof D.useStore.getState === 'function' ? D.useStore.getState() : {}
      let result = { ok: false, message: 'Could not save the load.' }
      updateCass((draft) => {
        result = Entry.saveLoad(draft, load, { growers: store.growers || [], readings: store.gacReadings || [], newId })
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
