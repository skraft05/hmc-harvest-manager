import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, programFor, M } from './store.js'
import { Header, Empty } from './ui.jsx'
import Fx from './mathFormulas.cjs'
import MC from './mathCheck.cjs'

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
.math-check .mc-steps tr.mc-suspect td{background:#fdf1d8}
.math-check .mc-steps tr.mc-found td{background:#fbe4e1}
.math-check .mc-code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}
.math-check .mc-ok{color:#1d6b3a}.math-check .mc-bad{color:#9b2c1f}.math-check .mc-warn{color:#8a5a00}
.math-check .mc-tag{display:inline-block;margin-left:6px;padding:0 6px;border-radius:8px;background:#fdf1d8;color:#8a5a00;font-size:11px;font-weight:600}
.math-check .mc-verify{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:14px;padding-top:12px;border-top:1px solid var(--line,#d4cdc0)}
.math-check .mc-panel{margin-top:14px;padding:14px;border:1px solid var(--line,#d4cdc0);border-radius:10px;background:#fbfaf6}
.math-check .mc-panel h3{margin:0 0 6px;font-size:1rem}
.math-check .mc-calc{display:grid;grid-template-columns:minmax(260px,1fr) auto;gap:16px;align-items:start}
.math-check .mc-calc input.mc-expr{width:100%;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:16px;padding:8px 10px}
.math-check .mc-keys{display:grid;grid-template-columns:repeat(4,44px);gap:6px}
.math-check .mc-keys button{min-height:40px;border:1px solid var(--line-strong,#bdb5a5);background:#fff;border-radius:8px;font-size:16px;cursor:pointer}
.math-check .mc-answer{font-size:22px;font-weight:700;margin:6px 0}
.math-check textarea{width:100%;min-height:84px}
.math-check .mc-checks{display:flex;flex-wrap:wrap;gap:14px;margin:6px 0}
.math-check .mc-checks label{display:flex;gap:6px;align-items:center}
.math-check .mc-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
.math-check .mc-table th,.math-check .mc-table td{text-align:left;padding:5px 8px;border-bottom:1px solid #eee8dc}
.math-check .mc-table .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.math-check pre.mc-report{white-space:pre-wrap;font-size:12.5px;background:#fff;border:1px solid var(--line,#d4cdc0);border-radius:8px;padding:10px;max-height:320px;overflow:auto}
.math-check .mc-log{list-style:none;margin:6px 0 0;padding:0;font-size:13px}
.math-check .mc-log li{padding:6px 0;border-top:1px dashed #eee8dc}
`

function stamp() {
  return new Date().toISOString()
}

function when(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso || '')
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function fixed(value, digits = 4) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })
}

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

function reportId() {
  return `MC-${stamp().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}`
}

function downloadText(name, content, type = 'text/plain') {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

/* ------------------------------- the app calculator ------------------------------- */

const KEYS = ['7', '8', '9', '÷', '4', '5', '6', '×', '1', '2', '3', '−', '0', '.', '(', ')', '+', '⌫', 'C']

function Calculator({ step, value, onChange }) {
  const result = MC.calculate(value)
  const verdict = MC.compareStep(step, result.value)
  function press(key) {
    if (key === 'C') onChange('')
    else if (key === '⌫') onChange(String(value).slice(0, -1))
    else onChange(`${value}${key}`)
  }
  return (
    <div className="mc-calc" data-math-calculator="1">
      <div>
        <label htmlFor="mcExpr">Calculator</label>
        <input id="mcExpr" className="mc-expr" value={value} onChange={(event) => onChange(event.target.value)} spellCheck={false} autoComplete="off" />
        <div className="mc-answer" aria-live="polite">
          {result.ok ? `= ${fixed(result.value, 6)}` : result.message ? <span className="mc-bad">{result.message}</span> : '= —'}
        </div>
        {verdict.comparable ? (
          <p className={verdict.agree ? 'mc-ok' : 'mc-bad'} style={{ margin: 0 }}>
            {verdict.agree ? `Agrees with the app's ${step.shown}.` : `Differs from the app's ${step.shown} by ${fixed(Math.abs(verdict.difference), 6)}.`}
          </p>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            Type or tap the arithmetic for this step. The app's answer is {step.shown}.
          </p>
        )}
        <div className="btn-row" style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange(step.calc.expression)} disabled={!step.calc.expression}>
            Use the numbers plugged in above
          </button>
        </div>
      </div>
      <div className="mc-keys" role="group" aria-label="Calculator keys">
        {KEYS.map((key) => (
          <button key={key} type="button" onClick={() => press(key)} aria-label={key}>
            {key}
          </button>
        ))}
      </div>
    </div>
  )
}

/* --------------------------------- step breakdown --------------------------------- */

function StepTable({ check, suspected, found }) {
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
            <tr className={`mc-main${suspected === step.id ? ' mc-suspect' : ''}${found === step.id ? ' mc-found' : ''}`} data-math-step={step.id}>
              <td>{step.n}</td>
              <td>
                <strong>{step.title}</strong>
                {step.changed ? <span className="mc-tag">changed on this computer</span> : null}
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

/* ------------------------------------ the fix ------------------------------------ */

function FixPanel({ check, discrepancy, sources, cass, samples, onApplied, onReport }) {
  const formula = Fx.FORMULAS.find((item) => item.id === discrepancy.formulaId)
  const [expr, setExpr] = R.useState(() => {
    const step = check.steps.find((item) => item.id === discrepancy.stepId)
    return step && step.expression ? step.expression : formula.stock
  })
  const [explanation, setExplanation] = R.useState('')
  const [commodities, setCommodities] = R.useState([check.commodity])
  const [preview, setPreview] = R.useState(null)
  const [applied, setApplied] = R.useState(null)
  const signature = `${expr}|${commodities.join(',')}`
  const problems = MC.proposalProblems({ formulaId: formula.id, expr, explanation, commodities })
  const exprProblem = Fx.validate(expr, Object.keys(formula.vars))
  const hand = MC.proposalMatchesHandMath(discrepancy, expr)
  const previewCurrent = preview && preview.signature === signature
  const canApply = !problems.length && hand.ok && previewCurrent && !applied

  function toggle(id) {
    setCommodities((list) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]))
  }

  function show() {
    const change = { formulaId: formula.id, expr, commodities }
    setPreview({ signature, rows: MC.previewChange(sources, change, cass.mathOverrides, samples) })
  }

  function proposal(isApplied, at) {
    return { formulaId: formula.id, label: formula.label, stock: formula.stock, expr: Fx.normalizeExpression(expr), vars: formula.vars, explanation: explanation.trim(), commodities, preview: preview ? preview.rows : [], applied: isApplied, appliedAt: at || '' }
  }

  function apply() {
    const names = commodities.map((id) => M.commodityLabel(id)).join(', ')
    const ok = window.confirm(
      `Change "${formula.label}" for ${names} on THIS computer only?\n\nOther computers keep the stock formula until an official app update is sent. You can put it back from the list at the top of this page.`,
    )
    if (!ok) return
    const at = stamp()
    const id = reportId()
    updateCass((draft) => {
      MC.applyChange(draft, { formulaId: formula.id, expr, explanation, commodities, reportId: id }, at)
    })
    setApplied({ at })
    onApplied()
    onReport({ id, discrepancy, proposal: proposal(true, at) })
  }

  return (
    <div className="mc-panel" data-math-fix="1">
      <h3>You were right. Propose the corrected formula.</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        The app's formula for <strong>{formula.label}</strong> is <span className="mc-code">{formula.stock}</span>. Write what it should be, using only these numbers:
      </p>
      <ul style={{ margin: '0 0 8px', paddingLeft: 18, fontSize: 13 }}>
        {Object.entries(formula.vars).map(([name, meaning]) => (
          <li key={name}>
            <span className="mc-code">{name}</span>: {meaning}
          </li>
        ))}
      </ul>
      <div className="field">
        <label htmlFor="mcFormula">Your formula</label>
        <input id="mcFormula" className="mc-expr mc-code" value={expr} onChange={(event) => setExpr(event.target.value)} spellCheck={false} disabled={Boolean(applied)} />
        {exprProblem ? <p className="mc-bad" style={{ margin: '4px 0 0' }}>{exprProblem}</p> : null}
      </div>
      <p className={hand.ok ? 'mc-ok' : 'mc-warn'} style={{ margin: '8px 0' }} data-math-hand={hand.ok ? 'match' : 'no-match'}>
        {hand.value == null
          ? 'Fix the formula to see what it gives on this load.'
          : hand.ok
            ? `On this load your formula gives ${fixed(hand.value, 6)}, the same as your calculator work (${fixed(discrepancy.expectedValue, 6)}). The fix is confirmed.`
            : `On this load your formula gives ${fixed(hand.value, 6)}, but your calculator work gave ${fixed(discrepancy.expectedValue, 6)}. Adjust the formula until they match.`}
      </p>
      <div className="field">
        <label htmlFor="mcWhy">Why does your formula move the way it does? (required)</label>
        <textarea id="mcWhy" value={explanation} onChange={(event) => setExplanation(event.target.value)} placeholder="Example: the shrink should be taken from the delivered tons before the price is applied, because the buyer only pays for tons at 15.5% moisture." disabled={Boolean(applied)} />
        {MC.explanationProblem(explanation) ? <p className="muted" style={{ margin: '4px 0 0' }}>{MC.explanationProblem(explanation)}</p> : <p className="mc-ok" style={{ margin: '4px 0 0' }}>Explanation written.</p>}
      </div>
      <div style={{ marginTop: 10 }}>
        <strong>Apply it to which commodities?</strong>
        <div className="mc-checks">
          {formula.commodities.map((id) => (
            <label key={id}>
              <input type="checkbox" checked={commodities.includes(id)} onChange={() => toggle(id)} disabled={Boolean(applied)} />
              {M.commodityLabel(id)}
            </label>
          ))}
        </div>
      </div>
      <div className="btn-row" style={{ marginTop: 8 }}>
        <button type="button" className="btn btn-secondary" onClick={show} disabled={Boolean(exprProblem) || !commodities.length}>
          Show before and after on sample loads
        </button>
      </div>
      {preview ? (
        <div data-math-preview="1" style={{ opacity: previewCurrent ? 1 : 0.55 }}>
          {previewCurrent ? null : <p className="mc-warn">The formula or commodities changed. Show before and after again.</p>}
          <table className="mc-table">
            <thead>
              <tr>
                <th>Commodity · ticket</th>
                <th>{formula.label}</th>
                <th>Result on the load</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((row) => (
                <tr key={`${row.commodity}-${row.key}`}>
                  <td>
                    {row.commodityLabel} · {row.ticket || '(none)'}
                  </td>
                  <td className="num">
                    {fixed(row.stepBefore)} → <strong>{fixed(row.stepAfter)}</strong>
                  </td>
                  <td className="num">
                    {row.headlines.map((item) => (
                      <div key={item.label}>
                        {item.label} {fixed(item.before)} → <strong>{fixed(item.after)}</strong>
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
              {!preview.rows.length ? (
                <tr>
                  <td colSpan={3} className="muted">
                    No sample loads are available for those commodities.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}
      {problems.length && explanation.trim() ? (
        <ul className="mc-bad" style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 13 }}>
          {problems.filter((text) => text !== MC.explanationProblem(explanation)).map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      ) : null}
      <div className="btn-row" style={{ marginTop: 12 }}>
        <button type="button" className="btn btn-primary" onClick={apply} disabled={!canApply} data-math-apply="1">
          Apply to my program only
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => onReport({ id: reportId(), discrepancy, proposal: proposal(false, '') })} disabled={Boolean(exprProblem) || MC.explanationProblem(explanation) !== '' || Boolean(applied)}>
          Send as a suggestion only (do not change my program)
        </button>
      </div>
      <p className="muted" style={{ marginBottom: 0 }}>
        Applying changes only this computer, and only when you press the button. Other computers keep the stock formula until an official app update is sent.
      </p>
      {applied ? <p className="banner ok" style={{ marginTop: 10 }}>Applied on this computer {when(applied.at)}. A report was made below. It is the part that goes back for a possible app update.</p> : null}
    </div>
  )
}

/* --------------------------------- one load's card --------------------------------- */

function CheckCard({ check, verdict, setVerdict, sources, cass, samples, onReport }) {
  const [suspected, setSuspected] = R.useState('')
  const [walk, setWalk] = R.useState(null)
  const walkable = R.useMemo(() => check.steps.filter((step) => step.result != null && Number.isFinite(Number(step.result))), [check])
  const found = walk && walk.discrepancy ? walk.discrepancy.stepId : ''
  const current = walk && !walk.discrepancy && !walk.done ? walkable[walk.index] : null
  const compared = current ? MC.compareStep(current, MC.calculate(walk.expressions[current.id] == null ? current.calc.expression : walk.expressions[current.id]).value) : null

  function startWalk() {
    setWalk({ index: 0, marks: {}, expressions: {}, discrepancy: null, done: false })
  }

  function expressionFor(step) {
    const typed = walk.expressions[step.id]
    return typed == null ? step.calc.expression : typed
  }

  function setExpression(step, value) {
    setWalk((state) => ({ ...state, expressions: { ...state.expressions, [step.id]: value } }))
  }

  function mark(step, kind) {
    const expression = expressionFor(step)
    const marks = { ...walk.marks, [step.id]: { expression, verdict: kind } }
    if (kind === 'differs') {
      const discrepancy = MC.discrepancyFrom(check, marks, suspected)
      setWalk({ ...walk, marks, discrepancy })
    } else if (walk.index + 1 >= walkable.length) {
      setWalk({ ...walk, marks, done: true })
    } else {
      setWalk({ ...walk, marks, index: walk.index + 1 })
    }
  }

  const fixable = walk && walk.discrepancy && walk.discrepancy.formulaId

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
      <StepTable check={check} suspected={suspected} found={found} />

      <div className="mc-verify" data-math-verify="1">
        <strong>Verify</strong>
        <button type="button" className={`btn ${verdict === 'passes' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setVerdict(check, 'passes')}>
          Passes
        </button>
        <button type="button" className={`btn ${verdict === 'fails' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setVerdict(check, 'fails')}>
          Fails my math
        </button>
        {verdict === 'passes' ? <span className="mc-ok">Marked as passing. Nothing to change on this load.</span> : null}
      </div>

      {verdict === 'fails' ? (
        <div className="mc-panel" data-math-suspect="1">
          <h3>Where do you think the app went wrong?</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Pick the step you suspect. Then the office person works through the steps with the calculator to find the exact one that differs.
          </p>
          <div className="field" style={{ maxWidth: 420 }}>
            <label htmlFor={`mcSuspect-${check.id}`}>Suspected step</label>
            <select id={`mcSuspect-${check.id}`} value={suspected} onChange={(event) => setSuspected(event.target.value)}>
              <option value="">I am not sure</option>
              {walkable.map((step) => (
                <option key={step.id} value={step.id}>
                  {step.n}. {step.title}
                </option>
              ))}
            </select>
          </div>
          <div className="btn-row">
            <button type="button" className="btn btn-accent" onClick={startWalk} disabled={!walkable.length}>
              {walk ? 'Start the step walk again' : 'Walk the steps with the calculator'}
            </button>
          </div>
        </div>
      ) : null}

      {current ? (
        <div className="mc-panel" data-math-walk="1">
          <h3>
            Step {current.n}: {current.title}
            {suspected === current.id ? <span className="mc-tag">you suspected this one</span> : null}
          </h3>
          <p className="muted" style={{ margin: '0 0 6px' }}>
            Checking {walk.index + 1} of {walkable.length} steps that give a number.
          </p>
          <p style={{ margin: '0 0 4px' }}>
            <strong>Formula:</strong> {current.formula}
          </p>
          <p style={{ margin: '0 0 4px' }}>
            <strong>Numbers plugged in:</strong> <span className="mc-code">{current.plugged}</span>
          </p>
          <p style={{ margin: '0 0 10px' }}>
            <strong>The app's answer:</strong> {current.shown}
          </p>
          <Calculator step={current} value={expressionFor(current)} onChange={(value) => setExpression(current, value)} />
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-secondary" onClick={() => setWalk({ ...walk, index: Math.max(0, walk.index - 1) })} disabled={walk.index === 0}>
              Back
            </button>
            <button type="button" className="btn btn-primary" onClick={() => mark(current, 'ok')}>
              This step is right. Next step
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => mark(current, 'differs')} disabled={!(compared && compared.comparable && !compared.agree)} title="Work the step on the calculator. This button opens when your answer differs from the app's.">
              This is where it differs
            </button>
          </div>
        </div>
      ) : null}

      {walk && walk.done ? (
        <div className="mc-panel" data-math-walk-done="1">
          <h3>Every step agrees with the calculator.</h3>
          <p style={{ margin: 0 }}>
            No step differs, so the problem may be an input (a weight, moisture, price or rate) or a rule rather than the arithmetic. You can still send a note so it can be looked at.
          </p>
          <div className="btn-row" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-secondary" onClick={() => onReport({ id: reportId(), discrepancy: null, proposal: null, notes: `${check.commodityLabel} ticket ${check.ticket}: every step agreed with the calculator${suspected ? `, but the checker suspected "${(check.steps.find((step) => step.id === suspected) || {}).title}"` : ''}.` })}>
              Make a report anyway
            </button>
          </div>
        </div>
      ) : null}

      {walk && walk.discrepancy ? (
        <div className="mc-panel" data-math-discrepancy="1">
          <h3 className="mc-bad">Found it: step {walk.discrepancy.stepNumber}, {walk.discrepancy.stepTitle}</h3>
          <table className="mc-table">
            <tbody>
              <tr>
                <td>The app's value</td>
                <td className="num">{walk.discrepancy.appShown}</td>
              </tr>
              <tr>
                <td>Expected (worked on the calculator)</td>
                <td className="num">{fixed(walk.discrepancy.expectedValue, 6)}</td>
              </tr>
              <tr>
                <td>Calculator work</td>
                <td className="num mc-code">{walk.discrepancy.expectedExpression}</td>
              </tr>
              {walk.discrepancy.suspectedStepTitle ? (
                <tr>
                  <td>You suspected</td>
                  <td className="num">{walk.discrepancy.suspectedStepTitle}{walk.discrepancy.suspectedWasRight ? ' (right)' : ''}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {!fixable ? (
            <p className="muted" style={{ marginBottom: 0 }}>
              This step is part of the app's own program and cannot be changed on this computer. Make a report so it can be looked at for an app update.
            </p>
          ) : null}
          {!fixable ? (
            <div className="btn-row" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => onReport({ id: reportId(), discrepancy: walk.discrepancy, proposal: null })}>
                Make the report
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {fixable ? <FixPanel key={walk.discrepancy.stepId} check={check} discrepancy={walk.discrepancy} sources={sources} cass={cass} samples={samples} onApplied={() => {}} onReport={onReport} /> : null}
    </section>
  )
}

/* ----------------------------- changes, log and reports ----------------------------- */

function ChangesPanel({ cass }) {
  const changes = MC.activeChanges(cass.mathOverrides)
  const log = [...(cass.mathLog || [])].reverse().slice(0, 30)
  function revert(commodity, formulaId) {
    if (!window.confirm('Put this step back to the stock formula on this computer?')) return
    updateCass((draft) => {
      MC.revertChange(draft, commodity, formulaId, stamp())
    })
  }
  return (
    <section className="panel panel-pad" data-math-changes="1">
      <h2 className="section-title">Formula changes on this computer</h2>
      {!changes.length ? (
        <p className="muted" style={{ margin: 0 }}>
          None. Every formula is the stock one that came with the app. A change you apply here stays on this computer only; other computers keep the stock formula until an official app update is sent.
        </p>
      ) : (
        <ul className="mc-log">
          {changes.map((row) => (
            <li key={`${row.commodity}-${row.formulaId}`}>
              <strong>
                {row.commodityLabel}: {row.label}
              </strong>{' '}
              since {when(row.changedAt)}
              <div>
                Stock <span className="mc-code">{row.stock}</span> → now <span className="mc-code">{row.expr}</span>
              </div>
              <div>Why: {row.explanation}</div>
              <div className="btn-row" style={{ marginTop: 4 }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => revert(row.commodity, row.formulaId)}>
                  Revert to the stock formula
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {log.length ? (
        <details style={{ marginTop: 10 }}>
          <summary>Change log ({(cass.mathLog || []).length})</summary>
          <ul className="mc-log" data-math-log="1">
            {log.map((row) => (
              <li key={row.id}>
                {when(row.at)} · {row.action === 'apply' ? 'Changed' : 'Reverted'} · {M.commodityLabel(row.commodity)} · {row.label}
                <div className="muted">
                  <span className="mc-code">{row.from}</span> → <span className="mc-code">{row.to}</span>
                  {row.explanation ? ` · ${row.explanation}` : ''}
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}

function ReportsPanel({ cass, focusId, version }) {
  const reports = [...(cass.mathReports || [])].reverse()
  const [message, setMessage] = R.useState('')
  const [suggested, setSuggested] = R.useState('')
  const [lookupNote, setLookupNote] = R.useState('')
  const typed = R.useRef(false)
  const stored = R.useRef('')
  stored.current = cass.mathReportTo || ''
  R.useEffect(() => {
    if (stored.current.trim()) return undefined
    let live = true
    MC.reportAddressSuggestion({
      current: stored.current,
      online: typeof navigator === 'undefined' ? true : navigator.onLine,
      fetcher: window.hmcDesktop?.getReportAddress,
    }).then((result) => {
      if (!live || typed.current || stored.current.trim()) return
      if (result.status === 'suggested') setSuggested(result.address)
      else if (result.status === 'unavailable') setLookupNote('No address could be suggested right now (you may be offline). Type the address to send reports to.')
    })
    return () => { live = false }
  }, [])
  const reportTo = (cass.mathReportTo || '').trim() ? cass.mathReportTo : suggested
  function acceptSuggested() {
    if (!suggested) return ''
    updateCass((draft) => { draft.mathReportTo = suggested })
    const address = suggested
    setSuggested('')
    return address
  }
  function record(report, kind) {
    updateCass((draft) => {
      const row = (draft.mathReports || []).find((item) => item.id === report.id)
      if (row) row.actions = [...(row.actions || []), { at: stamp(), kind }]
    })
  }
  async function copy(report) {
    try {
      await navigator.clipboard.writeText(report.text)
      record(report, 'copied')
      setMessage('Report copied. Paste it into an email or message.')
      return true
    } catch {
      setMessage('Could not copy automatically. Select the report text and copy it.')
      return false
    }
  }
  async function save(report) {
    const files = [
      { relativePath: `${report.filename}.txt`, content: report.text },
      { relativePath: `${report.filename}.json`, content: report.json },
    ]
    if (window.hmcDesktop?.exportToFolder) {
      const result = await window.hmcDesktop.exportToFolder(files)
      if (result && result.ok) {
        record(report, 'saved-file')
        setMessage(`Saved ${files.length} files. Attach them to an email to the person who sends app updates.`)
      } else {
        setMessage(result?.message || 'The report was not saved.')
      }
    } else {
      downloadText(`${report.filename}.txt`, report.text)
      record(report, 'saved-file')
      setMessage('Report downloaded as a text file.')
    }
  }
  async function draft(report) {
    await copy(report)
    record(report, 'email-draft')
    const to = (cass.mathReportTo || '').trim() ? cass.mathReportTo : suggested
    const link = MC.reportMailto(report, to)
    if (link && to === suggested && suggested) acceptSuggested()
    if (!link) {
      setMessage('Type the email address to send reports to first. The report is copied.')
      return
    }
    window.open(link, '_blank')
    setMessage(`Opened an email draft to ${String(to).trim()}. Nothing is sent until you send it from your mail program. The full report is also copied, so paste it in.`)
  }
  return (
    <section className="panel panel-pad" style={{ marginTop: 16 }} data-math-reports="1">
      <h2 className="section-title">Reports for a possible app update</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        A report says where the math differs, the original and proposed formula, why, the sample loads and the commodities affected. The app cannot send email by itself: a report is kept here, saved as a file, copied, or opened as an email draft for you to send. App version {version || 'unknown'}.
      </p>
      <label className="field" style={{ maxWidth: 420, marginBottom: 10 }}>
        <span>Send reports to (email address)</span>
        <input
          type="email"
          value={reportTo || ''}
          placeholder="name@example.com"
          data-math-report-to="1"
          onChange={(event) => {
            typed.current = true
            setSuggested('')
            setLookupNote('')
            updateCass((draft) => { draft.mathReportTo = event.target.value })
          }}
        />
      </label>
      {suggested && !(cass.mathReportTo || '').trim() ? (
        <p className="muted" style={{ margin: '0 0 10px' }} data-math-report-suggested="1">
          Suggested by Simple Harvest. You can change it. It is saved on this computer once you use it.{' '}
          <button type="button" className="btn btn-secondary btn-sm" onClick={acceptSuggested}>
            Use this address
          </button>
        </p>
      ) : null}
      {lookupNote && !suggested ? <p className="muted" style={{ margin: '0 0 10px' }} data-math-report-note="1">{lookupNote}</p> : null}
      {message ? <p className="banner ok" style={{ marginBottom: 10 }}>{message}</p> : null}
      {!reports.length ? <Empty>No reports yet.</Empty> : null}
      {reports.map((report, index) => (
        <details key={report.id} open={report.id === focusId || (!focusId && index === 0)} style={{ marginTop: 8 }} data-math-report={report.id}>
          <summary>
            <strong>{report.id}</strong> · {when(report.createdAt)} · {report.subject}
            {(report.actions || []).length ? <span className="muted"> · {report.actions.map((item) => item.kind).join(', ')}</span> : null}
          </summary>
          <div className="btn-row" style={{ margin: '8px 0' }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => save(report)}>
              Save report file
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy(report)}>
              Copy report
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => draft(report)}>
              Email draft
            </button>
          </div>
          <pre className="mc-report">{report.text}</pre>
        </details>
      ))}
    </section>
  )
}

/* ------------------------------------- screen ------------------------------------- */

export function MathCheckScreen() {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const loads = D.useStore((st) => st.loads) || []
  const contracts = D.useStore((st) => st.contracts) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const dairySettings = D.useStore((st) => st.dairySettings) || {}
  const main = R.useMemo(() => ({ growers, loads, contracts, truckUnits, truckingCompanies, dairySettings }), [growers, loads, contracts, truckUnits, truckingCompanies, dairySettings])
  const sources = R.useMemo(
    () => ({
      cassContext: (commodity) => cassContext(cass, commodity, main),
      hmc: { loads, contracts, growers, settings: dairySettings },
      calculateLoad: D.calculateLoad,
      tranchePrice: D.tranchePrice,
      asOf: new Date().toISOString().slice(0, 10),
    }),
    [cass, main, loads, contracts, growers, dairySettings],
  )
  const [count, setCount] = R.useState(3)
  const [round, setRound] = R.useState(0)
  const [sample, setSample] = R.useState(null)
  const [verdicts, setVerdicts] = R.useState({})
  const [focusReport, setFocusReport] = R.useState('')
  const [version, setVersion] = R.useState('')

  R.useEffect(() => {
    let live = true
    Promise.resolve(window.hmcDesktop?.getVersion?.())
      .then((value) => {
        if (live && value) setVersion(String(value))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  const pool = R.useMemo(() => MC.loadPool(sources), [sources])
  R.useEffect(() => {
    // One random draw on first open, on the button, and when the count changes.
    // An edit elsewhere must not reshuffle the loads, so the pool is not a dependency.
    setSample(MC.pickSample(pool, count))
    setVerdicts({})
  }, [round, count])

  const checks = R.useMemo(() => (sample || []).map((item) => MC.buildCheck(sources, item.commodity, item.key)).filter(Boolean), [sample, sources])

  function setVerdict(check, verdict) {
    setVerdicts((state) => ({ ...state, [check.id]: verdict }))
    updateCass((draft) => {
      MC.ensureMathState(draft)
      draft.mathChecks.push({ id: `${check.id}-${Date.now()}`, at: stamp(), commodity: check.commodity, ticket: check.ticket, verdict })
      draft.mathChecks = draft.mathChecks.slice(-200)
    })
  }

  function createReport({ id, discrepancy, proposal, notes }) {
    const report = MC.buildReport({
      id,
      createdAt: stamp(),
      appVersion: version,
      verdicts: checks.map((check) => ({ commodity: check.commodity, commodityLabel: check.commodityLabel, ticket: check.ticket, verdict: verdicts[check.id] || '' })),
      discrepancy,
      proposal,
      notes,
    })
    updateCass((draft) => {
      MC.ensureMathState(draft)
      draft.mathReports = [...draft.mathReports.filter((item) => item.id !== report.id), { ...report, actions: [{ at: stamp(), kind: 'created' }] }].slice(-50)
    })
    setFocusReport(report.id)
    setTimeout(() => document.querySelector('[data-math-reports]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  const noMath = typeof D.calculateLoad !== 'function'
  const heldTotal = Object.values(M.Held.heldTickets(cass)).reduce((sum, list) => sum + list.length, 0)
  return (
    <div className="page cass-page math-check" data-cass-screen="mathcheck">
      <style>{SCREEN_CSS}</style>
      <Header
        kicker="Season check"
        title="Math Check"
        lead="Picks random loads from your own data, runs the full calculation, and shows exactly how each answer was reached and why. Verify each one. If it fails your math, find the exact step that differs, propose a corrected formula with your reason, and choose where to use it."
      />
      <ChangesPanel cass={cass} />
      {heldTotal ? (
        <div className="banner warn" data-math-held="1" style={{ marginTop: 16 }}>
          {heldTotal} load{heldTotal === 1 ? ' is' : 's are'} flagged Needs grower / field on Harvest Day and left out of this check until a grower is assigned.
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
        <CheckCard key={check.id} check={check} verdict={verdicts[check.id] || ''} setVerdict={setVerdict} sources={sources} cass={cass} samples={sample || []} onReport={createReport} />
      ))}
      <ReportsPanel cass={cass} focusId={focusReport} version={version} />
    </div>
  )
}
