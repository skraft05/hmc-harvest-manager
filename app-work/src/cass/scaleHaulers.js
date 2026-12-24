import { D } from './deps.js'

/** A named hauler on the scale file becomes a trucking company, and its truck numbers are linked to it. */
export function linkScaleHaulers(loads) {
  if (typeof D.useStore.getState !== 'function') return
  const store = D.useStore.getState()
  if (!store.ensureTruckingCompany) return
  const seen = new Set()
  for (const load of loads || []) {
    const name = String(load.haulerName || '').trim()
    if (!name) continue
    const truck = String(load.truckNumber || '').trim()
    const key = `${name.toLowerCase()}|${truck.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    const company = store.ensureTruckingCompany(name)
    if (company?.id && truck && store.ensureTruckUnit) store.ensureTruckUnit(company.id, truck)
  }
}
