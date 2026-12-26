/**
 * Keeps what this window shows and what the company's computers share the same.
 * The main process does the sharing (electron/syncEngine.cjs). Here each store
 * hands over what it has and takes back the records other computers changed.
 */
import Counts from '../../electron/recordCounts.cjs'
import { allowBlank, flushSaves, saveNow } from './recordGate.js'
import { applySyncedCassState, blankState, getCass } from './store.js'

const { CASS_STORE_KEY, HMC_STORE_KEY } = Counts
const HMC_VERSION = 20

const plain = (value) => JSON.parse(JSON.stringify(value))
const listeners = new Set()
let status = null

export function subscribeSync(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const getSyncStatus = () => status

function hmcStore(useStore) {
  const wrap = (state) => ({ state: plain(state), version: HMC_VERSION })
  return {
    key: HMC_STORE_KEY,
    current: () => useStore.getState(),
    saved: () => wrap(useStore.getState()),
    blank: () => wrap(useStore.getInitialState()),
    show(merged) {
      const next = { ...merged.state }
      const gone = (id, list) => id != null && !(list || []).some((item) => item.id === id)
      if (gone(next.selectedGrowerId, next.growers)) next.selectedGrowerId = null
      if (gone(next.selectedContractId, next.contracts)) next.selectedContractId = null
      useStore.setState(next)
    },
  }
}

const cassStore = {
  key: CASS_STORE_KEY,
  current: getCass,
  saved: () => plain(getCass()),
  blank: () => plain(blankState()),
  show: applySyncedCassState,
}

async function refresh(desk, store) {
  // Something typed while the answer was on its way is handed over again, never overwritten.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    flushSaves()
    const before = store.current()
    const answer = await desk.syncPullSnapshot(store.key, store.saved(), store.blank())
    if (!answer?.merged) return
    if (store.current() !== before) continue
    allowBlank(() => store.show(answer.merged))
    // Noted as taken in only once it is on this disk, so a crash can't make it look deleted here.
    if (!saveNow({ unshared: store.key }).ok) return
    await desk.syncShown(store.key, answer.token, store.saved())
    return
  }
}

export function startRecordSync(useStore) {
  const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
  if (!desk || typeof desk.syncShown !== 'function' || typeof useStore?.getInitialState !== 'function') return
  const stores = [hmcStore(useStore), cassStore]
  let running = false
  let again = false

  async function run() {
    if (running) {
      again = true
      return
    }
    running = true
    do {
      again = false
      for (const store of stores) {
        try {
          await refresh(desk, store)
        } catch (error) {
          console.error('[sync] could not show the shared records', error)
        }
      }
      status = await desk.syncStatus().catch(() => status)
      for (const listener of listeners) listener()
    } while (again)
    running = false
  }

  desk.onSyncUpdated(run)
  run()
}
