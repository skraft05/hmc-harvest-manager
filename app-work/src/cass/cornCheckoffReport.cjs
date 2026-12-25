/**
 * Multi-state Corn Checkoff / Assessment Remittance Report builder & HTML renderer.
 *
 * - For Colorado ('CO'), renders the exact official Colorado Corn Assessment
 *   Reporting Form (CARF, Revised October 2021) for 100% backward compatibility.
 * - For all other checkoff states, groups by the state's statutory reporting
 *   period (monthly or quarterly), calculates per-bushel or percent-of-value
 *   withholding, and renders a state-specific printable remittance report with
 *   payee, mailing address, portal URL, due date, and instructions.
 * - For states with no statutory corn checkoff (or 'NONE'), returns no
 *   remittance forms and $0 withholding.
 */

'use strict'

const States = require('./cornCheckoffStates.cjs')
const R = require('./hmcRules.cjs')

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function roundMoney(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100
  return Object.is(v, -0) ? 0 : v
}

function fmtMoney(n) {
  const v = roundMoney(n)
  const sign = v < 0 ? '-' : ''
  return `${sign}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtNum(n, digits = 2) {
  const v = Number(n)
  if (!Number.isFinite(v)) return '0.00'
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '')
  return m ? `${m[2]}/${m[3]}/${m[1]}` : escapeHtml(iso || '')
}

function td(content, cls = '') {
  return `<td class="${cls}">${content || '&nbsp;'}</td>`
}

function monthKeyFromDate(iso) {
  const m = /^(\d{4})-(\d{2})/.exec(iso || '')
  return m ? `${m[1]}-${m[2]}` : null
}

function periodKeyFromDate(iso, frequency) {
  const mk = monthKeyFromDate(iso)
  if (!mk) return null
  if (frequency === 'quarterly') {
    const [y, mo] = mk.split('-').map(Number)
    const q = Math.floor(((mo || 1) - 1) / 3) + 1
    return `${y}-Q${q}`
  }
  return mk
}

function periodLabel(key) {
  const qm = /^(\d{4})-Q([1-4])$/.exec(key || '')
  if (qm) {
    const ranges = { '1': 'Jan–Mar', '2': 'Apr–Jun', '3': 'Jul–Sep', '4': 'Oct–Dec' }
    return `Q${qm[2]} ${qm[1]} (${ranges[qm[2]]})`
  }
  const mm = /^(\d{4})-(\d{2})$/.exec(key || '')
  if (mm) {
    const y = Number(mm[1])
    const mo = Number(mm[2])
    return new Date(y, (mo || 1) - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })
  }
  return String(key || '')
}

function producerAddress(grower) {
  return [grower?.address, grower?.cityStateZip].map((s) => String(s || '').trim()).filter(Boolean).join(', ')
}

function defaultTranchePrice(tranche) {
  if (!tranche) return 0
  if (Number(tranche.setPricePerBu) > 0) return Number(tranche.setPricePerBu)
  const cme = Number(tranche.cmePrice) || 0
  const basis = Number(tranche.basis) || 0
  return cme + basis > 0 ? cme + basis : 0
}

function defaultGrowerTotals(grower, onFile, saved, calculateLoad, tranchePrice) {
  const [contracts, loads] = R.hmcRulePaidView(onFile || [], saved || [])
  const gLoads = (loads || []).filter((l) => l.growerId === grower.id)
  const byId = new Map((contracts || []).map((c) => [c.id, c]))
  const fallback = (contracts || []).find((c) => c.growerId === grower.id && c.active !== false) || (contracts || []).find((c) => c.growerId === grower.id)
  let bushels = 0
  let grossValue = 0
  for (const load of gLoads) {
    const contract = byId.get(load.contractId) || fallback
    const firstTranche = contract?.tranches?.[0]
    const price = tranchePrice ? tranchePrice(firstTranche) : defaultTranchePrice(firstTranche)
    if (typeof calculateLoad === 'function') {
      const calc = calculateLoad({
        testedBushelWeight: load.testedBushelWeight,
        testedMoisture: load.testedMoisture,
        foreignMaterial: load.foreignMaterial,
        deliveredTons: load.deliveredTons,
        nightBefore: load.nightBefore,
        correctionSlope: contract?.correctionSlope ?? 0.25,
        contractPricePerBu: price || undefined,
        tranches: contract?.tranches,
      })
      bushels += Number(calc?.correctedBushels) || 0
      grossValue += Number(calc?.grossPayout) || 0
    } else {
      const m = Number(load.testedMoisture) > 1 ? Number(load.testedMoisture) / 100 : Number(load.testedMoisture) || 0.155
      const factor = 1 - (m - 0.155)
      const corrBu = (Number(load.deliveredTons) || 0) * factor * 35.71
      bushels += corrBu
      grossValue += corrBu * price
    }
  }
  return { bushels, grossValue }
}

/**
 * Build remittance report data objects for the selected state.
 *
 * @param {Array} growers
 * @param {Array} contracts
 * @param {Array} loads
 * @param {{ stateCode?: string, calculateLoad?: Function, tranchePrice?: Function }} [opts]
 */
function buildReports(growers, contracts, loads, opts = {}) {
  const cfg = States.getStateConfig(opts.stateCode ?? States.getActiveState())
  if (!cfg.hasAssessment || cfg.rateType === 'none') return []

  const freq = cfg.reportingFrequency === 'quarterly' ? 'quarterly' : 'monthly'
  const byPeriod = new Map()

  for (const contract of contracts || []) {
    for (const tranche of contract.tranches || []) {
      const pk = periodKeyFromDate(tranche.payoutDueDate || '', freq)
      if (!pk) continue
      let gMap = byPeriod.get(pk)
      if (!gMap) {
        gMap = new Map()
        byPeriod.set(pk, gMap)
      }
      const prev = gMap.get(contract.growerId) || { percent: 0, purchaseDate: tranche.payoutDueDate }
      const earliest = !prev.purchaseDate || tranche.payoutDueDate < prev.purchaseDate ? tranche.payoutDueDate : prev.purchaseDate
      gMap.set(contract.growerId, {
        percent: prev.percent + (Number(tranche.percentOfTons) || 0),
        purchaseDate: earliest,
      })
    }
  }

  if (!byPeriod.size) {
    for (const load of loads || []) {
      const pk = periodKeyFromDate(load.date || '', freq)
      if (!pk) continue
      let gMap = byPeriod.get(pk)
      if (!gMap) {
        gMap = new Map()
        byPeriod.set(pk, gMap)
      }
      if (!gMap.has(load.growerId)) gMap.set(load.growerId, { percent: 1, purchaseDate: load.date })
    }
  }

  const reports = []
  const sortedGrowers = [...(growers || [])].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))

  for (const pk of [...byPeriod.keys()].sort()) {
    const gMap = byPeriod.get(pk)
    const rows = []
    for (const grower of sortedGrowers) {
      const entry = gMap.get(grower.id)
      if (!entry) continue
      const totals = defaultGrowerTotals(grower, contracts, loads, opts.calculateLoad, opts.tranchePrice)
      const pct = Math.min(Math.max(entry.percent, 0), 1.0001)
      const contractedBu = (contracts || [])
        .filter((c) => c.growerId === grower.id)
        .reduce((sum, c) => sum + (Number(c.contractedBushels) || 0), 0)
      const bushels = Math.round((totals.bushels > 0 ? totals.bushels : contractedBu) * pct * 100) / 100
      const grossValue = roundMoney(totals.grossValue * pct)
      const rawAssessment = -States.computeAssessment(cfg, { correctedBushels: bushels, grossValue })
      const assessment = roundMoney(rawAssessment)
      rows.push({
        growerId: grower.id,
        purchaseDate: entry.purchaseDate,
        producerName: grower.name,
        producerAddress: producerAddress(grower),
        bushels,
        grossValue,
        assessment,
      })
    }
    const totalBushels = Math.round(rows.reduce((s, r) => s + r.bushels, 0) * 100) / 100
    const totalGrossValue = roundMoney(rows.reduce((s, r) => s + r.grossValue, 0))
    const totalAssessment = roundMoney(rows.reduce((s, r) => s + r.assessment, 0))
    const rebatePct = cfg.timelyFilingRebatePct || 0
    const timelyRebate = rebatePct > 0 ? roundMoney(totalAssessment * rebatePct) : 0
    const netRemittance = roundMoney(totalAssessment - timelyRebate)
    reports.push({
      monthKey: pk,
      periodKey: pk,
      stateCode: cfg.code,
      stateName: cfg.name,
      reportingPeriodLabel: periodLabel(pk),
      dueDateDescription: cfg.dueDateDescription,
      rows,
      totalBushels,
      totalGrossValue,
      totalAssessment,
      timelyRebate,
      netRemittance,
      isZeroReport: totalBushels <= 0,
    })
  }
  return reports
}

/**
 * Render exact Colorado CARF HTML (preserves 100% compatibility with existing Colorado users).
 */
function renderColoradoCarf(report, purchaser, includeInstructions) {
  const rowsHtml = []
  const count = Math.max(16, (report.rows || []).length)
  for (let i = 0; i < count; i++) {
    const row = report.rows[i]
    if (row) {
      rowsHtml.push(`<tr>
        ${td(fmtDate(row.purchaseDate), 'carf-date')}
        ${td(escapeHtml(row.producerName), 'carf-name')}
        ${td(escapeHtml(row.producerAddress), 'carf-addr')}
        ${td(fmtNum(row.bushels, 2), 'carf-num')}
        ${td(fmtMoney(row.assessment), 'carf-num')}
      </tr>`)
    } else {
      rowsHtml.push('<tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>')
    }
  }
  const p = purchaser || {}
  return `
<div class="carf-doc sheet">
  <h1 class="carf-title">CORN ASSESSMENT REPORTING FORM (CARF)</h1>
  <p class="carf-sub">(See instructions on reverse)</p>

  <table class="carf-header" role="presentation">
    <tr>
      <td class="carf-label">Reporting Period</td>
      <td class="carf-value">${escapeHtml(report.reportingPeriodLabel)}</td>
      <td class="carf-remit" rowspan="8">
        <p class="carf-remit-kicker">REMIT TO:</p>
        <p><strong>Colorado Corn Promotion Council</strong></p>
        <p><strong>9085 E Mineral Circle<br/>Ste 240</strong></p>
        <p><strong>Centennial, CO 80112</strong></p>
        <p>Phone (970) 351-8201</p>
        <p>www.coloradocorn.com</p>
        <p class="carf-remit-kicker">BY EMAIL:</p>
        <p><a href="mailto:1stHandlers@coloradocorn.com">1stHandlers@coloradocorn.com</a></p>
        <p class="carf-avail">This form is available electronically.</p>
      </td>
    </tr>
    <tr><td class="carf-label">Purchaser</td><td class="carf-value">${escapeHtml(p.name)}</td></tr>
    <tr><td class="carf-label">Mailing Address</td><td class="carf-value">${escapeHtml(p.mailingAddress)}</td></tr>
    <tr><td class="carf-label">City, State, Zip</td><td class="carf-value">${escapeHtml(p.cityStateZip)}</td></tr>
    <tr><td class="carf-label">Phone Number</td><td class="carf-value">${escapeHtml(p.phone)}</td></tr>
    <tr><td class="carf-label">Prepared By</td><td class="carf-value">${escapeHtml(p.preparedBy)}</td></tr>
    <tr><td class="carf-label">Email Address</td><td class="carf-value">${escapeHtml(p.email)}</td></tr>
    <tr><td class="carf-label">Signature</td><td class="carf-value carf-sig">&nbsp;</td></tr>
  </table>

  <table class="carf-record">
    <thead>
      <tr>
        <th colspan="5" class="carf-record-title">
          <div>PURCHASE AND ASSESSMENT RECORD</div>
          <div class="carf-note">Note: Include only those bushels for which an assessment has been collected.</div>
        </th>
      </tr>
      <tr>
        <th>Purchase Date</th>
        <th>Producer Name</th>
        <th>Producer Address<br/><span class="carf-th-sub">(Street, City, State, Zip Code)</span></th>
        <th># Bushels Purchased</th>
        <th>Assessment Amt Collected<br/><span class="carf-th-sub">(one cent per bushel)</span></th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml.join('')}
      <tr class="carf-totals">
        <td colspan="2"></td>
        <td class="carf-totals-label">Totals</td>
        <td class="carf-num">${fmtNum(report.totalBushels, 2)}</td>
        <td class="carf-num">${fmtMoney(report.totalAssessment)}</td>
      </tr>
    </tbody>
  </table>

  <p class="carf-revised">Revised October 2021</p>
  ${report.isZeroReport ? '<p class="carf-zero">Zero report — no assessed bushels for this reporting period.</p>' : ''}
