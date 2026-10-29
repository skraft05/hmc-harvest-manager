import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, programFor, M, F } from './store.js'
import { CommodityPicker, CommodityBar, Header, Results, fmtMoney, fmtTons, Empty, useDocument } from './ui.jsx'
import { useHarvestLines } from './cass.jsx'
import { useView } from './pgcil.jsx'
import { settlementSheet, loadSheet } from './docs.js'

const KINDS = [
  ['grower', 'Growers'],
  ['chopper', 'Chopper companies'],
  ['trucking', 'Trucking / hauling companies'],
  ['truck', 'Trucks'],
]

function CommoditySettlements({ commodity }) {
  const s = useCass()
  const { lines, pricing } = useHarvestLines(commodity)
  const growers = D.useStore((st) => st.growers)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const company = D.useStore((st) => st.companyProfile)
  const [kind, setKind] = R.useState('grower')
  const [selected, setSelected] = R.useState('')
  const [docView, openDoc] = useDocument()
  const program = F.normalizeProgram(programFor(s, commodity))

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
      const settlement = M.settlementFor(kind, id, lines)
      return { id, party: partyOf(id, settlement), s: settlement }
    })
    .sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || String(a.party?.name || '').localeCompare(String(b.party?.name || ''), undefined, { numeric: true }))
  const current = parties.find((p) => p.id === selected) || parties.find((p) => p.id) || parties[0]
  const unassignedLabel =
    kind === 'grower' ? 'No contract / grower' : kind === 'chopper' ? 'No chopper set' : kind === 'truck' ? 'No truck number' : 'No hauler set'
  const kindLabel = KINDS.find((item) => item[0] === kind)[1].toLowerCase()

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
      <section className="panel panel-pad cass-section">
        <div className="btn-row" style={{ marginTop: 0 }}>
          {KINDS.map(([id, text]) => (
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
              ['Pay tons', fmtTons(M.summarize(lines).payTons)],
              ['Total due (assigned)', fmtMoney(totalNet), 'is-good'],
            ]}
          />
          <div className="split-layout grower-workspace">
            <section className="panel">
              {parties.map((p) => (
                <button key={p.id || 'none'} type="button" className={`list-item${current && p.id === current.id ? ' is-active' : ''}`} onClick={() => setSelected(p.id)}>
                  <div className="list-title">{p.id ? p.party?.name || p.id : unassignedLabel}</div>
                  <div className="list-meta">
                    {p.s.totals.loads} loads
                    {kind === 'trucking' && p.s.trucks ? ` · ${p.s.trucks.filter((truck) => truck.key).length} trucks` : ''}
                    {kind === 'truck' && p.party?.contactName ? ` · ${p.party.contactName}` : ''} · {fmtTons(p.s.totals.payTons)} pay tons · {fmtMoney(p.s.net)}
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
                    <tr><td>Pay (adjusted) tons</td><td>{fmtTons(current.s.totals.payTons)}</td></tr>
                    {kind === 'trucking' || kind === 'truck' ? <tr><td>Loaded miles</td><td>{fmtTons(current.s.totals.miles, 1)}</td></tr> : null}
                    {kind === 'trucking' || kind === 'truck' ? <tr><td>Trucking</td><td>{fmtMoney(current.s.totals.trucking)}</td></tr> : null}
                    {kind === 'trucking' || kind === 'truck' ? <tr><td>Fuel surcharge</td><td>{fmtMoney(current.s.totals.fuelSurcharge)}</td></tr> : null}
                    {kind === 'truck' && current.party?.contactName ? <tr><td>Hauler</td><td>{current.party.contactName}</td></tr> : null}
                    <tr><td>Gross</td><td>{fmtMoney(current.s.gross)}</td></tr>
                    {kind === 'grower' ? <tr><td>Mileage deduct</td><td>{fmtMoney(-current.s.deductions)}</td></tr> : null}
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
                          <th>Pay tons</th>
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

export function SettlementsScreen({ Hmc }) {
  const [commodity, setCommodity] = useView('settlements', 'hmc')
  return (
    <div className="page cass-page">
      <CommodityBar note={commodity === 'hmc' ? 'HMC grower settlements below.' : 'Settlement and load sheets for each grower, chopper, hauler, and truck. A hauler sheet splits that hauler’s trucks into their own sections.'}>
        <CommodityPicker value={commodity} onChange={setCommodity} label="Settlements for commodity" />
      </CommodityBar>
      {commodity === 'hmc' ? (
        Hmc ? <Hmc /> : null
      ) : (
        <Fragment>
          <Header kicker="Settlements" title={`Settlements — ${M.commodityLabel(commodity)}`} lead="Every matched load is paid from its lab-adjusted tons. Hauler sheets list each truck in its own section. Truck sheets do the same for one truck number. Held loads stay off the grower check only." />
          <CommoditySettlements commodity={commodity} />
        </Fragment>
      )}
    </div>
  )
}
