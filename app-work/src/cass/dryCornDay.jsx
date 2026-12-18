import { h } from './react.js'
import { D } from './deps.js'
import { M } from './store.js'
import { CommodityBar, Header } from './ui.jsx'
import { CassScreen, useHarvestLines } from './cass.jsx'
import { CommoditySettlements, PayoutCalendar } from './settlements.jsx'
import { CassExportPanel } from './exportScreen.jsx'
import { DryCornContracts } from './dryCornContracts.jsx'
import { DryCornSettings } from './dryCornSettings.jsx'
import { HeldLoads } from './heldLoads.jsx'
import { useView } from './pgcil.jsx'
import Checkoff from './cornCheckoffStates.cjs'

const DRY = 'dry_corn'

const SECTIONS = [
  ['loads', 'Load list'],
  ['settlements', 'Settlements'],
  ['contracts', 'Contracts'],
  ['export', 'Export'],
  ['pricing', 'Pricing rules'],
]

function AdminOnly({ what }) {
  return (
    <section className="panel panel-pad" data-dry-admin-only="1">
      <p className="muted" style={{ margin: 0 }}>
        {what} need the administrator unlock. Click Unlock admin in the sidebar, then come back to this tab.
      </p>
    </section>
  )
}

function DrySettlements() {
  return (
    <div className="page cass-page" data-dry-section="settlements">
      <Header
        kicker="Harvest Day"
        title="Dry Corn settlements"
        lead={`Every load with a moisture is paid from its corrected bushels, with the moisture premium or discount and the ${Checkoff.getActiveConfig().assessmentName} shown on the settlement. Held loads stay off the grower check.`}
      />
      <CommoditySettlements commodity={DRY} />
      <PayoutCalendar commodity={DRY} />
    </div>
  )
}

function DryContracts() {
  const admin = D.useStore((st) => st.adminUnlocked)
  const { lines } = useHarvestLines(DRY)
  if (!admin) return <AdminOnly what="Dry Corn contracts" />
  return (
    <div className="page cass-page" data-dry-section="contracts">
      <DryCornContracts lines={lines} />
    </div>
  )
}

function DryExport() {
  return (
    <div data-dry-section="export">
      <CassExportPanel commodity={DRY} />
    </div>
  )
}

function DryPricing() {
  const admin = D.useStore((st) => st.adminUnlocked)
  if (!admin) return <AdminOnly what="The Dry Corn base moisture, shrink, and premium table" />
  return (
    <div className="page cass-page" data-dry-section="pricing">
      <DryCornSettings />
    </div>
  )
}

/**
 * What Dry Corn has beyond the Harvest Day load form: the full load list (scale
 * file import, per-load moisture and label, holds, contracts and delivery),
 * settlements, contracts, export, and pricing rules. Closed until the office
 * opens a section, so the top of the page matches High Moisture Corn.
 */
export function DryCornMore() {
  const [section, setSection] = useView('dryCornMore', '')
  const active = SECTIONS.some(([id]) => id === section) ? section : ''
  return (
    <div data-dry-more="1">
      <div className="page" style={{ paddingTop: 0, paddingBottom: 0 }}>
        <section className="panel panel-pad" aria-label="More for Dry Corn">
          <h2 className="section-title">More for Dry Corn</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            The load list with the scale file import, settlements, contracts, export, and the base moisture, shrink, and premium table. Click a section to open it, click it again to close it.
          </p>
          <div className="chips" role="tablist" aria-label="Dry Corn sections">
            {SECTIONS.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={active === id} data-dry-tab={id} className={`chip${active === id ? ' is-active' : ''}`} onClick={() => setSection(active === id ? '' : id)}>
                {label}
              </button>
            ))}
          </div>
        </section>
      </div>
      {active === 'loads' ? <CassScreen fixedCommodity={DRY} harvestDay openSection={setSection} /> : null}
      {active === 'settlements' ? <DrySettlements /> : null}
      {active === 'contracts' ? <DryContracts /> : null}
      {active === 'export' ? <DryExport /> : null}
      {active === 'pricing' ? <DryPricing /> : null}
    </div>
  )
}

const NOTES = {
  hmc: 'High Moisture Corn loads are entered below. Dry Corn uses the same form, on its own contracts and pricing.',
  [DRY]: 'Dry Corn loads are entered below, the same way as High Moisture Corn. The Dry Corn load list, settlements, contracts, export, and pricing rules are under More for Dry Corn at the bottom.',
}

/**
 * The Harvest Day tab. High Moisture Corn and Dry Corn show the same page: the
 * Needs grower / field list, then one load form (the HMC screen, given the
 * crop), so the office sees the same layout and steps for both. Dry Corn's own
 * records follow under More for Dry Corn.
 */
export function HarvestDayScreen({ Hmc }) {
  const [crop, setCrop] = useView('harvestDay', 'hmc')
  const active = crop === DRY ? DRY : 'hmc'
  const choices = [
    ['hmc', M.commodityLabel('hmc')],
    [DRY, M.commodityLabel(DRY)],
  ]
  return (
    <div data-cass-screen="harvest-day" data-harvest-day-crop={active}>
      <div style={{ padding: '16px 16px 0' }}>
        <CommodityBar note={NOTES[active]}>
          <div className="chips" role="tablist" aria-label="Harvest Day crop">
            {choices.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={active === id} data-harvest-day-crop-tab={id} className={`chip${active === id ? ' is-active' : ''}`} onClick={() => setCrop(id)}>
                {label}
              </button>
            ))}
          </div>
        </CommodityBar>
      </div>
      <HeldLoads key={`held-${active}`} commodity={active} />
      {Hmc ? <Hmc key={active} commodity={active} /> : null}
      {active === DRY ? <DryCornMore /> : null}
    </div>
  )
}
