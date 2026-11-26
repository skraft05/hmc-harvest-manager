/**
 * Printable Audit all pages. The screen shows the same HTML, so what is
 * printed is exactly what was on screen.
 */

'use strict'

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const STYLE = `<style>
.audit-walk{font-family:inherit;color:#1f2a24;font-size:12.5px;line-height:1.4}
.audit-walk h2{font-size:18px;margin:0 0 2px}
.audit-walk h3{font-size:13px;margin:14px 0 6px;text-transform:uppercase;letter-spacing:.04em;color:#3d5a48}
.audit-walk .aw-sub{color:#5b6b61;margin:0 0 10px}
.audit-walk .aw-status{display:inline-block;padding:2px 8px;border-radius:10px;font-weight:600;font-size:11px}
.audit-walk .aw-ok{background:#e3f1e7;color:#1d6b3a}
.audit-walk .aw-bad{background:#fbe4e1;color:#9b2c1f}
.audit-walk .aw-inputs{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px}
.audit-walk table{border-collapse:collapse;width:100%}
.audit-walk .aw-box{border:1px solid #d4cdc0;border-radius:6px;padding:6px 8px;break-inside:avoid}
.audit-walk .aw-box h4{margin:0 0 4px;font-size:12px}
.audit-walk .aw-box td{padding:2px 4px;vertical-align:top;border-top:1px solid #eee8dc}
.audit-walk .aw-box td:first-child{color:#5b6b61;width:48%}
.audit-walk .aw-steps th{text-align:left;font-size:11px;color:#5b6b61;border-bottom:1px solid #d4cdc0;padding:4px}
.audit-walk .aw-steps td{padding:5px 4px;border-bottom:1px solid #eee8dc;vertical-align:top}
.audit-walk .aw-steps tr{break-inside:avoid}
.audit-walk .aw-n{font-weight:700;width:28px}
.audit-walk .aw-f{font-family:ui-monospace,Menlo,monospace;font-size:11.5px}
.audit-walk .aw-r{font-weight:700;white-space:nowrap;text-align:right}
.audit-walk .aw-note{color:#5b6b61;font-size:11px;margin-top:2px}
.audit-walk .aw-group td{background:#f4f1ea;font-weight:600;font-size:11.5px}
.audit-walk .aw-fail td{background:#fdf0ee}
.audit-walk .aw-results td{padding:3px 6px;border-top:1px solid #eee8dc}
.audit-walk .aw-results td:last-child{font-weight:700;text-align:right}
.audit-walk .aw-sev-error{color:#9b2c1f;font-weight:700}
.audit-walk .aw-sev-warn{color:#8a5a00;font-weight:700}
.audit-walk .aw-sev-info{color:#3d5a48;font-weight:700}
</style>`

/**
 * Original inputs on top, numbered steps below, results at the end.
 * @param {object} trace  from auditTrace.traceCassLoad or traceHmcLoad
 * @param {{ generatedAt?: string, company?: string }} [opts]
 */
function walkthroughHtml(trace, opts = {}) {
  if (!trace) return ''
  const status = trace.ok
    ? '<span class="aw-status aw-ok">Every step adds up</span>'
    : `<span class="aw-status aw-bad">${trace.failed} step${trace.failed === 1 ? '' : 's'} do not add up</span>`
  const inputs = trace.inputs
    .map(
      (section) => `<div class="aw-box"><h4>${esc(section.title)}</h4><table>${section.rows
        .map(([label, value]) => `<tr><td>${esc(label)}</td><td>${esc(value)}</td></tr>`)
        .join('')}</table></div>`,
    )
    .join('')
  let group = ''
  const rows = []
  for (const step of trace.steps) {
    if (step.group && step.group !== group) {
      group = step.group
      rows.push(`<tr class="aw-group"><td colspan="4">${esc(group)}</td></tr>`)
    }
    const check = step.checked ? (step.ok ? ' ✓' : ` ✗ formula gives ${esc(Number(step.expected).toLocaleString('en-US', { maximumFractionDigits: 4 }))}`) : ''
    rows.push(`<tr class="${step.ok ? '' : 'aw-fail'}" data-step="${esc(step.id)}">
      <td class="aw-n">${step.n}</td>
      <td><strong>${esc(step.title)}</strong><div class="aw-f">${esc(step.formula)}</div>${step.note ? `<div class="aw-note">${esc(step.note)}</div>` : ''}</td>
      <td class="aw-f">${esc(step.plugged)}</td>
      <td class="aw-r">${esc(step.shown)}${check}</td>
    </tr>`)
  }
  const results = trace.results.map(([label, value]) => `<tr><td>${esc(label)}</td><td>${esc(value)}</td></tr>`).join('')
  return `${STYLE}<div class="audit-walk">
  <h2>${esc(trace.title)}</h2>
  <p class="aw-sub">${esc(trace.subtitle || '')}${opts.company ? ` · ${esc(opts.company)}` : ''}${opts.generatedAt ? ` · Printed ${esc(opts.generatedAt)}` : ''} · ${status}</p>
  <h3>Original inputs</h3>
  <div class="aw-inputs">${inputs}</div>
  <h3>Math, step by step</h3>
  <table class="aw-steps"><thead><tr><th>#</th><th>Step and formula</th><th>Numbers plugged in</th><th style="text-align:right">Result</th></tr></thead><tbody>${rows.join('')}</tbody></table>
  <h3>Final results</h3>
  <table class="aw-results">${results}</table>
</div>`
}

const SEVERITY_TEXT = { error: 'Problem', warn: 'Check', info: 'Note' }

/** The Audit all findings as one printable list. */
function findingsHtml(report, opts = {}) {
  if (!report) return ''
  const head = report.status === 'pass' ? 'Everything checked out' : report.status === 'warn' ? 'Needs a look' : 'Problems found'
  const sections = report.sections
    .filter((section) => section.groups.length)
    .map((section) => {
      const items = section.groups
        .map(
          (group) => `<tr class="aw-group"><td colspan="2">${esc(group.title)} (${group.findings.length})</td></tr>${group.findings
            .map((row) => `<tr><td class="aw-sev-${row.severity}">${SEVERITY_TEXT[row.severity]}</td><td>${esc(row.message)}</td></tr>`)
            .join('')}`,
        )
        .join('')
      return `<h3>${esc(section.label)} — ${section.errors} problem${section.errors === 1 ? '' : 's'}, ${section.warnings} to check, ${section.notes} note${section.notes === 1 ? '' : 's'}</h3><table class="aw-steps">${items}</table>`
    })
    .join('')
  return `${STYLE}<div class="audit-walk">
  <h2>Audit all — ${esc(head)}</h2>
  <p class="aw-sub">${opts.company ? `${esc(opts.company)} · ` : ''}${report.loadsChecked} loads and ${report.stepsChecked} math steps checked · ${report.errors} problem${report.errors === 1 ? '' : 's'} · ${report.warnings} to check · ${report.notes} note${report.notes === 1 ? '' : 's'}${opts.generatedAt ? ` · Printed ${esc(opts.generatedAt)}` : ''}</p>
  ${sections || '<p>No findings.</p>'}
</div>`
}

module.exports = { walkthroughHtml, findingsHtml, esc }
