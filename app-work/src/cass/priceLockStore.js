import { D } from './deps.js'
import PriceLock from './priceLock.cjs'

/**
 * Locks seen on this computer, kept beside the main store on purpose: opening an
 * older company export, or restoring an older season, replaces the main store.
 */
const KNOWN_KEY = 'hmc-price-locks-v1'

function readKnown() {
  try {
    const saved = JSON.parse(localStorage.getItem(KNOWN_KEY) || '{}')
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
  } catch {
    return {}
  }
}

/** Keep the main store in line with the price locks, whatever changes it. Runs before the first CME refresh. */
export function installPriceLocks() {
  const store = D.useStore
  if (!store || typeof store.getState !== 'function' || typeof store.subscribe !== 'function') return
  let known = readKnown()
  let seen = null
  const run = () => {
    const { contracts, loads, growers } = store.getState()
    if (!Array.isArray(contracts) || (seen && seen.contracts === contracts && seen.loads === loads)) return
    const next = PriceLock.reconcile({ contracts, loads, growers, known })
    if (next.locks !== known) {
      known = next.locks
      try {
        localStorage.setItem(KNOWN_KEY, JSON.stringify(known))
      } catch {
        // storage full: the locks are still on the contracts
      }
    }
    seen = { contracts: next.contracts, loads: next.loads }
    if (next.contracts !== contracts || next.loads !== loads) store.setState(seen)
  }
  run()
  store.subscribe(run)
}

/** Replace one contract in the store with `change(contract)`. Throws what `change` throws. */
export function changeContract(id, change) {
  const store = D.useStore.getState()
  const contract = store.contracts.find((item) => item.id === id)
  if (!contract) throw new Error('That contract is no longer on file.')
  const next = change(contract)
  store.updateContract(id, { priceLock: next.priceLock, tranches: next.tranches })
  return next
}
