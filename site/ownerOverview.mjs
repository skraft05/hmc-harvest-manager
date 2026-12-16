/**
 * Read-only company overview, billing, commodity/service charges & payments,
 * and analytics aggregator for the Simple Harvest owner dashboard.
 *
 * Pure computation over synced company records — never mutates stored data
 * and never exposes secrets, tokens, or password hashes.
 */

const ONETIME_YEAR1_USD = 4000
const MONTHLY_PRICE_USD = 500
const MONTHLY_MONTHS = 12
const ANNUAL_RENEWAL_USD = 1000
const EXTRA_STATION_ANNUAL_USD = 1000

const MAX_DETAIL_ROWS = 200
export const DEFAULT_CONSENT_VERSION = '2026-12-16-draft'

function resolveCompanyConsent(company, requiredConsentVersion = DEFAULT_CONSENT_VERSION) {
  const acceptedVersion = text(company?.consent_version) || null
  const acceptedAt = company?.consent_accepted_at || null
  const accepted = Boolean(acceptedVersion && acceptedVersion === requiredConsentVersion && acceptedAt)
  return {
    accepted,
    status: accepted ? 'accepted' : 'pending',
    requiredVersion: requiredConsentVersion,
    acceptedVersion,
    acceptedAt,
  }
}

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function money(value) {
  return Math.round(num(value) * 100) / 100
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function monthKeyFrom(...candidates) {
  for (const raw of candidates) {
    if (!raw) continue
    const s = String(raw).trim()
    const iso = /^(\d{4}-\d{2})/.exec(s)
    if (iso) return iso[1]
    const parsed = Date.parse(s)
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString().slice(0, 7)
    }
  }
  return 'unknown'
}

function inferCompanyBilling(company, signup) {
  const maxSeats = Math.max(1, Math.min(4, Math.floor(num(company.max_seats || 1))))
  const extraStations = Math.max(0, maxSeats - 1)
  const extraStationAnnualUsd = extraStations * EXTRA_STATION_ANNUAL_USD
  const plan = signup && (signup.plan === 'monthly' || signup.plan === 'onetime')
    ? signup.plan
    : 'onetime'

  const baseInitialUsd = plan === 'monthly'
    ? MONTHLY_PRICE_USD * MONTHLY_MONTHS
    : ONETIME_YEAR1_USD
  const baseAnnualRenewalUsd = ANNUAL_RENEWAL_USD
  const activeBilling = company.billing_status === 'active' || company.billing_status === 'trialing'
  const estimatedFirstYearTotalUsd = activeBilling ? baseInitialUsd + extraStationAnnualUsd : 0
  const estimatedAnnualRecurringUsd = activeBilling ? baseAnnualRenewalUsd + extraStationAnnualUsd : 0

  return {
    plan,
    billingStatus: company.billing_status || 'trialing',
    currentPeriodEnd: company.current_period_end || null,
    baseInitialUsd,
    baseAnnualRenewalUsd,
    extraStations,
    extraStationAnnualUsd,
    estimatedFirstYearTotalUsd,
    estimatedAnnualRecurringUsd,
    stripeCustomerId: company.stripe_customer_id || null,
    hasAddonSubscription: Boolean(company.addon_subscription_id),
  }
}

function saleEstimatedCharge(sale) {
  if (!isPlainObject(sale)) return { commodityUsd: 0, freightUsd: 0, totalUsd: 0, tons: 0 }
  const directTotal = num(sale.totalAmount ?? sale.total ?? sale.grossAmount)
  const tons = num(sale.tons ?? sale.deliveredTons ?? sale.quantity)
  const pricePerTon = num(sale.pricePerTon ?? sale.rate ?? sale.price)
  const commodityUsd = directTotal > 0 ? directTotal : money(tons * pricePerTon)

  let freightUsd = num(sale.freightTotal ?? sale.freightAmount)
  if (freightUsd <= 0) {
    const rate = num(sale.freightRate)
    if (rate > 0) {
      if (sale.freightMode === 'per_ton') freightUsd = money(tons * rate)
      else if (sale.freightMode === 'per_load') freightUsd = money(num(sale.estimatedLoads || sale.loads?.length || 1) * rate)
      else if (sale.freightMode === 'per_mile') freightUsd = money(num(sale.miles) * num(sale.estimatedLoads || 1) * rate)
      else if (sale.freightMode === 'flat') freightUsd = money(rate)
    }
  }
  return {
    commodityUsd: money(commodityUsd),
    freightUsd: money(freightUsd),
    totalUsd: money(commodityUsd + freightUsd),
    tons: Math.round(tons * 1000) / 1000,
  }
}

