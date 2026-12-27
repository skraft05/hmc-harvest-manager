import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, newId, M } from './store.js'
import { Header, Empty, Text, Num } from './ui.jsx'
import Entry from './harvestDayEntry.cjs'

const priceText = (contract) => (Number(contract.pricePerBu) > 0 ? `$${Number(contract.pricePerBu).toFixed(2)} / bu` : 'the Pricing rules default price')

/** Turn a Dry Corn contract off or on, here and on the Growers screen. Returns what to tell the person. */
export function toggleDryContract(contract, growers) {
  const active = contract.active === false
  let kept = 0
  updateCass((draft) => {
    kept = Entry.setContractActive(draft, growers, contract.id, active)
  })
  if (active) return `${contract.name} is on again. New loads can go to it.`
  const loads = kept ? ` The ${kept} load${kept === 1 ? '' : 's'} already on it stay${kept === 1 ? 's' : ''} at ${priceText(contract)}.` : ''
  return `${contract.name} is off, so new loads do not go to it.${loads}`
}

/**
 * Dry Corn contracts: the price per bushel, contracted bushels, scale names,
 * payout date or payout months, and where it sits in the grower's priority
 * order. The full contract writer and Word form stay with silage and
 * HMC; Dry Corn pay only reads these few numbers.
 */
