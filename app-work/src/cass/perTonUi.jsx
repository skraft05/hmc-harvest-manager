import { h, Fragment, R } from './react.js'
import { updateCass, useCass } from './store.js'
import perTon from './perTon.cjs'
import { fmtMoney } from './ui.jsx'

/** The three conversion inputs for a commodity, resolved from typed values, this season's loads, or the labeled default. */
export function usePerTonInputs(commodity) {
  const cass = useCass()
  return R.useMemo(() => perTon.resolveInputs(commodity, cass), [commodity, cass.perTonInputs, cass.harvests, cass.fields])
}

/**
 * A field cell beside a per-acre, per-mile or flat-load rate: "= $x.xx / ton".
 * Shows a dash and the reason when an input the conversion needs is missing.
 * Display only: the rate keeps being charged per acre, per mile or per load.
 */
export function PerTonField({ commodity, kind, rate }) {
  const inputs = usePerTonInputs(commodity)
  const amount = Number(rate)
  if (!(amount > 0)) return null
  const out = perTon.toPerTon(kind, amount, inputs)
  const assumed = out.perTon != null && kind !== 'ton' && ['tonsPerAcre', 'milesPerLoad', 'tonsPerLoad'].some((key) => inputs[key].source === 'assumption' && out.formula.includes(`${inputs[key].unit} (assumption)`))
  return (
    <div className="field" data-per-ton={kind}>
      <label>Per-ton equivalent</label>
      <p title={out.perTon != null ? `${out.formula}. Estimate only; the charge is still ${kind === 'acre' ? 'per acre' : kind === 'mile' ? 'per loaded mile' : 'per load'}.` : `Needs ${out.reason.replace(/^needs /, '')}. Set it on Pricing Rules under Per-ton conversion inputs.`}>
        {out.perTon != null ? (
          <Fragment>
            <strong>= {fmtMoney(out.perTon)} / ton</strong>
            {assumed ? <span className="muted"> (uses an assumption)</span> : null}
          </Fragment>
        ) : (
          <span className="muted">= — {out.reason}</span>
        )}
      </p>
    </div>
  )
}

/** Pricing Rules section: the inputs behind every per-ton equivalent, each visibly marked as typed, this season, or an assumption. */
export function PerTonInputs({ commodity }) {
  const inputs = usePerTonInputs(commodity)
  const cass = useCass()
  const typed = (cass.perTonInputs && cass.perTonInputs[commodity]) || {}
  const set = (key, text) =>
    updateCass((draft) => {
      const all = { ...(draft.perTonInputs || {}) }
      all[commodity] = { ...(all[commodity] || {}), [key]: text === '' ? null : Number(text) }
      draft.perTonInputs = all
    })
  return (
    <section className="panel panel-pad cass-section" data-per-ton-inputs="1">
      <h2 className="section-title">Per-ton conversion inputs</h2>
      <p className="muted">
        Charges entered per acre, per loaded mile, or flat per load are shown as a per-ton number so they can be compared and used in the RFV pricing estimate. Per acre = rate ÷ pay tons per acre. Per load = rate ÷ tons per load. Per loaded mile = rate × miles per load ÷ tons per load.
        Nothing here changes what a load is charged. Leave a box empty to use this season’s loads (tons and miles, once at least {perTon.MIN_SEASON_LOADS} loads carry them), or the assumption shown.
      </p>
      <div className="field-grid cols-3">
        {perTon.INPUTS.map((input) => {
          const row = inputs[input.key]
          return (
            <div className="field" key={input.key}>
              <label>{input.label}</label>
              <input
                type="number"
                min="0"
                step="0.1"
                data-per-ton-input={input.key}
                placeholder={String(Math.round(row.value * 100) / 100)}
                value={typed[input.key] == null ? '' : typed[input.key]}
                onChange={(event) => set(input.key, event.target.value)}
              />
              <p className={row.source === 'assumption' ? 'cass-hint' : 'muted'} data-per-ton-source={input.key} style={{ fontSize: 12, margin: '4px 0 0', fontWeight: row.source === 'assumption' ? 600 : 400 }}>
                {row.source === 'typed'
                  ? `Using ${Math.round(row.value * 100) / 100} ${input.unit} (typed)`
                  : row.source === 'season'
                    ? `Using ${Math.round(row.value * 100) / 100} ${input.unit} (${row.note})`
                    : `Using ${Math.round(row.value * 100) / 100} ${input.unit} (ASSUMPTION, not app data)`}
              </p>
            </div>
          )
        })}
      </div>
    </section>
  )
}