function extractPgcilServiceFees(payload) {
  if (!isPlainObject(payload)) return 0
  let total = 0
  if (isPlainObject(payload.pgcil)) {
    for (const val of Object.values(payload.pgcil)) {
      if (typeof val === 'number' && Number.isFinite(val)) total += val
    }
  }
  total += num(payload.haulingFee)
    + num(payload.choppingFee)
    + num(payload.packingFee)
    + num(payload.truckingFee)
    + num(payload.serviceFee)
    + num(payload.freightFee)
  return money(total)
}

function extractLoadTons(payload) {
  if (!isPlainObject(payload)) return 0
  const tons = num(payload.payTons ?? payload.deliveredTons ?? payload.wetTons ?? payload.tons)
  if (tons > 0) return Math.round(tons * 1000) / 1000
  const netLbs = num(payload.netLbs ?? payload.netLb ?? payload.netWeight)
  if (netLbs > 0) return Math.round((netLbs / 2000) * 1000) / 1000
  return 0
}

function summarizeCompanyEntities(entities) {
  const active = (Array.isArray(entities) ? entities : []).filter((e) => e && !e.deletedAt && isPlainObject(e.payload))

  const byCommodity = new Map()
  const trendsMap = new Map()
  const recordCounts = {
    growers: 0,
    contracts: 0,
    loads: 0,
    sales: 0,
    deliveries: 0,
    invoices: 0,
    samples: 0,
  }

  let salesChargedUsd = 0
  let salesPaidUsd = 0
  let deliveriesChargedUsd = 0
  let deliveriesPaidUsd = 0
  let purchasesChargedUsd = 0
  let purchasesPaidUsd = 0
  let servicesChargedUsd = 0
  let servicesPaidUsd = 0
  let totalVolumeTons = 0

  const saleRows = []
  const invoiceRows = []
  const deliveryRows = []
  const purchaseRows = []
  const contractRows = []

  const ensureCommodity = (name) => {
    const key = text(name, 'unspecified').toLowerCase()
    if (!byCommodity.has(key)) {
      byCommodity.set(key, {
        commodity: key,
        loads: 0,
        tons: 0,
        salesChargedUsd: 0,
        salesPaidUsd: 0,
        purchasesChargedUsd: 0,
        purchasesPaidUsd: 0,
        servicesChargedUsd: 0,
      })
    }
    return byCommodity.get(key)
  }

  const ensureTrend = (month) => {
    if (!trendsMap.has(month)) {
      trendsMap.set(month, {
        month,
        loads: 0,
        tons: 0,
        salesChargedUsd: 0,
        salesPaidUsd: 0,
        purchasesChargedUsd: 0,
        purchasesPaidUsd: 0,
        servicesChargedUsd: 0,
      })
    }
    return trendsMap.get(month)
  }

  for (const ent of active) {
    const p = ent.payload
    const col = ent.collection

    if (col === 'growers') {
      recordCounts.growers += 1
      continue
    }

    if (col === 'track_samples' || col === 'cass_lab_samples' || col === 'gac_readings') {
      recordCounts.samples += 1
      continue
    }

    if (col === 'hmc_contracts' || col === 'cass_contracts') {
      recordCounts.contracts += 1
      const commodity = col === 'hmc_contracts' ? 'hmc' : text(p.commodity || p._commodity, 'silage')
      if (contractRows.length < MAX_DETAIL_ROWS) {
        contractRows.push({
          id: ent.entityId,
          collection: col,
          commodity,
          grower: text(p.growerName || p.grower || p.name, '—'),
          tons: num(p.contractedTons ?? p.tons),
          price: num(p.pricePerTon ?? p.pricePerBu ?? p.rate),
          status: text(p.status, 'active'),
          updatedAt: ent.updatedAt || '',
        })
      }
      continue
    }

    if (col === 'cass_sales') {
      recordCounts.sales += 1
      const commodity = text(p.commodity, 'silage')
      const est = saleEstimatedCharge(p)
      const invoices = Array.isArray(p.invoices) ? p.invoices : []
      let invoicedTotal = 0
      let paidTotal = 0

      for (const inv of invoices) {
        if (!isPlainObject(inv)) continue
        recordCounts.invoices += 1
        const invAmt = money(num(inv.totalAmount ?? inv.amount ?? inv.total))
        const invPaid = inv.paid === true || inv.status === 'paid'
          ? (num(inv.paidAmount ?? inv.amountPaid) > 0 ? money(num(inv.paidAmount ?? inv.amountPaid)) : invAmt)
          : money(num(inv.paidAmount ?? inv.amountPaid))
        invoicedTotal += invAmt
        paidTotal += invPaid
        if (invoiceRows.length < MAX_DETAIL_ROWS) {
          invoiceRows.push({
            id: text(inv.id || inv.invoiceNumber, `${ent.entityId}-inv`),
            invoiceNumber: text(inv.invoiceNumber || inv.number, '—'),
            saleNumber: text(p.saleNumber || p.quoteNumber, '—'),
            buyer: text(p.buyerName, '—'),
            commodity,
            amountUsd: invAmt,
            paidUsd: invPaid,
            status: invPaid >= invAmt && invAmt > 0 ? 'paid' : text(inv.status, 'open'),
            date: text(inv.date || inv.issuedAt || p.confirmedAt || p.createdAt, ''),
          })
        }
      }

      const charged = invoicedTotal > 0 ? money(invoicedTotal) : est.totalUsd
      const paid = paidTotal > 0
        ? money(paidTotal)
        : (p.paid === true || p.paymentStatus === 'paid'
          ? charged
          : money(num(p.paidAmount ?? p.amountPaid)))

      salesChargedUsd = money(salesChargedUsd + charged)
      salesPaidUsd = money(salesPaidUsd + paid)
      servicesChargedUsd = money(servicesChargedUsd + est.freightUsd)
      if (paid >= charged && est.freightUsd > 0) {
        servicesPaidUsd = money(servicesPaidUsd + est.freightUsd)
      }

      const cm = ensureCommodity(commodity)
      cm.salesChargedUsd = money(cm.salesChargedUsd + charged)
      cm.salesPaidUsd = money(cm.salesPaidUsd + paid)
      cm.servicesChargedUsd = money(cm.servicesChargedUsd + est.freightUsd)

      const month = monthKeyFrom(p.confirmedAt, p.createdAt, ent.updatedAt)
      const tr = ensureTrend(month)
      tr.salesChargedUsd = money(tr.salesChargedUsd + charged)
      tr.salesPaidUsd = money(tr.salesPaidUsd + paid)
      tr.servicesChargedUsd = money(tr.servicesChargedUsd + est.freightUsd)

      if (saleRows.length < MAX_DETAIL_ROWS) {
        saleRows.push({
          id: ent.entityId,
          number: text(p.saleNumber || p.quoteNumber, ent.entityId),
          buyer: text(p.buyerName, '—'),
          commodity,
          status: text(p.status, 'quote'),
          tons: est.tons,
          chargedUsd: charged,
          paidUsd: paid,
          freightUsd: est.freightUsd,
          date: text(p.confirmedAt || p.createdAt, ''),
        })
      }
      continue
    }

    if (col === 'resell_deliveries') {
      recordCounts.deliveries += 1
      const commodity = text(p.commodity, 'hmc')
      const tons = extractLoadTons(p)
      const directAmt = num(p.totalAmount ?? p.amount ?? p.invoiceAmount)
      const pricePerTon = num(p.pricePerTon ?? p.rate)
      const freight = money(num(p.freightAmount ?? p.freightFee))
      const charged = money(directAmt > 0 ? directAmt : tons * pricePerTon + freight)
      const paid = p.paid === true || p.paymentStatus === 'paid' || p.status === 'paid'
        ? (num(p.paidAmount ?? p.amountPaid) > 0 ? money(num(p.paidAmount ?? p.amountPaid)) : charged)
        : money(num(p.paidAmount ?? p.amountPaid))

      deliveriesChargedUsd = money(deliveriesChargedUsd + charged)
      deliveriesPaidUsd = money(deliveriesPaidUsd + paid)
      servicesChargedUsd = money(servicesChargedUsd + freight)
      if (paid >= charged && freight > 0) servicesPaidUsd = money(servicesPaidUsd + freight)
      totalVolumeTons = Math.round((totalVolumeTons + tons) * 1000) / 1000

      const cm = ensureCommodity(commodity)
      cm.tons = Math.round((cm.tons + tons) * 1000) / 1000
      cm.salesChargedUsd = money(cm.salesChargedUsd + charged)
      cm.salesPaidUsd = money(cm.salesPaidUsd + paid)
      cm.servicesChargedUsd = money(cm.servicesChargedUsd + freight)

      const month = monthKeyFrom(p.date, p.deliveryDate, p.createdAt, ent.updatedAt)
      const tr = ensureTrend(month)
      tr.tons = Math.round((tr.tons + tons) * 1000) / 1000
      tr.salesChargedUsd = money(tr.salesChargedUsd + charged)
      tr.salesPaidUsd = money(tr.salesPaidUsd + paid)
      tr.servicesChargedUsd = money(tr.servicesChargedUsd + freight)

      if (deliveryRows.length < MAX_DETAIL_ROWS) {
        deliveryRows.push({
          id: ent.entityId,
          bolNumber: text(p.bolNumber, '—'),
          invoiceNumber: text(p.invoiceNumber, '—'),
          customer: text(p.customerName || p.buyerName, '—'),
          commodity,
          tons,
          chargedUsd: charged,
          paidUsd: paid,
          freightUsd: freight,
          date: text(p.date || p.deliveryDate || p.createdAt, ''),
        })
      }
      continue
    }

    if (col === 'hmc_loads' || col === 'cass_loads') {
      recordCounts.loads += 1
      const commodity = col === 'hmc_loads' ? 'hmc' : text(p._commodity || p.commodity, 'silage')
      const tons = extractLoadTons(p)
      const growerAmount = money(num(p.netPayout ?? p.growerGross ?? p.totalPayout ?? p.totalAmount ?? p.amount))
      const serviceFees = extractPgcilServiceFees(p)
      const isPaid = p.paid === true || p.settled === true || p.paymentStatus === 'paid' || p.status === 'paid'
      const paidAmount = isPaid
        ? (num(p.paidAmount ?? p.amountPaid) > 0 ? money(num(p.paidAmount ?? p.amountPaid)) : growerAmount)
        : money(num(p.paidAmount ?? p.amountPaid))

      purchasesChargedUsd = money(purchasesChargedUsd + growerAmount)
      purchasesPaidUsd = money(purchasesPaidUsd + paidAmount)
      servicesChargedUsd = money(servicesChargedUsd + serviceFees)
      if (isPaid && serviceFees > 0) servicesPaidUsd = money(servicesPaidUsd + serviceFees)
      totalVolumeTons = Math.round((totalVolumeTons + tons) * 1000) / 1000

      const cm = ensureCommodity(commodity)
      cm.loads += 1
      cm.tons = Math.round((cm.tons + tons) * 1000) / 1000
      cm.purchasesChargedUsd = money(cm.purchasesChargedUsd + growerAmount)
      cm.purchasesPaidUsd = money(cm.purchasesPaidUsd + paidAmount)
      cm.servicesChargedUsd = money(cm.servicesChargedUsd + serviceFees)

      const month = monthKeyFrom(p.date, p.receivedAt, p.harvestDate, p.createdAt, ent.updatedAt)
      const tr = ensureTrend(month)
      tr.loads += 1
      tr.tons = Math.round((tr.tons + tons) * 1000) / 1000
      tr.purchasesChargedUsd = money(tr.purchasesChargedUsd + growerAmount)
      tr.purchasesPaidUsd = money(tr.purchasesPaidUsd + paidAmount)
      tr.servicesChargedUsd = money(tr.servicesChargedUsd + serviceFees)

      if (purchaseRows.length < MAX_DETAIL_ROWS) {
        purchaseRows.push({
          id: ent.entityId,
          ticketNumber: text(p.ticketNumber || p.ticket, ent.entityId),
          grower: text(p.growerName || p.customer || p.grower, '—'),
          commodity,
          tons,
          chargedUsd: growerAmount,
          paidUsd: paidAmount,
          serviceFeesUsd: serviceFees,
          status: isPaid ? 'paid' : text(p.status, 'open'),
          date: text(p.date || p.receivedAt || p.harvestDate || p.createdAt, ''),
        })
      }
    }
  }

  const totalSalesChargedUsd = money(salesChargedUsd + deliveriesChargedUsd)
  const totalSalesPaidUsd = money(salesPaidUsd + deliveriesPaidUsd)
  const trends = [...trendsMap.values()].sort((a, b) => a.month.localeCompare(b.month))
  const commodities = [...byCommodity.values()].sort((a, b) => a.commodity.localeCompare(b.commodity))

  return {
    recordCounts,
    financials: {
      salesChargedUsd: totalSalesChargedUsd,
      salesPaidUsd: totalSalesPaidUsd,
      salesOutstandingUsd: money(Math.max(0, totalSalesChargedUsd - totalSalesPaidUsd)),
      purchasesChargedUsd,
      purchasesPaidUsd,
      purchasesOutstandingUsd: money(Math.max(0, purchasesChargedUsd - purchasesPaidUsd)),
      servicesChargedUsd,
      servicesPaidUsd,
      servicesOutstandingUsd: money(Math.max(0, servicesChargedUsd - servicesPaidUsd)),
      totalVolumeTons,
    },
    byCommodity: commodities,
    trends,
    records: {
      sales: saleRows,
      invoices: invoiceRows,
      deliveries: deliveryRows,
      purchases: purchaseRows,
      contracts: contractRows,
    },
  }
}

