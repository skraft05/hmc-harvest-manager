import { h, Fragment, R } from './react.js'
import { useCass, updateCass, M, QbOnline } from './store.js'
import { fmtMoney, fmtTons } from './ui.jsx'

const UNIT = { acre: 'acre', straight_ton: 'wet ton', adjusted_ton: 'pay ton' }
const SERVICES = [
  ['chopping', 'Chopping'],
  ['swathing', 'Swathing'],
  ['merging', 'Merging'],
]

function rateText(service) {
  if (service?.costMode === 'owned') return 'Owned equipment'
  return `${fmtMoney(service?.rate || 0)} / ${UNIT[service?.basis] || UNIT.adjusted_ton}`
}

/** One rate, or each service named when the chopper also swaths or merges. */
function RateCell({ card }) {
  if (!card) return '—'
  const extra = SERVICES.slice(1).filter(([key]) => card[key]?.rate > 0)
  if (!extra.length) return rateText(card.chopping)
  return [SERVICES[0], ...extra].map(([key, label]) => <div key={key}>{label} {rateText(card[key])}</div>)
}

function acresText(value) {
  return value == null ? '—' : Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
}

function sharePct(value) {
  return value == null ? '—' : `${Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
}

function PercentInput({ value, onChange, label }) {
  const [text, setText] = R.useState(String(value ?? ''))
  R.useEffect(() => {
    setText((now) => (now !== '' && Number(now) === value ? now : String(value ?? '')))
  }, [value])
  return (
    <span className="chopper-percent">
      <input
        type="number"
        min="0"
        max="100"
        step="any"
        aria-label={label}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          onChange(event.target.value === '' ? '' : Number(event.target.value))
        }}
      />
      %
    </span>
  )
}

/** Fields whose choppers are left out of pay, and what is missing for each. */
export function ChopperHoldNote({ holds, children }) {
  if (!holds.length) return null
  return (
    <div className="banner warn chopper-hold" data-chopper-hold="1">
      <strong>Choppers are not payable yet on {holds.length === 1 ? 'this field' : `these ${holds.length} fields`}:</strong>
      <ul>
        {holds.map((hold) => (
          <li key={`${hold.commodity || ''}|${hold.key}`}>
            <strong>{hold.label}</strong>: {hold.message}
          </li>
        ))}
      </ul>
      {children}
    </div>
  )
}

/** The same note for a screen that lists several commodities at once. */
export function holdsOf(inputs) {
  return (inputs || []).flatMap((input) => M.chopperHolds(input.lines).map((hold) => ({ ...hold, commodity: input.commodity, label: `${M.commodityLabel(input.commodity)}, ${hold.label}` })))
}

function FieldCard({ commodity, field, choppers }) {
  const [pick, setPick] = R.useState('')
  const percent = field.mode === 'percent'
  const nameOf = (id) => choppers.find((chopper) => chopper.id === id)?.name || (id ? 'Chopper not on CPHT' : 'No chopper named')
  const save = (next) => updateCass((draft) => M.Split.saveSplit(draft.harvests[commodity], field.key, { mode: field.mode, shares: field.shares, ...next }))
  const patchShare = (index, patch) => save({ shares: field.shares.map((row, at) => (at === index ? { ...row, ...patch } : row)) })
  const total = M.Split.percentTotal(field.shares)
  const rows = percent ? field.shares.map((share) => ({ share, ...(field.rows.find((row) => row.chopperId === share.chopperId) || {}) })) : field.rows

  function nameLoads() {
    updateCass((draft) => {
      const harvest = draft.harvests[commodity]
      if (!harvest.assign) harvest.assign = {}
      for (const ticket of field.unnamed) harvest.assign[ticket] = { ...(harvest.assign[ticket] || {}), chopperId: pick }
    })
    setPick('')
  }

  return (
    <div className="chopper-field" data-chopper-field={field.key}>
      <div className="chopper-field-head">
        <div>
          <h3 className="section-title">{field.label}</h3>
          <p className="muted">
            {acresText(field.acres)} acres · {field.loads} load{field.loads === 1 ? '' : 's'} · {fmtTons(field.wetTons)} delivered tons
          </p>
        </div>
        <div className="btn-row" role="group" aria-label={`How choppers share ${field.label}`}>
          <button type="button" className={`chip${percent ? '' : ' is-active'}`} aria-pressed={!percent} data-share-mode="tons" onClick={() => save({ mode: 'tons' })}>
            By tons
          </button>
          <button
            type="button"
            className={`chip${percent ? ' is-active' : ''}`}
            aria-pressed={percent}
            data-share-mode="percent"
            onClick={() => save({ mode: 'percent', shares: field.shares.length ? field.shares : startingShares(field) })}
          >
            By percentage
          </button>
        </div>
      </div>
      {field.problem ? (
        <p className="banner warn" data-chopper-problem="1">
          <strong>Not payable yet.</strong> {field.problem}
        </p>
      ) : null}
      {field.unnamed.length ? (
        <div className="chopper-name-loads">
          <select aria-label="Chopper for the loads with none" value={pick} onChange={(event) => setPick(event.target.value)}>
            <option value="">Choose a chopper</option>
            {choppers.map((chopper) => (
              <option key={chopper.id} value={chopper.id}>{chopper.name}</option>
            ))}
          </select>
          <button type="button" className="btn btn-secondary" disabled={!pick} onClick={nameLoads}>
            Name this chopper on {field.unnamed.length === 1 ? 'that load' : `all ${field.unnamed.length} loads`}
          </button>
        </div>
      ) : null}
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Chopper</th>
              {percent ? null : <th>Loads</th>}
              <th>{percent ? 'Share of tons' : 'Delivered tons'}</th>
              <th>Share</th>
              <th>Acres</th>
              <th>Rate</th>
              <th>Pay</th>
              {percent ? <th></th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={percent ? index : row.chopperId || 'none'} data-chopper-row={percent ? row.share.chopperId : row.chopperId}>
                <td>
                  {percent ? (
                    <select aria-label={`Chopper ${index + 1}`} value={row.share.chopperId} onChange={(event) => patchShare(index, { chopperId: event.target.value })}>
                      <option value="">Choose a chopper</option>
                      {choppers.map((chopper) => (
                        <option key={chopper.id} value={chopper.id}>{chopper.name}</option>
                      ))}
                    </select>
                  ) : nameOf(row.chopperId)}
                </td>
                {percent ? null : <td>{row.loads}</td>}
                <td>{row.wetTons == null ? '—' : fmtTons(row.wetTons)}</td>
                <td>{percent ? <PercentInput label={`Percent for chopper ${index + 1}`} value={row.share.percent} onChange={(value) => patchShare(index, { percent: value })} /> : sharePct(row.percent)}</td>
                <td>{acresText(row.acres)}</td>
                <td><RateCell card={row.rateCard} /></td>
                <td>{row.pay == null ? '—' : fmtMoney(row.pay)}</td>
                {percent ? (
                  <td>
                    <button type="button" className="btn btn-secondary btn-sm" aria-label={`Remove chopper ${index + 1}`} onClick={() => save({ shares: field.shares.filter((_, at) => at !== index) })}>
                      Remove
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
            <tr className="chopper-total" data-chopper-total="1">
              <td><strong>Whole field</strong></td>
              {percent ? null : <td>{field.loads}</td>}
              <td>{fmtTons(field.wetTons)}</td>
              <td className={percent && total !== 100 ? 'chopper-short' : ''}><strong>{percent ? M.Split.percentText(total) : field.problem ? '—' : '100%'}</strong></td>
              <td>{acresText(field.acres)}</td>
              <td></td>
              <td><strong>{field.pay == null ? 'Not payable' : fmtMoney(field.pay)}</strong></td>
              {percent ? <td></td> : null}
            </tr>
          </tbody>
        </table>
      </div>
      {percent ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => save({ shares: [...field.shares, { chopperId: '', percent: '' }] })}>
          Add a chopper
        </button>
      ) : null}
      {!field.problem && !(field.acres > 0) && field.rows.some((row) => SERVICES.some(([key]) => row.rateCard?.[key]?.basis === 'acre' && row.rateCard[key].rate > 0)) ? (
        <p className="banner warn">This field has no acres, so the per-acre pay is $0. Enter its acres on Fields.</p>
      ) : null}
    </div>
  )
}

function startingShares(field) {
  const rows = field.chopperIds.map((chopperId) => ({ chopperId, percent: '' }))
  while (rows.length < 2) rows.push({ chopperId: '', percent: '' })
  return rows
}

/** The total this app has sent to QuickBooks Online for one chopper, whichever company file it went to. */
function sentToQuickBooks(posted, settlementId) {
  return Object.entries(posted || {})
    .filter(([key]) => key === settlementId || key.endsWith(`:${settlementId}`))
    .reduce((sum, [, record]) => sum + (QbOnline.normalizePostedRecord(record, settlementId)?.postedTotal || 0), 0)
}

/** For a chopper already paid from the old numbers: what they would be now, on the same loads. */
function PayChange({ commodity, present, choppers }) {
  const posted = useCass().quickbooksOnline?.posted
  const changes = R.useMemo(() => M.chopperPayChange(present.ctx, present), [present])
  const rows = changes
    .map((row) => ({ ...row, sent: sentToQuickBooks(posted, `${commodity}:chopper:${row.chopperId}`) }))
    .filter((row) => row.sent > 0 || row.waiting || Math.abs(row.difference) >= 0.005)
  if (!rows.length) return null
  const anySent = rows.some((row) => row.sent > 0)
  return (
    <details className="chopper-change" open={anySent} data-chopper-change="1">
      <summary>Already paid a chopper from the old numbers? See the difference</summary>
      <p className="muted">
        The app used to charge the whole field at each different rate. Both columns use the loads on file today. Nothing here changes what was recorded as paid.
      </p>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Chopper</th>
              <th>Old total</th>
              <th>Total now</th>
              <th>Difference</th>
              {anySent ? <th>Sent to QuickBooks</th> : null}
              {anySent ? <th>Left to pay</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const left = M.money(row.now - row.sent)
              return (
                <tr key={row.chopperId} data-chopper-change-row={row.chopperId}>
                  <td>{choppers.find((chopper) => chopper.id === row.chopperId)?.name || 'Chopper not on CPHT'}</td>
                  <td>{fmtMoney(row.before)}</td>
                  <td>{row.waiting ? 'Waiting on a field' : fmtMoney(row.now)}</td>
                  <td>{row.waiting ? '—' : fmtMoney(row.difference)}</td>
                  {anySent ? <td>{row.sent > 0 ? fmtMoney(row.sent) : '—'}</td> : null}
                  {anySent ? <td>{row.waiting || !(row.sent > 0) ? '—' : left < 0 ? `Overpaid by ${fmtMoney(-left)}` : fmtMoney(left)}</td> : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export function ChopperFields({ commodity, present }) {
  const choppers = useCass().choppers || []
  const fields = present.chopperFields || []
  const shared = fields.filter((field) => field.status !== 'single')
  const others = fields.filter((field) => field.status === 'single')
  if (!fields.length) return null
  const splitOther = others.length ? (
    <select
      aria-label="Split a field by percentage"
      value=""
      data-split-other="1"
      onChange={(event) => {
        const field = others.find((item) => item.key === event.target.value)
        if (field) updateCass((draft) => M.Split.saveSplit(draft.harvests[commodity], field.key, { mode: 'percent', shares: field.shares.length ? field.shares : startingShares(field) }))
      }}
    >
      <option value="">Split {shared.length ? 'another' : 'a'} field by percentage…</option>
      {others.map((field) => (
        <option key={field.key} value={field.key}>{field.label}</option>
      ))}
    </select>
  ) : null
  if (!shared.length) return <div className="chopper-split-only">{splitOther}</div>
  return (
    <section className="panel panel-pad chopper-fields" data-chopper-fields="1">
      <h2 className="section-title" style={{ marginTop: 0 }}>Fields with more than one chopper</h2>
      <p className="muted">Each chopper is paid for their share of the field at their own rate. By tons uses the tons each one delivered. By percentage uses what you enter.</p>
      {shared.map((field) => (
        <FieldCard key={field.key} commodity={commodity} field={field} choppers={choppers} />
      ))}
      <PayChange commodity={commodity} present={present} choppers={choppers} />
      {splitOther}
    </section>
  )
}
