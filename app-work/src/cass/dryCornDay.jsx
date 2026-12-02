import { h, Fragment, R } from './react.js'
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

const DRY = 'dry_corn'

const SECTIONS = [
  ['loads', 'Loads'],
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
        lead="Every load with a moisture is paid from its corrected bushels, with the moisture premium or discount and the Colorado Corn Assessment shown on the settlement. Held loads stay off the grower check."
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
 * Dry Corn on the Harvest Day screen: the load list, hand entry, scale import,
 * sample station, settlements, contracts, export, and pricing rules for the
 * Dry Corn commodity. The loads live in the same CASS book as before.
 */
export function DryCornDay() {
  const [section, setSection] = useView('dryCornDay', 'loads')
  const active = SECTIONS.some(([id]) => id === section) ? section : 'loads'
  return (
    <div data-harvest-day="dry_corn">
      <div className="page cass-page" style={{ paddingBottom: 0 }}>
        <CommodityBar note="Dry Corn is paid on corrected bushels with a moisture premium or discount per bushel. Everything for it is on this screen.">
          <div className="chips" role="tablist" aria-label="Dry Corn sections">
            {SECTIONS.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={active === id} data-dry-tab={id} className={`chip${active === id ? ' is-active' : ''}`} onClick={() => setSection(id)}>
                {label}
              </button>
            ))}
          </div>
        </CommodityBar>
      </div>
      {active === 'loads' ? <CassScreen fixedCommodity={DRY} openSection={setSection} /> : null}
      {active === 'settlements' ? <DrySettlements /> : null}
      {active === 'contracts' ? <DryContracts /> : null}
      {active === 'export' ? <DryExport /> : null}
      {active === 'pricing' ? <DryPricing /> : null}
    </div>
  )
}

/**
 * The Harvest Day tab. High Moisture Corn stays exactly as it was; Dry Corn is
 * the second choice at the top.
 */
export function HarvestDayScreen({ Hmc }) {
  const [crop, setCrop] = useView('harvestDay', 'hmc')
  const dry = crop === DRY
  const choices = [
    ['hmc', M.commodityLabel('hmc')],
    [DRY, M.commodityLabel(DRY)],
  ]
  return (
    <div data-cass-screen="harvest-day" data-harvest-day-crop={dry ? DRY : 'hmc'}>
      <div className={dry ? 'page cass-page' : ''} style={dry ? { paddingBottom: 0 } : { padding: '16px 16px 0' }}>
        <CommodityBar note={dry ? undefined : 'High moisture corn loads are entered below, as before. Dry Corn has its own loads, sample station, settlements, and pricing.'}>
          <div className="chips" role="tablist" aria-label="Harvest Day crop">
            {choices.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={crop === id || (id === 'hmc' && !dry)} data-harvest-day-crop-tab={id} className={`chip${(id === DRY) === dry ? ' is-active' : ''}`} onClick={() => setCrop(id)}>
                {label}
              </button>
            ))}
          </div>
        </CommodityBar>
      </div>
      {dry ? <DryCornDay /> : <HeldLoads commodity="hmc" />}
      {dry ? null : Hmc ? <Hmc /> : null}
    </div>
  )
}
