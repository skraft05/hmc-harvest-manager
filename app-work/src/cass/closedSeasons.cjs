/**
 * Payments still owed for a commodity whose season is closed.
 *
 * Closing a commodity clears its loads and contracts, so what is still unpaid is
 * worked out once, with the same settlement math the payment screens use, and
 * kept as fixed payments in `cass.closedSeasons`. Settlement and load ids carry
 * the closed season's id, so a ticket number used again next season is never
 * mistaken for one of these, in either direction.
 *
 * What was paid stays in the usual ledgers (`quickbooksOnline.posted` and
 * `postedLoads`): the closed season's own records move onto its entry here, and
 * payments made later are recorded live under the ids above. A corn season also
 * keeps each load's bushels, due dates and assessment rule (`corn`), because the
 * state assessment form still counts them when they are paid.
 *
 * Pure functions: no DOM, no storage.
 */
'use strict'

const M = require('./cassMath.cjs')
const QbIif = require('./quickbooksIif.cjs')
const QbOnline = require('./quickbooksOnline.cjs')
const PaidCorn = require('./paidCorn.cjs')
const PaidHauling = require('./paidHauling.cjs')
const Rules = require('./assessmentRules.cjs')

const { F } = M
const CLOSED = 'closed:'
const CLOSED_LOAD = /^season-[a-z0-9_-]+~/
const BY_HAND = 'by hand '
const COMMODITY_IDS = M.COMMODITIES.map((item) => item.id)

const list = (value) => (Array.isArray(value) ? value : [])
const text = (value) => String(value ?? '').trim()
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const money = (value) => Math.round((num(value) + Number.EPSILON) * 100) / 100
const sum = (rows, pick) => money(rows.reduce((total, row) => total + num(pick(row)), 0))
const isByHand = (tx) => text(tx?.qboTxnId).startsWith(BY_HAND) || text(tx?.qboBillPaymentId).startsWith(BY_HAND)
const DUE_SUFFIX = /:(\d{4}-\d{2}-\d{2}|unscheduled)$/

function normalizeClosedSeasons(raw) {
  return list(raw)
    .filter((item) => item && typeof item === 'object' && item.id && COMMODITY_IDS.includes(item.commodity))
    .map((item) => ({
      ...item,
      label: text(item.label),
      closedAt: text(item.closedAt),
      payments: list(item.payments).filter((payment) => payment && payment.id && num(payment.net) > 0),
      posted: item.posted && typeof item.posted === 'object' ? item.posted : {},
      postedLoads: item.postedLoads && typeof item.postedLoads === 'object' ? item.postedLoads : {},
    }))
}

/** What the settlement math needs for one commodity, from the two live stores. */
function commodityInput(commodity, hmc, cass, calculateLoad) {
  const growers = list(hmc?.growers)
  if (commodity === 'hmc') {
    return { commodity, growers, contracts: list(hmc?.contracts), loads: list(hmc?.loads), settings: hmc?.dairySettings, calculateLoad }
  }
  const { lines } = M.presentHarvest({
    commodity,
    harvest: Rules.withPaidAssessments(PaidHauling.withPaidHauling(cass?.harvests?.[commodity], cass?.quickbooksOnline, commodity), cass?.quickbooksOnline, commodity),
    program: F.normalizeProgram(cass?.programs?.[commodity] || F.defaultSilageProgram()),
    pricing: cass?.pricing?.[commodity],
    contracts: list(cass?.contracts),
    growers,
    fields: list(cass?.fields),
    truckUnits: list(hmc?.truckUnits),
    truckingCompanies: list(hmc?.truckingCompanies),
    choppers: list(cass?.choppers),
    pileScales: list(cass?.pileScales),
    homeLocation: cass?.homeLocation,
  })
  return {
    commodity,
    lines,
    contracts: list(cass?.contracts),
    growers,
    choppers: list(cass?.choppers),
    truckingCompanies: list(hmc?.truckingCompanies),
  }
}