function sanitizeSeat(seat) {
  return {
    id: seat.id,
    machineCode: seat.machine_code,
    stationLabel: seat.station_label || '',
    status: seat.status,
    activatedAt: seat.activated_at,
    lastSeenAt: seat.last_seen_at,
    leaseExpiresAt: seat.lease_expires_at,
    revokedAt: seat.revoked_at || null,
  }
}

function findMatchingSignup(company, signups) {
  if (!Array.isArray(signups)) return null
  if (company.stripe_customer_id) {
    const byCust = signups.find((s) => s.stripe_customer_id === company.stripe_customer_id)
    if (byCust) return byCust
  }
  if (company.base_subscription_id) {
    const bySub = signups.find((s) => s.stripe_subscription_id === company.base_subscription_id)
    if (bySub) return bySub
  }
  const email = text(company.owner_email).toLowerCase()
  if (email) {
    const byEmail = signups.find((s) => text(s.email).toLowerCase() === email)
    if (byEmail) return byEmail
  }
  return null
}

export function buildCompanyDetail({
  company,
  seats = [],
  entities = [],
  signups = [],
  requiredConsentVersion = DEFAULT_CONSENT_VERSION,
}) {
  const signup = findMatchingSignup(company, signups)
  const billing = inferCompanyBilling(company, signup)
  const consent = resolveCompanyConsent(company, requiredConsentVersion)
  const sanitizedSeats = seats.map(sanitizeSeat)
  const activeSeats = sanitizedSeats.filter((s) => s.status === 'active').length
  const summary = summarizeCompanyEntities(consent.accepted ? entities : [])

  return {
    id: company.id,
    name: company.name,
    ownerEmail: company.owner_email,
    createdAt: company.created_at,
    updatedAt: company.updated_at,
    consent,
    recordsHidden: !consent.accepted,
    recordsHiddenReason: consent.accepted ? null : 'consent_pending',
    seats: {
      active: activeSeats,
      max: company.max_seats,
      available: Math.max(0, company.max_seats - activeSeats),
      list: sanitizedSeats,
    },
    billing,
    recordCounts: summary.recordCounts,
    financials: summary.financials,
    byCommodity: summary.byCommodity,
    trends: summary.trends,
    records: summary.records,
  }
}

