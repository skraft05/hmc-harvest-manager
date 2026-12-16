(() => {
  'use strict'

  let sessionToken = ''
  let sessionActor = 'owner'

  const form = document.getElementById('owner-auth-form')
  const tokenInput = document.getElementById('owner-token')
  const actorInput = document.getElementById('owner-actor')
  const statusEl = document.getElementById('owner-status')
  const totalsCard = document.getElementById('owner-totals-card')
  const totalsEl = document.getElementById('owner-totals')
  const globalTrendsEl = document.getElementById('owner-global-trends')
  const companiesCard = document.getElementById('owner-companies-card')
  const companiesEl = document.getElementById('owner-companies')
  const detailCard = document.getElementById('owner-detail-card')
  const detailTitle = document.getElementById('owner-detail-title')
  const detailEl = document.getElementById('owner-detail')
  const auditCard = document.getElementById('owner-audit-card')
  const auditEl = document.getElementById('owner-audit')

  function usd(n) {
    const val = Number(n) || 0
    return val.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  }

  function num(n, digits = 1) {
    const val = Number(n) || 0
    return val.toLocaleString('en-US', { maximumFractionDigits: digits })
  }

  function el(tag, text, attrs = {}) {
    const node = document.createElement(tag)
    if (text != null) node.textContent = String(text)
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null) node.setAttribute(k, String(v))
    }
    return node
  }

  function makeTable(headers, rows) {
    const table = el('table')
    const thead = el('thead')
    const headRow = el('tr')
    for (const h of headers) headRow.appendChild(el('th', h))
    thead.appendChild(headRow)
    table.appendChild(thead)

    const tbody = el('tbody')
    if (!rows.length) {
      const tr = el('tr')
      const td = el('td', 'No records yet.', { colspan: String(headers.length) })
      tr.appendChild(td)
      tbody.appendChild(tr)
    } else {
      for (const cells of rows) {
        const tr = el('tr')
        for (const cell of cells) {
          const td = el('td')
          if (cell instanceof Node) td.appendChild(cell)
          else td.textContent = cell == null ? '—' : String(cell)
          tr.appendChild(td)
        }
        tbody.appendChild(tr)
      }
    }
    table.appendChild(tbody)
    return table
  }

  async function apiGet(path) {
    const headers = {
      Authorization: `Bearer ${sessionToken}`,
      Accept: 'application/json',
    }
    if (sessionActor) headers['X-Owner-Actor'] = sessionActor
    const res = await fetch(path, { method: 'GET', headers, credentials: 'omit' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`)
    }
    return data
  }

  function renderTrends(container, trends) {
    container.textContent = ''
    container.appendChild(makeTable(
      ['Month', 'Loads', 'Volume (Tons)', 'Sales Charged', 'Sales Paid', 'Purchases Charged', 'Service Fees'],
      (trends || []).map((t) => [
        t.month,
        num(t.loads, 0),
        num(t.tons, 2),
        usd(t.salesChargedUsd),
        usd(t.salesPaidUsd),
        usd(t.purchasesChargedUsd),
        usd(t.servicesChargedUsd),
      ]),
    ))
  }

  function renderOverview(data) {
    const t = data.totals || {}
    totalsEl.textContent = ''
    totalsEl.appendChild(makeTable(
      ['Metric', 'Value'],
      [
        ['Companies', num(t.companyCount, 0)],
        ['Billing Breakdown', `Active: ${t.byBillingStatus?.active || 0} · Trialing: ${t.byBillingStatus?.trialing || 0} · Past due: ${t.byBillingStatus?.past_due || 0} · Canceled: ${t.byBillingStatus?.canceled || 0}`],
        ['Privacy & Terms Consent', `Accepted: ${t.byConsentStatus?.accepted || 0} · Pending: ${t.byConsentStatus?.pending || 0}`],
        ['Seats Used / Max', `${t.seatsUsed || 0} / ${t.seatsMax || 0}`],
        ['Est. First-Year Subscription Charges', usd(t.estimatedFirstYearUsd)],
        ['Est. Annual Recurring Subscription Charges', usd(t.estimatedAnnualRecurringUsd)],
        ['Commodity Sales Charged / Paid', `${usd(t.salesChargedUsd)} / ${usd(t.salesPaidUsd)}`],
        ['Grower Purchases Charged / Paid', `${usd(t.purchasesChargedUsd)} / ${usd(t.purchasesPaidUsd)}`],
        ['Service & Freight Fees Charged', usd(t.servicesChargedUsd)],
        ['Total Volume', `${num(t.totalVolumeTons, 2)} tons`],
      ],
    ))
    renderTrends(globalTrendsEl, data.trends || [])
    totalsCard.hidden = false

    companiesEl.textContent = ''
    companiesEl.appendChild(makeTable(
      ['Company', 'Billing', 'Consent', 'Seats', 'Sub. Charges (Yr 1 / Renew)', 'Sales Charged / Paid', 'Purchases Charged / Paid', 'Services', 'Details'],
      (data.companies || []).map((c) => {
        const btn = el('button', 'Inspect', { type: 'button' })
        btn.addEventListener('click', () => loadCompanyDetail(c.id))
        const consentLabel = c.consent?.accepted
          ? `Accepted (${c.consent.acceptedVersion})`
          : 'Pending consent'
        return [
          `${c.name} (${c.ownerEmail})`,
          `${c.billing.billingStatus} · ${c.billing.plan}`,
          consentLabel,
          `${c.seats.active} / ${c.seats.max}`,
          `${usd(c.billing.estimatedFirstYearTotalUsd)} / ${usd(c.billing.estimatedAnnualRecurringUsd)}`,
          c.recordsHidden ? 'Hidden (pending consent)' : `${usd(c.financials.salesChargedUsd)} / ${usd(c.financials.salesPaidUsd)}`,
          c.recordsHidden ? 'Hidden (pending consent)' : `${usd(c.financials.purchasesChargedUsd)} / ${usd(c.financials.purchasesPaidUsd)}`,
          c.recordsHidden ? '—' : usd(c.financials.servicesChargedUsd),
          btn,
        ]
      }),
    ))
    companiesCard.hidden = false
  }

  async function loadCompanyDetail(companyId) {
    statusEl.textContent = `Loading read-only records for ${companyId}...`
    try {
      const res = await apiGet(`/api/owner/company?id=${encodeURIComponent(companyId)}`)
      const c = res.company
      detailTitle.textContent = `${c.name} — Read-Only Details`
      detailEl.textContent = ''

      detailEl.appendChild(el('h3', 'License, Billing & Seats'))
      detailEl.appendChild(makeTable(
        ['Field', 'Value'],
        [
          ['Company ID', c.id],
          ['Owner Email', c.ownerEmail],
          ['Privacy & Terms Consent', c.consent?.accepted ? `Accepted (${c.consent.acceptedVersion} on ${c.consent.acceptedAt})` : 'Pending consent — synced records hidden'],
          ['Billing Status / Plan', `${c.billing.billingStatus} (${c.billing.plan})`],
          ['Seats Used / Max', `${c.seats.active} / ${c.seats.max} (${c.seats.available} available)`],
          ['Extra Stations', `${c.billing.extraStations} × $1,000/yr = ${usd(c.billing.extraStationAnnualUsd)}/yr`],
          ['Est. Year 1 / Annual Renewal', `${usd(c.billing.estimatedFirstYearTotalUsd)} / ${usd(c.billing.estimatedAnnualRecurringUsd)}`],
          ['Current Period End', c.billing.currentPeriodEnd || '—'],
        ],
      ))

      detailEl.appendChild(el('h3', 'Activated Computers'))
      detailEl.appendChild(makeTable(
        ['Station', 'Computer Code', 'Status', 'Last Seen', 'Lease Expires'],
        (c.seats.list || []).map((s) => [
          s.stationLabel || s.id,
          s.machineCode,
          s.status,
          s.lastSeenAt || '—',
          s.leaseExpiresAt || '—',
        ]),
      ))

      if (c.recordsHidden) {
        detailEl.appendChild(el('p', 'Synced company records are hidden until this company accepts the current Privacy Notice & Terms in the app.'))
      } else {
        detailEl.appendChild(el('h3', 'By Commodity'))
        detailEl.appendChild(makeTable(
          ['Commodity', 'Loads', 'Volume (Tons)', 'Sales Charged', 'Sales Paid', 'Purchases Charged', 'Purchases Paid', 'Service Fees'],
          (c.byCommodity || []).map((m) => [
            m.commodity,
            num(m.loads, 0),
            num(m.tons, 2),
            usd(m.salesChargedUsd),
            usd(m.salesPaidUsd),
            usd(m.purchasesChargedUsd),
            usd(m.purchasesPaidUsd),
            usd(m.servicesChargedUsd),
          ]),
        ))

        detailEl.appendChild(el('h3', 'Monthly Trends'))
        const trendsWrap = el('div')
        renderTrends(trendsWrap, c.trends || [])
        detailEl.appendChild(trendsWrap)

        detailEl.appendChild(el('h3', 'Sales & Quotes'))
        detailEl.appendChild(makeTable(
          ['Number', 'Buyer', 'Commodity', 'Status', 'Tons', 'Charged', 'Paid', 'Freight'],
          (c.records?.sales || []).map((r) => [
            r.number, r.buyer, r.commodity, r.status, num(r.tons, 2), usd(r.chargedUsd), usd(r.paidUsd), usd(r.freightUsd),
          ]),
        ))

        detailEl.appendChild(el('h3', 'Invoices'))
        detailEl.appendChild(makeTable(
          ['Invoice', 'Sale', 'Buyer', 'Commodity', 'Status', 'Amount', 'Paid', 'Date'],
          (c.records?.invoices || []).map((r) => [
            r.invoiceNumber, r.saleNumber, r.buyer, r.commodity, r.status, usd(r.amountUsd), usd(r.paidUsd), r.date || '—',
          ]),
        ))

        detailEl.appendChild(el('h3', 'Purchases / Grower Loads'))
        detailEl.appendChild(makeTable(
          ['Ticket', 'Grower', 'Commodity', 'Tons', 'Charged', 'Paid', 'Service Fees', 'Status'],
          (c.records?.purchases || []).map((r) => [
            r.ticketNumber, r.grower, r.commodity, num(r.tons, 2), usd(r.chargedUsd), usd(r.paidUsd), usd(r.serviceFeesUsd), r.status,
          ]),
        ))
      }

      detailCard.hidden = false
      await loadAudit()
      statusEl.textContent = `Loaded read-only details for ${c.name}.`
    } catch (error) {
      statusEl.textContent = error instanceof Error ? error.message : 'Could not load company details.'
    }
  }

  async function loadAudit() {
    const res = await apiGet('/api/owner/audit?limit=30')
    auditEl.textContent = ''
    auditEl.appendChild(makeTable(
      ['When', 'Actor', 'Company', 'Endpoint'],
      (res.entries || []).map((e) => [e.createdAt, e.actor, e.companyId, e.endpoint]),
    ))
    auditCard.hidden = false
  }

  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      sessionToken = (tokenInput.value || '').trim()
      sessionActor = (actorInput.value || 'owner').trim() || 'owner'
      if (sessionToken.length < 32) {
        statusEl.textContent = 'Owner token must be at least 32 characters.'
        return
      }
      statusEl.textContent = 'Loading read-only overview...'
      try {
        const overview = await apiGet('/api/owner/overview')
        renderOverview(overview)
        await loadAudit()
        statusEl.textContent = `Loaded ${overview.totals.companyCount} compan${overview.totals.companyCount === 1 ? 'y' : 'ies'} (read-only).`
      } catch (error) {
        statusEl.textContent = error instanceof Error ? error.message : 'Failed to load overview.'
      }
    })
  }
})()