</div>` + (includeInstructions ? `
<div class="carf-doc carf-instructions sheet">
  <h1 class="carf-title">CORN ASSESSMENT REPORTING FORM (CARF)</h1>
  <h2 class="carf-instr-h">Instructions</h2>
  <ol class="carf-instr-list">
    <li>The Corn Assessment Reporting Form (CARF) should be remitted to the Colorado Corn Administrative Committee either by sending to the address above or emailing 1stHandlers@coloradocorn.com on a monthly basis. Arrangements for quarterly submissions can be coordinated with the Colorado Corn Promotion Council office.</li>
    <li>Indicate under the Purchase and Assessment Record the purchase date, producer name and address, number of bushels purchased, and assessment amount collected. (Please record all purchases in bushel amounts. One bushel equals 56 lbs.) The assessment rate is one cent per bushel. A computer generated report may be submitted provided it contains the same information requested on the CARF form.</li>
    <li>Purchasers should not collect an assessment if the producer provides a Multiple-Sale Tracking Receipt (MSTR) indicating the corn has already been assessed. If such a receipt is provided, then record all of the producers’ information along with that MSTR receipt number and the number of bushels. When totaling the columns, add only those bushels for which an assessment has been collected.</li>
  </ol>
  <p class="carf-instr-note"><strong>NOTE:</strong> A Multiple-Sale Tracking Receipt is provided to producers at the point of initial assessment and is essential in avoiding double assessments, particularly when the corn assessed is sold in partial quantities. Purchasers must complete the multiple-sale tracking portion of the receipt for the producers’ permanent record. The total bushel amount under the multiple-sale tracking portion must not exceed the assessed amount for which the receipt was issued.</p>
  <ol class="carf-instr-list" start="4">
    <li>If no corn was purchased in a reporting period, please submit a zero report.</li>
    <li>Remittance can be made by check payable to Colorado Corn Promotion Council or via EFT which can be arranged with CCPC office.</li>
    <li>All assessment refund requests MUST be handled by the Colorado Corn Promotion Council as stipulated in the Corn Marketing Order. All assessment refund inquiries should be referred to the Colorado Corn Promotion Council office.</li>
  </ol>