/** The QuickBooks company whose records count: the connected one, or else the last one used. */
function ledgerRealm(quickbooksOnline, connection) {
  if (connection?.connected && connection.realmId) return text(connection.realmId)
  const qbo = quickbooksOnline || {}
  const environment = qbo.environment === 'production' ? 'production' : 'sandbox'
  const used = Object.values(qbo.posted || {})
    .filter((record) => record?.realmId && (record.environment === 'production' ? 'production' : 'sandbox') === environment)
    .sort((a, b) => String(b.postedAt || '').localeCompare(String(a.postedAt || '')))
  return used.length ? text(used[0].realmId) : ''
}

/** The commodity whose live season a ledger record belongs to, or '' for a closed season or an unknown one. */
function recordCommodity(key, record) {
  const id = text(record?.settlementId)
  if (id.startsWith(CLOSED) || String(key).includes(`:${CLOSED}`) || String(key).startsWith(CLOSED)) return ''
  if (CLOSED_LOAD.test(text(record?.loadId))) return ''
  if (COMMODITY_IDS.includes(record?.commodity)) return record.commodity
  return [...id.split(':'), ...String(key).split(':')].find((part) => COMMODITY_IDS.includes(part)) || ''
}

function splitMap(map, commodity) {
  const mine = {}
  const others = {}
  for (const [key, record] of Object.entries(map || {})) {
    if (recordCommodity(key, record) === commodity) mine[key] = record
    else others[key] = record
  }
  return { mine, others }
}

/** One commodity's payment records apart from every other commodity's and closed season's. */
function splitLedger(quickbooksOnline, commodity) {
  const posted = splitMap(quickbooksOnline?.posted, commodity)
  const loads = splitMap(quickbooksOnline?.postedLoads, commodity)
  return { posted: posted.mine, postedLoads: loads.mine, otherPosted: posted.others, otherPostedLoads: loads.others }
}

/**
 * Older archives kept settlement records without the per-load ones. A payment
 * whose loads are not on record counts toward the settlement as a whole.
 */
function withoutLostLoads(posted, postedLoads) {
  const known = new Set(Object.values(postedLoads || {}).map((record) => text(record?.loadId)))
  return Object.fromEntries(
    Object.entries(posted || {}).map(([key, record]) => [
      key,
      {
        ...record,
        transactions: list(record?.transactions).map((tx) => {
          if (!tx?.loadIds || tx.loadIds.some((id) => known.has(text(id)))) return tx
          const { loadIds: _lost, ...rest } = tx
          return rest
        }),
      },
    ]),
  )
}

function ticketsOf(entry) {
  return [...new Set(list(entry?.loads).map((load) => text(load.ticketNumber || load.baseLoadId || load.loadId)).filter(Boolean))]
}

/** Loads a person marked paid in Settlements, by the load id the payment entries use. */
function handPaidLoads(input) {
  const settled = (input.commodity === 'hmc' ? input.loads : input.lines).filter((load) => load?.settledAs === 'paid')
  return new Set(settled.map((load) => text((input.commodity === 'hmc' ? load.id : load.loadId) || load.ticketNumber)))
}

/** The ledger with every bill that waits for its payment counted as paid, so only the rest is left. */
function withBillsPaid({ posted, postedLoads }) {
  const finish = (tx) => (tx?.partial && tx.qboBillId ? { ...tx, partial: false, qboBillPaymentId: tx.qboBillPaymentId || tx.qboBillId } : tx)
  const each = (map, field) => Object.fromEntries(Object.entries(map || {}).map(([key, record]) => [key, { ...finish(record), ...(list(record?.[field]).length ? { [field]: record[field].map(finish) } : {}) }]))
  const settled = Object.fromEntries(Object.entries(posted || {}).map(([key, raw]) => {
    const record = QbOnline.normalizePostedRecord(raw, key)
    return [key, record ? QbOnline.normalizePostedRecord({ ...record, transactions: record.transactions.map(finish) }, key) : raw]
  }))
  return { posted: settled, postedLoads: each(postedLoads, 'payments') }
}

