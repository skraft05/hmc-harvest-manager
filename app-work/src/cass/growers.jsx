import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { CommodityPicker, CommodityBar, Header, fmtMoney, fmtTons, Num, Text, Empty, today } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'

function blankContract(growerId, commodity, count) {
  return {
    id: newId('sc'),
    growerId,
    commodity,
    name: `${M.commodityLabel(commodity)} — Contract ${count + 1}`,
    harvestYear: String(new Date().getFullYear()),
    pricePerPayTon: 0,
    acres: 0,
    contractedTons: 0,
    scaleNames: '',
    payoutDueDate: '',
    notes: '',
    active: true,
    createdAt: today(),
  }
}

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

function ContractCard({ contract, lines }) {
  const set = (key, value) =>
    updateCass((d) => {
      const c = d.contracts.find((x) => x.id === contract.id)
      if (c) c[key] = value
    })
  const mine = lines.filter((l) => l.contractId === contract.id)
  const totals = M.summarize(mine)
  const [confirming, setConfirming] = R.useState(false)
  return (
    <section className={`panel panel-pad cass-contract${contract.active === false ? ' is-inactive' : ''}`}>
      <div className="field-grid cols-4">
        <Text label="Contract name" value={contract.name} onChange={(v) => set('name', v)} />
        <Text label="Harvest year" value={contract.harvestYear} onChange={(v) => set('harvestYear', v)} />
        <Num label="Price $ / pay ton" value={contract.pricePerPayTon} onChange={(v) => set('pricePerPayTon', v)} hint="0 uses the Pricing Rules default." />
        <Num label="Acres" step="0.1" value={contract.acres} onChange={(v) => set('acres', v)} />
        <Num label="Contracted tons (estimate)" step="1" value={contract.contractedTons} onChange={(v) => set('contractedTons', v)} />
        <Text label="Payout due date" type="date" value={contract.payoutDueDate} onChange={(v) => set('payoutDueDate', v)} />
        <div className="field" style={{ gridColumn: 'span 2' }}>
          <label>Scale customer names (comma separated)</label>
          <input value={contract.scaleNames || ''} placeholder="e.g. Hoogland 3T, Hoogland Q Farm" onChange={(e) => set('scaleNames', e.target.value)} />
          <p className="muted cass-hint">Loads whose scale customer matches go to this contract. Blank matches on the grower name.</p>
        </div>
        <div className="field" style={{ gridColumn: '1 / -1' }}>
          <label>Notes / special terms</label>
          <textarea rows={2} value={contract.notes || ''} onChange={(e) => set('notes', e.target.value)} />
        </div>
      </div>
      <p className="muted" style={{ marginBottom: 0 }}>
        Delivered: {totals.loads} loads · {fmtTons(totals.wetTons)} wet · {fmtTons(totals.payTons)} pay tons · {fmtMoney(totals.growerOnCheck)} on check
        {totals.growerHeld ? ` · ${fmtMoney(totals.growerHeld)} held` : ''}
        {M.num(contract.contractedTons) > 0 ? ` · ${Math.round((totals.payTons / M.num(contract.contractedTons)) * 100)}% of contracted tons` : ''}
      </p>
      <div className="btn-row">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => set('active', contract.active === false)}>
          {contract.active === false ? 'Reactivate' : 'Mark inactive'}
        </button>
        {confirming ? (
          <Fragment>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() =>
                updateCass((d) => {
                  d.contracts = d.contracts.filter((c) => c.id !== contract.id)
                  for (const id of M.CASS_IDS) {
                    for (const a of Object.values(d.harvests[id].assign)) if (a.contractId === contract.id) a.contractId = ''
                  }
                })
              }
            >
              Delete contract
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)}>
              Keep it
            </button>
          </Fragment>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(true)}>
            Delete…
          </button>
        )}
      </div>
    </section>
  )
}

