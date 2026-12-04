import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import Commodity from './labelCommodity.cjs'
import { arrangeLabel } from './labelFlow.js'

const POSITION_FIELDS = [
  { key: 'labelBottomMarginIn', name: 'Bottom margin', min: '0.1', max: '0.8', fallback: 0.3 },
  { key: 'labelSafeMarginIn', name: 'Right margin', min: '0.1', max: '0.5', fallback: 0.2 },
  { key: 'labelOffsetXIn', name: 'Shift right (+) / left (-)', min: '-0.5', max: '0.5', fallback: 0 },
  { key: 'labelOffsetYIn', name: 'Shift down (+) / up (-)', min: '-0.5', max: '0.5', fallback: 0 },
]

/**
 * Label settings: the commodity being set up, its margins and shift, Arrange fields for it,
 * Copy from another commodity (only when asked) and back to the shared default. The commodity
 * chosen here is saved as `labelEditCommodity`, so the test and calibration labels use it too.
 */
export function LabelCommoditySetup() {
  const settings = D.useStore((state) => state.sampleLabelSettings) || {}
  const save = D.useStore((state) => state.setSampleLabelSettings)
  const list = Commodity.commodityList(settings)
  const edit = Commodity.commodityKey(settings, settings.labelEditCommodity)
  const own = Commodity.hasOwnSetup(settings, edit)
  const now = Commodity.resolvedSetup(settings, edit)
  const others = ['', ...list].filter((item) => item !== edit)
  const [copyFrom, setCopyFrom] = R.useState('')
  const [round, setRound] = R.useState(0)
  const from = others.includes(copyFrom) ? copyFrom : others[0]

  const change = (patch) => save(Commodity.setupPatch(settings, edit, patch))
  const copy = () => {
    const name = from || 'the shared default'
    if (!window.confirm(`Replace the ${edit} label setup (fields, order, margins and shift) with the one from ${name}?`)) return
    save(Commodity.copySetupPatch(settings, from, edit))
    setRound(round + 1)
  }
  const reset = () => {
    if (!window.confirm(`Put ${edit} back on the shared default label setup? Its own fields, order, margins and shift are dropped.`)) return
    save(Commodity.resetSetupPatch(settings, edit))
    setRound(round + 1)
  }

  return (
    <div className="field" style={{ gridColumn: '1 / -1' }} data-label-commodity-setup="1" data-label-position-settings="1">
      <label>Label setup per commodity</label>
      <div className="btn-row" style={{ marginTop: 0, flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <span>Setting up</span>
        <select data-label-edit-commodity="1" value={edit} onChange={(e) => save({ labelEditCommodity: e.target.value })} style={{ width: 340, maxWidth: '100%' }}>
          <option value="">Shared default (commodities without their own setup)</option>
          {list.map((item) => (
            <option key={item} value={item}>
              {item}
              {Commodity.hasOwnSetup(settings, item) ? ' (own setup)' : ''}
            </option>
          ))}
        </select>
      </div>
      <p className="muted" data-label-commodity-status="1" style={{ marginTop: 6, marginBottom: 6 }}>
        {edit
          ? own
            ? `${edit} has its own label setup. Changing it here never changes another commodity.`
            : `${edit} uses the shared default until you change something here; then it gets its own setup.`
          : 'The shared default is used by every commodity that has no setup of its own. Box labels always use it.'}
      </p>
      <div className="btn-row" key={`${edit || 'shared'}|${round}`} style={{ marginTop: 0, flexWrap: 'wrap', gap: 12 }}>
        {POSITION_FIELDS.map((field) => (
          <label key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 13 }}>
            <span>{field.name} (in)</span>
            <input
              type="number"
              data-label-position={field.key}
              step="0.05"
              min={field.min}
              max={field.max}
              defaultValue={now[field.key] != null ? now[field.key] : field.fallback}
              onChange={(e) => {
                const value = parseFloat(e.target.value)
                if (Number.isFinite(value)) change({ [field.key]: value })
              }}
              style={{ width: 110 }}
            />
          </label>
        ))}
      </div>
      <p className="muted" style={{ marginTop: 6, marginBottom: 6 }}>
        The printer cannot print right at the edge, and some printers print the label a little low. The QR code sits just above the bottom margin. If the QR code or a line is clipped, raise the bottom margin or shift the label up (a negative number). The label preview shows the same numbers with + and - buttons. The label size and the printer are shared by every commodity.
      </p>
      <div className="btn-row" style={{ marginTop: 0, flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button type="button" className="btn btn-secondary btn-sm" data-label-arrange-commodity="1" onClick={() => arrangeLabel(edit === 'Dry Corn' ? 'dryCorn' : 'hmc', null, edit)}>
          {`Arrange fields for ${edit || 'the shared default'}…`}
        </button>
        {edit ? (
          <Fragment>
            <span style={{ marginLeft: 8 }}>Copy from</span>
            <select data-label-copy-from="1" value={from} onChange={(e) => setCopyFrom(e.target.value)} style={{ width: 230 }}>
              {others.map((item) => (
                <option key={item || 'shared'} value={item}>
                  {item || 'Shared default'}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-secondary btn-sm" data-label-copy-commodity="1" onClick={copy}>
              Copy setup
            </button>
            {own ? (
              <button type="button" className="btn btn-secondary btn-sm" data-label-reset-commodity="1" onClick={reset}>
                Use the shared default
              </button>
            ) : null}
          </Fragment>
        ) : null}
      </div>
    </div>
  )
}