</div>` : '')
}

function renderReportBody(report, purchaser, opts = {}) {
  const cfg = States.getStateConfig(opts.stateCode ?? report?.stateCode ?? States.getActiveState())
  const includeInstructions = opts.includeInstructions !== false

  if (cfg.code === 'CO') return renderColoradoCarf(report, purchaser, includeInstructions)

  if (!cfg.hasAssessment || cfg.rateType === 'none') {
    return `
<div class="carf-doc sheet">
  <h1 class="carf-title">${escapeHtml(cfg.name.toUpperCase())} — CORN ASSESSMENT</h1>
  <p class="carf-zero">No state corn checkoff assessment applies for ${escapeHtml(cfg.name)}. No withholding or remittance is required.</p>
</div>`
  }

  const isPct = cfg.rateType === 'percent_of_value'
  const colCount = isPct ? 6 : 5
  const rowsHtml = []
  const count = Math.max(14, (report.rows || []).length)
  for (let i = 0; i < count; i++) {
    const row = report.rows[i]
    if (row) {
      rowsHtml.push(`<tr>
        ${td(fmtDate(row.purchaseDate), 'carf-date')}
        ${td(escapeHtml(row.producerName), 'carf-name')}
        ${td(escapeHtml(row.producerAddress), 'carf-addr')}
        ${td(fmtNum(row.bushels, 2), 'carf-num')}
        ${isPct ? td(fmtMoney(row.grossValue), 'carf-num') : ''}
        ${td(fmtMoney(row.assessment), 'carf-num')}
      </tr>`)
    } else {
      rowsHtml.push(`<tr>${'<td>&nbsp;</td>'.repeat(colCount)}</tr>`)
    }
  }

  const p = purchaser || {}
  const useVerifyAddressMsg = Boolean(cfg.needsVerification) || !Array.isArray(cfg.remitAddress) || cfg.remitAddress.length === 0
  const addrHtml = useVerifyAddressMsg
    ? '<p><strong>Verify remittance address with the state before sending</strong></p>'
    : cfg.remitAddress.map((line) => `<p><strong>${escapeHtml(line)}</strong></p>`).join('')
  const rebateRow = cfg.timelyFilingRebatePct > 0
    ? `
      <tr class="carf-totals">
        <td colspan="${colCount - 2}"></td>
        <td class="carf-totals-label">Less ${States.formatPct(cfg.timelyFilingRebatePct)} Timely-Filing Retention</td>
        <td class="carf-num">-${fmtMoney(report.timelyRebate)}</td>
      </tr>
      <tr class="carf-totals">
        <td colspan="${colCount - 2}"></td>
        <td class="carf-totals-label">Net Remittance Due</td>
        <td class="carf-num">${fmtMoney(report.netRemittance)}</td>
      </tr>`
    : ''

  return `
