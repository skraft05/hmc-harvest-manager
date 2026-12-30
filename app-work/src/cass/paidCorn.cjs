/**
 * Which bushels of High Moisture Corn and Dry Corn were paid for, on what day,
 * and the tons of silage in a state that charges silage by the ton.
 *
 * The state assessment form counts bushels in the month the money was sent, so
 * each payment takes the bushels it paid for and keeps them:
 *
 *   - A payment on a due date takes that date's part of the load.
 *   - A payment on the whole load takes what no earlier payment took.
 *   - "Marked paid" by hand is the rest of the load, on the date typed.
 *   - A later payment for a price change has no new bushels. One for a
 *     correction to the weight has the added bushels only.
 *
 * Payments are worked through in the order they were recorded, so a new one
 * never moves the bushels of a month that is already filed.
 *
 * `cornLoads` describes the loads of a live season. Closing a season clears
 * them, so `packCorn` keeps the same facts on the closed season's record.
 *
 * Pure functions: no DOM, no storage.
 */
'use strict'

const M = require('./cassMath.cjs')
const QbOnline = require('./quickbooksOnline.cjs')
const R = require('./hmcRules.cjs')
const Rules = require('./assessmentRules.cjs')

const CORN = ['hmc', 'dry_corn']
const SILAGE = ['corn_silage', 'small_grains_silage']
const BUSHELS_PER_TON = 35.71
const BASE_MOISTURE = 0.155
const UNSCHEDULED = 'unscheduled'
const DUE_SUFFIX = /:(\d{4}-\d{2}-\d{2}|unscheduled)$/
const CLOSED_LOAD = /^(season-[a-z0-9_-]+)~/
/** The same allowance the payment screens use: a payment this long before a load was hauled was for another load. */
const STALE_MS = 30 * 86400000

const list = (value) => (Array.isArray(value) ? value.filter(Boolean) : [])
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const text = (value) => String(value ?? '').trim()
const same = (value) => text(value).toLowerCase()
const total = (rows, pick) => rows.reduce((sum, row) => sum + num(pick(row)), 0)
const round = (value, digits) => Number(num(value).toFixed(digits))

function isoDate(value) {
  const typed = /^(\d{4}-\d{2}-\d{2})/.exec(text(value))
  return typed ? typed[1] : ''
}

/** The local day of a saved time, for marks from before the paid date was asked for. */
function localDay(value) {
  const at = new Date(text(value))
  if (!text(value) || Number.isNaN(at.getTime())) return ''
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}

function handPaid(load) {
  if (load.settledAs !== 'paid') return null
  const date = isoDate(load.paidDate) || localDay(load.settledAt)
  return date ? { date, at: text(load.settledAt) || date } : null
}

/* ---------- the loads of a live season ---------- */

function producerOf(growers, growerId) {
  const grower = list(growers).find((item) => item.id === growerId)
  return {
    name: text(grower?.name),
    address: [grower?.address, grower?.cityStateZip].map(text).filter(Boolean).join(', '),
  }
}

/** What each load pays each payee on each date, from the calendar every payment is made from. */
function amountsFrom(input) {
  const amounts = new Map()
  for (const { shares } of M.payoutCalendar(input).rows) {
    for (const { load, key, contractId, grower, landowner } of shares) {
      for (const [role, amount] of [['grower', grower], ['landowner', landowner]]) {
        const id = [load.loadId, contractId, key, role].join('|')
        amounts.set(id, num(amounts.get(id)) + num(amount))
      }
    }
  }
  return (loadId, contractId, key, role) => num(amounts.get([loadId, contractId, key, role].join('|')))
}

/** One contract's part of a load, divided over its payout dates and between the grower and the landowner. */
function duesFor({ loadId, contract, grower, schedule, part = 1, amountOf }) {
  const contractId = contract?.id || ''
  const whole = total(schedule, (row) => row.percent)
  const dates = new Map()
  for (const row of whole > 0 ? schedule : [{ date: schedule[0]?.date, percent: 1 }]) {
    const key = isoDate(row.date) || UNSCHEDULED
    dates.set(key, num(dates.get(key)) + (num(row.percent) / (whole || 1)) * part)
  }
  const owner = R.hmcRuleLandowner(contract, grower)
  const ownerPart = owner.on ? owner.percent / 100 : 0
  return [...dates].flatMap(([key, share]) =>
    [['grower', 1 - ownerPart], ['landowner', ownerPart]]
      .filter(([, weight]) => weight > 0)
      .map(([role, weight]) => ({ role, contractId, key, share: share * weight, amount: amountOf(loadId, contractId, key, role) })))
}

