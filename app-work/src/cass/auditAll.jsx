import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, programFor, M } from './store.js'
import { Header, useDocument, Empty } from './ui.jsx'
import { focusCassTicket } from './auditFocus.js'
import { auditAll } from './auditChecks.cjs'
import T from './auditTrace.cjs'
import { walkthroughHtml, findingsHtml } from './auditDoc.cjs'

const SCREEN_CSS = `
.audit-all .aa-summary{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.audit-all .aa-verdict{font-size:20px;font-weight:700;margin:0}
.audit-all .aa-pass{color:#1d6b3a}.audit-all .aa-warn{color:#8a5a00}.audit-all .aa-fail{color:#9b2c1f}
.audit-all .aa-count{display:inline-block;min-width:22px;padding:1px 7px;border-radius:10px;font-size:12px;font-weight:600;text-align:center;margin-left:6px}
.audit-all .aa-c-error{background:#fbe4e1;color:#9b2c1f}.audit-all .aa-c-warn{background:#fdf1d8;color:#8a5a00}.audit-all .aa-c-info{background:#e8efe9;color:#3d5a48}
.audit-all .aa-section{margin-top:16px}
.audit-all .aa-section h2{display:flex;align-items:center;gap:4px;margin:0 0 8px;font-size:1.05rem}
.audit-all details.aa-group{border-top:1px solid var(--line,#d4cdc0);padding:6px 0}
.audit-all details.aa-group summary{cursor:pointer;font-weight:600;list-style-position:inside}
.audit-all .aa-list{list-style:none;margin:6px 0 0;padding:0}
.audit-all .aa-list li{display:flex;gap:8px;align-items:flex-start;justify-content:space-between;padding:5px 0 5px 14px;border-top:1px dashed #eee8dc;font-size:13px}
.audit-all .aa-list li .btn-row{margin:0;flex-shrink:0;gap:6px}
.audit-all .aa-ok-line{color:#1d6b3a;font-size:13px;margin:0}
.audit-all .aa-walk-pick{display:grid;grid-template-columns:minmax(180px,240px) minmax(260px,1fr) auto;gap:12px;align-items:end}
.audit-all .aa-walk-body{margin-top:14px;border-top:1px solid var(--line,#d4cdc0);padding-top:14px}
`