/** Bills already in QuickBooks for this payment that still need their payment, each as an entry of its own. */
function pendingParts(entry, { posted, postedLoads, realmId }) {
  const waiting = list(QbOnline.findPostedRecord(posted, entry.id, realmId)?.transactions).filter((tx) => tx.partial && tx.qboBillId)
  const perLoad = QbOnline.isPerLoadEntry(entry)
  return waiting.map((pending) => {
    const covered = perLoad && pending.loadIds ? QbOnline.buildEntryFromSelectedLoads(entry, pending.loadIds, postedLoads, realmId, posted) : null
    if (covered?.pendingBillId === pending.qboBillId) return { entry: covered, pending }
    const balance = QbOnline.computeSettlementBalance(posted, entry, realmId)
    const net = pending.amount > 0 ? pending.amount : balance.toPost
    return { entry: { ...QbOnline.buildDeltaEntry(entry, { ...balance, toPost: net, pendingPartial: pending }), net, lines: [{ accountKey: entry.role, amount: net, memo: entry.memo }], loads: [], tickets: ticketsOf(entry) }, pending }
  })
}

/** What is left to pay on one payment beyond the bills that wait for theirs, or null. */
function restOf(entry, { settled, realmId, handPaid = new Set() }) {
  if (QbOnline.isPerLoadEntry(entry)) {
    const isHandPaid = (load) => handPaid.has(load.baseLoadId) || handPaid.has(load.baseLoadId.split(':')[0])
    return QbOnline.buildEntryFromSelectedLoads(entry, entry.loads.filter((load) => !isHandPaid(load)).map((load) => load.loadId), settled.postedLoads, realmId, settled.posted)
  }
  const balance = QbOnline.computeSettlementBalance(settled.posted, entry, realmId)
  return balance.canPost ? { ...QbOnline.buildDeltaEntry(entry, balance), loads: [], tickets: ticketsOf(entry) } : null
}

/** Packer bills have no QuickBooks route. They are kept so the amount is not lost, and paid by hand. */
function packerEntries(commodity, input, cass) {
  const hmc = commodity === 'hmc'
  const enabled = hmc ? cass?.programs?.hmc?.privatePacker === true : M.normalizePricing(commodity, cass?.pricing?.[commodity]).privatePacker
  const tons = hmc ? M.hmcPackerTons(input.loads) : M.summarize(input.lines).payTons
  const commodityName = M.commodityLabel(commodity)
  return M.campaignPackerBills(cass?.packers, commodity, tons, enabled)
    .filter((bill) => money(bill.net) > 0)
    .map((bill) => ({
      id: `${commodity}:packer:${bill.companyId}`,
      role: 'packer',
      partyId: bill.companyId,
      commodity,
      commodityName,
      payeeKey: `packer:${bill.companyId}`,
      payeeName: list(cass.packers).find((packer) => packer.id === bill.companyId)?.name || 'Packer',
      dueDate: '',
      net: money(bill.net),
      memo: `${commodityName} packing settlement`,
      lines: [],
    }))
}

function lienOf(grower) {
  const name = text(grower?.lienHolder)
  return name ? { name, phone: text(grower.lienHolderPhone), address: text(grower.lienHolderAddress) } : null
}

function newSeasonId(commodity, now = new Date()) {
  return `season-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${commodity}`
}

/**
 * Close one commodity's live season: what is paid, what is still owed, and what
 * has no payment figured. Changes nothing.
 */
