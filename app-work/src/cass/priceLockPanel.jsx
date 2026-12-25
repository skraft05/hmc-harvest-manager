import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { today, fmtDate } from './ui.jsx'
import PriceLock from './priceLock.cjs'
import HmcRules from './hmcRules.cjs'
import { changeContract } from './priceLockStore.js'

const SOURCES = {
  paper: 'Signed paper',
  kept: 'Already on the contract',
  months: 'Average of the locked months',
  edited: 'Changed by admin',
}

const dayText = (day) => (day ? fmtDate(`${String(day).slice(0, 10)}T12:00:00`) : '')
const price = (value) => `$${PriceLock.priceText(value)}`

/** Prices typed on an unsigned offer, by the month they are for: { ZCZ26: [4.5] }. */
function typedPrices(contract) {
  const out = {}
  const probe = { ...contract, priceLock: { status: 'signed', months: {} } }
  for (const tranche of contract.tranches || []) {
    if (tranche.option === 'opt7_set_offer' || tranche.cmeSource === 'auto' || !(Number(tranche.cmePrice) > 0)) continue
    const { key } = PriceLock.lockedFor(probe, tranche)
    if (key) out[key] = [...new Set([...(out[key] || []), Number(tranche.cmePrice)])]
  }
  return out
}

function SignForm({ contract, fetchQuotes, onDone }) {
  const [signedOn, setSignedOn] = R.useState(today())
  const [usePaper, setUsePaper] = R.useState(false)
  const [picks, setPicks] = R.useState({})
  const [limit, setLimit] = R.useState('')
  const [busy, setBusy] = R.useState(false)
  const [error, setError] = R.useState('')
  const typed = Object.entries(typedPrices(contract))
  const isToday = signedOn === today()
  const fromBoard = isToday && !usePaper
  const undecided = typed.some(([key]) => !picks[key])

  async function sign() {
    setBusy(true)
    setError('')
    try {
      const quotes = fromBoard ? await fetchQuotes(PriceLock.monthSpecs(contract)) : {}
      const paper = Object.fromEntries(Object.entries(picks).filter(([, value]) => Number(value) > 0))
      changeContract(contract.id, (current) => PriceLock.signContract(current, { signedOn, quotes, paper, usePaper, lightLimit: limit }))
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark the contract signed.')
      setBusy(false)
    }
  }

  return (
    <div data-price-lock-sign="1" style={{ marginTop: 12 }}>
      <div className="field-grid cols-3" style={{ alignItems: 'end' }}>
        <div className="field">
          <label htmlFor="priceLockDate">Date signed</label>
          <input id="priceLockDate" type="date" max={today()} value={signedOn} onChange={(event) => setSignedOn(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="lightLimitPick">Exhibit B light corn limit on the signed paper</label>
          <select id="lightLimitPick" value={limit || PriceLock.lightLimitOn(signedOn)} onChange={(event) => setLimit(event.target.value)}>
            <option value="54">54 lb/bu</option>
            <option value="52">52 lb/bu (older paper)</option>
          </select>
        </div>
        {typed.map(([key, values]) => (
          <div className="field" key={key}>
            <label htmlFor={`priceLockPick-${key}`}>{PriceLock.describeKey(contract, key)}: price on the signed paper</label>
            <select id={`priceLockPick-${key}`} value={picks[key] || ''} onChange={(event) => setPicks({ ...picks, [key]: event.target.value })}>
              <option value="">Choose…</option>
              {values.map((value) => (
                <option key={value} value={value}>
                  {price(value)} (typed on this contract)
                </option>
              ))}
              <option value="other">{fromBoard ? "Today's board price" : 'Another price, I will enter it next'}</option>
            </select>
          </div>
        ))}
      </div>
      {isToday ? (
        <label className="check-row">
          <input type="checkbox" checked={usePaper} onChange={(event) => setUsePaper(event.target.checked)} />
          The signed paper was printed with different prices; I will enter them
        </label>
      ) : null}
      <p className="muted" style={{ marginBottom: 0 }}>
        {fromBoard
          ? "Locks today's board price for every pricing month that has one."
          : 'The board price from that day is not on file, so you will be asked for the prices on the signed paper.'}
      </p>
      {error ? <div className="banner warn">{error}</div> : null}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={busy || !signedOn || undecided} onClick={() => void sign()} data-price-lock-confirm="1">
          {busy ? 'Reading the board…' : fromBoard ? 'Mark signed and lock prices' : 'Mark signed'}
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function PaperPrice({ contract, itemKey, needed }) {
  const [value, setValue] = R.useState('')
  const [error, setError] = R.useState('')
  function save() {
    try {
      changeContract(contract.id, (current) => PriceLock.enterPaperPrice(current, itemKey, value))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the price.')
    }
  }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }} data-paper-price={itemKey}>
      <span className="field" style={{ margin: 0, width: 140 }}>
        <input
          type="number"
          step="0.0001"
          min="0"
          value={value}
          placeholder="$/bu"
          aria-label={`${PriceLock.describeKey(contract, itemKey)} price on the signed paper`}
          onChange={(event) => setValue(event.target.value)}
        />
      </span>
      <button type="button" className={`btn btn-sm ${needed ? 'btn-primary' : 'btn-secondary'}`} disabled={!(Number(value) > 0)} onClick={save}>
        Lock price
      </button>
      {error ? <span style={{ color: 'var(--warn)' }}>{error}</span> : null}
    </div>
  )
}

/** The deliberate edit: a new price, or taking back "signed". Both need admin and a reason. */
function ReasonForm({ label, withPrice, needReason = true, onSave, onCancel }) {
  const [value, setValue] = R.useState('')
  const [reason, setReason] = R.useState('')
  const [error, setError] = R.useState('')
  function save() {
    try {
      onSave({ price: value, reason })
      onCancel()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the change.')
    }
  }
  return (
    <div className="field-grid cols-3" style={{ alignItems: 'end', marginTop: 12 }} data-price-lock-change="1">
      {withPrice ? (
        <div className="field">
          <label htmlFor="priceLockNew">{label}: new price $/bu</label>
          <input id="priceLockNew" type="number" step="0.0001" min="0" value={value} onChange={(event) => setValue(event.target.value)} />
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="priceLockReason">{withPrice ? 'Reason' : `${label}: reason`}</label>
        <input id="priceLockReason" value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={(needReason && !reason.trim()) || (withPrice && !(Number(value) > 0))} onClick={save}>
          Save change
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error ? <div className="banner warn">{error}</div> : null}
    </div>
  )
}

function SignedPanel({ contract }) {
  const admin = D.useStore((st) => st.adminUnlocked)
  const [editing, setEditing] = R.useState('')
  const lock = contract.priceLock
  const missing = PriceLock.missingKeys(contract)
  const months = lock.months || {}
  const usesAverage = (contract.tranches || []).some((tranche) => tranche.option === 'opt6_average')
  const average = usesAverage ? PriceLock.lockedFor({ ...contract, priceLock: { ...lock, rows: {} } }, { id: '', option: 'opt6_average' }) : null
  const rows = [
    ...PriceLock.monthSpecs(contract).map((spec) => ({ key: spec.symbol, name: PriceLock.describeKey(contract, spec.symbol), symbol: spec.symbol, entry: months[spec.symbol] })),
    ...(average ? [{ key: PriceLock.AVERAGE, name: 'Average Sept–July', symbol: '', entry: average.price > 0 ? average : null }] : []),
    ...(contract.tranches || [])
      .filter((tranche) => (lock.rows || {})[tranche.id] && lock.rows[tranche.id].option === tranche.option)
      .map((tranche) => ({ key: `row:${tranche.id}`, name: PriceLock.describeKey(contract, `row:${tranche.id}`), symbol: '', entry: lock.rows[tranche.id] })),
  ]
  const free = lock.inferred && !lock.rev
  const prices = (lock.history || []).filter((item) => item.key || item.what !== 'Marked signed')

  return (
    <section data-price-lock="signed">
      <div className={`banner ${missing.length ? 'warn' : 'ok'}`} style={{ marginBottom: 12 }}>
        <strong>{lock.signedOn ? `Signed ${dayText(lock.signedOn)}.` : 'Signed, date not on file.'}</strong>{' '}
        {missing.length
          ? `Enter the price on the signed paper for ${missing.map((key) => PriceLock.describeKey(contract, key)).join(', ')}. Unpaid loads on this contract are held until then.`
          : 'Prices are locked. The board no longer changes this contract.'}
      </div>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Pricing month</th>
              <th>Locked price</th>
              <th>From</th>
              <th>Locked on</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} data-locked-month={row.key}>
                <td>
                  {row.name}
                  {row.symbol ? <span className="muted"> {row.symbol}</span> : null}
                </td>
                {row.entry ? (
                  <Fragment>
                    <td>
                      <strong>{price(row.entry.price)}</strong>
                    </td>
                    <td>
                      {SOURCES[row.entry.source] || row.entry.provider}
                    </td>
                    <td>{fmtDate(row.entry.lockedAt)}</td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" disabled={!admin} title={admin ? '' : 'Unlock admin to change a locked price'} onClick={() => setEditing(row.key)}>
                        Change
                      </button>
                    </td>
                  </Fragment>
                ) : (
                  <td colSpan={4}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                      {missing.includes(row.key) ? <strong style={{ color: 'var(--warn)' }}>Price on the signed paper?</strong> : <span className="muted">Not locked. Enter it only if it is on the signed paper.</span>}
                      <PaperPrice contract={contract} itemKey={row.key} needed={missing.includes(row.key)} />
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }} data-light-limit={HmcRules.hmcRuleLightLimit(contract)}>
        <span>
          Exhibit B light corn limit: <strong>{HmcRules.hmcRuleLightLimit(contract)} lb/bu</strong>
        </span>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!admin} title={admin ? '' : 'Unlock admin to change the limit'} onClick={() => setEditing('light')}>
          Paper says {HmcRules.hmcRuleLightLimit(contract) === 54 ? 52 : 54}
        </button>
      </p>
      {editing === 'light' ? (
        <ReasonForm
          label="Light corn limit"
          onSave={({ reason }) => changeContract(contract.id, (current) => PriceLock.changeLightLimit(current, { reason, admin: D.useStore.getState().adminUnlocked }))}
          onCancel={() => setEditing('')}
        />
      ) : null}
      {editing && editing !== 'unsign' && editing !== 'light' ? (
        <ReasonForm
          key={editing}
          label={PriceLock.describeKey(contract, editing)}
          withPrice
          onSave={(change) => changeContract(contract.id, (current) => PriceLock.changeLockedPrice(current, { key: editing, ...change, admin: D.useStore.getState().adminUnlocked }))}
          onCancel={() => setEditing('')}
        />
      ) : null}
      {editing === 'unsign' ? (
        <ReasonForm
          label="Not signed"
          needReason={!free}
          onSave={({ reason }) => changeContract(contract.id, (current) => PriceLock.unsignContract(current, { reason, admin: D.useStore.getState().adminUnlocked }))}
          onCancel={() => setEditing('')}
        />
      ) : null}
      {prices.length ? (
        <details style={{ marginTop: 10 }} data-price-lock-history="1">
          <summary>Price changes ({prices.length})</summary>
          <ul>
            {prices.map((item, index) => (
              <li key={index}>
                {fmtDate(item.at)}: {item.what}
                {item.key ? `, ${PriceLock.describeKey(contract, item.key)}` : ''}
                {item.from ? `, was ${price(item.from)}` : ''}
                {item.to ? `, now ${price(item.to)}` : ''}
                {item.reason ? `. ${item.reason}` : ''}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <div className="btn-row" style={{ marginBottom: 14 }}>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!free && !admin} onClick={() => setEditing('unsign')}>
          {free ? 'This contract is not signed yet' : 'Undo signing'}
        </button>
      </div>
    </section>
  )
}

function UnsignedPanel({ contract, fetchQuotes }) {
  const [open, setOpen] = R.useState(false)
  return (
    <section data-price-lock="open" style={{ marginBottom: 14 }}>
      <div className="banner" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}>
        <span>
          <strong>Not locked.</strong> Prices on this offer follow the board until the contract is marked signed.
        </span>
        {open ? null : (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(true)} data-price-lock-open="1">
            Mark signed
          </button>
        )}
      </div>
      {open ? <SignForm contract={contract} fetchQuotes={fetchQuotes} onDone={() => setOpen(false)} /> : null}
    </section>
  )
}

export function PriceLockPanel({ contract, fetchQuotes }) {
  return PriceLock.isSigned(contract) ? <SignedPanel key={contract.id} contract={contract} /> : <UnsignedPanel key={contract.id} contract={contract} fetchQuotes={fetchQuotes} />
}
