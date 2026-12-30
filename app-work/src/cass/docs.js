import M from './cassMath.cjs'
import Checkoff from './cornCheckoffStates.cjs'

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function usd(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  const n = Number(value)
  return (Math.abs(n) < 0.005 ? 0 : n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

function tons(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
}

function acreText(value) {
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
}

function pct(value) {
  return value == null || !Number.isFinite(Number(value)) ? '—' : `${Number(value).toFixed(2)}%`
}

function dateText(iso) {
  const raw = String(iso || '')
  const date = raw.length === 10 ? new Date(`${raw}T12:00:00`) : iso ? new Date(iso) : new Date()
  if (Number.isNaN(date.getTime())) return esc(iso)
  return date.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' })
}

function cell(html, opts = {}) {
  const span = opts.colspan ? ` colspan="${opts.colspan}"` : ''
  const style = opts.style ? ` style="${opts.style}"` : ''
  const cls = ['xl', opts.className || '', opts.border || ''].filter(Boolean).join(' ')
  return `<td class="${cls}"${span}${style}>${html}</td>`
}

const gap = '<tr class="r-gap"><td colspan="7"></td></tr>'
const spacer = () => cell('', {})

function pair(leftLabel, leftValue, rightLabel, rightValue, edge = '') {
  const l = edge === 'top' ? 'bl bt' : edge === 'bot' ? 'bl bb' : edge === 'both' ? 'bl bt bb' : 'bl'
  const r = edge === 'top' ? 'br bt' : edge === 'bot' ? 'br bb' : edge === 'both' ? 'br bt bb' : 'br'
  return `<tr>
    ${cell(esc(leftLabel), { colspan: 2, border: l })}
    ${cell(leftValue, { border: r, className: 'val' })}
    ${spacer()}
    ${cell(esc(rightLabel), { colspan: 2, border: l })}
    ${cell(rightValue, { border: r, className: 'val' })}
  </tr>`
}

function parties(company, party) {
  const c = company || {}
  const p = party || {}
  return `
    <tr>${cell(esc(c.legalName || c.shortName || ''), { colspan: 3, className: 'party' })}${spacer()}${cell(esc(p.name || ''), { colspan: 3, className: 'party' })}</tr>
    <tr>${cell(esc(c.mailingAddress || ''), { colspan: 3, className: 'party left' })}${spacer()}${cell(esc(p.address || ''), { colspan: 3, className: 'party left' })}</tr>
    <tr>${cell(esc(c.cityStateZip || ''), { colspan: 3, className: 'party left' })}${spacer()}${cell(esc(p.cityStateZip || ''), { colspan: 3, className: 'party left' })}</tr>
    ${gap}
    <tr>${cell(esc(c.contactName || ''), { colspan: 3, className: 'party left' })}${spacer()}${cell(esc(p.contactName || ''), { colspan: 3, className: 'party left' })}</tr>
    <tr>${cell(`Contact # ${esc(c.phone || '')}`, { colspan: 3, className: 'party left' })}${spacer()}${cell(`Contact # ${esc(p.phone || '')}`, { colspan: 3, className: 'party left' })}</tr>
    <tr>${cell(`<span class="ulink">${esc(c.email || '')}</span>`, { colspan: 3, className: 'party left' })}${spacer()}${cell(esc(p.email || ''), { colspan: 3, className: 'party left' })}</tr>`
}

const KIND_TITLE = {
  grower: 'Settlement Sheet',
  chopper: 'Chopping Settlement',
  trucking: 'Hauling Settlement',
  truck: 'Hauling Settlement',
}

/**
 * One page per party, same Excel layout as the HMC grower settlement.
 * @param {object} opts
 * @param {'grower'|'chopper'|'trucking'|'truck'} opts.kind
 * @param {string} opts.commodity
 * @param {object} opts.settlement   from cassMath.settlementFor
 * @param {object} opts.party        { name, address, cityStateZip, contactName, phone, email }
 * @param {object} opts.company      companyProfile
 * @param {object} opts.program      normalized program (chopping, trucking, fuel)
 * @param {object} opts.pricing
 */
export function settlementSheet(opts) {
  const { kind, commodity, settlement: s, party, company, program, pricing } = opts
  const t = s.totals
  const label = M.commodityLabel(commodity)
  const year = M.F.localDay(s.lines[0]?.arrivedAt || new Date()).slice(0, 4)
  const first = s.lines.map((l) => l.arrivedAt).filter(Boolean).sort()[0]
  const last = s.lines.map((l) => l.arrivedAt).filter(Boolean).sort().slice(-1)[0]
  const fields = [...new Set(s.lines.map((l) => l.fieldName || l.customer).filter(Boolean))].join(', ')
  const dryBase = M.isDryCorn(commodity) ? pricing.dryCorn : null
  const basis = dryBase
    ? `Paid on bushels at ${dryBase.baseMoisturePct}% moisture`
    : pricing.payTargetDmPct === 88 ? 'Paid as hay at 12% moisture (88% DM)' : `Paid at ${pricing.payTargetDmPct}% dry matter`
  let body = ''
  if (kind === 'grower' && M.isDryCorn(commodity)) {
    const prices = [...new Set(s.lines.map((l) => l.growerPrice).filter((p) => p > 0))]
    body = `
      ${pair('Loads delivered', String(t.loads), 'Harvest days', String(t.days), 'top')}
      ${pair('Delivered tons', tons(t.wetTons), 'Corrected bushels', tons(t.correctedBushels, 2))}
      ${pair('Avg moisture', pct(t.avgMoisturePct), 'Loads over moisture limit', `${t.overCap} (limit ${pricing.maxMoisturePct}%)`)}
      ${pair('Price $ / bu', prices.length === 1 ? usd(prices[0]) : prices.length ? 'See loads' : '—', '', '', 'bot')}
      ${gap}
      ${pair('Corn value', usd(t.cornValue), 'Moisture premium / discount', usd(t.moistureAdjust), 'top')}
      ${pair(Checkoff.getActiveConfig().code === 'CO' ? 'Colorado corn assessment' : Checkoff.getActiveConfig().hasAssessment ? Checkoff.getActiveConfig().assessmentName : 'State corn assessment (None)', usd(t.assessment), 'Gross grower payout', usd(s.gross))}
      ${pair('Held off this check', usd(s.held), 'Net payment due', `<strong>${usd(s.net)}</strong>`, 'bot')}
      ${lienNote(party)}`
  } else if (kind === 'grower') {
    const prices = [...new Set(s.lines.map((l) => l.growerPrice).filter((p) => p > 0))]
    body = `
      ${pair('Loads delivered', String(t.loads), 'Harvest days', String(t.days), 'top')}
      ${pair('Wet tons delivered', tons(t.wetTons), 'Pay tons (lab adjusted)', tons(t.payTons))}
      ${pair('Avg moisture', pct(t.avgMoisturePct), 'Avg dry matter', pct(t.avgDryMatterPct))}
      ${pair('Loads over moisture cap', `${t.overCap} (cap ${pricing.maxMoisturePct}%)`, 'Price $ / pay ton', prices.length === 1 ? usd(prices[0]) : prices.length ? 'See loads' : '—', 'bot')}
      ${t.moistureNeeded ? pair('Loads needing moisture (not figured)', String(t.moistureNeeded), '', '') : ''}
      ${gap}
      ${pair('Gross grower payout', usd(s.gross), 'Mileage deduct', usd(-s.deductions), 'top')}
      ${s.silageAssessment ? pair(silageAssessmentLabel(s.lines), usd(-s.silageAssessment), '', '') : ''}
      ${pair('Held off this check', usd(s.held), 'Net payment due', `<strong>${usd(s.net)}</strong>`, 'bot')}
      ${lienNote(party)}`
  } else if (kind === 'chopper') {
    const service = s.lines[0]?.rateCard?.chopping || program.chopping
    const owned = service.costMode === 'owned'
    const basisText = service.basis === 'acre' ? 'acre' : service.basis === 'straight_ton' ? 'straight ton' : 'adjusted ton'
    const paid = s.lines.filter((l) => !l.chopperHold)
    const shares = [...new Map(paid.filter((l) => l.chopperShare).map((l) => [l.chopperShare.key, l.chopperShare])).values()]
    const acres = [...new Set(paid.filter((l) => !l.chopperShare).map((l) => l.fieldId).filter(Boolean))]
      .map((id) => opts.fields?.find((f) => f.id === id))
      .reduce((sum, f) => sum + M.num(f?.acres), 0) + shares.reduce((sum, share) => sum + share.acres, 0)
    body = `
      ${pair('Loads chopped', String(t.loads), 'Harvest days', String(t.days), 'top')}
      ${pair('Wet tons', tons(t.wetTons), payTonsLabel(kind, s.lines, 'Adjusted (pay) tons'), tons(t.payTons))}
      ${pair(shares.length ? 'Acres chopped' : 'Acres on these fields', shares.length ? acreText(acres) : tons(acres, 1), owned ? 'Rate' : `Rate $ / ${basisText}`, owned ? 'Owned equipment' : usd(service.rate), 'bot')}
      ${chopperNotes(shares, s.heldFields)}
      ${gap}
      ${pair('Chopping', usd(t.chopping), 'Swathing', usd(t.swathing), 'top')}
      ${pair('Merging', usd(t.merging), 'Support equipment', usd(t.supportVehiclesInhouse || 0))}
      ${pair('Mobilization fee', usd(s.mobilization || 0), 'Red diesel charged back', usd(-(s.fuel?.red || 0)))}
      ${pair('DEF charged back', usd(-(s.fuel?.def || 0)), '', '', 'bot')}
      ${gap}
      ${pair('Services', usd(s.gross), 'Net payment due', `<strong>${usd(s.net)}</strong>`, 'both')}`
  } else {
    const tr = program.trucking
    const rateText =
      tr.mode === 'flat_load'
        ? `${usd(tr.flatPerLoad)} / load`
        : tr.mode === 'adjusted_ton_miles'
          ? `${usd(tr.adjustedTonRate)} / adj ton + ${usd(tr.perMile)} / mile`
          : `${usd(tr.straightTonRate)} / ton + ${usd(tr.perMile)} / mile`
    body = `
      ${pair('Loads hauled', String(t.loads), 'Harvest days', String(t.days), 'top')}
      ${pair('Wet tons', tons(t.wetTons), payTonsLabel(kind, s.lines, 'Adjusted (pay) tons'), tons(t.payTons))}
      ${pair('Loaded miles', tons(t.miles, 1), 'Rate', esc(rateText), 'bot')}
      ${gap}
      ${pair('Trucking', usd(t.trucking), 'Fuel surcharge', usd(t.fuelSurcharge), 'top')}
      ${pair('Mobilization fee', usd(s.mobilization || 0), 'Clear fuel charged back', usd(-(s.fuel?.clear || 0)))}
      ${pair('DEF charged back', usd(-(s.fuel?.def || 0)), 'Net payment due', `<strong>${usd(s.net)}</strong>`, 'bot')}`
  }
  return `
  <div class="sheet settlement-sheet">
    <table class="xl-sheet">
      <colgroup><col class="col-b"/><col class="col-c"/><col class="col-d"/><col class="col-e"/><col class="col-f"/><col class="col-g"/><col class="col-h"/></colgroup>
      <tr class="r-title">${cell(esc(`${year} ${label} ${KIND_TITLE[kind] || 'Settlement Sheet'}`), { colspan: 7, className: 'title' })}</tr>
      ${gap}
      ${parties(company, party)}
      ${gap}
      <tr>
        ${cell(dateText(), { className: 'party left' })}
        ${cell('', { colspan: 2 })}
        ${spacer()}
        ${cell(esc(kind === 'grower' ? basis : `${label} harvest`), { colspan: 3, className: 'banner' })}
      </tr>
      <tr>${cell(`Harvest ${esc(first ? dateText(first) : '—')} – ${esc(last ? dateText(last) : '—')}`, { colspan: 3, className: 'party left' })}${spacer()}${cell(`Fields: ${esc(fields || '—')}`, { colspan: 3, className: 'party left' })}</tr>
      ${gap}
      ${body}
    </table>
    ${truckSummary(kind, s)}
    ${company?.sheetFooter ? `<p style="margin-top:12px;font-size:9pt;text-align:center;white-space:pre-line">${esc(company.sheetFooter)}</p>` : ''}
  </div>`
}

/** A chopper's part of each shared field, and the fields left out of this payment. */
function chopperNotes(shares, held) {
  const parts = shares.map((share) => `${esc(share.label)}: ${acreText(share.acres)} of ${acreText(share.fieldAcres)} acres (${pct(share.percent)} ${share.mode === 'percent' ? 'of the field' : 'of the delivered tons'})`)
  const waiting = (held || []).map((hold) => `Not in this payment, ${esc(hold.label)}: ${esc(hold.message)}`)
  const rows = [...parts, ...waiting]
  return rows.length ? `${gap}<tr>${cell(rows.join('<br/>'), { colspan: 7, className: 'party left' })}</tr>` : ''
}

function lienNote(party) {
  const lien = String(party?.lienHolder || '').trim()
  const owner = party?.landownerSplit ? String(party.landownerName || 'Landowner').trim() : ''
  if (!lien && !owner) return ''
  const lienText = lien
    ? `Lien holder / lender: ${esc(lien)}${party.lienHolderPhone ? `, ${esc(party.lienHolderPhone)}` : ''}${party.lienHolderAddress ? `, ${esc(party.lienHolderAddress)}` : ''}. The grower check is payable to the grower and this lien holder.`
    : ''
  const ownerText = owner
    ? `Landowner split: separate check to ${esc(owner)}${Number(party.landownerSplitPercent) > 0 ? ` for ${esc(Number(party.landownerSplitPercent))}% of each payout` : ''}.`
    : ''
  return `<tr>${cell(`${lienText}${lienText && ownerText ? '<br/>' : ''}${ownerText}`, { colspan: 7, className: 'party left' })}</tr>`
}

function truckSummary(kind, settlement) {
  if (kind !== 'trucking') return ''
  const groups = settlement.trucks || []
  if (!groups.length) return ''
  const rows = groups
    .map(
      (group) => `<tr>
        <td>${esc(group.label)}</td>
        <td class="n">${group.totals.loads}</td>
        <td class="n">${tons(group.totals.wetTons)}</td>
        <td class="n">${tons(group.totals.payTons)}</td>
        <td class="n">${tons(group.totals.miles, 1)}</td>
        <td class="n">${usd(group.net)}</td>
      </tr>`,
    )
    .join('')
  return `
    <table class="load-grid" style="margin-top:14px">
      <thead>
        <tr class="title-row"><th colspan="6">Trucks</th></tr>
        <tr><th>Truck</th><th>Loads</th><th>Wet tons</th><th>${esc(payTonsLabel(kind, settlement.lines, 'Pay tons'))}</th><th>Miles</th><th>Hauling</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`
}

/** The name and rate of the assessment held on a silage settlement. */
export function silageAssessmentLabel(lines) {
  const rules = (lines || []).map((line) => line.assessmentRule).filter((rule) => rule?.per === 'ton')
  const charge = rules.length ? Checkoff.getStateConfig(rules[0].state).silage?.find((item) => item.commodity === rules[0].charge) : null
  if (!charge) return 'State silage assessment'
  const rates = [...new Set(rules.map((rule) => rule.rate))]
  return `${charge.assessmentName}${rates.length === 1 ? `, $${rates[0]} / delivered ton` : ''}`
}

function amountOf(kind, line) {
  if (kind === 'grower') return line.growerAmount
  if (kind === 'chopper') return line.pgcil.chopping
  return M.money(M.num(line.pgcil?.trucking) + M.num(line.pgcil?.fuelSurcharge))
}

function statusOf(kind, line) {
  if (kind === 'chopper' && line.chopperHold) return 'Not payable yet'
  const base = line.overCap ? 'Over cap' : line.matched ? 'Paid' : 'Moisture needed'
  if ((kind === 'chopper' && line.chopOnGrowerTons) || (HAULING.includes(kind) && line.haulOnGrowerTons)) return `${base} · 12% tons`
  return line.holdGrower && kind === 'grower' ? `${base} · held` : base
}

function loadLineRow(kind, line) {
  if (line.dryCorn) return dryCornLineRow(kind, line)
  return `<tr>
        <td>${esc(line.ticketNumber)}</td>
        <td>${esc(line.arrivedWall || dateText(line.arrivedAt))}</td>
        <td>${esc(line.customer)}</td>
        <td>${esc(line.truckNumber || '')}</td>
        <td class="n">${tons(line.wetTons)}</td>
        <td class="n">${line.moisturePct == null ? '—' : pct(line.moisturePct)}</td>
        <td class="n">${tons(line.payTons)}</td>
        <td class="n">${line.miles == null ? '—' : tons(line.miles, 1)}</td>
        <td>${esc(statusOf(kind, line))}</td>
        <td class="n">${usd(amountOf(kind, line))}</td>
      </tr>`
}

function headFor(kind, lines) {
  if ((lines || []).some((line) => line.dryCorn)) return DRY_LOAD_HEAD
  return LOAD_HEAD.replace('Pay tons', esc(payTonsLabel(kind, lines, 'Pay tons')))
}

const HAULING = ['trucking', 'truck']

/** "Pay tons (30% moisture)" on a trucker's or chopper's sheet when they have their own tons. */
export function payTonsLabel(kind, lines, label) {
  const note = M.workTonsNote(kind, lines)
  return note ? `${label} (${note})` : label
}

function byArrival(lines) {
  return [...(lines || [])].sort(
    (a, b) =>
      String(a.arrivedAt).localeCompare(String(b.arrivedAt)) ||
      String(a.ticketNumber).localeCompare(String(b.ticketNumber), undefined, { numeric: true }),
  )
}

function dryCornLineRow(kind, line) {
  const dry = line.dryCorn
  return `<tr>
        <td>${esc(line.ticketNumber)}</td>
        <td>${esc(line.arrivedWall || dateText(line.arrivedAt))}</td>
        <td>${esc(line.customer)}</td>
        <td>${esc(line.truckNumber || '')}</td>
        <td class="n">${tons(line.wetTons)}</td>
        <td class="n">${line.moisturePct == null ? '—' : pct(line.moisturePct)}</td>
        <td class="n">${tons(dry.correctedBushels, 0)}</td>
        <td class="n">${usd(dry.premium)}${dry.bandRange ? ` <span style="font-size:6.5pt">(${esc(M.DC.perBuLabel(dry.moisturePerBu))})</span>` : ''}</td>
        <td>${esc(statusOf(kind, line))}</td>
        <td class="n">${usd(amountOf(kind, line))}</td>
      </tr>`
}

const DRY_LOAD_HEAD = '<tr><th>Ticket</th><th>Arrived</th><th>Scale customer</th><th>Truck</th><th>Wet tons</th><th>Moisture</th><th>Corrected bu</th><th>Moisture premium / discount</th><th>Status</th><th>Amount</th></tr>'

const LOAD_HEAD = '<tr><th>Ticket</th><th>Arrived</th><th>Scale customer</th><th>Truck</th><th>Wet tons</th><th>Moisture</th><th>Pay tons</th><th>Miles</th><th>Status</th><th>Amount</th></tr>'

function totalsRow(label, lines, kind) {
  const totals = M.summarize(lines)
  const total = lines.reduce((sum, line) => sum + M.num(amountOf(kind, line)), 0)
  if (lines.some((line) => line.dryCorn)) {
    return `<tr><td colspan="4"><strong>${esc(label)}</strong></td><td class="n"><strong>${tons(totals.wetTons)}</strong></td><td></td><td class="n"><strong>${tons(totals.correctedBushels, 0)}</strong></td><td class="n"><strong>${usd(totals.moistureAdjust)}</strong></td><td></td><td class="n"><strong>${usd(total)}</strong></td></tr>`
  }
  return `<tr><td colspan="4"><strong>${esc(label)}</strong></td><td class="n"><strong>${tons(totals.wetTons)}</strong></td><td></td><td class="n"><strong>${tons(totals.payTons)}</strong></td><td class="n">${tons(totals.miles, 1)}</td><td></td><td class="n"><strong>${usd(total)}</strong></td></tr>`
}

function usd4(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  const n = Number(value)
  return (Math.abs(n) < 0.00005 ? 0 : n).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 4 })
}

/**
 * Commodity statement in the same sheet layout as a grower settlement.
 * @param {{ commodity: string, statement: object, company?: object }} opts
 */
export function commodityStatementSheet(opts) {
  const statement = opts.statement
  const company = opts.company || {}
  const label = opts.commodity === 'all' ? 'All commodities' : M.commodityLabel(opts.commodity)
  const year = M.F.localDay(statement.first || statement.asOf || new Date()).slice(0, 4)
  const moneyLine = (name, row) => pair(name, usd(row.total), '$ / pay ton', usd(row.perPayTon))
  return `
  <div class="sheet settlement-sheet">
    <table class="xl-sheet">
      <colgroup><col class="col-b"/><col class="col-c"/><col class="col-d"/><col class="col-e"/><col class="col-f"/><col class="col-g"/><col class="col-h"/></colgroup>
      <tr class="r-title">${cell(esc(`${year} ${label} Commodity Statement`), { colspan: 7, className: 'title' })}</tr>
      ${gap}
      ${parties(company, { name: label, address: 'Dairy analytics', contactName: 'Commodity statement' })}
      ${gap}
      <tr>
        ${cell(dateText(statement.asOf), { className: 'party left' })}
        ${cell('', { colspan: 2 })}
        ${spacer()}
        ${cell('Commodity statement', { colspan: 3, className: 'banner' })}
      </tr>
      <tr>${cell(`Harvest ${esc(statement.first ? dateText(statement.first) : '—')} – ${esc(statement.last ? dateText(statement.last) : '—')}`, { colspan: 3, className: 'party left' })}${spacer()}${cell(esc(statement.carryNote || `Shrink ${statement.shrinkPercent}% · Interest ${statement.annualInterestPercent}% for ${statement.interestDays} days`), { colspan: 3, className: 'party left' })}</tr>
      ${gap}
      ${pair('Loads', String(statement.loads), 'Harvest days', String(statement.days), 'top')}
      ${pair('Growers', String(statement.growers), 'Trucks', String(statement.trucks))}
      ${pair('Delivered wet tons', tons(statement.wetTons), 'Pay tons', tons(statement.payTons))}
      ${pair('Avg moisture', pct(statement.avgMoisturePct), 'DM pounds', statement.dmPounds == null ? '—' : Math.round(statement.dmPounds).toLocaleString('en-US'), 'bot')}
      ${statement.chopperHeld ? `<tr>${cell(heldChoppingText(statement), { colspan: 7, className: 'party left' })}</tr>` : ''}
      ${gap}
      ${moneyLine('Grower $', statement.grower)}
      ${moneyLine('Chopping $', statement.chopping)}
      ${moneyLine('Trucking $', statement.trucking)}
      ${moneyLine('PGCIL $', statement.pgcil)}
      ${moneyLine('Other $', statement.other)}
      ${moneyLine('Shrink $', statement.shrink)}
      ${moneyLine('Interest $', statement.interest)}
      ${pair('All-in $', `<strong>${usd(statement.allIn.total)}</strong>`, 'All-in $ / pay ton', `<strong>${usd(statement.allIn.perPayTon)}</strong>`, 'top')}
      ${pair('$ / DM pound', `<strong>${usd4(statement.allIn.perDmPound)}</strong>`, 'Pay tons', tons(statement.payTons), 'bot')}
    </table>
    ${company.sheetFooter ? `<p style="margin-top:12px;font-size:9pt;text-align:center;white-space:pre-line">${esc(company.sheetFooter)}</p>` : ''}
  </div>`
}

function heldChoppingText(statement) {
  return `Chopping is not figured yet on ${statement.chopperHeld} load${statement.chopperHeld === 1 ? '' : 's'}: the choppers on the field do not have their shares.`
}

function boardMoney(value) {
  return usd(value == null ? null : value)
}

function boardCell(text, opts = {}) {
  const weight = opts.strong ? 'font-weight:700;' : ''
  const align = opts.left ? 'text-align:left;' : 'text-align:right;font-variant-numeric:tabular-nums;'
  const wrap = opts.head ? 'white-space:normal;' : 'white-space:nowrap;'
  return `<td style="border:1px solid #222;padding:2px 3px;${align}${weight}${wrap}">${opts.raw ? text : esc(text)}</td>`
}

/**
 * Every commodity on one sheet, with the sum on the last row.
 * @param {{ company?: object, rows: { commodity: string, statement: object }[] }} opts
 */
export function commodityStatementBoard(opts) {
  const company = opts.company || {}
  const rows = [...(opts.rows || [])].sort((a, b) => {
    const left = M.COMMODITIES.findIndex((item) => item.id === a.commodity)
    const right = M.COMMODITIES.findIndex((item) => item.id === b.commodity)
    return (left < 0 ? 99 : left) - (right < 0 ? 99 : right)
  })
  const total = M.combineCommodityStatements(rows.map((row) => row.statement))
  const year = M.F.localDay(total.first || total.asOf || new Date()).slice(0, 4)
  const heads = [
    'Commodity',
    'Loads',
    'Days',
    'Growers',
    'Trucks',
    'Wet tons',
    'Pay tons',
    'Avg moisture',
    'Grower $',
    'Chopping $',
    'Trucking $',
    'PGCIL $',
    'Other $',
    'Shrink $',
    'Interest $',
    'All-in $',
    'All-in $ / pay ton',
    '$ / DM lb',
  ]
  const line = (statement, label, strong) => {
    const cells = [
      [label, { left: true }],
      [String(statement.loads)],
      [String(statement.days)],
      [String(statement.growers)],
      [String(statement.trucks)],
      [tons(statement.wetTons)],
      [tons(statement.payTons)],
      [pct(statement.avgMoisturePct)],
      [boardMoney(statement.grower.total)],
      [boardMoney(statement.chopping.total)],
      [boardMoney(statement.trucking.total)],
      [boardMoney(statement.pgcil.total)],
      [boardMoney(statement.other.total)],
      [boardMoney(statement.shrink.total)],
      [boardMoney(statement.interest.total)],
      [boardMoney(statement.allIn.total)],
      [boardMoney(statement.allIn.perPayTon)],
      [usd4(statement.allIn.perDmPound)],
    ]
    return `<tr>${cells.map(([text, extra]) => boardCell(text, { strong, ...(extra || {}) })).join('')}</tr>`
  }
  return `
  <div class="sheet settlement-sheet">
    <table class="xl-sheet">
      <colgroup><col class="col-b"/><col class="col-c"/><col class="col-d"/><col class="col-e"/><col class="col-f"/><col class="col-g"/><col class="col-h"/></colgroup>
      <tr class="r-title">${cell(esc(`${year} All Commodities Statement`), { colspan: 7, className: 'title' })}</tr>
      ${gap}
      ${parties(company, { name: 'All commodities', address: 'Dairy analytics', contactName: 'Commodity statement' })}
      ${gap}
      <tr>
        ${cell(dateText(total.asOf), { className: 'party left' })}
        ${cell('', { colspan: 2 })}
        ${spacer()}
        ${cell('All commodities', { colspan: 3, className: 'banner' })}
      </tr>
      <tr>${cell(esc(total.carryNote || 'Totalized at the bottom'), { colspan: 7, className: 'party left' })}</tr>
      ${total.chopperHeld ? `<tr>${cell(heldChoppingText(total), { colspan: 7, className: 'party left' })}</tr>` : ''}
    </table>
    <table style="width:100%;border-collapse:collapse;margin-top:10px;font-size:6.8pt;line-height:1.15">
      <thead><tr>${heads.map((head) => boardCell(head, { strong: true, left: head === 'Commodity', head: true })).join('')}</tr></thead>
      <tbody>
        ${rows.map((row) => line(row.statement, M.commodityLabel(row.commodity))).join('')}
        ${line(total, 'Total', true)}
      </tbody>
    </table>
    <p style="margin-top:8px;font-size:8pt">High Moisture Corn grower dollars are the net payout after the moisture schedule, corn assessment, pad dock, and pull-out. ${Checkoff.getActiveConfig().hasAssessment ? `The assessment is sent to the ${esc(Checkoff.getActiveConfig().councilName)}. It is not the buyer's cost, and the grower does not keep it.` : 'No state corn checkoff assessment is withheld for the selected company state.'} Pull-out, feed, and pad docks are paid by the grower. The buyer's all-in cost is that net payout plus PGCIL. Its PGCIL is packing, grinding, covering, inoculant, labour, and electricity. Its shrink and interest are the same figures as Dairy Analytics. Silage shrink and interest use the feed shrink and the annual rate from the first load through this statement. Days, growers, and trucks on the total are counted once.</p>
    ${company.sheetFooter ? `<p style="margin-top:12px;font-size:9pt;text-align:center;white-space:pre-line">${esc(company.sheetFooter)}</p>` : ''}
  </div>`
}

export function statementFile(title, bodyHtml) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body { font-family: Calibri, Arial, sans-serif; color: #111; margin: 24px; }
  .sheet { page-break-after: always; margin: 0 0 28px; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 4px 6px; vertical-align: top; }
  .title { font-size: 16pt; font-weight: 700; text-align: center; }
  .val { text-align: right; font-variant-numeric: tabular-nums; }
  .party, .banner { font-weight: 700; }
  .bl, .br, .bt, .bb { border-color: #222; }
  .bl { border-left: 1px solid #222; } .br { border-right: 1px solid #222; }
  .bt { border-top: 1px solid #222; } .bb { border-bottom: 1px solid #222; }
</style></head><body>${bodyHtml}</body></html>`
}

export function loadSheet(opts) {
  const { kind, commodity, settlement: s, party } = opts
  const groups = kind === 'trucking' ? (s.trucks?.length ? s.trucks : M.truckGroups(s.lines)) : null
  const body = groups
    ? groups
        .map((group) => {
          const title = group.key ? `Truck ${group.label}` : group.label
          return `<tr><th colspan="10" style="background:#1a3d2b;color:#fff;text-align:left;padding:6px 8px">${esc(title)}</th></tr>
        ${headFor(kind, group.lines)}
        ${byArrival(group.lines).map((line) => loadLineRow(kind, line)).join('') || '<tr><td colspan="10">No loads.</td></tr>'}
        ${totalsRow(title, group.lines, kind)}`
        })
        .join('')
    : byArrival(s.lines).map((line) => loadLineRow(kind, line)).join('')
  return `
  <div class="load-sheet">
    <table class="load-grid">
      <thead>
        <tr class="title-row"><th colspan="10">${esc(M.commodityLabel(commodity))} loads — ${esc(party?.name || 'Unassigned')}</th></tr>
        ${groups ? '' : headFor(kind, s.lines)}
      </thead>
      <tbody>${body || '<tr><td colspan="10">No loads.</td></tr>'}</tbody>
      <tfoot>${totalsRow(groups ? 'All trucks' : 'Totals', s.lines, kind)}</tfoot>
    </table>
  </div>`
}

function addressBlock(label, party) {
  const p = party || {}
  return `<td style="vertical-align:top;border:1px solid #000;padding:6px;width:50%">
    <strong>${esc(label)}</strong><br/>
    ${esc(p.name || p.label || '')}<br/>
    ${esc(p.address || '')}${p.cityStateZip ? `<br/>${esc(p.cityStateZip)}` : ''}
    ${p.phone ? `<br/>${esc(p.phone)}` : ''}
  </td>`
}

export function billOfLading({ sale, load, company, buyer, hauler }) {
  const net = M.netFromWeights(load)
  return `
  <div class="sheet">
    <h1 style="text-align:center;font-size:18pt">Bill of Lading</h1>
    <p style="text-align:center;margin:0 0 10px">BOL # <strong>${esc(load.bolNumber)}</strong> · Sale ${esc(sale.saleNumber || sale.quoteNumber)} · ${dateText(load.date)}</p>
    <table style="margin-bottom:10px"><tr>
      ${addressBlock('Shipper', { name: company?.legalName, address: company?.mailingAddress, cityStateZip: company?.cityStateZip, phone: company?.phone })}
      ${addressBlock('Consignee', { name: buyer?.name || sale.buyerName, address: sale.deliveryAddress || buyer?.deliveryAddress?.address || '' })}
    </tr></table>
    <table style="margin-bottom:10px" border="1">
      <tr><th style="text-align:left;padding:4px">Commodity</th><td style="padding:4px">${esc(M.commodityLabel(sale.commodity))}</td>
          <th style="text-align:left;padding:4px">Scale ticket</th><td style="padding:4px">${esc(load.ticketNumber || '—')}</td></tr>
      <tr><th style="text-align:left;padding:4px">Carrier</th><td style="padding:4px">${esc(hauler?.name || load.carrier || '—')}</td>
          <th style="text-align:left;padding:4px">Truck / trailer</th><td style="padding:4px">${esc(load.truckNumber || '—')}</td></tr>
      <tr><th style="text-align:left;padding:4px">Driver</th><td style="padding:4px">${esc(load.driver || '—')}</td>
          <th style="text-align:left;padding:4px">Weights from</th><td style="padding:4px">${load.source === 'import' ? 'Imported scale ticket' : 'Entered scale weights'}</td></tr>
    </table>
    <table border="1">
      <tr><th style="padding:4px">Gross lb</th><th style="padding:4px">Tare lb</th><th style="padding:4px">Net lb</th><th style="padding:4px">Net tons</th></tr>
      <tr>
        <td class="n" style="padding:4px">${M.num(load.grossLb) ? M.num(load.grossLb).toLocaleString('en-US') : '—'}</td>
        <td class="n" style="padding:4px">${M.num(load.tareLb) ? M.num(load.tareLb).toLocaleString('en-US') : '—'}</td>
        <td class="n" style="padding:4px">${net ? net.toLocaleString('en-US') : '—'}</td>
        <td class="n" style="padding:4px"><strong>${tons(M.loadTons(load), 3)}</strong></td>
      </tr>
    </table>
    ${load.notes ? `<p><strong>Notes:</strong> ${esc(load.notes)}</p>` : ''}
    <table style="margin-top:40px"><tr>
      <td style="width:33%;border-top:1px solid #000;padding-top:4px">Shipper signature / date</td><td style="width:2%"></td>
      <td style="width:32%;border-top:1px solid #000;padding-top:4px">Driver signature / date</td><td style="width:2%"></td>
      <td style="width:31%;border-top:1px solid #000;padding-top:4px">Received by / date</td>
    </tr></table>
  </div>`
}

export function invoiceDoc({ sale, invoice, company, buyer }) {
  const rows = invoice.rows
    .map(
      (row) => `<tr>
        <td style="padding:3px">${esc(row.load.bolNumber)}</td>
        <td style="padding:3px">${dateText(row.load.date)}</td>
        <td style="padding:3px">${esc(row.load.ticketNumber || '—')}</td>
        <td class="n" style="padding:3px">${tons(row.tons, 3)}</td>
        <td class="n" style="padding:3px">${usd(sale.pricePerTon)}</td>
        <td class="n" style="padding:3px">${usd(row.product)}</td>
        <td class="n" style="padding:3px">${usd(row.freight)}</td>
        <td class="n" style="padding:3px">${usd(row.total)}</td>
      </tr>`,
    )
    .join('')
  return `
  <div class="sheet">
    <table><tr>
      <td style="vertical-align:top"><h1 style="font-size:18pt;margin:0">${esc(company?.legalName || '')}</h1>
        ${esc(company?.mailingAddress || '')}<br/>${esc(company?.cityStateZip || '')}<br/>${esc(company?.phone || '')} · ${esc(company?.email || '')}</td>
      <td style="vertical-align:top;text-align:right"><h1 style="font-size:20pt;margin:0">Invoice</h1>
        Invoice # <strong>${esc(invoice.number)}</strong><br/>Date ${dateText(invoice.date)}<br/>Sale ${esc(sale.saleNumber)}${invoice.dueDate ? `<br/>Due ${dateText(invoice.dueDate)}` : ''}</td>
    </tr></table>
    <table style="margin:12px 0"><tr>${addressBlock('Bill to', { name: buyer?.name || sale.buyerName, address: sale.billingAddress || buyer?.billingAddress?.address || buyer?.deliveryAddress?.address || '' })}<td></td></tr></table>
    <p><strong>${esc(M.commodityLabel(sale.commodity))}</strong> — ${invoice.rows.length} load${invoice.rows.length === 1 ? '' : 's'} by scale weight</p>
    <table border="1">
      <thead><tr><th style="padding:3px">BOL #</th><th style="padding:3px">Date</th><th style="padding:3px">Ticket</th><th style="padding:3px">Net tons</th><th style="padding:3px">$ / ton</th><th style="padding:3px">Product</th><th style="padding:3px">Freight</th><th style="padding:3px">Line total</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr><td colspan="3" style="padding:3px"><strong>Totals</strong></td><td class="n" style="padding:3px"><strong>${tons(invoice.tons, 3)}</strong></td><td></td><td class="n" style="padding:3px">${usd(invoice.product)}</td><td class="n" style="padding:3px">${usd(invoice.freight)}</td><td class="n" style="padding:3px"><strong>${usd(invoice.amount)}</strong></td></tr>
      </tfoot>
    </table>
    <p style="margin-top:16px;font-size:14pt;text-align:right">Amount due: <strong>${usd(invoice.amount)}</strong></p>
    ${company?.sheetFooter ? `<p style="margin-top:12px;font-size:9pt;text-align:center;white-space:pre-line">${esc(company.sheetFooter)}</p>` : ''}
  </div>`
}

export function quoteDoc({ sale, company, buyer }) {
  const est = M.quoteEstimate(sale)
  const freightText =
    sale.freightMode === 'per_ton'
      ? `${usd(sale.freightRate)} / ton`
      : sale.freightMode === 'per_mile'
        ? `${usd(sale.freightRate)} / mile × ${tons(sale.miles, 1)} mi × ${sale.estimatedLoads || 0} loads`
        : sale.freightMode === 'per_load'
          ? `${usd(sale.freightRate)} / load × ${sale.estimatedLoads || 0} loads`
          : 'FOB our scale (buyer hauls)'
  return `
  <div class="sheet">
    <h1 style="font-size:18pt">${sale.status === 'quote' ? 'Quote' : 'Sales confirmation'} ${esc(sale.status === 'quote' ? sale.quoteNumber : sale.saleNumber)}</h1>
    <p>${esc(company?.legalName || '')} · ${dateText(sale.status === 'quote' ? sale.createdAt : sale.confirmedAt)}</p>
    <table border="1" style="margin-top:8px">
      <tr><th style="text-align:left;padding:4px">Buyer</th><td style="padding:4px">${esc(buyer?.name || sale.buyerName || '')}</td></tr>
      <tr><th style="text-align:left;padding:4px">Commodity</th><td style="padding:4px">${esc(M.commodityLabel(sale.commodity))}</td></tr>
      <tr><th style="text-align:left;padding:4px">Tons</th><td style="padding:4px">${tons(sale.tons)}</td></tr>
      <tr><th style="text-align:left;padding:4px">Price</th><td style="padding:4px">${usd(sale.pricePerTon)} / ton by scale weight</td></tr>
      <tr><th style="text-align:left;padding:4px">Freight</th><td style="padding:4px">${esc(freightText)}</td></tr>
      <tr><th style="text-align:left;padding:4px">Estimated total</th><td style="padding:4px"><strong>${usd(est.total)}</strong></td></tr>
      ${sale.validUntil ? `<tr><th style="text-align:left;padding:4px">Good through</th><td style="padding:4px">${dateText(sale.validUntil)}</td></tr>` : ''}
      ${sale.notes ? `<tr><th style="text-align:left;padding:4px">Notes</th><td style="padding:4px">${esc(sale.notes)}</td></tr>` : ''}
    </table>
    <p style="margin-top:12px">Final billing is by net scale weight on each bill of lading.</p>
  </div>`
}

export function payoutCalendarSheet({ commodity, calendar }) {
  const dates = calendar?.dates || []
  const header = dates.map((date) => `<th>${esc(date.label)}</th>`).join('')
  const cell = (cells, key) => `<td class="n">${usd(cells?.[key] || 0)}</td>`
  const body = (calendar?.rows || [])
    .map((row) => {
      const main = `<tr><td>${esc(row.growerName)}</td>${dates.map((date) => cell(row.cells, date.key)).join('')}<td class="n"><strong>${usd(row.total)}</strong></td></tr>`
      const owner = (row.landowners?.length ? row.landowners : row.landowner ? [row.landowner] : [])
        .map(
          (item) =>
            `<tr><td>Landowner check — ${esc(item.name)}${item.contractName && row.landowners?.length > 1 ? ` · ${esc(item.contractName)}` : ''}${item.percent ? ` — ${item.percent}%` : item.percentMissing ? ' — percent not set (grower is paid 100%)' : ''}</td>${dates.map((date) => cell(item.cells, date.key)).join('')}<td class="n">${usd(item.total)}</td></tr>`,
        )
        .join('')
      const lien = row.lien
        ? `<tr><td>Lien holder — ${esc(row.lien.name)} (on the grower check)</td>${dates.map((date) => cell(row.lien.cells, date.key)).join('')}<td class="n">${usd(row.lien.total)}</td></tr>`
        : ''
      const notes = M.calendarNotes(row, commodity).map((note) => `<tr><td colspan="${dates.length + 2}">${esc(note)}</td></tr>`).join('')
      return main + owner + lien + notes
    })
    .join('')
  const totals = dates.map((date) => {
    const amount = (calendar?.rows || []).reduce((sum, row) => sum + M.num(row.cells?.[date.key]) + M.num(row.landowner?.cells?.[date.key]), 0)
    return `<td class="n"><strong>${usd(amount)}</strong></td>`
  })
  const grand = (calendar?.rows || []).reduce((sum, row) => sum + M.num(row.total) + M.num(row.landowner?.total), 0)
  return `
  <div class="sheet settlement-sheet">
    <table class="xl-sheet">
      <tr class="r-title">${cellTitle(`${esc(M.commodityLabel(commodity))} payout calendar`)}</tr>
    </table>
    <table class="load-grid" style="margin-top:12px">
      <thead>
        <tr><th>Grower</th>${header}<th>Total</th></tr>
      </thead>
      <tbody>${body || '<tr><td colspan="2">No grower payouts yet.</td></tr>'}</tbody>
      <tfoot><tr><td>Total paid out</td>${totals.join('')}<td class="n"><strong>${usd(grand)}</strong></td></tr></tfoot>
    </table>
    <p style="margin-top:8px;font-size:9pt">Landowner rows are a separate check when the contract says so. Lien holder rows are the same grower check, payable jointly. They are not added again in the total.</p>
  </div>`
}

function cellTitle(text) {
  return `<td class="title" colspan="7">${text}</td>`
}

export function packerSettlementSheet({ commodity, bill, party, company, tonLabel = 'ton' }) {
  const service = bill.service || {}
  const hour = service.payBasis === 'hour'
  const year = new Date().getFullYear()
  const label = M.commodityLabel(commodity)
  const fuelText = service.comeFullLeaveFull
    ? 'Come full, leave full — main company supplies fuel and DEF'
    : 'Fuel purchased from the main company'
  const quantity = hour ? tons(service.hours, 1) : tons(bill.tons, 1)
  return `
  <div class="sheet settlement-sheet">
    <table class="xl-sheet">
      <colgroup><col class="col-b"/><col class="col-c"/><col class="col-d"/><col class="col-e"/><col class="col-f"/><col class="col-g"/><col class="col-h"/></colgroup>
      <tr class="r-title">${cell(esc(`${year} ${label} Packing Settlement Sheet`), { colspan: 7, className: 'title' })}</tr>
      ${gap}
      ${parties(company, party)}
      ${gap}
      <tr>
        ${cell(dateText(), { className: 'party left' })}
        ${cell('', { colspan: 2 })}
        ${spacer()}
        ${cell(esc(`${label} packing`), { colspan: 3, className: 'banner' })}
      </tr>
      ${gap}
      ${pair('Operator', bill.operatorType === 'inhouse' ? 'In-house company' : 'Custom operator company', 'Pay basis', hour ? 'Flat rate per hour' : `Price per ${tonLabel}`, 'top')}
      ${pair(hour ? 'Hours' : 'Tons packed', quantity, 'Rate', usd(service.rate))}
      ${pair('Operator pay', usd(bill.pay), 'Mobilization fee', usd(bill.mobilization))}
      ${pair('Red diesel charged back', usd(-(bill.red || 0)), 'DEF charged back', usd(-(bill.def || 0)), 'bot')}
      ${gap}
      <tr>
        ${cell('Fuel', { border: 'bl bt bb', style: 'text-align:left;padding-left:6px;white-space:nowrap' })}
        ${cell(esc(fuelText), { colspan: 6, border: 'br bt bb', style: 'text-align:left;padding-left:6px;white-space:normal' })}
      </tr>
      ${gap}
      <tr>
        ${cell('', { colspan: 4 })}
        ${cell('Net payment due', { colspan: 2, border: 'bl bt bb' })}
        ${cell(`<strong>${usd(bill.net)}</strong>`, { border: 'br bt bb', className: 'val' })}
      </tr>
    </table>
    ${company?.sheetFooter ? `<p style="margin-top:12px;font-size:9pt;text-align:center;white-space:pre-line">${esc(company.sheetFooter)}</p>` : ''}
  </div>`
}