function closeSeason({ commodity, hmc, cass, connection, calculateLoad, label = '', now = new Date() }) {
  const input = commodityInput(commodity, hmc, cass, calculateLoad)
  const quickbooksOnline = cass?.quickbooksOnline || {}
  const ledger = splitLedger(quickbooksOnline, commodity)
  const realmId = ledgerRealm(quickbooksOnline, connection)
  const handPaid = handPaidLoads(input)
  const id = cass?.seasonIds?.[commodity] || newSeasonId(commodity, now)
  const closedAt = now.toISOString()
  const entries = QbIif.collectCommodityEntries({ ...input, trancheMode: 'tranche' })

  // A bill can also have been made for all of a grower's due dates at once.
  const ids = new Set(entries.map((entry) => entry.id))
  const whole = QbIif.collectCommodityEntries({ ...input, trancheMode: 'full' }).filter((entry) => !ids.has(entry.id))
  const settled = withBillsPaid({ ...ledger, posted: withoutLostLoads(ledger.posted, ledger.postedLoads) })

  const rows = [
    ...[...entries, ...whole].flatMap((entry) => pendingParts(entry, { ...ledger, realmId }).map((part) => ({ ...part, sourceId: entry.id }))),
    ...entries.map((entry) => ({ entry: restOf(entry, { settled, realmId, handPaid }), sourceId: entry.id })).filter((row) => row.entry),
    ...packerEntries(commodity, input, cass).map((entry) => ({ entry, sourceId: entry.id })),
  ]
  // Hauler and chopper payments are one total, so their tickets come from the loads.
  const ticketsWith = (field) => (partyId) => list(input.lines).filter((line) => line[field] === partyId).map((line) => text(line.ticketNumber)).filter(Boolean)
  const hauledBy = { hauler: ticketsWith('truckingCompanyId'), chopper: ticketsWith('chopperId') }
  let pendingBills = { posted: {}, postedLoads: {} }
  const payments = rows.map(({ entry, pending, sourceId }) => {
    const grower = entry.role === 'grower' || entry.role === 'landowner' ? input.growers.find((item) => item.id === entry.partyId) : null
    const paymentId = `${CLOSED}${id}:${sourceId}${pending ? `:bill-${pending.qboBillId}` : ''}`
    // Each closed load stands for one payment date, so its base id keeps the date.
    const loads = list(entry.loads).map(({ figured: _was, figuredDeduct: _wasDeduct, ...load }) => ({ ...load, loadId: `${id}~${load.loadId}`, baseLoadId: `${id}~${load.loadId}` }))
    if (pending) {
      const { loadIds: _live, ...bill } = pending
      const record = { ...bill, amount: entry.net, settlementId: paymentId, realmId, environment: quickbooksOnline.environment, commodity, role: entry.role, payeeName: entry.payeeName, ...(loads.length ? { loads, loadIds: loads.map((load) => load.loadId) } : {}) }
      pendingBills = {
        posted: QbOnline.recordPostedSettlement(pendingBills.posted, record),
        postedLoads: QbOnline.recordPostedLoads(pendingBills.postedLoads, record),
      }
    }
    const { missingPayee: _missing, payeeLoads: _all, selectedLoadIds: _ids, loadSelectionMode: _mode, pendingBillId: _bill, sequence: _sequence, ...rest } = entry
    return {
      ...rest,
      id: paymentId,
      settlementKey: paymentId,
      sourceId,
      seasonId: id,
      growerName: grower?.name || '',
      lien: entry.role === 'grower' ? lienOf(grower) : null,
      memo: `${entry.memo} (season closed ${M.F.localDay(now)})`,
      loads,
      tickets: hauledBy[entry.role] ? hauledBy[entry.role](entry.partyId) : list(entry.tickets).length ? entry.tickets : ticketsOf(entry),
    }
  })

  const paidByLoads = entries.filter((entry) => entry.role === 'grower' || entry.role === 'landowner')
  const figured = new Set(paidByLoads.flatMap(ticketsOf))
  const allTickets = (commodity === 'hmc' ? input.loads : input.lines).map((load) => text(load.ticketNumber)).filter(Boolean)
  const sent = new Set(Object.values(ledger.posted).flatMap((record) => list(record?.transactions).flatMap((tx) => [tx.qboTxnId, tx.qboBillId])))
  const olderRecords = Object.values(ledger.postedLoads).filter((record) => !sent.has(record.qboTxnId) && !sent.has(record.qboBillId))
  const corn = PaidCorn.cornLoads(input)
  const byHand = paidByLoads.flatMap((entry) => entry.loads.filter((load) => handPaid.has(load.baseLoadId) || handPaid.has(load.baseLoadId.split(':')[0])))
  return {
    season: { id, commodity, label: text(label), closedAt, payments, posted: ledger.posted, postedLoads: ledger.postedLoads, ...(corn.length ? { corn: PaidCorn.packCorn(corn) } : {}) },
    pendingBills,
    summary: {
      count: payments.length,
      total: sum(payments, (payment) => payment.net),
      byDate: byDueDate(payments),
      notFigured: allTickets.filter((ticket) => !figured.has(ticket)),
      waiting: list(cass?.harvests?.[commodity]?.held).map((item) => text(item.ticketNumber) || 'no ticket number'),
      chopperHolds: commodity === 'hmc' ? [] : M.chopperHolds(input.lines),
      paidByOlderRecord: [...new Set(olderRecords.map((record) => text(record.ticketNumber || record.loadId)))].filter((ticket) => figured.has(ticket)),
      markedPaid: { count: new Set(byHand.map((load) => load.baseLoadId)).size, total: sum(byHand, (load) => load.net) },
    },
  }
}

