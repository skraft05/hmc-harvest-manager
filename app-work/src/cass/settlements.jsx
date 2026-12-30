import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { saveRecord } from './saveRecord.js'
import { useCass, updateCass, programFor, M, F, Closed } from './store.js'
import CheckoffReport from './cornCheckoffReport.cjs'
import Entry from './harvestDayEntry.cjs'
import HmcSettled from './hmcSettled.cjs'
import { CommodityPicker, CommodityBar, Header, Results, fmtMoney, fmtTons, Empty, useDocument, NoteLine } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'
import { AssessmentReminder } from './assessmentReminder.jsx'
import { payTonsLabel, silageAssessmentLabel, settlementSheet, loadSheet, payoutCalendarSheet, packerSettlementSheet } from './docs.js'
import { ChopperFields } from './chopperShares.jsx'
import Checkoff from './cornCheckoffStates.cjs'

const KINDS = [
  ['grower', 'Growers'],
  ['chopper', 'Chopper companies'],
  ['trucking', 'Trucking / hauling companies'],
  ['truck', 'Trucks'],
]

function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function CommoditySettlements({ commodity }) {
  const s = useCass()
  const present = useHarvestLines(commodity)
  const { lines, pricing } = present
  const growers = D.useStore((st) => st.growers)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const company = D.useStore((st) => st.companyProfile)
  const dry = M.isDryCorn(commodity)
  const kinds = dry ? KINDS.filter((item) => item[0] === 'grower') : KINDS
  const [kind, setKind] = R.useState(() => (!dry && s.views?.settlementsKind) || 'grower')
  R.useEffect(() => {
    if (s.views?.settlementsKind) updateCass((d) => {
      delete d.views.settlementsKind
    })
  }, [])
  const [selected, setSelected] = R.useState('')
  const [docView, openDoc] = useDocument()
  const [paidDate, setPaidDate] = R.useState(localToday)
  const program = F.normalizeProgram(programFor(s, commodity))
  const [settleNote, setSettleNote] = R.useState('')

  const partyOf = (id, settlement) => {
    if (kind === 'grower') return growers.find((g) => g.id === id) || null
    if (kind === 'chopper') return s.choppers.find((c) => c.id === id) || null
    if (kind === 'truck') {
      const companyIds = [...new Set((settlement?.lines || []).map((line) => line.truckingCompanyId).filter(Boolean))]
      const company = companyIds.length === 1 ? truckingCompanies.find((c) => c.id === companyIds[0]) : null
      const label = settlement?.truckLabel || 'No truck number'
      return {
        name: id ? `Truck ${label}` : 'No truck number',
        contactName: company?.name || (companyIds.length > 1 ? 'More than one hauler' : ''),
        phone: company?.phone || '',
      }
    }
    const t = truckingCompanies.find((c) => c.id === id)
    return t ? { name: t.name, phone: t.phone } : null
  }
  const ids = M.settlementParties(kind, lines)
  const parties = ids
    .map((id) => {
      const companyRecord = kind === 'chopper' ? s.choppers.find((chopper) => chopper.id === id) : kind === 'trucking' ? truckingCompanies.find((item) => item.id === id) : null
      const settlement = M.settlementFor(kind, id, lines, { company: companyRecord, commodity })
      return { id, party: partyOf(id, settlement), s: settlement }
    })
    .sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || String(a.party?.name || '').localeCompare(String(b.party?.name || ''), undefined, { numeric: true }))
  const current = parties.find((p) => p.id === selected) || parties.find((p) => p.id) || parties[0]
  const unassignedLabel =
    kind === 'grower' ? 'No contract / grower' : kind === 'chopper' ? 'No chopper set' : kind === 'truck' ? 'No truck number' : 'No hauler set'
  const kindLabel = KINDS.find((item) => item[0] === kind)[1].toLowerCase()

  function settleSelected(as) {
    const mine = lines.filter((line) => (line.growerId || '') === (current?.id || ''))
    let result = { settled: 0, skipped: [] }
    const kept = saveRecord(() => updateCass((d) => {
      result = Entry.settleLoads(d, mine.map((line) => line.ticketNumber), { as, now: new Date(), paidDate, growers })
    }))
    if (!kept.ok) {
      setSettleNote(kept.message)
      return
    }
    const skipped = result.skipped.length ? ` ${result.skipped.length} not settled: ${result.skipped.slice(0, 6).map((row) => `${row.ticketNumber} (${row.reason})`).join(', ')}${result.skipped.length > 6 ? ', …' : ''}.` : ''
    setSettleNote(`${result.settled} load${result.settled === 1 ? '' : 's'} settled as ${as === 'paid' ? `paid (${paidDate || localToday()})` : 'finalized'}. Settled loads do not move.${skipped}`)
  }

  function unsettle(tickets) {
    if (!tickets.length) return
    const text = tickets.length === 1 ? `ticket ${tickets[0]}` : `${tickets.length} loads`
    if (typeof window.confirm === 'function' && !window.confirm(`Unsettle ${text}? After this the load can move: it can be placed on another contract when tons are entered or contract amounts and dates change, and its pay can change. Settle it again when the settlement is final.`)) return
    let count = 0
    const kept = saveRecord(() => updateCass((d) => {
      count = Entry.unsettleLoads(d, tickets)
    }))
    setSettleNote(!kept.ok ? kept.message : `${count} load${count === 1 ? '' : 's'} unsettled. ${count === 1 ? 'It' : 'They'} can move again.`)
  }

  function partyName(p) {
    return p?.party?.name || unassignedLabel
  }

  function sheetFor(p) {
    return settlementSheet({ kind, commodity, settlement: p.s, party: p.party || { name: unassignedLabel }, company, program, pricing, fields: s.fields })
  }

  function loadsFor(p) {
    return loadSheet({ kind, commodity, settlement: p.s, party: p.party || { name: unassignedLabel } })
  }

  function openTruckDocs(truck, mode) {
    const settlement = M.settlementFor('truck', truck.key, current.s.lines)
    const companyIds = [...new Set(settlement.lines.map((line) => line.truckingCompanyId).filter(Boolean))]
    const hauler = companyIds.length === 1 ? truckingCompanies.find((c) => c.id === companyIds[0]) : null
    const party = {
      name: truck.key ? `Truck ${truck.label}` : truck.label,
      contactName: hauler?.name || current.party?.name || '',
      phone: hauler?.phone || '',
    }
    const title = `${mode === 'load' ? 'Load sheet' : 'Settlement'} — ${party.name}`
    const html =
      mode === 'load'
        ? loadSheet({ kind: 'truck', commodity, settlement, party })
        : settlementSheet({ kind: 'truck', commodity, settlement, party, company, program, pricing, fields: s.fields })
    openDoc(title, html, mode === 'load' ? 'load' : 'settlement')
  }

  const totalNet = parties.reduce((sum, p) => sum + (p.id ? p.s.net : 0), 0)
  return (
    <Fragment>
      {dry ? <AssessmentReminder commodity={commodity} /> : null}
      <section className="panel panel-pad cass-section">
        <div className="btn-row" style={{ marginTop: 0 }}>
          {kinds.map(([id, text]) => (
            <button
              key={id}
              type="button"
              className={`chip${kind === id ? ' is-active' : ''}`}
              onClick={() => {
                setKind(id)
                setSelected('')
              }}
            >
              {text}
            </button>
          ))}
        </div>
      </section>
      {!lines.length ? (
        <Empty>No {M.commodityLabel(commodity).toLowerCase()} loads on CASS yet.</Empty>
      ) : (
        <Fragment>
          <Results
            cells={[
              [kind === 'grower' ? 'Growers' : kind === 'chopper' ? 'Choppers' : kind === 'truck' ? 'Trucks' : 'Haulers', String(parties.filter((p) => p.id).length)],
              ['Loads', String(lines.length)],
              dry ? ['Corrected bushels', fmtTons(M.summarize(lines).correctedBushels, 0)] : ['Pay tons', fmtTons(kind === 'grower' ? M.summarize(lines).payTons : parties.reduce((sum, p) => sum + p.s.totals.payTons, 0))],
              ['Total due (assigned)', fmtMoney(totalNet), 'is-good'],
            ]}
          />
          {kind === 'chopper' ? <ChopperFields commodity={commodity} present={present} /> : null}
          <div className="split-layout grower-workspace">
            <section className="panel">
              {parties.map((p) => (
                <button key={p.id || 'none'} type="button" className={`list-item${current && p.id === current.id ? ' is-active' : ''}`} onClick={() => setSelected(p.id)}>
                  <div className="list-title">{p.id ? p.party?.name || p.id : unassignedLabel}</div>
                  <div className="list-meta">
                    {p.s.totals.loads} load{p.s.totals.loads === 1 ? '' : 's'}
                    {kind === 'trucking' && p.s.trucks ? ` · ${p.s.trucks.filter((truck) => truck.key).length} trucks` : ''}
                    {kind === 'truck' && p.party?.contactName ? ` · ${p.party.contactName}` : ''} · {dry ? `${fmtTons(p.s.totals.correctedBushels, 0)} bu` : `${fmtTons(p.s.totals.payTons)} ${payTonsLabel(kind, p.s.lines, 'pay tons')}`} · {fmtMoney(p.s.net)}
                    {p.s.heldFields?.length ? ` · ${p.s.heldFields.length} field${p.s.heldFields.length === 1 ? '' : 's'} not payable yet` : ''}
                  </div>
                </button>
              ))}
              <div className="panel-pad">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    const html = parties.filter((p) => p.id).map(sheetFor).join('')
                    if (html.trim()) openDoc(`All ${M.commodityLabel(commodity)} ${kindLabel} settlements`, html, 'settlement')
                  }}
                >
                  Print all settlement sheets
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ marginTop: 8 }}
                  onClick={() => {
                    const html = parties.filter((p) => p.id).map(loadsFor).join('')
                    if (html.trim()) openDoc(`All ${M.commodityLabel(commodity)} ${kindLabel} load sheets`, html, 'load')
                  }}
                >
                  Print all load sheets
                </button>
              </div>
            </section>
            {current ? (
              <section className="panel panel-pad">
                <h2 className="section-title" style={{ marginTop: 0 }}>
                  {current.id ? current.party?.name || current.id : unassignedLabel}
                </h2>
                {current.s.totals.moistureNeeded ? (
                  <p className="banner warn" data-settlement-moisture-needed="1">
                    {current.s.totals.moistureNeeded} load{current.s.totals.moistureNeeded === 1 ? ' needs' : 's need'} moisture. {current.s.totals.moistureNeeded === 1 ? 'It is' : 'They are'} not figured into grower pay until a lab test or an in-house reading for the load's own field is entered in CASS.
                  </p>
                ) : null}
                {current.s.heldFields?.length ? (
                  <p className="banner warn" data-settlement-chopper-hold="1">
                    Not in this payment: {current.s.heldFields.map((hold) => hold.label).join('; ')}. The choppers on {current.s.heldFields.length === 1 ? 'that field' : 'those fields'} do not have their shares yet. See above.
                  </p>
                ) : null}
                {!current.id ? (
                  <p className="banner warn">
                    {kind === 'grower'
                      ? 'These loads do not match a contract. Add the scale customer to a contract on Growers, or pick the contract on the load in CASS.'
                      : kind === 'truck'
                        ? 'These loads have no truck number on the scale ticket.'
                        : `Set the ${kind === 'chopper' ? 'chopper' : 'hauler'} on the field or the load in CASS, or a default on Pricing Rules.`}
                  </p>
                ) : null}
                <table className="data-table">
                  <tbody>
                    <tr><td>Loads</td><td>{current.s.totals.loads}</td></tr>
                    <tr><td>Wet tons</td><td>{fmtTons(current.s.totals.wetTons)}</td></tr>
                    {dry ? (
                      <Fragment>
                        <tr><td>Corrected tons</td><td>{fmtTons(current.s.totals.payTons)}</td></tr>
                        <tr><td>Corrected bushels</td><td>{fmtTons(current.s.totals.correctedBushels, 2)}</td></tr>
                        <tr><td>Corn value</td><td>{fmtMoney(current.s.totals.cornValue)}</td></tr>
                        <tr><td>Moisture premium / discount</td><td>{fmtMoney(current.s.totals.moistureAdjust)}</td></tr>
                        <tr><td>{Checkoff.getActiveConfig().hasAssessment ? Checkoff.getActiveConfig().assessmentName : 'State Corn Assessment (None)'}</td><td>{fmtMoney(current.s.totals.assessment)}</td></tr>
                      </Fragment>
                    ) : (
                      <tr><td>{payTonsLabel(kind, current.s.lines, 'Pay (adjusted) tons')}</td><td>{fmtTons(current.s.totals.payTons)}</td></tr>
                    )}
                    {kind === 'trucking' || kind === 'truck' ? <tr><td>Loaded miles</td><td>{fmtTons(current.s.totals.miles, 1)}</td></tr> : null}
                    {kind === 'trucking' || kind === 'truck' ? <tr><td>Trucking</td><td>{fmtMoney(current.s.totals.trucking)}</td></tr> : null}
                    {kind === 'trucking' || kind === 'truck' ? <tr><td>Fuel surcharge</td><td>{fmtMoney(current.s.totals.fuelSurcharge)}</td></tr> : null}
                    {kind === 'truck' && current.party?.contactName ? <tr><td>Hauler</td><td>{current.party.contactName}</td></tr> : null}
                    <tr><td>Gross</td><td>{fmtMoney(current.s.gross)}</td></tr>
                    {current.s.mobilization ? <tr><td>Mobilization fee</td><td>{fmtMoney(current.s.mobilization)}</td></tr> : null}
                    {current.s.fuel?.deduct ? <tr><td>Fuel and DEF charged back</td><td>{fmtMoney(-current.s.fuel.deduct)}</td></tr> : null}
                    {kind === 'grower' ? <tr><td>Mileage deduct</td><td>{fmtMoney(-current.s.deductions)}</td></tr> : null}
                    {current.s.silageAssessment ? <tr data-silage-assessment="1"><td>{silageAssessmentLabel(current.s.lines)}</td><td>{fmtMoney(-current.s.silageAssessment)}</td></tr> : null}
                    {kind === 'grower' ? <tr><td>Held off this check</td><td>{fmtMoney(current.s.held)}</td></tr> : null}
                    <tr><td><strong>Net payment due</strong></td><td><strong>{fmtMoney(current.s.net)}</strong></td></tr>
                  </tbody>
                </table>
                <div className="btn-row">
                  <button type="button" className="btn btn-primary" onClick={() => openDoc(`Settlement — ${partyName(current)}`, sheetFor(current), 'settlement')}>
                    Settlement sheet
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => openDoc(`Load sheet — ${partyName(current)}`, loadsFor(current), 'load')}>
                    Load sheet
                  </button>
                </div>
                {dry && kind === 'grower' && current.id ? (() => {
                  const mine = lines.filter((line) => (line.growerId || '') === current.id)
                  const done = mine.filter((line) => line.settled)
                  return (
                    <div style={{ marginTop: 16 }} data-dry-settle="1">
                      <h3 className="section-title">Settled loads</h3>
                      <p className="muted">Finalize or mark paid when this settlement is final. Every load it includes becomes settled and never moves: not when tons are entered on other loads, not when a contract date or amount changes. A load with no tons, no moisture, or held off this check is left open.</p>
                      <p data-settled-count="1">{done.length} of {mine.length} load{mine.length === 1 ? '' : 's'} settled.</p>
                      <div className="btn-row" style={{ alignItems: 'center' }}>
                        <button type="button" className="btn btn-primary" data-finalize-settlement="1" onClick={() => settleSelected('finalized')}>Finalize settlement</button>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.9em' }}>
                          <span>Paid date</span>
                          <input type="date" data-paid-date="1" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
                        </label>
                        <button type="button" className="btn btn-secondary" data-mark-paid="1" onClick={() => settleSelected('paid')}>Mark paid</button>
                        {done.length ? <button type="button" className="btn btn-secondary" data-unsettle-all="1" onClick={() => unsettle(done.map((line) => line.ticketNumber))}>Unsettle all</button> : null}
                      </div>
                      {settleNote ? <NoteLine text={settleNote} className="banner ok" data-settle-note="1" /> : null}
                      {done.length ? (
                        <table className="data-table">
                          <thead><tr><th>Ticket</th><th>Contract</th><th>Settled</th><th></th></tr></thead>
                          <tbody>
                            {done.map((line) => (
                              <tr key={line.ticketNumber} data-settled-row={line.ticketNumber}>
                                <td>{line.ticketNumber}</td>
                                <td>{(s.contracts || []).find((contract) => contract.id === line.contractId)?.name || M.contractProblemText(line) || '—'}</td>
                                <td><span className="flag">Settled</span> {line.settledAs === 'paid' ? `Paid ${line.paidDate || M.F.localDay(line.settledAt || '')}` : `Finalized ${M.F.localDay(line.settledAt || '')}`}</td>
                                <td><button type="button" className="btn btn-secondary btn-sm" data-unsettle={line.ticketNumber} onClick={() => unsettle([line.ticketNumber])}>Unsettle</button></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : null}
                    </div>
                  )
                })() : null}
                {kind === 'trucking' && current.s.trucks?.length ? (
                  <div style={{ marginTop: 16 }}>
                    <h3 className="section-title">Trucks</h3>
                    <p className="muted">The hauler settlement and load sheet break these trucks into their own sections. Open one truck on its own here.</p>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Truck</th>
                          <th>Loads</th>
                          <th>Wet tons</th>
                          <th>{payTonsLabel(kind, current.s.lines, 'Pay tons')}</th>
                          <th>Hauling</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {current.s.trucks.map((truck) => (
                          <tr key={truck.key || 'none'}>
                            <td>{truck.label}</td>
                            <td>{truck.totals.loads}</td>
                            <td>{fmtTons(truck.totals.wetTons)}</td>
                            <td>{fmtTons(truck.totals.payTons)}</td>
                            <td>{fmtMoney(truck.net)}</td>
                            <td>
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openTruckDocs(truck, 'settlement')}>
                                Settlement
                              </button>{' '}
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openTruckDocs(truck, 'load')}>
                                Load sheet
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </section>
            ) : null}
          </div>
        </Fragment>
      )}
      {docView}
    </Fragment>
  )
}

export function PayoutCalendar({ commodity }) {
  const growers = D.useStore((st) => st.growers) || []
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const hmcLoads = D.useStore((st) => st.loads) || []
  const settings = D.useStore((st) => st.dairySettings) || {}
  const cass = useCass()
  const { lines } = useHarvestLines(commodity === 'hmc' ? 'corn_silage' : commodity)
  const [docView, openDoc] = useDocument()
  const calendar = R.useMemo(() => {
    if (commodity === 'hmc') return M.payoutCalendar({ commodity: 'hmc', growers, contracts: hmcContracts, loads: hmcLoads, settings, calculateLoad: D.calculateLoad })
    return M.payoutCalendar({ commodity, growers, contracts: cass.contracts, lines })
  }, [commodity, growers, hmcContracts, hmcLoads, settings, cass.contracts, lines])
  return (
    <section className="panel panel-pad" data-payout-calendar="1">
      <h2 className="section-title">Payout calendar — {M.commodityLabel(commodity)}</h2>
      <p className="muted">Each grower is a row. Each payout date from the contract is a column. A landowner split is the next row when the contract calls for a separate check. A lien holder is listed on the grower’s check and is not paid a second time.</p>
      {calendar.rows.length ? (
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Grower</th>
                {calendar.dates.map((date) => (
                  <th key={date.key}>{date.label}</th>
                ))}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {calendar.rows.map((row) => (
                <Fragment key={row.growerId || row.growerName}>
                  <tr>
                    <td>{row.growerName}</td>
                    {calendar.dates.map((date) => (
                      <td key={date.key}>{fmtMoney(row.cells[date.key] || 0)}</td>
                    ))}
                    <td>{fmtMoney(row.total)}</td>
                  </tr>
                  {(row.landowners?.length ? row.landowners : row.landowner ? [row.landowner] : []).map((owner) => (
                    <tr key={`${row.growerId}-owner-${owner.contractId || owner.name}`}>
                      <td>
                        Landowner check — {owner.name}
                        {owner.contractName && row.landowners?.length > 1 ? ` · ${owner.contractName}` : ''}
                        {owner.percent ? ` — ${owner.percent}%` : owner.percentMissing ? ' — percent not set (grower is paid 100%)' : ''}
                      </td>
                      {calendar.dates.map((date) => (
                        <td key={date.key}>{fmtMoney(owner.cells[date.key] || 0)}</td>
                      ))}
                      <td>{fmtMoney(owner.total)}</td>
                    </tr>
                  ))}
                  {row.lien ? (
                    <tr>
                      <td>Lien holder — {row.lien.name} (on the grower check)</td>
                      {calendar.dates.map((date) => (
                        <td key={date.key}>{fmtMoney(row.lien.cells[date.key] || 0)}</td>
                      ))}
                      <td>{fmtMoney(row.lien.total)}</td>
                    </tr>
                  ) : null}
                  {M.calendarNotes(row, commodity).map((note) => (
                    <tr key={note} data-calendar-note="1">
                      <td colSpan={calendar.dates.length + 2} className="muted">{note}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No grower payouts for this commodity yet.</Empty>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-secondary" onClick={() => openDoc(`${M.commodityLabel(commodity)} payout calendar`, payoutCalendarSheet({ commodity, calendar }), 'settlement')}>
          Print payout calendar
        </button>
      </div>
      <ClosedSeasonPayments commodity={commodity} />
      {docView}
    </section>
  )
}

const CLOSED_ROLES = { grower: 'Grower', landowner: 'Landowner', hauler: 'Hauler', chopper: 'Chopper', packer: 'Packer' }

/** Payments still owed from seasons already closed, apart from the live season's totals. */
function ClosedSeasonPayments({ commodity }) {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const [connection, setConnection] = R.useState(null)
  R.useEffect(() => {
    const api = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (!api?.qboStatus) return
    Promise.resolve(api.qboStatus()).then(setConnection).catch(() => {})
  }, [])
  const payments = R.useMemo(
    () => Closed.closedPayments({ cass, hmc: { growers, truckingCompanies }, commodities: [commodity], connection }),
    [cass, growers, truckingCompanies, commodity, connection],
  )
  const unpaid = payments.filter((payment) => payment.left > 0)
  const rows = [...unpaid, ...payments.filter((payment) => !(payment.left > 0) && payment.paidByHand)]
  if (!rows.length) return null
  const change = (update) => updateCass((draft) => { draft.quickbooksOnline = update(draft.quickbooksOnline) })
  return (
    <div data-closed-season-payments={commodity} style={{ marginTop: 16 }}>
      <h3 className="section-title">
        {unpaid.length ? `Still unpaid from closed seasons: ${fmtMoney(unpaid.reduce((sum, payment) => sum + payment.left, 0))}` : 'Closed seasons: all paid'}
      </h3>
      <p className="muted">Not part of the season above. Send these from QuickBooks Online, or mark one paid if you paid it by hand or through QuickBooks Desktop.</p>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Due</th>
              <th>Pay to</th>
              <th>Lien holder</th>
              <th>Tickets</th>
              <th>Amount</th>
              <th>Season closed</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((payment) => (
              <tr key={payment.id} data-closed-payment={payment.id}>
                <td>{payment.dueDate || 'No due date'}</td>
                <td>
                  {payment.payeeName}
                  <div className="muted">
                    {CLOSED_ROLES[payment.role]}
                    {payment.role === 'landowner' && payment.growerName ? ` for ${payment.growerName}` : ''}
                    {payment.missingPayee ? `, no matching ${payment.missingPayee.role} on file` : ''}
                  </div>
                </td>
                <td>{payment.lien ? `${payment.lien.name}${payment.lien.phone ? `, ${payment.lien.phone}` : ''}` : '—'}</td>
                <td>{payment.tickets.join(', ') || '—'}</td>
                <td>{fmtMoney(payment.left > 0 ? payment.left : payment.net)}</td>
                <td>{M.F.localDay(payment.closedAt)}</td>
                <td>
                  {payment.left > 0 ? (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => change((qbo) => Closed.markPaid(qbo, payment, { connection }))}>
                      Mark paid
                    </button>
                  ) : (
                    <span>
                      Marked paid{' '}
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => change((qbo) => Closed.undoMarkPaid(qbo, payment))}>
                        Undo
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function PackerSettlements({ commodity }) {
  const cass = useCass()
  const company = D.useStore((st) => st.companyProfile)
  const hmcLoads = D.useStore((st) => st.loads) || []
  const { lines } = useHarvestLines(commodity === 'hmc' ? 'corn_silage' : commodity)
  const tonLabel = commodity === 'hmc' ? 'delivered ton' : 'pay ton'
  const tons = commodity === 'hmc' ? M.hmcPackerTons(hmcLoads) : M.summarize(lines).payTons
  const enabled = commodity === 'hmc' ? programFor(cass, 'hmc').privatePacker === true : M.normalizePricing(commodity, cass.pricing?.[commodity]).privatePacker
  const [selected, setSelected] = R.useState('')
  const [docView, openDoc] = useDocument()
  const bills = M.campaignPackerBills(cass.packers, commodity, tons, enabled)
  const packers = bills.map((bill) => (cass.packers || []).find((packer) => packer.id === bill.companyId)).filter(Boolean)
  const current = packers.find((packer) => packer.id === selected) || packers[0]
  const billFor = (packer) => bills.find((bill) => bill.companyId === packer.id) || M.packerBill(packer, commodity, tons)
  const sheetFor = (packer) => packerSettlementSheet({ commodity, bill: billFor(packer), party: packer, company, tonLabel })
  return (
    <section className="panel panel-pad" data-packer-settlements="1">
      <h2 className="section-title">Packer companies — {M.commodityLabel(commodity)}</h2>
      <p className="muted">
        A settlement sheet is included when Private packer is yes for this commodity. The rate, hours or tons, fuel, and mobilization come from the company on CPHT. Come full, leave full leaves fuel and DEF off the sheet.{commodity === 'hmc' ? ' Loads rejected for heat are left out of the tons.' : ''}
      </p>
      {!packers.length ? (
        <Empty>
          {enabled
            ? 'No private packer companies for this commodity. Add a custom packer on CPHT. An in-house packer stays in the dairy’s packing equipment cost.'
            : 'Private packer is no for this commodity. Choose yes on Pricing Rules to add their rates for the campaign.'}
        </Empty>
      ) : (
        <div className="split-layout grower-workspace">
          <section className="panel">
            {packers.map((packer) => {
              const bill = billFor(packer)
              return (
                <button key={packer.id} type="button" className={`list-item${current && packer.id === current.id ? ' is-active' : ''}`} onClick={() => setSelected(packer.id)}>
                  <div className="list-title">{packer.name || 'Packer'}</div>
                  <div className="list-meta">
                    {packer.operatorType === 'inhouse' ? 'In-house' : 'Custom operator'} · {fmtMoney(bill.net)}
                  </div>
                </button>
              )
            })}
            <div className="panel-pad">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => openDoc(`All ${M.commodityLabel(commodity)} packer settlements`, packers.map(sheetFor).join(''), 'settlement')}
              >
                Print all settlement sheets
              </button>
            </div>
          </section>
          {current ? (
            <section className="panel panel-pad">
              <h2 className="section-title" style={{ marginTop: 0 }}>
                {current.name || 'Packer'}
              </h2>
              <table className="data-table">
                <tbody>
                  <tr><td>Company type</td><td>{current.operatorType === 'inhouse' ? 'In-house company' : 'Custom operator company'}</td></tr>
                  <tr><td>{billFor(current).service.payBasis === 'hour' ? 'Hours' : tonLabel}</td><td>{billFor(current).service.payBasis === 'hour' ? fmtTons(billFor(current).service.hours, 1) : fmtTons(billFor(current).tons, 1)}</td></tr>
                  <tr><td>Operator pay</td><td>{fmtMoney(billFor(current).pay)}</td></tr>
                  <tr><td>Mobilization fee</td><td>{fmtMoney(billFor(current).mobilization)}</td></tr>
                  <tr><td>Red diesel charged back</td><td>{fmtMoney(-billFor(current).red)}</td></tr>
                  <tr><td>DEF charged back</td><td>{fmtMoney(-billFor(current).def)}</td></tr>
                  <tr><td>Fuel</td><td>{billFor(current).service.comeFullLeaveFull ? 'Come full, leave full' : 'Purchased from the main company'}</td></tr>
                  <tr><td><strong>Net payment due</strong></td><td><strong>{fmtMoney(billFor(current).net)}</strong></td></tr>
                </tbody>
              </table>
              <div className="btn-row">
                <button type="button" className="btn btn-primary" onClick={() => openDoc(`Settlement — ${current.name || 'Packer'}`, sheetFor(current), 'settlement')}>
                  Settlement sheet
                </button>
              </div>
            </section>
          ) : null}
        </div>
      )}
      {docView}
    </section>
  )
}

/** Finalize / Mark paid and Unsettle for the grower picked on the HMC Settlements screen above. */
function HmcSettledPanel() {
  const growers = D.useStore((st) => st.growers) || []
  const contracts = D.useStore((st) => st.contracts) || []
  const loads = D.useStore((st) => st.loads) || []
  const selected = D.useStore((st) => st.selectedGrowerId)
  const growerId = selected || growers[0]?.id || null
  const grower = growers.find((item) => item.id === growerId) || null
  const [note, setNote] = R.useState('')
  const [paidDate, setPaidDate] = R.useState(localToday)
  if (!grower) return null
  const mine = loads.filter((load) => load.growerId === growerId)
  const done = mine.filter((load) => HmcSettled.isSettled(load))
  const bushelsOf = (load) => M.hmcLoadBushels(load, D.calculateLoad)

  function settle(as) {
    const state = D.useStore.getState()
    const result = HmcSettled.settleLoads({ growerId, contracts: state.contracts, loads: state.loads, bushelsOf, as, now: new Date(), paidDate, assessmentOf: (load) => M.hmcLoadAssessment(load, state.contracts, state.dairySettings, D.calculateLoad) })
    const kept = result.settled ? saveRecord(() => D.useStore.setState({ loads: result.loads })) : { ok: true }
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    const skipped = result.skipped.length ? ` ${result.skipped.length} not settled: ${result.skipped.slice(0, 6).map((row) => `${row.ticketNumber} (${row.reason})`).join(', ')}${result.skipped.length > 6 ? ', …' : ''}.` : ''
    setNote(`${result.settled} load${result.settled === 1 ? '' : 's'} settled as ${as === 'paid' ? `paid (${paidDate || localToday()})` : 'finalized'}. Settled loads do not move.${skipped}`)
  }

  function unsettle(tickets) {
    if (!tickets.length) return
    const text = tickets.length === 1 ? `ticket ${tickets[0]}` : `${tickets.length} loads`
    if (typeof window.confirm === 'function' && !window.confirm(`Unsettle ${text}? After this the load can move: its contract, grower, weights and moisture can be changed, it can be removed, and its pay can change. Settle it again when the settlement is final.`)) return
    const state = D.useStore.getState()
    const result = HmcSettled.unsettleLoads(state.loads, tickets)
    const kept = result.count ? saveRecord(() => D.useStore.setState({ loads: result.loads })) : { ok: true }
    setNote(!kept.ok ? kept.message : `${result.count} load${result.count === 1 ? '' : 's'} unsettled. ${result.count === 1 ? 'It' : 'They'} can move again.`)
  }

  return (
    <section className="panel panel-pad" style={{ marginTop: 16 }} data-hmc-settle="1">
      <h2 className="section-title" style={{ marginTop: 0 }}>Settled loads — {grower.name}</h2>
      <AssessmentReminder commodity="hmc" />
      <p className="muted">Finalize or mark paid when this grower's settlement is final. Every load in its pay becomes settled and never moves: its contract, weights and moisture cannot be changed and it cannot be removed. Loads with no contract, no tons, no moisture, no CME price, or held off the check (over the contracted bushels) are left open and named in the message. Paid loads keep the prices they were paid at.</p>
      <p data-settled-count="1">{done.length} of {mine.length} load{mine.length === 1 ? '' : 's'} settled.</p>
      <div className="btn-row" style={{ alignItems: 'center' }}>
        <button type="button" className="btn btn-primary" data-finalize-settlement="1" onClick={() => settle('finalized')}>Finalize settlement</button>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.9em' }}>
          <span>Paid date</span>
          <input type="date" data-paid-date="1" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
        </label>
        <button type="button" className="btn btn-secondary" data-mark-paid="1" onClick={() => settle('paid')}>Mark paid</button>
        {done.length ? <button type="button" className="btn btn-secondary" data-unsettle-all="1" onClick={() => unsettle(done.map((load) => load.ticketNumber))}>Unsettle all</button> : null}
      </div>
      {note ? <NoteLine text={note} className="banner ok" data-settle-note="1" /> : null}
      {done.length ? (
        <table className="data-table">
          <thead><tr><th>Ticket</th><th>Contract</th><th>Settled</th><th></th></tr></thead>
          <tbody>
            {done.map((load) => (
              <tr key={load.id || load.ticketNumber} data-settled-row={load.ticketNumber}>
                <td>{load.ticketNumber}</td>
                <td>{contracts.find((contract) => contract.id === load.contractId)?.name || '—'}</td>
                <td><span className="flag">Settled</span> {load.settledAs === 'paid' ? `Paid ${load.paidDate || M.F.localDay(load.settledAt || '')}` : `Finalized ${M.F.localDay(load.settledAt || '')}`}</td>
                <td><button type="button" className="btn btn-secondary btn-sm" data-unsettle={load.ticketNumber} onClick={() => unsettle([load.ticketNumber])}>Unsettle</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  )
}

export function SettlementsScreen({ Hmc }) {
  const [commodity, setCommodity] = useView('settlements', 'hmc')
  const cass = useCass()
  // The HMC screen only refigures its assessment form when HMC loads change. This opens it fresh when a dry corn or closed-season payment changes the form.
  const otherCorn = R.useMemo(() => (commodity === 'hmc' ? JSON.stringify(CheckoffReport.buildReports([], [], [], { cass })) : ''), [commodity, cass])
  return (
    <div className="page cass-page">
      <CommodityBar note="The payout calendar lists every grower, the contract payout dates, a landowner split when the contract asks for separate checks, and the lien holder on the grower’s check.">
        <CommodityPicker value={commodity} onChange={setCommodity} label="Settlements for commodity" />
      </CommodityBar>
      {commodity === 'hmc' ? (
        <Fragment>
          {Hmc ? <Hmc key={otherCorn} /> : null}
          <HmcSettledPanel />
          <PayoutCalendar commodity={commodity} />
          <PackerSettlements commodity={commodity} />
        </Fragment>
      ) : (
        <Fragment>
          <Header kicker="Settlements" title={`Settlements — ${M.commodityLabel(commodity)}`} lead={`Every matched load is paid from its lab-adjusted tons.${F.contractRule(commodity)?.haulTargetDmPct ? ' Growers are paid at 12% moisture, truckers and choppers at 30%.' : ''} Hauler sheets list each truck in its own section. Truck sheets do the same for one truck number. Held loads stay off the grower check only.`} />
          <CommoditySettlements commodity={commodity} />
          <PayoutCalendar commodity={commodity} />
          <PackerSettlements commodity={commodity} />
        </Fragment>
      )}
    </div>
  )
}