<div class="carf-doc sheet">
  <h1 class="carf-title">${escapeHtml(cfg.formTitle)}</h1>
  <p class="carf-sub">${escapeHtml(cfg.councilName)} · ${escapeHtml(cfg.dueDateDescription)}</p>

  <table class="carf-header" role="presentation">
    <tr>
      <td class="carf-label">Reporting Period</td>
      <td class="carf-value">${escapeHtml(report.reportingPeriodLabel)}</td>
      <td class="carf-remit" rowspan="8">
        <p class="carf-remit-kicker">REMIT TO:</p>
        <p><strong>${escapeHtml(cfg.remitToName)}</strong></p>
        ${addrHtml}
        ${cfg.remitPhone ? `<p>Phone ${escapeHtml(cfg.remitPhone)}</p>` : ''}
        ${cfg.portalUrl ? `<p>${escapeHtml(cfg.portalUrl.replace(/^https?:\/\//, ''))}</p>` : ''}
        ${cfg.remitEmail ? `<p class="carf-remit-kicker">BY EMAIL:</p><p><a href="mailto:${escapeHtml(cfg.remitEmail)}">${escapeHtml(cfg.remitEmail)}</a></p>` : ''}
        ${cfg.payableTo ? `<p class="carf-remit-kicker">MAKE CHECK PAYABLE TO:</p><p>${escapeHtml(cfg.payableTo)}</p>` : ''}
      </td>
    </tr>
    <tr><td class="carf-label">First Purchaser</td><td class="carf-value">${escapeHtml(p.name)}</td></tr>
    <tr><td class="carf-label">Mailing Address</td><td class="carf-value">${escapeHtml(p.mailingAddress)}</td></tr>
    <tr><td class="carf-label">City, State, Zip</td><td class="carf-value">${escapeHtml(p.cityStateZip)}</td></tr>
    <tr><td class="carf-label">Phone Number</td><td class="carf-value">${escapeHtml(p.phone)}</td></tr>
    <tr><td class="carf-label">Prepared By</td><td class="carf-value">${escapeHtml(p.preparedBy)}</td></tr>
    <tr><td class="carf-label">Email Address</td><td class="carf-value">${escapeHtml(p.email)}</td></tr>
    <tr><td class="carf-label">Signature</td><td class="carf-value carf-sig">&nbsp;</td></tr>
  </table>

  <table class="carf-record">
    <thead>
      <tr>
        <th colspan="${colCount}" class="carf-record-title">
          <div>PURCHASE AND ASSESSMENT RECORD (${escapeHtml(cfg.name.toUpperCase())})</div>
          <div class="carf-note">Rate: ${escapeHtml(cfg.rateLabel)} · Include only bushels subject to ${escapeHtml(cfg.assessmentName)}.</div>
        </th>
      </tr>
      <tr>
        <th>Purchase Date</th>
        <th>Producer Name</th>
        <th>Producer Address<br/><span class="carf-th-sub">(Street, City, State, Zip Code)</span></th>
        <th># Bushels Purchased</th>
        ${isPct ? '<th>Gross / Net Value</th>' : ''}
        <th>Assessment Collected<br/><span class="carf-th-sub">(${escapeHtml(cfg.rateLabel)})</span></th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml.join('')}
      <tr class="carf-totals">
        <td colspan="2"></td>
        <td class="carf-totals-label">Totals</td>
        <td class="carf-num">${fmtNum(report.totalBushels, 2)}</td>
        ${isPct ? `<td class="carf-num">${fmtMoney(report.totalGrossValue)}</td>` : ''}
        <td class="carf-num">${fmtMoney(report.totalAssessment)}</td>
      </tr>
      ${rebateRow}
    </tbody>
  </table>

  <p class="carf-revised">Due: ${escapeHtml(cfg.dueDateDescription)}</p>
  ${report.isZeroReport ? '<p class="carf-zero">Zero report — no assessed bushels for this reporting period.</p>' : ''}