export function buildOwnerOverview({
  companies = [],
  seatsByCompany = new Map(),
  entitiesByCompany = new Map(),
  signups = [],
  requiredConsentVersion = DEFAULT_CONSENT_VERSION,
}) {
  const companySummaries = []
  const byBillingStatus = { trialing: 0, active: 0, past_due: 0, canceled: 0 }
  const byConsentStatus = { accepted: 0, pending: 0 }
  const globalTrends = new Map()

  let totalSeatsUsed = 0
  let totalSeatsMax = 0
  let totalEstimatedFirstYearUsd = 0
  let totalEstimatedAnnualRecurringUsd = 0
  let totalSalesChargedUsd = 0
  let totalSalesPaidUsd = 0
  let totalPurchasesChargedUsd = 0
  let totalPurchasesPaidUsd = 0
  let totalServicesChargedUsd = 0
  let totalVolumeTons = 0

  for (const company of companies) {
    const seats = seatsByCompany.get(company.id) || []
    const entities = entitiesByCompany.get(company.id) || []
    const detail = buildCompanyDetail({ company, seats, entities, signups, requiredConsentVersion })

    const statusKey = detail.billing.billingStatus
    if (statusKey in byBillingStatus) byBillingStatus[statusKey] += 1
    if (detail.consent.accepted) byConsentStatus.accepted += 1
    else byConsentStatus.pending += 1

    totalSeatsUsed += detail.seats.active
    totalSeatsMax += detail.seats.max
    totalEstimatedFirstYearUsd = money(totalEstimatedFirstYearUsd + detail.billing.estimatedFirstYearTotalUsd)
    totalEstimatedAnnualRecurringUsd = money(totalEstimatedAnnualRecurringUsd + detail.billing.estimatedAnnualRecurringUsd)
    totalSalesChargedUsd = money(totalSalesChargedUsd + detail.financials.salesChargedUsd)
    totalSalesPaidUsd = money(totalSalesPaidUsd + detail.financials.salesPaidUsd)
    totalPurchasesChargedUsd = money(totalPurchasesChargedUsd + detail.financials.purchasesChargedUsd)
    totalPurchasesPaidUsd = money(totalPurchasesPaidUsd + detail.financials.purchasesPaidUsd)
    totalServicesChargedUsd = money(totalServicesChargedUsd + detail.financials.servicesChargedUsd)
    totalVolumeTons = Math.round((totalVolumeTons + detail.financials.totalVolumeTons) * 1000) / 1000

    for (const tr of detail.trends) {
      if (!globalTrends.has(tr.month)) {
        globalTrends.set(tr.month, {
          month: tr.month,
          loads: 0,
          tons: 0,
          salesChargedUsd: 0,
          salesPaidUsd: 0,
          purchasesChargedUsd: 0,
          purchasesPaidUsd: 0,
          servicesChargedUsd: 0,
        })
      }
      const g = globalTrends.get(tr.month)
      g.loads += tr.loads
      g.tons = Math.round((g.tons + tr.tons) * 1000) / 1000
      g.salesChargedUsd = money(g.salesChargedUsd + tr.salesChargedUsd)
      g.salesPaidUsd = money(g.salesPaidUsd + tr.salesPaidUsd)
      g.purchasesChargedUsd = money(g.purchasesChargedUsd + tr.purchasesChargedUsd)
      g.purchasesPaidUsd = money(g.purchasesPaidUsd + tr.purchasesPaidUsd)
      g.servicesChargedUsd = money(g.servicesChargedUsd + tr.servicesChargedUsd)
    }

    companySummaries.push({
      id: detail.id,
      name: detail.name,
      ownerEmail: detail.ownerEmail,
      createdAt: detail.createdAt,
      consent: detail.consent,
      recordsHidden: detail.recordsHidden,
      recordsHiddenReason: detail.recordsHiddenReason,
      seats: {
        active: detail.seats.active,
        max: detail.seats.max,
        available: detail.seats.available,
      },
      billing: detail.billing,
      recordCounts: detail.recordCounts,
      financials: detail.financials,
      trends: detail.trends,
    })
  }

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    totals: {
      companyCount: companySummaries.length,
      byBillingStatus,
      byConsentStatus,
      seatsUsed: totalSeatsUsed,
      seatsMax: totalSeatsMax,
      estimatedFirstYearUsd: totalEstimatedFirstYearUsd,
      estimatedAnnualRecurringUsd: totalEstimatedAnnualRecurringUsd,
      salesChargedUsd: totalSalesChargedUsd,
      salesPaidUsd: totalSalesPaidUsd,
      purchasesChargedUsd: totalPurchasesChargedUsd,
      purchasesPaidUsd: totalPurchasesPaidUsd,
      servicesChargedUsd: totalServicesChargedUsd,
      totalVolumeTons,
    },
    trends: [...globalTrends.values()].sort((a, b) => a.month.localeCompare(b.month)),
    companies: companySummaries,
  }
}