function hmcFigures(load, contract, { calculateLoad, settings }) {
  const tranches = list(contract?.tranches)
  if (typeof calculateLoad === 'function') {
    const result = calculateLoad({
      testedBushelWeight: load.testedBushelWeight,
      testedMoisture: load.testedMoisture,
      foreignMaterial: load.foreignMaterial,
      deliveredTons: load.deliveredTons,
      nightBefore: load.nightBefore,
      ...R.hmcRuleQuality(load, contract),
      correctionSlope: contract?.correctionSlope ?? 0.25,
      contractPricePerBu: tranches.length ? R.hmcRuleTranchePrice(tranches[0]) || undefined : undefined,
      tranches,
      ...(settings?.moistureBands ? { moistureBands: settings.moistureBands } : {}),
    })
    return { bushels: num(result?.correctedBushels), gross: num(result?.grossPayout) }
  }
  const bushels = hmcBushels(load.deliveredTons, load.testedMoisture)
  return { bushels, gross: R.hmcRuleBlend(tranches, 0, bushels, 0, 0).gross }
}

/** High Moisture Corn bushels from the delivered tons and the moisture. */
function hmcBushels(tons, moisture) {
  const part = num(moisture) > 1 ? num(moisture) / 100 : num(moisture) || BASE_MOISTURE
  return num(tons) * (1 - (part - BASE_MOISTURE)) * BUSHELS_PER_TON
}

/** A paid load keeps the price it was paid at, and a load rejected for heat bought no corn. */
function hmcLoads(input) {
  const [contracts, loads] = R.hmcRulePaidView(list(input.contracts), list(input.loads))
  const amountOf = amountsFrom({ ...input, contracts, loads })
  return loads.filter((load) => load.growerId && num(load.deliveredTons) > 0).map((load) => {
    const theirs = contracts.filter((contract) => contract.growerId === load.growerId)
    const contract = contracts.find((item) => item.id === load.contractId) || theirs.find((item) => item.active !== false) || theirs[0] || null
    const loadId = text(load.id || load.ticketNumber)
    const rejected = R.hmcRuleRejected(load)
    const { bushels, gross } = rejected ? { bushels: 0, gross: 0 } : hmcFigures(load, contract, input)
    return {
      loadId,
      ticketNumber: text(load.ticketNumber || load.id),
      growerId: load.growerId,
      date: isoDate(load.date),
      bushels,
      gross,
      tons: num(load.deliveredTons),
      moisturePct: load.testedMoisture ?? load.moisturePct ?? null,
      dues: duesFor({
        loadId,
        contract,
        grower: list(input.growers).find((item) => item.id === load.growerId),
        schedule: list(contract?.tranches).map((tranche) => ({ date: tranche.payoutDueDate, percent: num(tranche.percentOfTons) })),
        amountOf,
      }),
      paid: rejected ? null : handPaid(load),
      rule: Rules.hmcRule(load),
    }
  })
}

function dryLoads(input) {
  const amountOf = amountsFrom(input)
  return list(input.lines).filter((line) => line.growerId && num(line.dryCorn?.correctedBushels) > 0).map((line) => {
    const loadId = text(line.loadId || line.ticketNumber)
    const grower = list(input.growers).find((item) => item.id === line.growerId)
    const portions = list(line.portions).filter((portion) => num(portion.share) > 0)
    const whole = total(portions, (portion) => portion.share)
    return {
      loadId,
      ticketNumber: text(line.ticketNumber || line.loadId),
      growerId: line.growerId,
      date: M.F.localDay(line.arrivedAt || '') || isoDate(line.arrivedWall || line.sampleDate),
      bushels: num(line.dryCorn.correctedBushels),
      gross: num(line.dryCorn.grossPay),
      tons: line.payTons != null ? num(line.payTons) : num(line.wetTons),
      moisturePct: line.moisturePct ?? null,
      dues: (portions.length ? portions : [{ contractId: line.contractId, share: 1 }]).flatMap((portion) => {
        const contract = list(input.contracts).find((item) => item.id === portion.contractId) || null
        return duesFor({ loadId, contract, grower, schedule: M.Alloc.payoutSchedule(contract), part: num(portion.share) / (whole || 1), amountOf })
      }),
      // A load held off the check after it was marked is not paid.
      paid: line.holdGrower ? null : handPaid(line),
      rule: line.assessmentRule || null,
    }
  })
}

