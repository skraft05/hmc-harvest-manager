import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, programFor, M } from './store.js'
import { CommodityPicker, CommodityBar, Header, fmtTons, Empty } from './ui.jsx'

function statusText(row) {
  if (row.tone === 'over') return 'Over contract'
  if (row.tone === 'done') return 'Complete'
  if (row.tone === 'active') return 'In progress'
  if (isBushelRow(row.commodity)) return row.contractedBushels > 0 ? 'Not started' : 'No contract qty'
  return row.contractCount ? 'Not started' : 'No contract'
}

function isBushelRow(commodity) {
  return commodity === 'hmc' || M.isDryCorn(commodity)
}

function rowSummary(row) {
  if (isBushelRow(row.commodity)) {
    const acres = row.acres ? `${fmtTons(row.acres, 0)} ac` : ''
    const delivered = fmtTons(row.correctedBushels, 0)
    const contracted = row.contractedBushels > 0 ? fmtTons(row.contractedBushels, 0) : '—'
    const loads = `${row.loadCount} load${row.loadCount === 1 ? '' : 's'}`
    return [acres, `${delivered} / ${contracted} bu`, loads].filter(Boolean).join(' · ')
  }
  const acres = row.acres ? `${fmtTons(row.acres, 0)} ac contracted` : row.contractCount ? 'Acres not set' : 'No contract'
  const pay = `${fmtTons(row.payTons, 1)} pay tons`
  const wet = `${fmtTons(row.wetTons, 1)} wet tons`
  const loads = `${row.loadCount} load${row.loadCount === 1 ? '' : 's'}`
  return [acres, pay, wet, loads].join(' · ')
}

function hmcBushels(load) {
  return M.hmcLoadBushels(load, D.calculateLoad)
}

function openGrower(growerId, commodity) {
  const store = D.useStore.getState()
  if (store.setSelectedGrowerId) store.setSelectedGrowerId(growerId)
  updateCass((draft) => {
    draft.views = { ...(draft.views || {}), growers: commodity || 'hmc' }
  })
  if (store.setScreen) store.setScreen('growers')
}

