import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { M } from './store.js'
import { NOT_SAVED } from './saveRecord.js'

export function fmtMoney(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  const n = Number(value)
  return (Math.abs(n) < 0.005 ? 0 : n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

export function fmtTons(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
}

export function fmtPct(value, digits = 1) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return `${Number(value).toFixed(digits)}%`
}

export function fmtWhen(iso, wall) {
  if (wall) return wall
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function fmtDate(iso) {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function today() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** The line under a form that says what happened. A save that did not reach the disk is red. */
export function NoteLine({ text, className = 'muted', ...rest }) {
  const failed = text.startsWith(NOT_SAVED)
  return <p {...rest} className={failed ? 'banner bad' : className} role={failed ? 'alert' : undefined}>{text}</p>
}

export function Header({ kicker, title, lead }) {
  const PageHeader = D.PageHeader
  return PageHeader ? <PageHeader kicker={kicker} title={title} lead={lead} /> : <h1>{title}</h1>
}

/**
 * The commodity dropdown on every screen.
 * @param {{ value: string, onChange: (id: string) => void, include?: string[], allowAll?: boolean, label?: string }} props
 */
export function CommodityPicker({ value, onChange, include, allowAll, label = 'Commodity' }) {
  const options = (include ? M.COMMODITIES : M.CASS_SCREEN_COMMODITIES).filter((c) => !include || include.includes(c.id))
  return (
    <div className="field cass-commodity-field">
      <label>{label}</label>
      <select value={value} onChange={(event) => onChange(event.target.value)} data-cass-commodity="1">
        {allowAll ? <option value="all">All commodities</option> : null}
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
    </div>
  )
}

export function CommodityBar({ children, note }) {
  return (
    <section className="panel panel-pad cass-commodity-bar">
      <div className="cass-bar-row">
        {children}
        {note ? <p className="muted cass-bar-note">{note}</p> : null}
      </div>
    </section>
  )
}

export function Results({ cells }) {
  return (
    <section className="results-strip cass-results" aria-live="polite">
      {cells.map(([label, value, tone]) => (
        <div key={label} className={`result-cell ${tone || ''}`}>
          <div className="label">{label}</div>
          <div className="value">{value}</div>
        </div>
      ))}
    </section>
  )
}

export function Num({ label, value, onChange, step = '0.01', min = '0', hint, readOnly }) {
  const [text, setText] = R.useState(value == null ? '' : String(value))
  const focused = R.useRef(false)
  R.useEffect(() => {
    if (!focused.current) setText(value == null ? '' : String(value))
  }, [value])
  return (
    <div className="field">
      <label>{label}</label>
      <input
        type="number"
        step={step}
        min={min}
        value={text}
        readOnly={readOnly}
        onFocus={() => {
          focused.current = true
        }}
        onBlur={() => {
          focused.current = false
          setText(value == null ? '' : String(value))
        }}
        onChange={(event) => {
          setText(event.target.value)
          if (onChange) onChange(event.target.value === '' ? 0 : Number(event.target.value))
        }}
      />
      {hint ? <p className="muted cass-hint">{hint}</p> : null}
    </div>
  )
}

export function Text({ label, value, onChange, placeholder, type = 'text', hint }) {
  return (
    <div className="field">
      <label>{label}</label>
      <input type={type} value={value ?? ''} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      {hint ? <p className="muted cass-hint">{hint}</p> : null}
    </div>
  )
}

export function Select({ label, value, onChange, options, blank }) {
  return (
    <div className="field">
      <label>{label}</label>
      <select value={value ?? ''} onChange={(event) => onChange(event.target.value)}>
        {blank != null ? <option value="">{blank}</option> : null}
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </div>
  )
}

/** Opens the app's own document preview with Print / save PDF. */
export function useDocument() {
  const [doc, setDoc] = R.useState(null)
  const Viewer = D.DocViewer
  const view = doc && Viewer ? <Viewer title={doc.title} bodyHtml={doc.bodyHtml} printKind={doc.kind} onClose={() => setDoc(null)} /> : null
  return [view, (title, bodyHtml, kind) => setDoc({ title, bodyHtml, kind })]
}

export function Empty({ children }) {
  return <p className="empty-state">{children}</p>
}

export { h, Fragment }