/** Silage that is charged by the ton. `bushels` holds the delivered tons the charge is on, and `tons` the pay tons a payment is recorded with. */
function silageLoads(input) {
  const charged = list(input.lines).filter((line) => line.growerId && line.assessmentRule?.per === 'ton' && num(line.wetTons) > 0)
  if (!charged.length) return []
  const dues = new Map()
  for (const { shares } of M.payoutCalendar(input).rows) {
    for (const { load, key, contractId, grower, landowner } of shares) {
      for (const [role, amount] of [['grower', grower], ['landowner', landowner]]) {
        if (!(num(amount) > 0)) continue
        const mine = dues.get(load.loadId) || new Map()
        const id = [role, contractId, key].join('|')
        const due = mine.get(id) || { role, contractId, key, amount: 0 }
        due.amount += num(amount)
        dues.set(load.loadId, mine.set(id, due))
      }
    }
  }
  return charged.map((line) => {
    const loadId = text(line.loadId || line.ticketNumber)
    const mine = [...(dues.get(loadId)?.values() || [])]
    const whole = total(mine, (due) => due.amount)
    return {
      loadId,
      ticketNumber: text(line.ticketNumber || line.loadId),
      growerId: line.growerId,
      date: M.F.localDay(line.arrivedAt || '') || isoDate(line.arrivedWall || line.sampleDate),
      bushels: num(line.wetTons),
      gross: 0,
      tons: num(line.payTons),
      moisturePct: line.moisturePct ?? null,
      dues: mine.map((due) => ({ ...due, share: due.amount / whole })),
      paid: null,
      rule: line.assessmentRule,
    }
  })
}

/** Every delivered load of a live season, from the same input its payments are figured from. */
function cornLoads(input) {
  const loadsOf = { hmc: hmcLoads, dry_corn: dryLoads, corn_silage: silageLoads, small_grains_silage: silageLoads }[input?.commodity]
  if (!loadsOf) return []
  return loadsOf(input).map((load) => ({ ...load, producer: producerOf(input.growers, load.growerId) }))
}

/* ---------- the same facts on a closed season ---------- */

/** One row per load, in this order. A season closed before `rule` was kept has none, which means the old rate. Loads share their contract's dates and growers their address: a shared record has a size limit. */
const COLUMNS = ['loadId', 'ticketNumber', 'growerId', 'date', 'bushels', 'gross', 'tons', 'moisturePct', 'plan', 'amounts', 'paid', 'rule']

function packCorn(loads) {
  const plans = []
  const planIndex = new Map()
  const producers = {}
  const rows = loads.map((load) => {
    const plan = load.dues.map(({ role, contractId, key, share }) => ({ role, contractId, key, share: round(share, 8) }))
    const id = JSON.stringify(plan)
    if (!planIndex.has(id)) planIndex.set(id, plans.push(plan) - 1)
    producers[load.growerId] = load.producer
    const row = {
      ...load,
      bushels: round(load.bushels, 4),
      gross: round(load.gross, 4),
      tons: round(load.tons, 4),
      plan: planIndex.get(id),
      amounts: load.dues.map((due) => round(due.amount, 2)),
    }
    return COLUMNS.map((column) => row[column] ?? null)
  })
  return { plans, producers, loads: rows }
}

function unpackCorn(corn) {
  return list(corn?.loads).map((row) => {
    const { plan, amounts, ...load } = Object.fromEntries(COLUMNS.map((column, index) => [column, row[index] ?? null]))
    return {
      ...load,
      producer: corn.producers?.[load.growerId] || { name: '', address: '' },
      dues: list(corn.plans?.[plan]).map((due, index) => ({ ...due, amount: num(amounts?.[index]) })),
    }
  })
}

const hasHandPaid = (corn) => unpackCorn(corn).some((load) => load.paid)

/* ---------- payments ---------- */

const isComplete = (payment) => !payment.partial && Boolean(payment.entryType === 'bill' ? payment.qboBillId && payment.qboBillPaymentId : payment.qboTxnId)