export function DryCornContracts({ lines }) {
  const growers = D.useStore((state) => state.growers) || []
  const addGrower = D.useStore((state) => state.addGrower)
  const book = useCass()
  const contracts = (book.contracts || []).filter((row) => row.commodity === 'dry_corn')
  const [selectedGrower, setSelectedGrower] = R.useState('')
  const [selectedContract, setSelectedContract] = R.useState('')
  const [newName, setNewName] = R.useState('')
  const [showInactive, setShowInactive] = R.useState(false)
  const [note, setNote] = R.useState(null)
  const list = growers.filter((grower) => showInactive || grower.active !== false)
  const growerId = selectedGrower && list.some((grower) => grower.id === selectedGrower) ? selectedGrower : list[0]?.id || ''
  const grower = growers.find((item) => item.id === growerId)
  const mine = contracts.filter((contract) => contract.growerId === growerId)
  const contractId = selectedContract && mine.some((contract) => contract.id === selectedContract) ? selectedContract : mine[0]?.id || ''
  const contract = mine.find((item) => item.id === contractId)
  const patch = (changes) =>
    updateCass((draft) => {
      const row = draft.contracts.find((item) => item.id === contractId)
      if (row) Object.assign(row, changes)
    })

  function addContract(forGrower) {
    const row = M.DC.blankContract(forGrower.id, contracts.filter((item) => item.growerId === forGrower.id).length, newId('dc'))
    updateCass((draft) => {
      draft.contracts.push(row)
    })
    setSelectedGrower(forGrower.id)
    setSelectedContract(row.id)
  }
  function addGrowerAndContract() {
    const name = newName.trim()
    if (!name || !D.newGrower) return
    const created = D.newGrower(name)
    addGrower(created)
    addContract(created)
    setNewName('')
  }
  function removeContract() {
    const tickets = Entry.loadsOnContract(book, growers, contractId)
    if (tickets.length) {
      const names = `${tickets.slice(0, 8).join(', ')}${tickets.length > 8 ? ` and ${tickets.length - 8} more` : ''}`
      setNote({ id: contractId, warn: true, text: `${contract.name} was not deleted: ${tickets.length} load${tickets.length === 1 ? ' is' : 's are'} on it (ticket${tickets.length === 1 ? '' : 's'} ${names}) and would lose ${priceText(contract)}. ${contract.active === false ? 'It is already off, so new loads do not go to it and these keep their price. To delete it, move the loads to another contract first.' : 'Use Deactivate contract to stop new loads and keep the price, or move the loads to another contract first.'}` })
      return
    }
    if (!window.confirm(`Delete ${contract.name} for ${grower.name}? No loads are on it. This cannot be undone.`)) return
    setNote(null)
    updateCass((draft) => {
      draft.contracts = draft.contracts.filter((item) => item.id !== contractId)
    })
    setSelectedContract('')
  }
  const rows = contract?.tranches || []
  const filled = M.Alloc.filledByContract(lines || [])
  const ranked = M.Alloc.rankContracts(contracts, growerId)
  const rank = contract ? ranked.findIndex((item) => item.id === contract.id) + 1 : 0
  const delivered = contract ? filled.get(contract.id) || 0 : 0
  const amount = contract ? Number(contract.contractedBushels) || 0 : 0
  const problem = contract ? M.Alloc.scheduleProblem(contract) : ''
  const setRows = (next) => patch({ tranches: next })
  const newMonth = () => ({ id: newId('pm'), label: '', percentOfTons: rows.length ? 0 : 1, payoutDueDate: '' })
  const unmatched = [...new Set((lines || []).filter((line) => !line.contractId).map((line) => line.customer))]

  return (
    <Fragment>
      <Header kicker="Grower & contract" title="Growers — Dry Corn" lead="A Dry Corn contract sets the price per bushel and the contracted bushels. The moisture, shrink, and premium table are company-wide on Pricing rules." />
      <div className="split-layout grower-workspace" data-dry-corn-contracts="1">
        <section className="panel">
          <div className="panel-pad" style={{ borderBottom: '1px solid var(--line)' }}>
            <div className="field-grid cols-2" style={{ alignItems: 'end' }}>
              <Text label="Add grower" value={newName} onChange={setNewName} placeholder="Farm or grower name" />
              <button type="button" className="btn btn-primary" disabled={!newName.trim()} onClick={addGrowerAndContract}>Add</button>
            </div>
            <label className="check-row" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} /> Show inactive growers
            </label>
          </div>
          <div>
            {list.map((item) => {
              const count = contracts.filter((row) => row.growerId === item.id).length
              return (
                <button key={item.id} type="button" className={`list-item${item.id === growerId ? ' is-active' : ''}`} onClick={() => { setSelectedGrower(item.id); setSelectedContract('') }}>
                  <div className="list-title">{item.name}</div>
                  <div className="list-meta">{count} contract{count === 1 ? '' : 's'}</div>
                </button>
              )
            })}
            {!list.length ? <Empty>No growers yet.</Empty> : null}
          </div>
        </section>
        <div className="stack">
          {grower && contract ? (
            <Fragment>
              <section className="panel panel-pad">
                <h2 className="section-title">Contracts for {grower.name}</h2>
                <div className="btn-row" style={{ marginTop: 0 }}>
                  {mine.map((item) => (
                    <button key={item.id} type="button" className={`btn ${item.id === contract.id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSelectedContract(item.id)}>
                      {item.name}{item.active === false ? ' (inactive)' : ''}
                    </button>
                  ))}
                  <button type="button" className="btn btn-secondary" onClick={() => addContract(grower)}>+ Add contract</button>
                  <button type="button" className="btn btn-secondary" onClick={() => setNote({ id: contractId, text: toggleDryContract(contract, growers) })}>
                    {contract.active === false ? 'Activate contract' : 'Deactivate contract'}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={removeContract}>Delete contract</button>
                </div>
                {note && note.id === contract.id ? <p className={`banner ${note.warn ? 'warn' : 'ok'}`} role="status" data-dry-contract-note="1">{note.text}</p> : null}
              </section>
              <section className="panel panel-pad">
                <h2 className="section-title">Dry Corn contract</h2>
                <div className="field-grid cols-4">
                  <Text label="Contract name" value={contract.name} onChange={(value) => patch({ name: value })} />
                  <Text label="Harvest year" value={contract.harvestYear} onChange={(value) => patch({ harvestYear: value })} />
                  <Text label="Contract date" type="date" value={contract.contractDate} onChange={(value) => patch({ contractDate: value })} />
                  <Text label="Payout due date" type="date" value={contract.payoutDueDate} onChange={(value) => patch({ payoutDueDate: value })} />
                  <Num label="Price $ / bu" step="0.01" value={contract.pricePerBu} onChange={(value) => patch({ pricePerBu: value })} hint="0 uses the Pricing rules default." />
                  <Num label="Contracted bushels" step="1" value={contract.contractedBushels} onChange={(value) => patch({ contractedBushels: value })} />
                  <Num label="Acres" step="0.1" value={contract.acres} onChange={(value) => patch({ acres: value })} />
                  <Text label="Scale names (comma separated)" value={contract.scaleNames} onChange={(value) => patch({ scaleNames: value })} placeholder="Names the scale prints for this grower" />
                </div>
                <p className="muted" data-contract-priority="1" style={{ marginTop: 8 }}>
                  {rank ? `Priority ${rank} of ${ranked.length} for ${grower.name} (earlier contract date first). ` : 'Not in the priority order (inactive, or live is off). '}
                  {amount > 0 ? `${delivered.toLocaleString('en-US', { maximumFractionDigits: 1 })} of ${amount.toLocaleString('en-US')} corrected bushels delivered; ${Math.max(0, amount - delivered).toLocaleString('en-US', { maximumFractionDigits: 1 })} to go before new loads roll to the next contract.` : 'No contracted bushels, so this contract never fills: set an amount to let later loads roll to the next contract.'}
                </p>
                <h3 className="section-title" style={{ fontSize: '1.05rem', marginTop: 16 }}>Payout months</h3>
                <p className="muted">Leave empty to pay everything on the Payout due date above. With months listed, every load is divided across them in these percentages, to the cent.</p>
                {rows.map((row, index) => (
                  <div key={row.id || index} className="field-grid cols-4" data-payout-month={index} style={{ alignItems: 'end' }}>
                    <Text label={`Payout month ${index + 1} date`} type="date" value={row.payoutDueDate || ''} onChange={(value) => setRows(rows.map((item, at) => (at === index ? { ...item, payoutDueDate: value } : item)))} />
                    <Num label="Percent of each load" step="1" value={Math.round((Number(row.percentOfTons) || 0) * 10000) / 100} onChange={(value) => setRows(rows.map((item, at) => (at === index ? { ...item, percentOfTons: (Number(value) || 0) / 100 } : item)))} />
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRows(rows.filter((_, at) => at !== index))}>Remove month</button>
                  </div>
                ))}
                {problem ? <p className="banner warn" data-payout-problem="1">{problem}</p> : null}
                <div className="btn-row">
                  <button type="button" className="btn btn-secondary btn-sm" data-add-payout-month="1" onClick={() => setRows([...rows, newMonth()])}>+ Add payout month</button>
                </div>
                <div className="field" style={{ marginTop: 12 }}>
                  <label>Notes</label>
                  <textarea rows={3} value={contract.notes || ''} onChange={(event) => patch({ notes: event.target.value })} />
                </div>
              </section>
            </Fragment>
          ) : grower ? (
            <section className="panel panel-pad">
              <h2 className="section-title">{grower.name}</h2>
              <p className="muted">No Dry Corn contract for this grower yet.</p>
              <button type="button" className="btn btn-primary" onClick={() => addContract(grower)}>+ Add contract</button>
            </section>
          ) : (
            <Empty>Select or add a grower to enter their Dry Corn contract.</Empty>
          )}
          {unmatched.length ? (
            <section className="panel panel-pad">
              <h2 className="section-title">Scale customers without a contract</h2>
              <p className="muted">{unmatched.join(' · ')}. Add the scale name to a contract above, or pick the contract on the load in the Loads view.</p>
            </section>
          ) : null}
        </div>
      </div>
    </Fragment>
  )
}
