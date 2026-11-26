import { h, Fragment } from './react.js'
import { D } from './deps.js'
import { useCass, M } from './store.js'
import { Text, Num, Select } from './ui.jsx'

export const FIELD_PROTOCOL = 'Drop the pin at the field entrance. Then enter the legal description in these boxes, the same way every time: township, range, section, and the piece. Example: 8N, 60W, section 14, NE 1/4. Enter the acres of that whole piece, and the acres this contract is taking. The same crop cannot be contracted again on that piece, by this grower or another grower. A second, third, or fourth crop on that same piece is allowed when this contract is marked as another crop and the acres of every crop fit inside the piece. NE 1/4 and NE of the NE are different pieces, so enter the same piece on every contract that shares the ground. A pin by itself is not the property line. If the legal piece is left blank, a pin within 400 feet of another contract is treated as the same entrance. Boundaries are not drawn on the map.'

function findingMessage(finding) {
  const other = finding.other || {}
  const who = other.growerName || 'Another grower'
  const crop = M.commodityLabel(other.commodity)
  const where = other.legalLabel || other.name || 'this ground'
  const acres = Number(other.acres) || 0
  if (finding.reason === 'same-crop') return `${who} already has ${crop} contracted on ${where}${acres ? `, ${acres} acres` : ''}. The same crop cannot be contracted again on that piece.`
  if (finding.reason === 'needs-split') return `${who} already has ${crop} on ${where}. Mark this contract as another crop on the same piece, and keep every crop’s acres inside the piece.`
  if (finding.reason === 'acres') return `The crops on ${where} use ${Math.round((finding.used || 0) * 10) / 10} acres and the piece is ${Math.round((finding.piece || 0) * 10) / 10} acres. Lower the contracted acres or correct the acres of the whole piece.`
  if (finding.reason === 'too-many') return 'This piece already has four commodities. Another commodity cannot be added.'
  if (finding.reason === 'duplicate-name') return `${who} already has ${crop} on a field named ${other.name || 'this field'}.`
  if (finding.reason === 'split') return `${who} has ${crop} on ${where}. This crop fits: ${Math.round((finding.used || 0) * 10) / 10} of ${Math.round((finding.piece || 0) * 10) / 10} acres are claimed.`
  return ''
}

function useGroundFindings(focus) {
  const cass = useCass()
  const hmcContracts = D.useStore((state) => state.contracts) || []
  const growers = D.useStore((state) => state.growers) || []
  return M.fieldGroundReport({
    silageContracts: cass.contracts || [],
    hmcContracts,
    growers,
    focus,
  }).findings
}

export function FieldGround({ field, commodity, contractId, growerId, harvestYear, onChange }) {
  const findings = useGroundFindings({
    contractId,
    growerId,
    harvestYear,
    commodity,
    field,
  }).filter((finding) => finding.claim.contractId === contractId && finding.claim.fieldId === (field?.id || ''))
  const blocks = findings.filter((finding) => finding.level === 'block')
  const splits = findings.filter((finding) => finding.level === 'ok')
  const set = (partial) => onChange(partial)
  const legalMissing = !M.legalKey(field) && (field?.latitude != null || Number(field?.acres) > 0 || (field?.name && !/^field\s*\d*$/i.test(field.name)))
  return (
    <div data-field-ground="1" data-field-conflict={blocks.length ? 'block' : splits.length ? 'split' : 'clear'} style={{ marginTop: 12 }}>
      <h3 className="cass-subhead">Field identifier</h3>
      <p className="muted">{FIELD_PROTOCOL}</p>
      <div className="field-grid cols-4">
        <Text label="Township" value={field?.township || ''} placeholder="8N" onChange={(value) => set({ township: value })} />
        <Text label="Range" value={field?.range || ''} placeholder="60W" onChange={(value) => set({ range: value })} />
        <Text label="Section" value={field?.section || ''} placeholder="14" onChange={(value) => set({ section: value })} />
        <Select label="Piece" blank="Choose the piece" value={field?.piece || ''} onChange={(value) => set({ piece: value })} options={M.FIELD_PIECES} />
        <Num label="Acres in the whole piece" step="0.1" value={field?.pieceAcres || ''} onChange={(value) => set({ pieceAcres: value })} />
        <label className="check-row">
          <input type="checkbox" checked={field?.splitCrop === true} onChange={(event) => set({ splitCrop: event.target.checked })} />
          Another crop is already contracted on this piece
        </label>
      </div>
      {legalMissing ? <p className="muted">Add the township, range, section, and piece. Without that legal piece, another contract can still claim this ground.</p> : null}
      {blocks.map((finding, index) => (
        <div key={`${finding.reason}-${index}`} className="banner bad" style={{ marginTop: 8 }}>{findingMessage(finding)}</div>
      ))}
      {splits.map((finding, index) => (
        <p key={`split-${index}`} className="muted">{findingMessage(finding)}</p>
      ))}
    </div>
  )
}

export function GroundWatch() {
  const findings = useGroundFindings(null).filter((finding) => finding.level === 'block')
  const seen = new Set()
  const rows = []
  for (const finding of findings) {
    const key = [finding.reason, finding.claim.contractId, finding.claim.fieldId, finding.other?.contractId, finding.other?.fieldId].join('|')
    const flip = [finding.reason, finding.other?.contractId, finding.other?.fieldId, finding.claim.contractId, finding.claim.fieldId].join('|')
    if (seen.has(key) || seen.has(flip)) continue
    seen.add(key)
    rows.push(finding)
  }
  if (!rows.length) return null
  return (
    <section className="panel panel-pad" data-ground-watch="1">
      <h2 className="section-title">Fields contracted more than once</h2>
      <p className="muted">These pieces are claimed by more than one contract. Open the contract and use the field identifier before harvest.</p>
      {rows.map((finding, index) => (
        <div key={index} className="banner bad" style={{ marginTop: 8 }}>{findingMessage(finding)}</div>
      ))}
    </section>
  )
}