/** The load payment records of one commodity, with every finished payment. Trial payments do not count once the real company is connected. */
function paymentRecords(postedLoads, commodity, { quickbooksOnline } = {}) {
  const production = quickbooksOnline?.environment === 'production'
  return Object.entries(postedLoads || {}).flatMap(([key, raw]) => {
    const record = QbOnline.normalizePostedLoadRecord(raw, key)
    if (!record || record.commodity !== commodity || (record.role !== 'grower' && record.role !== 'landowner')) return []
    const isTrial = production && record.realmId && record.environment !== 'production'
    const payments = record.payments
      .filter((payment) => isComplete(payment) && !(isTrial && !payment.qboTxnId.startsWith('by hand ')))
      .map((payment) => ({
        ...payment,
        role: record.role,
        date: isoDate(payment.txnDate) || localDay(payment.postedAt),
        at: payment.postedAt || payment.txnDate,
        payeeId: (/(?:^|:)(?:grower|landowner):([^:]+)/.exec(payment.settlementId) || [])[1] || '',
      }))
      .filter((payment) => payment.date)
    if (!payments.length) return []
    const season = (CLOSED_LOAD.exec(record.loadId) || [])[1] || ''
    const own = (id) => (season ? id.replace(`${season}~`, '') : id)
    const loadId = own(record.loadId)
    return [{
      season,
      due: (DUE_SUFFIX.exec(loadId) || [])[1] || '',
      baseLoadId: own(record.baseLoadId).replace(DUE_SUFFIX, ''),
      ticketNumber: text(record.ticketNumber),
      payments,
    }]
  })
}

function isForLoad(record, load) {
  const hauled = Date.parse(load.date)
  return record.payments.some((payment) => (!payment.payeeId || payment.payeeId === load.growerId) && !(hauled - Date.parse(payment.date) > STALE_MS))
}

/** Gives each record to the one load it paid, by the load's id and then by its ticket. Returns the records no load is left for. */
function matchRecords(loads, records) {
  const byId = new Map()
  const byTicket = new Map()
  const add = (map, key, record) => key && map.set(key, [...(map.get(key) || []), record])
  for (const record of records) {
    add(byId, same(record.baseLoadId), record)
    if (same(record.ticketNumber) !== same(record.baseLoadId)) add(byTicket, same(record.ticketNumber), record)
  }
  const free = new Set(records)
  const found = new Map(loads.map((load) => [load, []]))
  const claim = (load, map, key, contractId = '') => {
    for (const record of map.get(same(key)) || []) {
      if (!free.has(record) || !isForLoad(record, load)) continue
      free.delete(record)
      found.get(load).push(...record.payments.map((payment) => ({ ...payment, due: record.due, contractId })))
    }
  }
  for (const load of loads) {
    claim(load, byId, load.loadId)
    // A landowner's part of a load that filled two contracts is recorded per contract.
    for (const contractId of new Set(load.dues.map((due) => due.contractId).filter(Boolean))) claim(load, byId, `${load.loadId}:${contractId}`, contractId)
  }
  for (const load of loads) {
    if (same(load.ticketNumber) !== same(load.loadId)) claim(load, byId, load.ticketNumber)
    claim(load, byTicket, load.ticketNumber)
  }
  return { found, left: [...free] }
}

/** The bushels a payment was figured from, when the load's weight or moisture changed since. */
function bushelsPaidOn(payment, load, commodity) {
  if (!(payment.tons > 0) || !(load.tons > 0)) return load.bushels
  const moisture = commodity === 'hmc' && payment.moisturePct != null && load.moisturePct != null
  const size = (tons, moisturePct) => (moisture ? hmcBushels(tons, moisturePct) : tons)
  const ratio = size(payment.tons, payment.moisturePct) / size(load.tons, load.moisturePct)
  return Math.abs(ratio - 1) < 1e-6 ? load.bushels : load.bushels * ratio
}

