import rfvMath from './rfvMath.cjs'
import rfvCpht from './rfvCpht.cjs'

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function fmtUsd(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

function fmtNum(value, digits = 1) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

function fmtDateTime(iso) {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function fmtPricePerBu(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 'UNPRICED'
  const trimmed = n.toFixed(4).replace(/0+$/, '')
  const decimals = trimmed.includes('.') ? trimmed.split('.')[1].length : 0
  return decimals < 2 ? fmtUsd(n, 2) : `$${trimmed}`
}

export function rfvScheduleHtml({ evaluated, rfv, cmeMarket, company, cass, actuals }) {
  const e = evaluated || rfvMath.evaluateRfv(rfv, cmeMarket)
  const eff = e.effective
  const comp = company || {}
  const companyLine = [comp.legalName || comp.shortName || '', comp.cityStateZip || ''].filter(Boolean).join(' · ')
  const cornText = eff.priced ? fmtPricePerBu(eff.cornPricePerBu) : 'UNPRICED'
  const statusText =
    eff.mode === 'manual'
      ? `Manual entry${eff.priced ? ` (${fmtUsd(eff.cornPricePerBu, 4)} /bu)` : ' (blank)'}`
      : eff.quote
        ? `${eff.sourceLabel}${eff.delayLabel ? ` (${eff.delayLabel})` : ''} · Updated ${fmtDateTime(eff.updatedAt)}${eff.stale ? ' · STALE (cached offline)' : ''}`
        : 'Not fetched yet'

  const rowsHtml = e.rows
    .map((row) => {
      const dry = row.kind === 'dry_corn'
      const medianText = dry
        ? row.priced
          ? `${fmtUsd(row.medianPrice, 2)} /bu`
          : '—'
        : row.priced
          ? fmtUsd(row.medianPrice, 2)
          : '—'
      const loaded = rfvCpht.loadedPriceForRow(row, cass, actuals)
      return `<tr${row.kind === 'anchor' ? ' class="anchor-row"' : ''}>
        <td><strong>${esc(row.name)}</strong></td>
        <td class="n">${fmtNum(row.moisturePct, 1)}</td>
        <td class="n">${fmtNum(row.dmPct, 1)}</td>
        <td class="n">${fmtNum(row.cpPct, 1)}</td>
        <td class="n">${dry ? '—' : fmtNum(row.rfvLow, 0)}</td>
        <td class="n">${dry ? '—' : fmtNum(row.rfvHigh, 0)}</td>
        <td class="n">${dry ? '—' : fmtNum(row.medianRfv, 1)}</td>
        <td class="n">${dry ? '—' : fmtNum(row.multiplierLow, 1)}</td>
        <td class="n">${dry ? '—' : fmtNum(row.multiplierHigh, 1)}</td>
        <td class="n">${dry || !row.priced ? '—' : fmtUsd(row.priceLow, 2)}</td>
        <td class="n">${dry || !row.priced ? '—' : fmtUsd(row.priceHigh, 2)}</td>
        <td class="n"><strong>${medianText}</strong></td>
        <td class="n">${loaded.value == null ? `— <div style="font-size:7pt;font-weight:400">${esc(loaded.caption)}</div>` : `${fmtUsd(loaded.value, 2)}<div style="font-size:7pt;font-weight:400">${esc(loaded.sourceLabel)}</div>`}</td>
        <td class="n">${row.pricePerLbCpAf == null ? '—' : fmtUsd(row.pricePerLbCpAf, 3)}</td>
        <td>${esc(row.notes)}</td>
      </tr>`
    })
    .join('\n')

  const notesHtml = rfvMath.WORKBOOK_NOTES.map((line) => `<li>${esc(line)}</li>`).join('\n')

  return `<div class="rfv-print-sheet">
    <style>
      .rfv-print-sheet { font-family: "Aptos Narrow", "Calibri", Arial, sans-serif; color: #161b18; }
      .rfv-print-head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #1f3d2b; padding-bottom: 8px; margin-bottom: 12px; }
      .rfv-print-head h1 { margin: 0; font-size: 16pt; color: #1f3d2b; }
      .rfv-print-meta { font-size: 9pt; color: #47524a; margin-top: 2px; }
      .rfv-print-anchors { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 9.5pt; }
      .rfv-print-anchors td { border: 1px solid #c9c2b2; padding: 4px 8px; }
      .rfv-print-anchors td.lbl { background: #f3efe4; font-weight: 600; width: 22%; }
      .rfv-print-anchors td.val { font-weight: 600; text-align: right; width: 11%; }
      .rfv-print-grid { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
      .rfv-print-grid th, .rfv-print-grid td { border: 1px solid #8a8579; padding: 4px 5px; }
      .rfv-print-grid th { background: #1f3d2b; color: #faf7f0; text-align: center; font-weight: 600; }
      .rfv-print-grid th:first-child, .rfv-print-grid th:last-child { text-align: left; }
      .rfv-print-grid td.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .rfv-print-grid tr.anchor-row td { background: #eef6f0; }
      .rfv-print-notes { margin-top: 12px; font-size: 8.5pt; color: #3a443d; }
      .rfv-print-notes ul { margin: 4px 0 0; padding-left: 18px; }
    </style>
    <div class="rfv-print-head">
      <div>
        <h1>RFV-Anchored Forage Pricing Calculator</h1>
        <div class="rfv-print-meta">${companyLine ? `${esc(companyLine)} · ` : ''}Season ${eff.contract.year} · ${esc(eff.contract.label)}</div>
      </div>
      <div class="rfv-print-meta" style="text-align:right">
        <div>CME Feed: ${esc(statusText)}</div>
        <div>Printed ${esc(new Date().toLocaleString('en-US'))}</div>
      </div>
    </div>
    <table class="rfv-print-anchors">
      <tr>
        <td class="lbl">December CME Corn ($/bu)</td>
        <td class="val">${esc(cornText)}</td>
        <td class="lbl">Anchor Multiplier</td>
        <td class="val">${fmtNum(e.state.anchorMultiplier, 1)}</td>
        <td class="lbl">Anchor RFV / DM %</td>
        <td class="val">${fmtNum(e.state.anchorRfv, 0)} / ${fmtNum(e.state.anchorDmPct, 1)}%</td>
        <td class="lbl">Demand Rating</td>
        <td class="val">${esc(`${e.demandFactor.rating}/5 (${e.demandFactor.multiplier.toFixed(2)}x ${e.demandFactor.pctLabel})`)}</td>
        <td class="lbl">Corn Silage $/lb CP AF</td>
        <td class="val">${e.anchorCpCostPerLb == null ? '—' : fmtUsd(e.anchorCpCostPerLb, 3)}</td>
      </tr>
    </table>
    <table class="rfv-print-grid">
      <thead>
        <tr>
          <th>Commodity</th>
          <th>Moisture %</th>
          <th>DM %</th>
          <th>CP % DM</th>
          <th>RFV Low</th>
          <th>RFV High</th>
          <th>Median RFV</th>
          <th>Mult Low</th>
          <th>Mult High</th>
          <th>Price Low $/ton</th>
          <th>Price High $/ton</th>
          <th>Median Price $/ton</th>
          <th>Median + PGCIL + CPHT $/ton</th>
          <th>$/lb CP AF</th>
          <th>Notes</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
    <div class="rfv-print-notes">
      <strong>Notes</strong>
      <ul>${notesHtml}</ul>
    </div>
  </div>`
}

function csvCell(value) {
  const s = String(value ?? '')
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

export function rfvScheduleCsv({ evaluated, rfv, cmeMarket, company, cass, actuals }) {
  const e = evaluated || rfvMath.evaluateRfv(rfv, cmeMarket)
  const eff = e.effective
  const comp = company || {}
  const lines = [
    ['RFV-Anchored Forage Pricing Calculator'],
    ['Company', comp.legalName || comp.shortName || ''],
    ['Season Year', eff.contract.year],
    ['CME Futures Contract', eff.contract.symbol],
    ['December CME Corn Price ($/bu)', eff.priced ? eff.cornPricePerBu : ''],
    ['CME Price Source', eff.sourceLabel],
    ['Last Updated', eff.updatedAt || ''],
    ['Delay Notice', eff.delayLabel || ''],
    ['Stale', eff.stale ? 'Yes (cached offline)' : 'No'],
    ['Corn Silage Anchor Multiplier', e.state.anchorMultiplier],
    ['Corn Silage Anchor RFV', e.state.anchorRfv],
    ['Corn Silage Anchor DM %', e.state.anchorDmPct],
    ['Market Demand Rating (1-5)', `${e.demandFactor.rating} (${e.demandFactor.label})`],
    ['Market Demand Multiplier', e.demandFactor.multiplier],
    ['Corn Silage $/lb CP AF', e.anchorCpCostPerLb ?? ''],
    [],
    [
      'Commodity',
      'Moisture %',
      'DM %',
      'CP % DM',
      'RFV Low',
      'RFV High',
      'Median RFV',
      'Multiplier Low',
      'Multiplier High',
      'Price Low $/ton',
      'Price High $/ton',
      'Median Price',
      'Price Unit',
      '$/lb CP AF',
      'Notes',
      'Median + PGCIL + CPHT $/ton',
      'PGCIL $/ton',
      'CPHT $/ton',
      'PGCIL/CPHT source or reason for no figure',
    ],
  ]

  for (const row of e.rows) {
    const loaded = rfvCpht.loadedPriceForRow(row, cass, actuals)
    lines.push([
      row.name,
      row.moisturePct,
      row.dmPct,
      row.cpPct,
      row.rfvLow ?? '',
      row.rfvHigh ?? '',
      row.medianRfv ?? '',
      row.multiplierLow ?? '',
      row.multiplierHigh ?? '',
      row.priceLow ?? '',
      row.priceHigh ?? '',
      row.medianPrice ?? '',
      row.priceUnit === 'bu' ? '$/bu' : '$/ton',
      row.pricePerLbCpAf ?? '',
      row.notes,
      loaded.value ?? '',
      loaded.pgcil ?? '',
      loaded.cpht ?? '',
      loaded.value == null ? loaded.reason : loaded.sourceLabel,
    ])
  }

  return lines.map((cols) => cols.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

export function buildRfvExportFiles({ rfv, cmeMarket, company, cass, actuals }) {
  const evaluated = rfvMath.evaluateRfv(rfv, cmeMarket)
  const htmlBody = rfvScheduleHtml({ evaluated, company, cass, actuals })
  const title = `RFV Forage Pricing Schedule (${evaluated.effective.contract.year})`
  const fullHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(title)}</title>
  <style>@page { size: letter landscape; margin: 0.35in; } body { margin: 0; padding: 14px; background: #fff; } @media print { body { padding: 0; } }</style>
</head>
<body>${htmlBody}</body>
</html>`
  return [
    { relativePath: 'RFV Forage Pricing/RFV Forage Pricing Schedule.html', content: fullHtml },
    { relativePath: 'RFV Forage Pricing/RFV Forage Pricing Schedule.csv', content: rfvScheduleCsv({ evaluated, company, cass, actuals }) },
  ]
}
