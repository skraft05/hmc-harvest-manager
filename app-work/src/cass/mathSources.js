import { R } from './react.js'
import { D } from './deps.js'
import { programFor } from './store.js'

function cassContext(cass, commodity, main) {
  return {
    commodity,
    harvest: cass.harvests?.[commodity],
    program: programFor(cass, commodity),
    pricing: cass.pricing?.[commodity],
    contracts: cass.contracts,
    growers: main.growers,
    fields: cass.fields,
    truckUnits: main.truckUnits,
    truckingCompanies: main.truckingCompanies,
    choppers: cass.choppers,
    pileScales: cass.pileScales,
    homeLocation: cass.homeLocation,
  }
}

/** The saved loads, contracts and settings of every commodity, in the shape mathCheck.cjs and savedFormulas.cjs read. */
export function useMathSources(cass) {
  const growers = D.useStore((st) => st.growers) || []
  const loads = D.useStore((st) => st.loads) || []
  const contracts = D.useStore((st) => st.contracts) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const settings = D.useStore((st) => st.dairySettings) || {}
  return R.useMemo(
    () => ({
      cassContext: (commodity) => cassContext(cass, commodity, { growers, truckUnits, truckingCompanies }),
      hmc: { loads, contracts, growers, settings },
      calculateLoad: D.calculateLoad,
      tranchePrice: D.tranchePrice,
      asOf: new Date().toISOString().slice(0, 10),
    }),
    [cass, growers, loads, contracts, truckUnits, truckingCompanies, settings],
  )
}
