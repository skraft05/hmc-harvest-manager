import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, M } from './store.js'
import { Header, Empty } from './ui.jsx'
import MC from './mathCheck.cjs'
import { useMathSources } from './mathSources.js'

const SCREEN_CSS = `
.math-check .mc-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
.math-check .mc-card{margin-top:16px}
.math-check .mc-card h2{margin:0 0 4px;font-size:1.1rem}
.math-check .mc-sub{margin:0 0 10px;color:var(--muted,#6b665c);font-size:13px}
.math-check .mc-steps{width:100%;border-collapse:collapse;font-size:13px}
.math-check .mc-steps th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted,#6b665c);padding:6px 8px;border-bottom:1px solid var(--line,#d4cdc0)}
.math-check .mc-steps td{padding:6px 8px;vertical-align:top}
.math-check .mc-steps tr.mc-main td{border-top:1px solid var(--line,#d4cdc0)}
.math-check .mc-steps tr.mc-why td{padding-top:0;color:#4d493f;font-size:12.5px}
.math-check .mc-steps .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.math-check .mc-code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}
.math-check .mc-ok{color:#1d6b3a}.math-check .mc-bad{color:#9b2c1f}
.math-check .mc-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
.math-check .mc-table th,.math-check .mc-table td{text-align:left;padding:5px 8px;border-bottom:1px solid #eee8dc}
.math-check .mc-table .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
`

function fixed(value, digits = 4) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })
}

/* --------------------------------- step breakdown --------------------------------- */

function StepTable({ check }) {
  return (
    <table className="mc-steps" data-math-steps="1">
      <thead>
        <tr>
          <th>#</th>
          <th>Step</th>
          <th>Formula</th>
          <th>Numbers plugged in</th>
          <th className="num">The app's answer</th>
          <th>Formula agrees?</th>
        </tr>
      </thead>
      <tbody>
        {check.steps.map((step) => (
          <Fragment key={`${step.n}-${step.id}`}>
            <tr className="mc-main" data-math-step={step.id}>
              <td>{step.n}</td>
              <td>
                <strong>{step.title}</strong>
              </td>
              <td>{step.formula}</td>
              <td className="mc-code">{step.plugged}</td>
              <td className="num">{step.shown}</td>
              <td>{!step.checked ? <span className="muted">—</span> : step.ok ? <span className="mc-ok">✓ Yes</span> : <span className="mc-bad">✗ No: gives {fixed(step.expected, 4)}</span>}</td>
            </tr>
            <tr className="mc-why">
              <td />
              <td colSpan={5}>
                <em>Why: </em>
                {step.why}
              </td>
            </tr>
          </Fragment>
        ))}
      </tbody>
    </table>
  )
}

function InputsBlock({ check }) {
  return (
    <details style={{ marginTop: 10 }}>
      <summary>
        <strong>Every input used on this load</strong>
      </summary>
      {check.inputs.map((section) => (
        <div key={section.title} style={{ marginTop: 8 }}>
          <div className="muted" style={{ fontWeight: 600 }}>
            {section.title}
          </div>
          <table className="mc-table">
            <tbody>
              {section.rows.map(([label, value]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </details>
  )
}

/* --------------------------------- one load's card --------------------------------- */

function CheckCard({ check }) {
  return (
    <section className="panel panel-pad mc-card" data-math-card={check.id}>
      <h2>{check.title}</h2>
      <p className="mc-sub">{check.subtitle || ' '}</p>
      <div className="results-strip" style={{ marginBottom: 8 }}>
        {check.results.map(([label, value]) => (
          <div key={label} className="result-cell">
            <div className="label">{label}</div>
            <div className="value">{value}</div>
          </div>
        ))}
      </div>
      <InputsBlock check={check} />
      <h3 style={{ margin: '14px 0 6px' }}>How the app got each answer</h3>
      <StepTable check={check} />
    </section>
  )
}

/* ------------------------------------- screen ------------------------------------- */

export function MathCheckScreen() {
  const cass = useCass()
  const sources = useMathSources(cass)
  const [count, setCount] = R.useState(3)
  const [round, setRound] = R.useState(0)
  const [sample, setSample] = R.useState(null)
  const pool = R.useMemo(() => MC.loadPool(sources), [sources])
  R.useEffect(() => {
    // One random draw on first open, on the button, and when the count changes.
    // An edit elsewhere must not reshuffle the loads, so the pool is not a dependency.
    setSample(MC.pickSample(pool, count))
  }, [round, count])

  const checks = R.useMemo(() => (sample || []).map((item) => MC.buildCheck(sources, item.commodity, item.key)).filter(Boolean), [sample, sources])

  const noMath = typeof D.calculateLoad !== 'function'
  const heldTotal = Object.values(M.Held.heldTickets(cass)).reduce((sum, list) => sum + list.length, 0)
  return (
    <div className="page cass-page math-check" data-cass-screen="mathcheck">
      <style>{SCREEN_CSS}</style>
      <Header
        kicker="Season check"
        title="Math Check"
        lead="Picks random loads from your own data, runs the full calculation, and shows exactly how each answer was reached and why, step by step. The last column works each standard formula out again and compares it with the app's answer."
      />
      {heldTotal ? (
        <div className="banner warn" data-math-held="1" style={{ marginTop: 16 }}>
          {heldTotal} load{heldTotal === 1 ? ' is' : 's are'} flagged Needs grower / field on Harvest Day and left out of this check until a grower is assigned. High Moisture Corn scale tickets also wait there for moisture and bushel weight.
        </div>
      ) : null}
      <section className="panel panel-pad" style={{ marginTop: 16 }}>
        <div className="mc-bar">
          <div>
            <strong>{checks.length}</strong> random load{checks.length === 1 ? '' : 's'} from {new Set(checks.map((check) => check.commodity)).size} commodit{new Set(checks.map((check) => check.commodity)).size === 1 ? 'y' : 'ies'}. Nothing here changes a saved load.
          </div>
          <div className="btn-row" style={{ margin: 0 }}>
            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="mcCount">Loads</label>
              <select id="mcCount" value={count} onChange={(event) => setCount(Number(event.target.value))}>
                {[1, 3, 5, 8].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => setRound((n) => n + 1)} data-math-draw="1">
              Pick new random loads
            </button>
          </div>
        </div>
        {noMath ? <p className="banner warn" style={{ marginTop: 12 }}>This window did not hand over the HMC load math, so only the silage and dry corn commodities can be checked.</p> : null}
      </section>
      {sample && !checks.length ? (
        <section className="panel panel-pad" style={{ marginTop: 16 }}>
          <Empty>There are no loads with enough information to check yet. Add scale tickets and lab moisture (CASS) or loads with moisture and tons (Harvest Day).</Empty>
        </section>
      ) : null}
      {checks.map((check) => (
        <CheckCard key={check.id} check={check} />
      ))}
    </div>
  )
}