function CommodityContracts({ commodity }) {
  const s = useCass()
  const growers = D.useStore((st) => st.growers)
  const addGrower = D.useStore((st) => st.addGrower)
  const { lines } = useHarvestLines(commodity)
  const [selected, setSelected] = R.useState('')
  const [newName, setNewName] = R.useState('')
  const [showInactive, setShowInactive] = R.useState(false)
  const list = growers.filter((g) => showInactive || g.active !== false)
  const growerId = selected && growers.some((g) => g.id === selected) ? selected : list[0]?.id || ''
  const grower = growers.find((g) => g.id === growerId)
  const contracts = s.contracts.filter((c) => c.growerId === growerId && c.commodity === commodity)
  const unassigned = lines.filter((l) => !l.contractId)
  const unassignedCustomers = [...new Set(unassigned.map((l) => l.customer))]

  function add() {
    const name = newName.trim()
    if (!name || !D.newGrower) return
    const g = D.newGrower(name)
    addGrower(g)
    updateCass((d) => {
      d.contracts.push(blankContract(g.id, commodity, 0))
    })
    setSelected(g.id)
    setNewName('')
  }

  return (
    <div className="split-layout grower-workspace">
      <section className="panel">
        <div className="panel-pad" style={{ borderBottom: '1px solid var(--line)' }}>
          <div className="field-grid cols-2" style={{ alignItems: 'end' }}>
            <Text label="Add grower" value={newName} onChange={setNewName} placeholder="Farm or grower name" />
            <button type="button" className="btn btn-primary" disabled={!newName.trim()} onClick={add}>
              Add
            </button>
          </div>
          <label className="check-row" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive growers
          </label>
        </div>
        <div>
          {list.map((g) => {
            const count = s.contracts.filter((c) => c.growerId === g.id && c.commodity === commodity).length
            return (
              <button key={g.id} type="button" className={`list-item${g.id === growerId ? ' is-active' : ''}`} onClick={() => setSelected(g.id)}>
                <div className="list-title">{g.name}</div>
                <div className="list-meta">
                  {count} {M.commodityLabel(commodity).toLowerCase()} contract{count === 1 ? '' : 's'}
                </div>
              </button>
            )
          })}
          {!list.length ? <Empty>No growers yet.</Empty> : null}
        </div>
      </section>
      <div className="stack">
        {grower ? (
          <Fragment>
            <section className="panel panel-pad">
              <h2 className="section-title" style={{ marginTop: 0 }}>
                {grower.name} — {M.commodityLabel(commodity)}
              </h2>
              <p className="muted">
                Grower address, phone, and email are edited on the HMC view of this screen and are shared by every commodity. Settlement sheets use them.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  updateCass((d) => {
                    d.contracts.push(blankContract(grower.id, commodity, contracts.length))
                  })
                }
              >
                Add {M.commodityLabel(commodity).toLowerCase()} contract
              </button>
            </section>
            {contracts.map((c) => (
              <ContractCard key={c.id} contract={c} lines={lines} />
            ))}
            {!contracts.length ? <Empty>No {M.commodityLabel(commodity).toLowerCase()} contracts for this grower yet.</Empty> : null}
          </Fragment>
        ) : null}
        {unassignedCustomers.length ? (
          <section className="panel panel-pad">
            <h2 className="section-title" style={{ marginTop: 0 }}>Scale customers without a contract</h2>
            <p className="muted">
              {unassigned.length} {M.commodityLabel(commodity).toLowerCase()} loads on CASS do not match a contract. Add the scale name to a contract above, or pick the contract on the load.
            </p>
            <p className="muted">{unassignedCustomers.slice(0, 40).join(' · ')}</p>
          </section>
        ) : null}
      </div>
    </div>
  )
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
      {commodity === 'hmc' ? (
        Hmc ? <Hmc /> : null
      ) : commodity === 'all' ? (
        <Fragment>
          <Header kicker="Grower & contract" title="Growers — all commodities" />
          <AllCommodities />
        </Fragment>
      ) : (
        <Fragment>
          <Header kicker="Grower & contract" title={`Growers — ${M.commodityLabel(commodity)}`} lead="Unlimited contracts per grower. Each contract sets its commodity, price, and the scale names that deliver on it." />
          <CommodityContracts commodity={commodity} />
        </Fragment>
      )}
    </div>
  )
}