/** One load's bushels on the days they were paid for. */
function splitLoad(load, payments, commodity) {
  const dues = load.dues.length ? load.dues.map((due) => ({ ...due, covered: 0, counted: 0 })) : [{ role: 'grower', contractId: '', key: UNSCHEDULED, share: 1, amount: 0, covered: 0, counted: 0 }]
  const net = total(dues, (due) => due.amount)
  const ruleOf = (event) => (event.byHand ? null : event.assessment) || load.rule || null
  const events = [
    ...payments.map((payment) => ({ ...payment, byHand: false })),
    ...(load.paid ? [{ ...load.paid, byHand: true }] : []),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)) || Number(a.byHand) - Number(b.byHand))
  let counted = 0
  let valued = 0

  const cover = (payment) => {
    const theirs = dues.filter((due) => due.role === payment.role && (!payment.contractId || due.contractId === payment.contractId))
    const pool = theirs.length ? theirs : dues
    const dated = payment.due ? pool.filter((due) => due.key === payment.due) : theirs
    if (dated.length) {
      for (const due of dated) due.covered = 1
      return
    }
    // The contract no longer has this date or this payee, so the money counts toward what was owed first.
    if (!(total(pool, (due) => due.amount) > 0)) {
      for (const due of pool) due.covered = 1
      return
    }
    let money = payment.net
    for (const due of pool) {
      const take = Math.min(money, due.amount * (1 - due.covered))
      if (due.amount > 0) due.covered = Math.min(1, due.covered + take / due.amount)
      money -= take
    }
  }

  return events.flatMap((event) => {
    if (event.byHand) for (const due of dues) due.covered = 1
    else cover(event)
    const bushels = event.byHand ? load.bushels : bushelsPaidOn(event, load, commodity)
    let room = Math.max(0, bushels * total(dues, (due) => due.share * due.covered) - counted)
    let added = 0
    for (const due of dues) {
      const take = Math.min(room, Math.max(0, bushels * due.share * due.covered - due.counted))
      due.counted += take
      room -= take
      added += take
    }
    counted += added
    const value = event.byHand ? Math.max(0, load.gross - valued) : net > 0 && event.net > 0 ? (event.net * load.gross) / net : load.bushels > 0 ? (load.gross * added) / load.bushels : 0
    valued += value
    return added > 1e-6 || value > 0.005
      ? [{ growerId: event.payeeId || load.growerId, producer: !event.payeeId || event.payeeId === load.growerId ? load.producer : null, date: event.date, bushels: added > 1e-6 ? added : 0, gross: value, rule: ruleOf(event) }]
      : []
  })
}

/** Payments whose load is gone: the bushels come from the tons and moisture kept with each payment. */
function splitWithoutLoad(records, commodity) {
  const loads = new Map()
  for (const record of records) {
    const contract = record.payments[0].role === 'landowner' && commodity === 'dry_corn' ? record.baseLoadId.replace(/:[^:]+$/, '') : record.baseLoadId
    const id = same(contract)
    loads.set(id, [...(loads.get(id) || []), ...record.payments.map((payment) => ({ ...payment, due: record.due }))])
  }
  return [...loads.values()].flatMap((payments) => {
    let covered = 0
    let counted = 0
    return payments.sort((a, b) => String(a.at).localeCompare(String(b.at))).flatMap((payment) => {
      const isSilage = SILAGE.includes(commodity)
      const bushels = isSilage ? num(payment.assessment?.units) : commodity === 'hmc' ? hmcBushels(payment.tons, payment.moisturePct) : num(payment.tons) * BUSHELS_PER_TON
      if (!(bushels > 0)) return []
      const worth = num(payment.rate) * (isSilage ? num(payment.tons) : bushels)
      const isPart = (payment.due || payment.role === 'landowner') && worth > 0
      covered = Math.min(1, covered + (isPart ? payment.net / worth : 1))
      const added = Math.max(0, bushels * covered - counted)
      counted += added
      return added > 1e-6 && payment.payeeId ? [{ growerId: payment.payeeId, producer: null, date: payment.date, bushels: added, gross: payment.net, rule: payment.assessment || null }] : []
    })
  })
}

/**
 * Every paid bushel, as { commodity, growerId, producer, date, bushels, gross, rule }, from the
 * live seasons and the closed ones. `live` is the cornLoads of each live season
 * by commodity. `gross` is the value before deductions, for the states that
 * charge a percent of it. `rule` is the assessment it was paid at, or null when
 * it was paid before rules were saved. Silage has tons in `bushels`.
 */
function paidCorn({ live = {}, quickbooksOnline, closedSeasons } = {}) {
  return [...CORN, ...SILAGE].flatMap((commodity) => {
    const ledger = paymentRecords(quickbooksOnline?.postedLoads, commodity, { quickbooksOnline })
    const closed = list(closedSeasons).filter((season) => season.commodity === commodity)
    const known = new Set(closed.map((season) => season.id))
    const seasons = [
      { loads: list(live[commodity]), records: ledger.filter((record) => !record.season) },
      { loads: [], records: ledger.filter((record) => record.season && !known.has(record.season)) },
      ...closed.map((season) => ({
        loads: unpackCorn(season.corn),
        records: [...paymentRecords(season.postedLoads, commodity, { quickbooksOnline }), ...ledger.filter((record) => record.season === season.id)],
      })),
    ]
    return seasons.flatMap(({ loads, records }) => {
      const { found, left } = matchRecords(loads, records)
      return [...loads.filter((load) => load.bushels > 0).flatMap((load) => splitLoad(load, found.get(load), commodity)), ...splitWithoutLoad(left, commodity)].map((row) => ({ commodity, ...row }))
    })
  })
}

module.exports = { cornLoads, packCorn, unpackCorn, hasHandPaid, paidCorn }