</div>` + (includeInstructions ? `
<div class="carf-doc carf-instructions sheet">
  <h1 class="carf-title">${escapeHtml(cfg.formTitle)}</h1>
  <h2 class="carf-instr-h">Remittance Summary &amp; Instructions (${escapeHtml(cfg.name)})</h2>
  <ol class="carf-instr-list">
    <li><strong>Filing schedule:</strong> ${escapeHtml(cfg.dueDateDescription)}.</li>
    <li><strong>Assessment rate:</strong> ${escapeHtml(cfg.rateLabel)} (${escapeHtml(cfg.appliesTo)}).${cfg.silageRatePerTon ? ` Corn silage rate: $${cfg.silageRatePerTon.toFixed(3)}/ton.` : ''}</li>
    <li><strong>Remittance payee:</strong> Make check payable to ${escapeHtml(cfg.payableTo || cfg.remitToName)}${useVerifyAddressMsg ? ' — verify remittance address with the state before sending' : ` and mail to ${escapeHtml([cfg.remitToName, ...(cfg.remitAddress || [])].filter(Boolean).join(', '))}`}${cfg.portalUrl ? `, or file online via ${escapeHtml(cfg.portalUrl)}` : ''}.</li>
    ${cfg.exemptions ? `<li><strong>Exemptions &amp; refunds:</strong> ${escapeHtml(cfg.exemptions)}</li>` : ''}
    ${cfg.notes ? `<li><strong>Program notes:</strong> ${escapeHtml(cfg.notes)}</li>` : ''}
  </ol>
  ${cfg.needsVerification ? `<p class="carf-instr-note"><strong>VERIFICATION NOTICE:</strong> ${escapeHtml(cfg.verificationNote)}</p>` : ''}