export function DashboardScreen() {
  const [commodity, setCommodity] = R.useState('all')
  const growers = D.useStore((st) => st.growers) || []
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const hmcLoads = D.useStore((st) => st.loads) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const report = D.useStore((st) => st.lastSelfCheckReport)
  const cass = useCass()
  const linesByCommodity = R.useMemo(() => {
    const out = {}
    for (const id of M.CASS_SCREEN_IDS) {
      out[id] = M.presentHarvest({
        commodity: id,
        harvest: cass.harvests?.[id],
        program: programFor(cass, id),
        pricing: cass.pricing?.[id],
        contracts: cass.contracts,
        growers,
        fields: cass.fields,
        truckUnits,
        truckingCompanies,
        choppers: cass.choppers,
        pileScales: cass.pileScales,
        homeLocation: cass.homeLocation,
      }).lines
    }
    return out
  }, [cass, growers, truckUnits, truckingCompanies])
  const rows = R.useMemo(
    () =>
      M.growerProgress({
        growers,
        hmcContracts,
        hmcLoads,
        cassContracts: cass.contracts,
        linesByCommodity,
        commodity,
      }),
    [growers, hmcContracts, hmcLoads, cass.contracts, linesByCommodity, commodity],
  )
  const ids = commodity === 'all' ? M.CASS_SCREEN_COMMODITIES.map((item) => item.id) : [commodity]
  const stats = ids.map((id) => {
    if (id === 'hmc') {
      const contracts = hmcContracts.filter((contract) => contract && contract.active !== false)
      return {
        id,
        loads: hmcLoads.length,
        acres: contracts.reduce((sum, contract) => sum + (Number(contract.acres) || 0), 0),
        delivered: hmcLoads.reduce((sum, load) => sum + hmcBushels(load), 0),
        unit: 'bu',
        unassigned: hmcLoads.filter((load) => !load.growerId).length,
      }
    }
    const lines = linesByCommodity[id] || []
    const contracts = (cass.contracts || []).filter((contract) => contract && contract.commodity === id && contract.active !== false)
    if (M.isDryCorn(id)) {
      return {
        id,
        loads: lines.length,
        acres: contracts.reduce((sum, contract) => sum + (Number(contract.acres) || 0), 0),
        delivered: lines.reduce((sum, line) => sum + (Number(line.dryCorn?.correctedBushels) || 0), 0),
        unit: 'bu',
        unassigned: lines.filter((line) => !line.growerId).length,
      }
    }
    return {
      id,
      loads: lines.length,
      acres: contracts.reduce((sum, contract) => sum + M.silageContractAcres(contract), 0),
      delivered: lines.reduce((sum, line) => sum + (Number(line.payTons) || 0), 0),
      unit: 'pay t',
      unassigned: lines.filter((line) => !line.growerId).length,
    }
  })
  const unassigned = stats.reduce((sum, stat) => sum + stat.unassigned, 0)
  const groups = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (!last || last.growerId !== row.growerId) groups.push({ growerId: row.growerId, growerName: row.growerName, rows: [row] })
    else last.rows.push(row)
  }
  return (
    <div className="page cass-page" data-cass-screen="dashboard">
      <Header
        kicker="Season overview"
        title="Dashboard"
        lead="Grower progress for every commodity. All commodities are shown together until you pick one."
      />
      <CommodityBar note="High moisture corn progress is corrected bushels against the contract. Silage progress is contracted acres and delivered tons.">
        <CommodityPicker value={commodity} onChange={setCommodity} allowAll label="Commodity" />
      </CommodityBar>
      {report ? (
        <div className={`banner ${report.ok ? 'ok' : 'warn'}`} style={{ marginBottom: 16 }}>
          {report.ok ? 'App health OK.' : 'App health needs attention.'} Open Help → App health & self-repair to run the check.
        </div>
      ) : null}
      <section className="dash-season" aria-label="Season totals">
        {stats.map((stat) => {
          const growerCount = new Set(rows.filter((row) => row.commodity === stat.id).map((row) => row.growerId)).size
          return (
            <div key={stat.id} className="dash-season-stat">
              <span className="dash-season-label">{M.COMMODITIES.find((item) => item.id === stat.id)?.short || stat.id}</span>
              <strong>
                {growerCount} grower{growerCount === 1 ? '' : 's'}
                <span className="dash-season-sub">
                  {stat.loads} loads · {fmtTons(stat.acres, 0)} ac · {fmtTons(stat.delivered, isBushelRow(stat.id) ? 0 : 1)} {stat.unit}
                </span>
              </strong>
            </div>
          )
        })}
      </section>
      {unassigned ? (
        <p className="banner warn">
          {unassigned} load{unassigned === 1 ? '' : 's'} {unassigned === 1 ? 'is' : 'are'} not on a grower profile yet. Open CASS or Scale import and complete the flagged profiles.
        </p>
      ) : null}
      {groups.length ? (
        <section className="dash-list" aria-label="Grower progress">
          {groups.map((group) => (
            <article key={group.growerId} className="dash-row">
              <button type="button" className="dash-row-main" onClick={() => openGrower(group.growerId, commodity === 'all' ? group.rows[0].commodity : commodity)}>
                <header className="dash-row-head">
                  <h2 className="dash-grower-name">{group.growerName}</h2>
                </header>
                {group.rows.map((row) => {
                  const width = row.progress == null ? 0 : Math.min(Math.max(row.progress, 0) * 100, 100)
                  return (
                    <div key={row.commodity} className="dash-commodity-line">
                      <p className="dash-contract-line">
                        <strong>{M.commodityLabel(row.commodity)}</strong>
                        {' · '}
                        {rowSummary(row)}
                      </p>
                      <div className="dash-progress-labels">
                        <span className={`dash-status tone-${row.tone}`}>{statusText(row)}</span>
                        {row.progress != null ? <strong className={`dash-pct tone-${row.tone}`}>{Math.round(row.progress * 100)}%</strong> : null}
                      </div>
                      {row.progress != null ? (
                        <div className="progress-track" role="progressbar" aria-label={`${group.growerName} ${M.commodityLabel(row.commodity)}`} aria-valuenow={Math.round(width)} aria-valuemin={0} aria-valuemax={100}>
                          <div className={`progress-fill tone-${row.tone}`} style={{ width: `${width}%` }} />
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </button>
            </article>
          ))}
        </section>
      ) : (
        <Empty>No grower progress yet for this view. Add a contract or import scale loads.</Empty>
      )}
    </div>
  )
}