/** True when a closed season has corn marked paid by hand, which no payment record shows. */
const hasHandPaid = (season) => PaidCorn.hasHandPaid(season.corn)

function byDueDate(payments) {
  const dates = new Map()
  for (const payment of payments) {
    const row = dates.get(payment.dueDate || '') || { dueDate: payment.dueDate || '', count: 0, total: 0 }
    dates.set(row.dueDate, { ...row, count: row.count + 1, total: money(row.total + num(payment.net)) })
  }
  return [...dates.values()].sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'))
}

/** What is still unpaid on a closed payment, as the entry to send or export, or null. */
function unpaidEntry(payment, quickbooksOnline, realmId) {
  const ledger = { posted: quickbooksOnline?.posted, postedLoads: quickbooksOnline?.postedLoads }
  const [waiting] = pendingParts(payment, { ...ledger, realmId })
  if (waiting) return waiting
  const entry = restOf(payment, { settled: ledger, realmId })
  return entry && { entry }
}

/**
 * Payments from closed seasons, with today's name and contact for the payee.
 * `left` is what is still unpaid. The saved lien holder is used only when the
 * grower is no longer on file; such a payment also says who is missing.
 */
function closedPayments({ cass, hmc, commodities, connection }) {
  const quickbooksOnline = cass?.quickbooksOnline || {}
  const realmId = ledgerRealm(quickbooksOnline, connection)
  const people = {
    grower: list(hmc?.growers),
    landowner: list(hmc?.growers),
    hauler: list(hmc?.truckingCompanies),
    chopper: list(cass?.choppers),
    packer: list(cass?.packers),
  }
  return normalizeClosedSeasons(cass?.closedSeasons)
    .filter((season) => commodities.includes(season.commodity))
    .flatMap((season) =>
      season.payments.map((payment) => {
        const party = people[payment.role]?.find((item) => item.id === payment.partyId) || null
        const unpaid = unpaidEntry(payment, quickbooksOnline, realmId)?.entry || null
        const record = QbOnline.findPostedRecord(quickbooksOnline.posted, payment.id, realmId)
        const isOwner = payment.role === 'landowner'
        return {
          ...payment,
          payeeName: isOwner ? payment.payeeName : party?.name || payment.payeeName,
          contact: isOwner || !party ? payment.contact : QbIif.partyContact(party, payment.payeeName),
          growerName: payment.role === 'grower' || isOwner ? party?.name || payment.growerName : '',
          lien: payment.role === 'grower' ? (party ? lienOf(party) : payment.lien) : null,
          closedAt: season.closedAt,
          left: unpaid ? unpaid.net : 0,
          unpaid,
          paidByHand: list(record?.transactions).some(isByHand),
          missingPayee: party ? null : { role: isOwner ? 'grower' : payment.role, tickets: list(payment.tickets) },
        }
      }),
    )
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.payeeName.localeCompare(b.payeeName))
}

/** The closed-season payments the QuickBooks screens offer: unpaid ones for the payee types they send. */
function payableEntries({ include = {}, ...input }) {
  return closedPayments(input).filter((payment) => payment.left > 0 && payment.role !== 'packer' && include[payment.role] !== false)
}

