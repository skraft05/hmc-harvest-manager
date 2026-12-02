import { h, Fragment } from './react.js'
import { D } from './deps.js'
import { useCass, M } from './store.js'
import { CommodityPicker, CommodityBar, Header, Empty } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'
import { ContractPage } from './contractPage.jsx'
import { DryCornContracts } from './dryCornContracts.jsx'
import { ProfileFlags } from './haulers.jsx'
import { GroundWatch } from './fieldGround.jsx'

function AllCommodities() {
  const s = useCass()
  const growers = D.useStore((st) => st.growers)
  const hmcContracts = D.useStore((st) => st.contracts)
  const setScreen = D.useStore((st) => st.setScreen)
  const rows = growers.map((g) => {
    const counts = { hmc: hmcContracts.filter((c) => c.growerId === g.id).length }
    for (const id of M.CASS_IDS) counts[id] = s.contracts.filter((c) => c.growerId === g.id && c.commodity === id).length
    return { grower: g, counts }
  })
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">Contracts by commodity</h2>
      <p className="muted">One grower can hold any number of contracts on any commodity. Pick a commodity above to add or edit its contracts.</p>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Grower</th>
              {M.COMMODITIES.map((c) => (
                <th key={c.id}>{c.short}</th>
              ))}
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ grower, counts }) => (
              <tr key={grower.id}>
                <td>
                  {grower.name}
                  {grower.active === false ? <span className="muted"> (inactive)</span> : null}
                </td>
                {M.COMMODITIES.map((c) => (
                  <td key={c.id}>{counts[c.id] || '—'}</td>
                ))}
                <td>{Object.values(counts).reduce((a, b) => a + b, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length ? <Empty>No growers yet. Add growers on the HMC view or on any commodity.</Empty> : null}
      </div>
      <button type="button" className="btn btn-secondary" onClick={() => setScreen('cass')} style={{ marginTop: 12 }}>
        Open CASS
      </button>
    </section>
  )
}

function SilageContracts({ commodity }) {
  const { lines } = useHarvestLines(commodity)
  if (M.isDryCorn(commodity)) return <DryCornContracts lines={lines} />
  return <ContractPage commodity={commodity} lines={lines} />
}

export function GrowersScreen({ Hmc }) {
  const [commodity, setCommodity] = useView('growers', 'hmc')
  return (
    <div className="page cass-page">
      <CommodityBar
        note={
          commodity === 'hmc'
            ? 'HMC growers and contracts below. The same growers can have contracts on every commodity.'
            : commodity === 'all'
              ? 'Every grower with the contracts they hold on each commodity.'
              : `${M.commodityLabel(commodity)} contracts. The contract decides the commodity and the price.`
        }
      >
        <CommodityPicker value={commodity} onChange={setCommodity} allowAll label="Contracts for commodity" />
      </CommodityBar>
      <ProfileFlags kinds={['grower']} />
      <GroundWatch />
      {commodity === 'hmc' ? (
        Hmc ? <Hmc /> : null
      ) : commodity === 'all' ? (
        <Fragment>
          <Header kicker="Grower & contract" title="Growers — all commodities" />
          <AllCommodities />
        </Fragment>
      ) : (
        M.isDryCorn(commodity) ? (
          <SilageContracts commodity={commodity} />
        ) : (
          <Fragment>
            <Header kicker="Grower & contract" title={`Growers — ${M.commodityLabel(commodity)}`} lead="Same contract page as HMC: writer, field map, pricing options, import, and the full Word contract." />
            <SilageContracts commodity={commodity} />
          </Fragment>
        )
      )}
    </div>
  )
}
