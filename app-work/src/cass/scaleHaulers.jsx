import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, getCass, M } from './store.js'
import Scale from './scaleImport.cjs'
import Info from './missingInfo.cjs'
import Haulers from './scaleHaulers.cjs'

const live = (item) => item && item.active !== false
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/**
 * After the loads of a file are saved: create the hauler companies and trucks
 * they name, and link them. `saved` holds the file's loads as Scale.savedKey.
 */
export function createScaleProfiles(saved, hmcTickets = []) {
  const store = D.useStore.getState()
  const onHarvestDay = Haulers.harvestDayRows(hmcTickets, store.loads, Scale.hmcKey)
  const rows = Info.savedRows(getCass()).filter((row) => saved.has(Scale.savedKey(row.commodity, row.ticketNumber)))
  const created = Haulers.createProfiles(
    [...rows, ...onHarvestDay],
    { companies: store.truckingCompanies, units: store.truckUnits, dismissed: getCass().profileDismissals },
    { addCompany: store.addTruckingCompany, updateCompany: store.updateTruckingCompany, addUnit: store.addTruckUnit, updateUnit: store.updateTruckUnit },
  )
  updateCass((draft) => Haulers.linkWaiting(draft, created.all))
  for (const { id, patch } of Haulers.harvestDayPatches(onHarvestDay, created.all)) store.updateLoad(id, patch)
  return created
}

/** A company's truck with this number: the one it has, one saved without a company, or a new one. */
export function truckOf(companyId, truckNumber) {
  const store = D.useStore.getState()
  const units = store.truckUnits.filter((unit) => live(unit) && M.isTruck(unit, truckNumber))
  const mine = units.find((unit) => unit.companyId === companyId)
  const loose = units.find((unit) => !unit.companyId)
  if (!mine && loose) store.updateTruckUnit(loose.id, { companyId })
  return mine || (loose ? { ...loose, companyId } : store.addTruckUnit({ companyId, truckNumber }))
}

function combine(keep, drop) {
  const done = Haulers.combineMain(D.useStore.getState(), keep.id, drop.id)
  if (!done) return
  D.useStore.setState(done.state)
  updateCass((draft) => Haulers.combineCass(draft, keep, drop.id, done.units))
}

/** Hauler companies whose names are close. Nothing is combined until a person says so. */
export function PossibleDuplicates() {
  const cass = useCass()
  const companies = D.useStore((st) => st.truckingCompanies) || []
  const units = D.useStore((st) => st.truckUnits) || []
  const [note, setNote] = R.useState('')
  const pairs = R.useMemo(() => Haulers.possibleDuplicates(companies, cass.profileDismissals), [companies, cass.profileDismissals])
  const rows = R.useMemo(() => (pairs.length ? Info.savedRows(cass) : []), [cass, pairs])
  if (!pairs.length && !note) return null
  const about = (company) => {
    const loads = rows.filter((row) => (row.companyId ? row.companyId === company.id : M.isNamed(company, row.haulerName))).length
    return `${plural(loads, 'scale load')}, ${plural(units.filter((unit) => live(unit) && unit.companyId === company.id).length, 'truck')}`
  }
  return (
    <section className="panel panel-pad" data-hauler-duplicates="1">
      <h2 className="section-title">Possible duplicate hauler companies</h2>
      <p className="muted">These names are close but not the same. Combining keeps one company and moves the other’s trucks, drivers, and loads that are not settled to it.</p>
      {note ? <div className="banner ok" role="status">{note}</div> : null}
      {pairs.map(({ key, a, b }) => (
        <div key={key} className="missing-row" data-duplicate-pair={key}>
          <div className="missing-what">
            {[a, b].map((company) => <div key={company.id}><strong>{company.name}</strong> <span className="muted">{about(company)}</span></div>)}
          </div>
          <div className="btn-row missing-actions">
            {[[a, b], [b, a]].map(([keep, drop]) => (
              <button key={keep.id} type="button" className="btn btn-primary btn-sm" onClick={() => { combine(keep, drop); setNote(`${drop.name} is now part of ${keep.name}.`) }}>
                Combine as {keep.name}
              </button>
            ))}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => updateCass((draft) => { draft.profileDismissals = [...new Set([...draft.profileDismissals, key])] })}>Different companies</button>
          </div>
        </div>
      ))}
    </section>
  )
}