/** Record that a closed-season payment was made outside the app. Only what is still unpaid is marked. */
function markPaid(quickbooksOnline, payment, { connection, now = new Date() } = {}) {
  const realmId = ledgerRealm(quickbooksOnline, connection)
  const unpaid = unpaidEntry(payment, quickbooksOnline, realmId)
  if (!unpaid) return quickbooksOnline
  const { entry, pending } = unpaid
  const mark = `${BY_HAND}${now.toISOString()}`
  const record = {
    settlementId: payment.id,
    realmId,
    environment: quickbooksOnline.environment,
    entryType: pending ? 'bill' : 'check',
    qboTxnId: mark,
    qboBillId: pending?.qboBillId || '',
    qboBillPaymentId: pending ? mark : '',
    partial: false,
    postedAt: now.toISOString(),
    txnDate: now,
    amount: entry.net,
    payeeName: payment.payeeName,
    commodity: payment.commodity,
    role: payment.role,
    ...(payment.payMoisturePct ? { payMoisturePct: payment.payMoisturePct } : {}),
    ...(entry.loads.length ? { loadIds: entry.loads.map((load) => load.loadId), loads: entry.loads } : {}),
  }
  return {
    ...quickbooksOnline,
    posted: QbOnline.recordPostedSettlement(quickbooksOnline.posted, record),
    postedLoads: QbOnline.recordPostedLoads(quickbooksOnline.postedLoads, record),
  }
}

/** Take back "Mark paid". Payments QuickBooks recorded stay. */
function undoMarkPaid(quickbooksOnline, payment) {
  const undo = (items) =>
    list(items)
      .map((tx) => (isByHand(tx) && tx.qboBillId ? { ...tx, qboTxnId: tx.qboBillId, qboBillPaymentId: '', partial: true } : tx))
      .filter((tx) => !isByHand(tx))
  const posted = {}
  for (const [key, record] of Object.entries(quickbooksOnline.posted || {})) {
    if (record.settlementId !== payment.id) posted[key] = record
    else {
      const next = QbOnline.normalizePostedRecord({ ...record, transactions: undo(record.transactions) }, key)
      if (next?.transactions.some((tx) => !isByHand(tx))) posted[key] = next
    }
  }
  const mine = new Set(payment.loads.map((load) => load.loadId))
  const postedLoads = {}
  for (const [key, record] of Object.entries(quickbooksOnline.postedLoads || {})) {
    if (!mine.has(record.loadId)) {
      postedLoads[key] = record
      continue
    }
    const payments = undo(list(record.payments).length ? record.payments : [record])
    if (payments.length) postedLoads[key] = QbOnline.normalizePostedLoadRecord({ ...record, net: undefined, payments }, key)
  }
  return { ...quickbooksOnline, posted, postedLoads }
}

/**
 * One commodity's payment records for an archive from before each season kept its
 * own. Closing HMC alone did not archive them, so they are also looked up by the
 * archived HMC loads and contracts, whose ids are never used twice.
 */
function olderLedger({ archived, hmcLedger, live, commodity, hmc }) {
  const own = splitLedger(commodity === 'hmc' && hmcLedger ? hmcLedger : archived, commodity)
  if (commodity !== 'hmc') return own
  const loadIds = new Set(list(hmc?.loads).map((load) => text(load.id)).filter(Boolean))
  const contractIds = new Set(list(hmc?.contracts).map((contract) => text(contract.id)).filter(Boolean))
  const isLoad = (id) => loadIds.has(text(id)) || loadIds.has(text(id).split(':')[0])
  const out = { posted: {}, postedLoads: {} }
  for (const ledger of [splitLedger(live?.quickbooksOnline, commodity), ...list(live?.closedSeasons).filter((item) => item.commodity === commodity)]) {
    for (const [key, record] of Object.entries(ledger.posted || {})) {
      const named = text(record?.settlementId).split(':').some((part) => contractIds.has(part))
      if (named || list(record?.transactions).some((tx) => list(tx.loadIds).some(isLoad))) out.posted[key] = record
    }
    for (const [key, record] of Object.entries(ledger.postedLoads || {})) if (isLoad(record?.baseLoadId || record?.loadId)) out.postedLoads[key] = record
  }
  return { posted: { ...own.posted, ...out.posted }, postedLoads: { ...own.postedLoads, ...out.postedLoads } }
}