function cassContext(cass, commodity, main) {
  return {
    commodity,
    harvest: cass.harvests?.[commodity],
    program: programFor(cass, commodity),
    pricing: cass.pricing?.[commodity],
    contracts: cass.contracts,
    growers: main.growers,
    fields: cass.fields,
    truckUnits: main.truckUnits,
    truckingCompanies: main.truckingCompanies,
    choppers: cass.choppers,
    pileScales: cass.pileScales,
    homeLocation: cass.homeLocation,
  }
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

function stamp() {
  return new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function cassLoadLabel(line, growers) {
  const grower = growers.find((item) => item.id === line.growerId)
  const who = grower?.name || line.customer || 'No customer'
  const tons = line.payTons != null ? `${line.payTons.toFixed(2)} pay t` : `${Number(line.wetTons || 0).toFixed(2)} wet t`
  return `#${line.ticketNumber || '(none)'} · ${who} · ${tons}`
}

function hmcLoadLabel(load, growers) {
  const grower = growers.find((item) => item.id === load.growerId)
  return `#${load.ticketNumber || '(none)'} · ${grower?.name || 'No grower'} · ${Number(load.deliveredTons || 0).toFixed(2)} t · ${load.date || 'no date'}`
}

function Count({ n, kind }) {
  if (!n) return null
  return <span className={`aa-count aa-c-${kind}`}>{n}</span>
}

function Walkthrough({ main, cass, pick, setPick }) {
  const [docView, openDoc] = useDocument()
  const commodity = pick.commodity
  const options = R.useMemo(() => {
    if (commodity === 'hmc') {
      const loads = main.loads || []
      const best = T.representativeHmcLoad(loads)
      return { list: loads.map((load) => [load.id || String(load.ticketNumber), hmcLoadLabel(load, main.growers)]), best: best ? best.id || String(best.ticketNumber) : '', loads }
    }
    const lines = M.presentHarvest(cassContext(cass, commodity, main)).lines
    const best = T.representativeLine(lines)
    return { list: lines.map((line) => [line.ticketNumber, cassLoadLabel(line, main.growers)]), best: best ? best.ticketNumber : '' }
  }, [commodity, cass, main])
  const chosen = pick.key && options.list.some(([key]) => key === pick.key) ? pick.key : options.best
  const trace = R.useMemo(() => {
    if (!chosen) return null
    if (commodity === 'hmc') {
      const load = options.loads.find((item) => (item.id || String(item.ticketNumber)) === chosen)
      return T.traceHmcLoad({ load, contracts: main.contracts, growers: main.growers, settings: main.dairySettings, calculateLoad: D.calculateLoad, tranchePrice: D.tranchePrice, asOf: today() })
    }
    return T.traceCassLoad(cassContext(cass, commodity, main), chosen)
  }, [chosen, commodity, cass, main, options])
  const html = R.useMemo(() => walkthroughHtml(trace), [trace])
  const hmcMissing = commodity === 'hmc' && typeof D.calculateLoad !== 'function'
  return (
    <section className="panel panel-pad aa-section" id="audit-walkthrough" data-audit-walkthrough="1">
      <h2 className="section-title">Follow one load, step by step</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Pick a commodity and a load. The original inputs are listed first, then every step of the math with the numbers plugged in. Each result is the app's own number; a ✓ means the formula shown gives the same answer.
      </p>
      <div className="aa-walk-pick">
        <div className="field">
          <label htmlFor="auditWalkCommodity">Commodity</label>
          <select id="auditWalkCommodity" value={commodity} onChange={(event) => setPick({ commodity: event.target.value, key: '' })}>
            {M.COMMODITIES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="auditWalkLoad">Load {options.best && chosen === options.best ? '(representative load picked)' : ''}</label>
          <select id="auditWalkLoad" value={chosen} onChange={(event) => setPick({ commodity, key: event.target.value })} disabled={!options.list.length}>
            {options.list.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
                {key === options.best ? ' — representative' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="btn-row" style={{ margin: 0 }}>
          <button type="button" className="btn btn-accent" disabled={!trace} onClick={() => openDoc(trace.title, walkthroughHtml(trace, { generatedAt: stamp(), company: main.company?.shortName || main.company?.legalName || '' }), 'load')}>
            Print / save PDF
          </button>
        </div>
      </div>
      {hmcMissing ? (
        <p className="banner warn" style={{ marginTop: 12 }}>
          This window did not hand over the HMC load math, so the HMC walkthrough cannot run. Update the app and try again.
        </p>
      ) : !options.list.length ? (
        <Empty>No {M.commodityLabel(commodity)} loads yet.</Empty>
      ) : trace ? (
        <div className="aa-walk-body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : null}
      {docView}
    </section>
  )
}

export function AuditAllScreen() {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const loads = D.useStore((st) => st.loads) || []
  const contracts = D.useStore((st) => st.contracts) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const dairySettings = D.useStore((st) => st.dairySettings) || {}
  const company = D.useStore((st) => st.companyProfile) || {}
  const [runAt, setRunAt] = R.useState(() => stamp())
  const [runs, setRuns] = R.useState(0)
  const [show, setShow] = R.useState('all')
  const [pick, setPick] = R.useState(() => {
    const first = M.CASS_IDS.find((id) => (cass.harvests?.[id]?.loads || []).length)
    return { commodity: first || (loads.length ? 'hmc' : 'corn_silage'), key: '' }
  })
  const [docView, openDoc] = useDocument()
  const main = R.useMemo(() => ({ growers, loads, contracts, truckUnits, truckingCompanies, dairySettings, company }), [growers, loads, contracts, truckUnits, truckingCompanies, dairySettings, company])
  const report = R.useMemo(() => {
    const cassContexts = {}
    for (const id of M.CASS_IDS) cassContexts[id] = cassContext(cass, id, main)
    return auditAll({
      cassContexts,
      hmc: { loads, contracts, growers, settings: dairySettings },
      growers,
      truckUnits,
      truckingCompanies,
      calculateLoad: D.calculateLoad,
      tranchePrice: D.tranchePrice,
      heldLoads: M.Held.heldTickets(cass),
      rfv: cass.rfv,
      cmeMarket: cass.cmeMarket,
      asOf: today(),
    })
    // runs re-runs the audit on demand even when nothing changed
  }, [cass, main, loads, contracts, growers, dairySettings, truckUnits, truckingCompanies, runs])

  function rerun() {
    setRuns((n) => n + 1)
    setRunAt(stamp())
  }

  function go(link) {
    if (!link) return
    const store = D.useStore.getState()
    const dryTarget = link.commodity === 'dry_corn' ? { 'cass-load': 'loads', grower: 'contracts' }[link.kind] || (link.kind === 'screen' ? { cass: 'loads', pricing: 'pricing', pgcil: 'pricing', settlements: 'settlements', export: 'export' }[link.screen] : null) : null
    if (dryTarget) {
      if (link.kind === 'cass-load') focusCassTicket(link.commodity, link.ticket)
      updateCass((draft) => {
        draft.views = { ...(draft.views || {}), harvestDay: 'dry_corn', dryCornDay: dryTarget }
      })
      store.setScreen('harvest')
      return
    }
    if (link.kind === 'cass-load') {
      focusCassTicket(link.commodity, link.ticket)
      updateCass((draft) => {
        draft.commodity = link.commodity
      })
      store.setScreen('cass')
    } else if (link.kind === 'hmc-load') {
      store.setScreen('audit')
    } else if (link.kind === 'grower') {
      if (store.setSelectedGrowerId) store.setSelectedGrowerId(link.growerId)
      updateCass((draft) => {
        draft.views = { ...(draft.views || {}), growers: link.commodity || 'hmc' }
      })
      store.setScreen('growers')
    } else if (link.kind === 'screen') {
      if (link.commodity && (link.screen === 'pgcil' || link.screen === 'pricing' || link.screen === 'settlements')) {
        updateCass((draft) => {
          draft.views = { ...(draft.views || {}), [link.screen]: link.commodity, ...(link.screen === 'settlements' ? { settlementsKind: 'chopper' } : {}) }
        })
      }
      store.setScreen(link.screen)
    }
  }

  function applyFix(fix) {
    const store = D.useStore.getState()
    if (!fix?.loadId || typeof store.updateLoad !== 'function') return
    store.updateLoad(fix.loadId, { [fix.field]: fix.value })
    rerun()
  }

  function showMath(link) {
    if (link.kind === 'cass-load') setPick({ commodity: link.commodity, key: link.ticket })
    else setPick({ commodity: 'hmc', key: link.loadId || link.ticket })
    setTimeout(() => document.getElementById('audit-walkthrough')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }

  const verdict = report.status === 'pass' ? ['aa-pass', 'Pass — everything checked out'] : report.status === 'warn' ? ['aa-warn', 'Pass with items to check'] : ['aa-fail', 'Fail — problems found']
  const visible = (row) => show === 'all' || row.severity === show
  return (
    <div className="page cass-page audit-all" data-cass-screen="auditall">
      <style>{SCREEN_CSS}</style>
      <Header
        kicker="Season check"
        title="Audit all"
        lead="Checks every entry on CASS, HMC harvest, and the Load audit for missing pieces, records that point at nothing, and math that does not add up. Then follow any single load through every step of its math."
      />
      <section className="panel panel-pad" data-audit-summary={report.status}>
        <div className="aa-summary">
          <p className={`aa-verdict ${verdict[0]}`}>{verdict[1]}</p>
          <span>
            Problems
            <Count n={report.errors} kind="error" />
          </span>
          <span>
            To check
            <Count n={report.warnings} kind="warn" />
          </span>
          <span>
            Notes
            <Count n={report.notes} kind="info" />
          </span>
          <span className="muted">
            {report.loadsChecked.toLocaleString()} loads and {report.stepsChecked.toLocaleString()} math steps checked · run {runAt}
          </span>
        </div>
        <div className="btn-row" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-primary" onClick={rerun}>
            Run audit again
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => openDoc('Audit all findings', findingsHtml(report, { generatedAt: stamp(), company: company.shortName || company.legalName || '' }), 'load')}>
            Print findings
          </button>
          {[
            ['all', 'All'],
            ['error', 'Problems'],
            ['warn', 'To check'],
            ['info', 'Notes'],
          ].map(([id, label]) => (
            <button key={id} type="button" className={`chip${show === id ? ' is-active' : ''}`} onClick={() => setShow(id)}>
              {label}
            </button>
          ))}
        </div>
        {typeof D.calculateLoad !== 'function' ? (
          <p className="banner warn" style={{ marginTop: 12 }}>
            The HMC load math was not handed to Audit all, so HMC loads were checked for missing fields only.
          </p>
        ) : null}
      </section>
      {report.sections.map((section) => {
        const groups = section.groups.map((group) => ({ ...group, findings: group.findings.filter(visible) })).filter((group) => group.findings.length)
        return (
          <section key={section.id} className="panel panel-pad aa-section" data-audit-section={section.id}>
            <h2>
              {section.label}
              <Count n={section.errors} kind="error" />
              <Count n={section.warnings} kind="warn" />
              <Count n={section.notes} kind="info" />
            </h2>
            {!section.groups.length ? <p className="aa-ok-line">No problems found.</p> : null}
            {section.groups.length && !groups.length ? <p className="muted">Nothing in this view.</p> : null}
            {groups.map((group) => (
              <details key={group.title} className="aa-group" open={group.severity === 'error' && group.findings.length <= 10}>
                <summary>
                  {group.title}
                  <Count n={group.findings.length} kind={group.severity} />
                </summary>
                <ul className="aa-list">
                  {group.findings.slice(0, 200).map((row) => (
                    <li key={row.id} data-audit-finding={row.severity}>
                      <span>{row.message}</span>
                      <span className="btn-row">
                        {row.link && (row.link.kind === 'cass-load' || row.link.kind === 'hmc-load') ? (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => showMath(row.link)}>
                            Show math
                          </button>
                        ) : null}
                        {row.fix ? (
                          <button type="button" className="btn btn-primary btn-sm" onClick={() => applyFix(row.fix)} title="Changes the saved load. Run the audit again to confirm.">
                            {row.fix.label}
                          </button>
                        ) : null}
                        {row.link ? (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => go(row.link)} title={row.link.kind === 'hmc-load' ? `Opens the Load audit. Search ticket ${row.link.ticket}.` : undefined}>
                            Open
                          </button>
                        ) : null}
                      </span>
                    </li>
                  ))}
                  {group.findings.length > 200 ? <li className="muted">…and {group.findings.length - 200} more. Print findings for the full list.</li> : null}
                </ul>
              </details>
            ))}
          </section>
        )
      })}
      <Walkthrough main={main} cass={cass} pick={pick} setPick={setPick} />
      {docView}
    </div>
  )
}
