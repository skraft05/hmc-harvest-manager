import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { saveRecord } from './saveRecord.js'
import { useCass, updateCass, newId, M } from './store.js'
import { fmtWhen, NoteLine } from './ui.jsx'
import Entry from './harvestDayEntry.cjs'
import Commodities from './commodities.cjs'
import Info from './missingInfo.cjs'
import { truckOf } from './scaleHaulers.jsx'
import { openLoads, scrollToList } from './openLoads.js'

const SHOWN = 100
const STEPS = [
  { id: 'haulers', title: 'Hauler companies', one: 'hauler company', lead: 'Match each hauler to a company in the app, or add it.' },
  { id: 'growers', title: 'Growers', one: 'grower', lead: 'Scale customers with no grower in the app. Match each one to a grower, or add it.' },
  { id: 'fields', title: 'Fields', one: 'field', lead: 'Choose the field each scale customer hauled from, or add it.' },
  { id: 'trucks', title: 'Trucks', one: 'truck', lead: 'Trucks the app does not have for that hauler. Match each one, or add it to a hauler company.' },
  { id: 'values', title: 'Moisture and weights', one: 'load', lead: 'Values the scale does not know. Each one saves when you leave the box.' },
]

const label = (id) => M.commodityLabel(id)
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`
const live = (item) => item && item.active !== false
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })

export function useMissingInfo(split) {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const companies = D.useStore((st) => st.truckingCompanies) || []
  const units = D.useStore((st) => st.truckUnits) || []
  return R.useMemo(() => {
    const ctx = { growers, companies, units, fields: cass.fields, contracts: cass.contracts, pricing: cass.pricing }
    const rows = Info.savedRows(cass)
    const all = Info.missingInfo(rows, ctx, split)
    const values = Info.missingValues(cass)
    const waiting = values.reduce((sum, group) => sum + group.rows.length, 0)
    const hidden = new Set(cass.profileDismissals)
    const items = Object.fromEntries(Info.KINDS.map((kind) => [kind, all[kind].filter((item) => !hidden.has(item.key))]))
    const count = { ...Object.fromEntries(Info.KINDS.map((kind) => [kind, items[kind].length])), values: waiting }
    return {
      items,
      hidden: Info.KINDS.flatMap((kind) => all[kind]).filter((item) => hidden.has(item.key)).map((item) => item.key),
      count,
      names: Info.KINDS.reduce((sum, kind) => sum + count[kind], 0),
      values,
      loads: rows.length,
      growers: growers.filter(live).sort(byName),
      companies: companies.filter(live).sort(byName),
      units: units.filter((unit) => live(unit) && unit.companyId),
    }
  }, [cass, growers, companies, units, split])
}

/** Dry Corn loads can move between a grower's contracts once their grower or moisture is known. */
function settleDryCorn(draft) {
  Entry.settleProvisional(draft, { growers: D.useStore.getState().growers })
}

function saveAnswer(set, item, record) {
  updateCass((draft) => {
    set(draft, item, record)
    settleDryCorn(draft)
  })
}

/** Match to `id`, or add `name` when there is no id. Returns a message only when it could not. */
const ANSWER = {
  haulers(item, { id, name }) {
    const store = D.useStore.getState()
    const same = store.truckingCompanies.find((company) => live(company) && M.isNamed(company, name))
    const company = store.truckingCompanies.find((row) => row.id === id) || same || store.addTruckingCompany({ name })
    if (!item.unnamed) store.updateTruckingCompany(company.id, { scaleAliases: Info.withAliases(company, [item.name]) })
    saveAnswer(Info.setHauler, item, company)
  },
  growers(item, { id, name }) {
    const store = D.useStore.getState()
    let grower = store.growers.find((row) => row.id === id) || store.growers.find((row) => live(row) && M.isNamed(row, name))
    if (!grower) {
      grower = Object.assign(D.newGrower(name), { name, active: true })
      store.addGrower(grower)
    }
    store.updateGrower(grower.id, { scaleAliases: Info.growerAliases(grower, item.customers, D.useStore.getState().growers) })
    saveAnswer(Info.setGrower, item, grower)
  },
  fields(item, { id, name, option }) {
    updateCass((draft) => {
      let field = (draft.fields || []).find((row) => row.id === id)
      if (!field) {
        const wanted = option?.field || { name }
        draft.fields = M.rememberFields(draft.fields, item.growerId, [wanted], '', () => newId('field'))
        field = draft.fields.find((row) => row.growerId === item.growerId && M.fieldNameKey(row.name) === M.fieldNameKey(wanted.name))
      }
      if (field) Info.setField(draft, item, field)
    })
  },
  trucks(item, { id, name, companyId }) {
    const store = D.useStore.getState()
    const unit = store.truckUnits.find((row) => row.id === id) || truckOf(companyId, name)
    store.updateTruckUnit(unit.id, { scaleAliases: M.isTruck(unit, item.name) ? unit.scaleAliases || [] : [...(unit.scaleAliases || []), item.name] })
    saveAnswer(Info.setTruck, item, unit)
  },
}

/** What a row can be matched to: `{ id, name }`, with the contract field it stands for when it is not in the field book yet. */
function choicesFor(kind, item, info, cass, hmcContracts, companyId) {
  if (kind === 'haulers') return info.companies
  if (kind === 'growers') return info.growers
  if (kind === 'trucks') return info.units.filter((unit) => unit.companyId === companyId).map((unit) => ({ id: unit.id, name: unit.truckNumber })).sort(byName)
  const book = (cass.fields || []).filter((field) => live(field) && field.name && (!item.growerId || !field.growerId || field.growerId === item.growerId))
  const have = new Set(book.map((field) => M.fieldNameKey(field.name)))
  const onContracts = []
  for (const contract of item.growerId ? [...(cass.contracts || []), ...hmcContracts] : []) {
    if (contract.growerId !== item.growerId || !live(contract)) continue
    for (const field of contract.fields || []) {
      const key = M.fieldNameKey(field.name)
      if (!key || have.has(key) || !live(field)) continue
      have.add(key)
      onContracts.push({ id: `contract:${field.id}`, name: field.name, field })
    }
  }
  return [...book, ...onContracts].sort(byName)
}

const canAdd = (kind, item, draft) => Boolean(String(draft.name).trim()) && (kind !== 'trucks' || Boolean(draft.companyId))

function startDraft(item) {
  return { id: item.suggestId || '', name: item.name, companyId: item.companyId || '' }
}

function onLoads(item) {
  return Object.entries(item.commodities).map(([id, n]) => `${n.toLocaleString('en-US')} ${label(id)}`).join(', ')
}

function Row({ kind, step, item, draft, change, info, cass, hmcContracts, onSplit, onDone }) {
  const options = choicesFor(kind, item, info, cass, hmcContracts, draft.companyId)
  const option = options.find((row) => row.id === draft.id)
  const ready = option || canAdd(kind, item, draft)
  const grower = kind === 'fields' ? info.growers.find((row) => row.id === item.growerId) : null
  const heading = item.unnamed ? 'No hauler on the ticket' : kind === 'fields' ? item.onTicket || 'No customer' : kind === 'trucks' ? `Truck ${item.name}` : item.name
  const seen = kind === 'trucks' ? (item.haulerName ? `Hauler ${item.haulerName}` : 'No hauler on the ticket') : kind === 'fields' ? (grower ? `Grower ${grower.name}` : 'No grower yet') : ''
  return (
    <form
      className="missing-row"
      data-missing-item={item.key}
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready) return
        const kept = saveRecord(() => ANSWER[kind](item, { ...draft, name: String(draft.name).trim(), option }))
        onDone(!kept.ok ? kept.message : `${heading}: ${option ? `matched to ${option.name}` : `${String(draft.name).trim()} added`}, on ${plural(item.count, 'load')} (${onLoads(item)}).`)
      }}
    >
      <div className="missing-what">
        <strong>{heading}</strong>
        <div className="muted">{onLoads(item)}</div>
        {seen ? <div className="muted">{seen}</div> : null}
        {kind === 'growers' && (item.customers.length > 1 || item.customers[0] !== item.name) ? <div className="muted">On the scale: {item.customers.slice(0, 6).join('; ')}{item.customers.length > 6 ? ` and ${item.customers.length - 6} more` : ''}</div> : null}
      </div>
      {kind === 'trucks' ? (
        <div className="field">
          <label>Hauler company</label>
          <select aria-label={`Hauler company for ${heading}`} value={draft.companyId} onChange={(e) => change({ companyId: e.target.value, id: '' })}>
            <option value="">Choose a company</option>
            {info.companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
          </select>
        </div>
      ) : null}
      <div className="field">
        <label>In the app</label>
        <select aria-label={`Match ${heading}`} value={option ? draft.id : ''} onChange={(e) => change({ id: e.target.value })}>
          <option value="">Add new</option>
          {options.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </div>
      {option ? null : (
        <div className="field">
          <label>{`New ${step.one}`}</label>
          <input type="text" aria-label={`New ${step.one} for ${heading}`} value={draft.name} placeholder="Name" onChange={(e) => change({ name: e.target.value })} />
        </div>
      )}
      <div className="btn-row missing-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={!ready}>{option ? 'Match' : 'Add'}</button>
        {item.canSplit ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => onSplit(item.key)}>Answer by customer</button> : null}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => updateCass((next) => { next.profileDismissals = [...new Set([...next.profileDismissals, item.key])] })}>Don’t ask again</button>
      </div>
    </form>
  )
}

function NameStep({ step, info, onSplit, onDone }) {
  const cass = useCass()
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const [drafts, setDrafts] = R.useState({})
  const [shown, setShown] = R.useState(SHOWN)
  const kind = step.id
  const items = info.items[kind]
  const draftOf = (item) => ({ ...startDraft(item), ...drafts[item.key] })
  const news = items.filter((item) => !item.unnamed && !draftOf(item).id && canAdd(kind, item, draftOf(item)))

  function addAll() {
    const kept = saveRecord(() => {
      for (const item of news) ANSWER[kind](item, { ...draftOf(item), name: String(draftOf(item).name).trim() })
    })
    onDone(!kept.ok ? kept.message : `${plural(news.length, step.one).replace(/ys$/, 'ies')} added.`)
  }

  return (
    <Fragment>
      <div className="missing-list">
        {items.slice(0, shown).map((item) => (
          <Row
            key={item.key}
            kind={kind}
            step={step}
            item={item}
            draft={draftOf(item)}
            change={(patch) => setDrafts((all) => ({ ...all, [item.key]: { ...all[item.key], ...patch } }))}
            info={info}
            cass={cass}
            hmcContracts={hmcContracts}
            onSplit={onSplit}
            onDone={onDone}
          />
        ))}
      </div>
      <div className="btn-row">
        {items.length > shown ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShown(shown + SHOWN)}>Show more</button> : null}
        {news.length > 1 ? <button type="button" className="btn btn-secondary btn-sm" data-add-all={kind} onClick={addAll}>Add all {news.length} as new</button> : null}
      </div>
    </Fragment>
  )
}

/** The loads that had blanks when the step opened stay listed, so a finished row does not jump away while typing. */
function ValueStep({ info }) {
  const [groups] = R.useState(info.values)
  const [shown, setShown] = R.useState(SHOWN)
  const [problem, setProblem] = R.useState('')
  const open = new Map(info.values.flatMap((group) => group.rows.map((row) => [`${group.commodity}:${row.ticketNumber}`, row])))

  function save(commodity, ticket, ask, input) {
    const why = Info.valueProblem(ask, input.value)
    setProblem(why && `Ticket ${ticket}: ${why}`)
    if (why || input.value === input.defaultValue) return
    const kept = saveRecord(() => updateCass((draft) => {
      Info.setValue(draft, commodity, ticket, ask, input.value)
      settleDryCorn(draft)
    }))
    if (!kept.ok) setProblem(kept.message)
  }

  function next(event) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    const inputs = [...event.currentTarget.closest('[data-missing-values]').querySelectorAll('input')]
    const after = inputs[inputs.indexOf(event.currentTarget) + 1]
    if (after) after.focus()
    else event.currentTarget.blur()
  }

  return (
    <div data-missing-values="1">
      {problem ? <div className="banner bad" role="alert">{problem}</div> : null}
      {groups.map(({ commodity, asks, rows }) => (
        <Fragment key={commodity}>
          <h3 className="cass-subhead">{label(commodity)}: {plural(rows.filter((row) => open.has(`${commodity}:${row.ticketNumber}`)).length, 'load')} to fill in</h3>
          <div className="dairy-table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>Ticket</th><th>When</th><th>Customer</th>{asks.map((ask) => <th key={ask.key}>{ask.label} ({ask.unit})</th>)}<th /></tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((row) => (
                  <tr key={row.ticketNumber}>
                    <td>{row.ticketNumber}</td>
                    <td>{fmtWhen(row.arrivedAt)}</td>
                    <td>{row.customer || '—'}</td>
                    {asks.map((ask) => (
                      <td key={ask.key}>
                        <input type="number" step="0.1" min="0" className="cass-moisture-input" aria-label={`${ask.label} for ticket ${row.ticketNumber}`} defaultValue={row.values[ask.key] || ''} onBlur={(e) => save(commodity, row.ticketNumber, ask, e.currentTarget)} onKeyDown={next} />
                      </td>
                    ))}
                    <td>{open.has(`${commodity}:${row.ticketNumber}`) ? null : <span className="flag">Done</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > shown ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShown(shown + SHOWN)}>Show more</button> : null}
          {Commodities.commodityById(commodity).cass ? null : (
            <p className="muted">
              {label(commodity)} tickets stay on the waiting list until you assign them to a grower’s contract.{' '}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openLoads(commodity)}>Open the waiting list</button>
            </p>
          )}
        </Fragment>
      ))}
    </div>
  )
}

/** The guided steps after a save. Every answer saves at once, so it can be left at any point. */
export function MissingInfo({ startOpen, scrollTo }) {
  const [split, setSplit] = R.useState(() => new Set())
  const info = useMissingInfo(split)
  const [open, setOpen] = R.useState(startOpen)
  const [step, setStep] = R.useState(() => STEPS.find((item) => info.count[item.id])?.id || '')
  const [note, setNote] = R.useState('')
  const box = R.useRef(null)
  R.useEffect(() => {
    if (scrollTo) scrollToList(box.current)
  }, [])

  const todo = [info.names ? `${plural(info.names, 'name')} not in the app` : '', info.count.values ? `${plural(info.count.values, 'load')} waiting for values` : ''].filter(Boolean).join(', ')
  if (!todo && !open) return null
  const at = STEPS.findIndex((item) => item.id === step)
  const current = STEPS[at]
  const after = STEPS.slice(at + 1).find((item) => info.count[item.id])
  const go = (id) => {
    setStep(id)
    setNote('')
  }
  const noAsks = Commodities.COMMODITIES.filter((item) => item.cass && !item.asks?.length).map((item) => item.label)

  return (
    <section ref={box} className="panel panel-pad missing-info" data-missing-info={open ? 'open' : 'closed'}>
      <h2 className="section-title">Missing information</h2>
      <p className="muted">
        {todo ? `The loads are saved. Still missing: ${todo}.` : 'Nothing is missing on the saved scale loads.'} Each answer goes on every load it fits, in every commodity.
      </p>
      {open ? (
        <Fragment>
          <div className="chips" role="tablist" aria-label="Missing information steps">
            {STEPS.map((item, index) => (
              <button key={item.id} type="button" role="tab" aria-selected={step === item.id} data-missing-step={item.id} className={`chip${step === item.id ? ' is-active' : ''}`} onClick={() => go(item.id)}>
                {index + 1}. {item.title} {info.count[item.id] ? `(${info.count[item.id].toLocaleString('en-US')})` : '✓'}
              </button>
            ))}
          </div>
          {note ? <NoteLine text={note} className="banner ok" data-missing-note="1" /> : null}
          {current ? (
            <div data-missing-open={current.id}>
              <p>{current.lead}</p>
              {current.id !== 'values' && !info.count[current.id] ? <p className="muted">Nothing left on this step.</p> : null}
              {current.id === 'values' ? <ValueStep info={info} /> : <NameStep key={current.id} step={current} info={info} onSplit={(key) => setSplit(new Set([...split, key]))} onDone={setNote} />}
              {current.id === 'values' && noAsks.length ? <p className="muted">{noAsks.join(', ')}: moisture comes from the lab file or an in-house reading, so it is not asked here.</p> : null}
            </div>
          ) : null}
          <div className="btn-row">
            {after ? <button type="button" className="btn btn-primary" data-missing-next="1" onClick={() => go(after.id)}>{current && info.count[current.id] ? 'Skip to' : 'Next:'} {after.title.toLowerCase()}</button> : null}
            <button type="button" className={`btn ${after ? 'btn-secondary' : 'btn-primary'}`} data-missing-close="1" onClick={() => setOpen(false)}>{todo ? 'Finish later' : 'Done'}</button>
            {info.hidden.length ? (
              <button type="button" className="btn btn-secondary" onClick={() => updateCass((draft) => { draft.profileDismissals = draft.profileDismissals.filter((key) => !info.hidden.includes(key)) })}>
                Ask again about {info.hidden.length} hidden
              </button>
            ) : null}
          </div>
        </Fragment>
      ) : (
        <button type="button" className="btn btn-primary" data-missing-resume="1" onClick={() => { go(STEPS.find((item) => info.count[item.id])?.id || ''); setOpen(true) }}>Fill in missing information</button>
      )}
    </section>
  )
}