/**
 * Closing CASS used to clear the paid records of every commodity, HMC included.
 * Those are in that archive, so restoring it brings the HMC ones back too.
 */
function returnClearedRecords(quickbooksOnline, archived, hmc) {
  const { posted } = splitLedger(archived, 'hmc')
  // Records of an HMC season that is not live keep their load ids, which is how its own archive finds them.
  const liveIds = new Set(list(hmc?.loads).map((load) => text(load.id)))
  const isLive = (record) => list(record?.transactions).some((tx) => list(tx.loadIds).some((id) => liveIds.has(text(id).split(':')[0])))
  const live = Object.fromEntries(Object.entries(posted).filter(([, record]) => isLive(record)))
  const unknown = Object.fromEntries(Object.entries(archived?.posted || {}).filter(([key, record]) => !recordCommodity(key, record)))
  return {
    ...quickbooksOnline,
    posted: { ...unknown, ...posted, ...withoutLostLoads(live, quickbooksOnline.postedLoads), ...quickbooksOnline.posted },
  }
}

/**
 * Put a closed season's payment records back under the ids its live loads use,
 * with every payment made since it was closed. Returns the ledger to save.
 */
function reopenLedger(quickbooksOnline, { commodity, seasonId, archived, closedSeason }) {
  const live = quickbooksOnline || {}
  const own = splitLedger(live, commodity)
  let posted = { ...archived?.posted, ...closedSeason?.posted }
  let postedLoads = { ...archived?.postedLoads, ...closedSeason?.postedLoads }
  posted = withoutLostLoads(posted, postedLoads)
  const sourceOf = new Map(list(closedSeason?.payments).map((payment) => [payment.id, payment.sourceId]))
  const original = (loadId) => text(loadId).replace(`${seasonId}~`, '')
  const kept = { posted: {}, postedLoads: {} }

  for (const [key, record] of Object.entries(own.otherPosted)) {
    if (!text(record?.settlementId).startsWith(`${CLOSED}${seasonId}:`)) {
      kept.posted[key] = record
      continue
    }
    const settlementId = sourceOf.get(record.settlementId) || record.settlementId.slice(`${CLOSED}${seasonId}:`.length)
    for (const tx of list(record.transactions)) {
      const { transactions: _all, ...rest } = record
      posted = QbOnline.recordPostedSettlement(posted, { ...rest, ...tx, sequence: undefined, settlementId, loadIds: list(tx.loadIds).map(original) })
    }
  }
  for (const [key, record] of Object.entries(own.otherPostedLoads)) {
    if (!text(record?.loadId).startsWith(`${seasonId}~`)) {
      kept.postedLoads[key] = record
      continue
    }
    const loadId = original(record.loadId)
    for (const payment of list(record.payments).length ? record.payments : [record]) {
      const settlementId = sourceOf.get(payment.settlementId) || payment.settlementId
      const load = { ...payment, loadId, baseLoadId: loadId.replace(DUE_SUFFIX, ''), ticketNumber: record.ticketNumber }
      postedLoads = QbOnline.recordPostedLoads(postedLoads, { ...record, ...payment, settlementId, loads: [{ ...load, settlementId }] })
    }
  }
  return { ...live, posted: { ...kept.posted, ...posted }, postedLoads: { ...kept.postedLoads, ...postedLoads } }
}

module.exports = {
  normalizeClosedSeasons,
  commodityInput,
  splitLedger,
  ledgerRealm,
  closeSeason,
  hasHandPaid,
  byDueDate,
  closedPayments,
  payableEntries,
  markPaid,
  undoMarkPaid,
  olderLedger,
  returnClearedRecords,
  reopenLedger,
}