</div>` : '')
}

/**
 * Render a printable remittance report HTML for any US state. The assessment
 * disclaimer is appended whenever the state has an assessment to report.
 *
 * @param {object} report
 * @param {object} purchaser
 * @param {{ includeInstructions?: boolean, stateCode?: string }} [opts]
 */
function renderReportHtml(report, purchaser, opts = {}) {
  const cfg = States.getStateConfig(opts.stateCode ?? report?.stateCode ?? States.getActiveState())
  const body = renderReportBody(report, purchaser, opts)
  if (!cfg.hasAssessment) return body
  return `${body}
<p class="carf-disclaimer" data-assessment-disclaimer="1" style="margin:12px 0 0;font-size:8pt">${escapeHtml(States.ASSESSMENT_DISCLAIMER)}</p>`
}

function renderReportsHtml(reports, purchaser, opts = {}) {
  return (reports || []).map((r) => renderReportHtml(r, purchaser, { ...opts, includeInstructions: true })).join('')
}

function exportFolderName(codeOrConfig) {
  const cfg = States.getStateConfig(codeOrConfig)
  if (cfg.code === 'CO') return '04_CARF_Colorado_Corn'
  if (!cfg.hasAssessment) return ''
  const slug = cfg.name.replace(/[^A-Za-z0-9]+/g, '_')
  return `04_Corn_Assessment_${cfg.code}_${slug}`
}

module.exports = {
  buildReports,
  renderReportHtml,
  renderReportsHtml,
  exportFolderName,
  periodKeyFromDate,
  periodLabel,
}
