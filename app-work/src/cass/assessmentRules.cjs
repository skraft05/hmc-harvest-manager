/**
 * Which state assessment a load is charged, and which one a paid load keeps.
 *
 * A rule is a plain object that can be saved on a load or a payment:
 *   state   two-letter state the money goes to
 *   per     'bu' | 'pct' | 'ton' | 'none'
 *   rate    dollars per bushel or ton, or the part of the value
 *   share   the part of the load it is on, when only some bushels are (Indiana)
 *   use     what the company answered: 'feeds' | 'resells' | 'both'
 *   charge  the silage commodity, for a rate per ton
 *   old     charged the way the app did before rules were saved
 * A saved rule also has `units` (bushels or tons) and `amount` (dollars held).
 *
 * A load keeps its rule from the first payment on it: a "paid" mark, a check, or
 * a bill in QuickBooks. A later change to a rate, to the company's state, or to
 * what it does with the crop never moves what was paid. A paid load with no rule
 * saved was paid before rules were kept, so it stays at the old rate.
 *
 * The federal sorghum assessment (7 CFR part 1221: 0.35% of net market value for
 * a buyer of more than 5,000 tons of sorghum silage a year) is NOT held here. The
 * Sorghum Checkoff has not said whether a dairy that feeds all of it collects.
 */
'use strict'

const Checkoff = require('./cornCheckoffStates.cjs')

const USES = [
  { id: 'feeds', label: 'Feeds it to our own livestock' },
  { id: 'resells', label: 'Resells it' },
  { id: 'both', label: 'Both' },
]
const USE_COMMODITIES = [
  { id: 'hmc', label: 'High Moisture Corn' },
  { id: 'dry_corn', label: 'Dry Corn' },
]
const SORGHUM_NOTE = 'Sorghum silage: the federal sorghum assessment is not held. The Sorghum Checkoff has not confirmed whether a dairy that feeds all of it must collect. Ask them if you buy more than 5,000 tons a year.'
const NOT_WHEAT = /triticale|\brye\b|barley|\boats?\b/i
const DUE_SUFFIX = /:(\d{4}-\d{2}-\d{2}|unscheduled)$/
const PAYEE = /(?:^|:)(?:grower|landowner):([^:]+)/
const CLOSED_LOAD = /^season-[a-z0-9_-]+~/
const BY_HAND = 'by hand '

const text = (value) => String(value ?? '').trim()
const same = (value) => text(value).toLowerCase()
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const list = (value) => (Array.isArray(value) ? value.filter(Boolean) : [])
const money = (value) => Math.round((num(value) + Number.EPSILON) * 100) / 100

/* ---------- the company's records ---------- */

let contextGetter = null

/** `fn` returns { profile, loads, cass }: the company profile, the live High Moisture Corn loads, and the CASS book. */
function bindContext(fn) {
  contextGetter = typeof fn === 'function' ? fn : null
}

function context() {
  const found = contextGetter ? contextGetter() : null
  return { profile: found?.profile || {}, loads: found?.loads || [], cass: found?.cass || {} }
}

function useOf(commodity, profile = context().profile) {
  const answer = profile?.buyerUse?.[commodity]
  return USES.some((use) => use.id === answer) ? answer : ''
}

/* ---------- rules ---------- */

const none = (state, more = {}) => ({ state, per: 'none', rate: 0, ...more })

function catalogRule(cfg, more = {}) {
  if (!cfg.hasAssessment || cfg.rateType === 'none') return none(cfg.code, more)
  if (cfg.rateType === 'percent_of_value') return { state: cfg.code, per: 'pct', rate: cfg.ratePct, ...more }
  return { state: cfg.code, per: 'bu', rate: cfg.ratePerBu, ...more }
}

/** The rate the app used for a state before any of its rates were corrected. */
function oldCatalogRule(state) {
  const cfg = Checkoff.getStateConfig(state)
  const rule = catalogRule(cfg, { old: true })
  return cfg.unansweredRatePerBu != null ? { ...rule, rate: cfg.unansweredRatePerBu } : rule
}

/** The rule in the Dry Corn pricing rules as they are typed. */
function settingsRule(assessment, state, more = {}) {
  if (!assessment || assessment.enabled === false) return none(state, more)
  if (assessment.rateType === 'percent_of_value' && num(assessment.ratePct) > 0) return { state, per: 'pct', rate: num(assessment.ratePct), ...more }
  return num(assessment.perBu) > 0 ? { state, per: 'bu', rate: num(assessment.perBu), ...more } : none(state, more)
}

/**
 * True when the Dry Corn rate is the state's own, so it follows the state. A rate
 * a person typed is left alone. Settings from before `source` was saved are
 * compared with the state's rate, before and after it was corrected.
 */
function isStateRate(assessment, state = Checkoff.getActiveState()) {
  if (assessment?.source) return assessment.source === 'state'
  const cfg = Checkoff.getStateConfig(state)
  if (!assessment) return true
  if (!cfg.hasAssessment) return assessment.enabled === false || !(num(assessment.perBu) > 0 || num(assessment.ratePct) > 0)
  if (assessment.enabled === false) return false
  if (cfg.rateType === 'percent_of_value') {
    // Saving the Dry Corn settings used to drop the percent and leave a rate of 0.
    return assessment.rateType === 'percent_of_value' ? num(assessment.ratePct) === cfg.ratePct : num(assessment.perBu) === 0
  }
  return assessment.rateType !== 'percent_of_value' && [cfg.ratePerBu, cfg.unansweredRatePerBu].includes(num(assessment.perBu))
}

/** What an unpaid load of corn is charged now. `load` is needed only where the first bushels of a year are free. */
function currentCornRule(commodity, load) {
  const cfg = Checkoff.getStateConfig(Checkoff.getActiveState())
  const use = useOf(commodity)
  const rule = catalogRule(cfg, use ? { use } : {})
  if (rule.per === 'none') return rule
  if (!use) return cfg.unansweredRatePerBu != null ? { ...rule, rate: cfg.unansweredRatePerBu } : rule
  if (use !== 'feeds' || cfg.ownFeed?.effect !== 'exempt') return rule
  if (!cfg.ownFeed.allowanceBu) return none(cfg.code, { use })
  const share = load ? shareOverAllowance(commodity, load, cfg.ownFeed.allowanceBu) : 1
  return share > 0 ? { ...rule, ...(share < 1 ? { share } : {}) } : none(cfg.code, { use })
}

function currentDryRule(assessment, load) {
  const state = Checkoff.getActiveState()
  return isStateRate(assessment, state) ? currentCornRule('dry_corn', load) : settingsRule(assessment, state, { custom: true })
}

/** Silage is charged by the ton in Texas only. `contract.crop` says what small grain it is. */
function currentSilageRule(commodity, day, contract) {
  const cfg = Checkoff.getStateConfig(Checkoff.getActiveState())
  const charge = list(cfg.silage).find((item) => item.commodity === commodity)
  if (!charge || !(text(day) >= charge.since)) return none(cfg.code)
  const crop = text(contract?.crop)
  if (charge.wheatOnly && (!/\bwheat\b/i.test(crop) || NOT_WHEAT.test(crop))) return none(cfg.code)
  return { state: cfg.code, per: 'ton', rate: charge.ratePerTon, charge: commodity }
}

/** A rule read back from a saved record, or null. */
function normalizeRule(raw) {
  if (!raw || typeof raw !== 'object' || !['bu', 'pct', 'ton', 'none'].includes(raw.per)) return null
  const out = { state: text(raw.state).toUpperCase().slice(0, 4), per: raw.per, rate: Math.max(0, num(raw.rate)) }
  if (raw.share != null && num(raw.share) > 0 && num(raw.share) < 1) out.share = num(raw.share)
  if (USES.some((use) => use.id === raw.use)) out.use = raw.use
  if (raw.charge) out.charge = text(raw.charge)
  if (raw.custom) out.custom = true
  if (raw.old) out.old = true
  for (const key of ['units', 'amount']) if (raw[key] != null && Number.isFinite(Number(raw[key]))) out[key] = Number(raw[key])
  return out
}

/* ---------- money ---------- */

/** The bushels or tons of a load the rule is on. */
function chargedUnits(rule, { bushels, tons } = {}) {
  if (!rule || rule.per === 'none') return 0
  return (rule.per === 'ton' ? num(tons) : num(bushels)) * (rule.share ?? 1)
}

/** Dollars held from the grower, as a positive number and not rounded. */
function amountFor(rule, { bushels, gross, tons } = {}) {
  if (!rule || rule.per === 'none') return 0
  const base = rule.per === 'pct' ? num(gross) * (rule.share ?? 1) : chargedUnits(rule, { bushels, tons })
  return base > 0 ? base * rule.rate : 0
}

/** The rule and what it held, as kept on a paid load. */
function savedRule(rule, figures) {
  if (!rule) return null
  const { units: _units, amount: _amount, ...kept } = rule
  const held = amountFor(rule, figures)
  // Corn pay rounds the assessment as a negative number, so half a cent goes the other way.
  return { ...kept, units: Number(chargedUnits(rule, figures).toFixed(4)), amount: rule.per === 'ton' ? money(held) : -money(-held) || 0 }
}

const ruleKey = (rule) => [rule.state, rule.charge || '', rule.per, rule.rate].join('|')

/** Dry Corn settings with a load's rule in place of the typed one, for dryCorn.cjs. */
function withRule(settings, rule) {
  const share = rule.share ?? 1
  const assessment =
    rule.per === 'bu'
      ? { enabled: true, perBu: rule.rate * share }
      : rule.per === 'pct'
        ? { enabled: true, perBu: 0, rateType: 'percent_of_value', ratePct: rule.rate * share }
        : { enabled: false, perBu: 0 }
  return { ...settings, assessment: { ...assessment, ...(settings?.assessment?.source ? { source: settings.assessment.source } : {}) } }
}

/* ---------- which loads are paid ---------- */

const isStarted = (payment) => Boolean(payment.qboBillId || (!payment.partial && payment.qboTxnId))

/**
 * The load payments of one commodity by load id and by ticket, and the older
 * payments recorded on a grower's settlement with no loads named.
 */
function paymentIndex(ledgers, commodity, environment) {
  const QbOnline = require('./quickbooksOnline.cjs')
  const byId = new Map()
  const byTicket = new Map()
  const settlements = []
  const add = (map, key, payment) => key && map.set(key, [...(map.get(key) || []), payment])
  for (const { posted, postedLoads, isClosed } of ledgers) {
    for (const [key, raw] of Object.entries(postedLoads || {})) {
      if (raw?.commodity && raw.commodity !== commodity) continue
      const record = QbOnline.normalizePostedLoadRecord(raw, key)
      if (!record || record.commodity !== commodity || !['grower', 'landowner'].includes(record.role) || CLOSED_LOAD.test(record.loadId)) continue
      const isTrial = environment === 'production' && record.realmId && record.environment !== 'production'
      const base = same(record.baseLoadId.replace(DUE_SUFFIX, ''))
      for (const payment of record.payments) {
        if (!isStarted(payment) || (isTrial && !payment.qboTxnId.startsWith(BY_HAND))) continue
        add(byId, base, payment)
        // A landowner's part of a load that filled two contracts is recorded per contract.
        if (base.includes(':')) add(byId, base.split(':')[0], payment)
        // A ticket number can come back next season, so a closed season is matched by load id only.
        if (!isClosed) add(byTicket, same(record.ticketNumber), payment)
      }
    }
    if (isClosed) continue
    for (const [key, raw] of Object.entries(posted || {})) {
      const id = text(raw?.settlementId || key)
      if (id.startsWith('closed:') || !id.includes(`${commodity}:grower:`)) continue
      const record = QbOnline.normalizePostedRecord(raw, key)
      if (!record || (environment === 'production' && record.realmId && record.environment !== 'production')) continue
      const payeeId = (PAYEE.exec(record.settlementId) || [])[1]
      for (const payment of record.transactions) {
        if (isStarted(payment) && !payment.loadIds && payeeId) settlements.push({ payeeId, payment })
      }
    }
  }
  return { byId, byTicket, settlements }
}

/** The rule a load was paid at: a saved rule, OLD for a payment from before rules were saved, or null when it is not paid. */
const OLD = Object.freeze({ isOld: true })

function paidRule(index, { ids, ticket, growerId, day }) {
  const { isStalePayment } = require('./quickbooksOnline.cjs')
  const isTheirs = (payment) => {
    const payee = (PAYEE.exec(payment.settlementId) || [])[1]
    return (!payee || !growerId || payee === growerId) && !isStalePayment(payment, day)
  }
  const found = [...new Set([...ids.flatMap((id) => index.byId.get(same(id)) || []), ...(index.byTicket.get(same(ticket)) || [])])].filter(isTheirs)
  if (found.length) {
    found.sort((a, b) => text(a.postedAt || a.txnDate).localeCompare(text(b.postedAt || b.txnDate)))
    return normalizeRule(found[0].assessment) || OLD
  }
  const paidDay = (payment) => text(payment.txnDate || payment.postedAt).slice(0, 10)
  const isCovered = index.settlements.some(({ payeeId, payment }) => payeeId === growerId && !isStalePayment(payment, day) && (!day || !paidDay(payment) || day <= paidDay(payment)))
  return isCovered ? OLD : null
}

/**
 * The rules paid CASS loads keep, by ticket number, worked out from the payment
 * records each time and put on the harvest every screen is figured from.
 */
function paidAssessments(quickbooksOnline, harvest, commodity) {
  const { localDay } = require('../harvest-day/figuring.cjs')
  if (!quickbooksOnline || !(Object.keys(quickbooksOnline.postedLoads || {}).length || Object.keys(quickbooksOnline.posted || {}).length)) return null
  const index = paymentIndex([quickbooksOnline], commodity, quickbooksOnline.environment)
  if (!index.byId.size && !index.settlements.length) return null
  const loads = {}
  for (const load of list(harvest?.loads)) {
    const ticket = text(load.ticketNumber)
    const rule = paidRule(index, { ids: [load.id, ticket].filter(Boolean), ticket, growerId: '', day: localDay(load.arrivedAt || '') })
    if (rule) loads[ticket] = rule
  }
  return { loads, settlements: index.settlements }
}

const CHARGED = ['dry_corn', 'corn_silage', 'small_grains_silage']

/** A harvest with the rules its paid loads keep. */
function withPaidAssessments(harvest, quickbooksOnline, commodity) {
  if (!harvest || !CHARGED.includes(commodity)) return harvest
  const { paidAssessments: _was, ...rest } = harvest
  const found = paidAssessments(quickbooksOnline, harvest, commodity)
  if (!found) return harvest.paidAssessments === undefined ? harvest : rest
  return { ...rest, paidAssessments: found }
}

function stampPaidAssessments(state) {
  for (const commodity of CHARGED) {
    if (state.harvests?.[commodity]) state.harvests[commodity] = withPaidAssessments(state.harvests[commodity], state.quickbooksOnline, commodity)
  }
  return state
}

/** The rule of one Dry Corn or silage line. `assessment` is the Dry Corn pricing rule. */
function lineRule(commodity, { line, assigned, contract, harvest, assessment }) {
  const isDry = commodity === 'dry_corn'
  const state = Checkoff.getActiveState()
  if (!isDry && !CHARGED.includes(commodity)) return none(state)
  const day = require('../harvest-day/figuring.cjs').localDay(line.arrivedAt || '')
  const paid =
    harvest?.paidAssessments?.loads?.[line.ticketNumber] ||
    (harvest?.paidAssessments?.settlements?.length && contract ? paidRule({ byId: new Map(), byTicket: new Map(), settlements: harvest.paidAssessments.settlements }, { ids: [], ticket: '', growerId: contract.growerId, day }) : null) ||
    (assigned?.settledAs === 'paid' ? normalizeRule(assigned.paidAssessment) || OLD : null)
  if (paid && !paid.isOld) return paid
  if (paid) return isDry ? oldDryRule(assessment) : none(state, { old: true })
  return isDry ? currentDryRule(assessment, { ids: [line.loadId, line.ticketNumber], date: day }) : currentSilageRule(commodity, day, contract)
}

/** The Dry Corn rule loads were paid at before rules were saved: the pricing rule of that time. */
function oldDryRule(assessment) {
  const { legacyAssessment } = context().profile
  return settingsRule(legacyAssessment?.dry_corn || assessment, legacyAssessment?.state || '', { old: true })
}

let hmcIndex = { ledger: null, closed: null, index: null }

function indexForHmc({ cass }) {
  const ledger = cass.quickbooksOnline || null
  const closed = cass.closedSeasons || null
  if (hmcIndex.index && hmcIndex.ledger === ledger && hmcIndex.closed === closed) return hmcIndex.index
  const closedLedgers = list(closed).filter((season) => season.commodity === 'hmc').map((season) => ({ posted: {}, postedLoads: season.postedLoads, isClosed: true }))
  hmcIndex = { ledger, closed, index: paymentIndex([...(ledger ? [ledger] : []), ...closedLedgers], 'hmc', ledger?.environment) }
  return hmcIndex.index
}

/** The rule of one High Moisture Corn load. */
function hmcRule(load) {
  const ctx = context()
  if (load) {
    const saved = load.settledAs === 'paid' ? normalizeRule(load.paidAssessment) : null
    if (saved) return saved
    const paid = paidRule(indexForHmc(ctx), { ids: [load.id || load.ticketNumber].filter(Boolean), ticket: load.ticketNumber, growerId: load.growerId, day: text(load.date).slice(0, 10) })
    if (paid && !paid.isOld) return paid
    if (paid || load.settledAs === 'paid') {
      const state = ctx.profile.legacyAssessment?.state || ''
      return { ...oldCatalogRule(state || Checkoff.getActiveState()), state }
    }
  }
  return currentCornRule('hmc', load ? { ids: [load.id, load.ticketNumber], date: text(load.date).slice(0, 10), bushels: hmcBushels(load) } : null)
}

/**
 * The assessment on High Moisture Corn (a negative number), each load at its own
 * rule. `items` is [{ load, bushels }] and `gross()` the value they were bought for.
 */
function hmcAssessment({ items, bushels, gross }) {
  const groups = new Map()
  for (const item of items) {
    // A load still being typed in has no record yet.
    const rule = item.load ? hmcRule(item.load) : currentCornRule('hmc', { ids: [], date: '', bushels: num(item.bushels) })
    const id = `${ruleKey(rule)}|${rule.share ?? 1}`
    const group = groups.get(id) || { rule, bushels: 0 }
    group.bushels += num(item.bushels)
    groups.set(id, group)
  }
  const isOne = groups.size === 1
  let held = 0
  for (const group of groups.values()) {
    const part = isOne ? bushels : group.bushels
    held += amountFor(group.rule, { bushels: part, gross: group.rule.per === 'pct' ? (isOne ? gross() : bushels > 0 ? (gross() * part) / bushels : 0) : 0 })
  }
  return held ? -held : 0
}

/* ---------- the first bushels of a year that are not charged ---------- */

function hmcBushels(load) {
  const { hmcRuleEntryFraction, hmcRuleRejected } = require('./hmcRules.cjs')
  if (hmcRuleRejected(load)) return 0
  return num(load.deliveredTons) * (1 - (hmcRuleEntryFraction(load.testedMoisture ?? load.moisturePct) - 0.155)) * 35.71
}

let feedBook = { key: [], loads: null }

/** Every bushel bought for the company's own feed, in the order it was hauled, with the bushels bought before it that year. */
function ownFeedLoads() {
  const { profile, loads, cass } = context()
  const key = [profile.buyerUse, loads, cass.harvests?.dry_corn, cass.closedSeasons, cass.contracts, cass.pricing?.dry_corn]
  if (feedBook.loads && key.every((value, index) => value === feedBook.key[index])) return feedBook.loads
  const rows = []
  const feeds = (commodity) => useOf(commodity, profile) === 'feeds'
  if (feeds('hmc')) for (const load of list(loads)) rows.push({ commodity: 'hmc', ids: [load.id, load.ticketNumber], date: text(load.date).slice(0, 10), bushels: hmcBushels(load) })
  if (feeds('dry_corn') && cass.harvests?.dry_corn) {
    const M = require('./cassMath.cjs')
    const { lines } = M.presentHarvest({ commodity: 'dry_corn', harvest: cass.harvests.dry_corn, pricing: cass.pricing?.dry_corn, contracts: list(cass.contracts), growers: [], withoutAssessment: true })
    for (const line of lines) rows.push({ commodity: 'dry_corn', ids: [line.loadId, line.ticketNumber], date: M.F.localDay(line.arrivedAt || ''), bushels: num(line.dryCorn?.correctedBushels) })
  }
  for (const season of list(cass.closedSeasons).filter((item) => feeds(item.commodity))) {
    for (const load of require('./paidCorn.cjs').unpackCorn(season.corn)) rows.push({ commodity: 'closed', ids: [], date: text(load.date), bushels: num(load.bushels) })
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || text(a.ids[1]).localeCompare(text(b.ids[1]), undefined, { numeric: true }))
  const years = new Map()
  for (const row of rows) {
    const year = row.date.slice(0, 4)
    row.before = years.get(year) || 0
    years.set(year, row.before + row.bushels)
  }
  feedBook = { key, loads: rows }
  return rows
}

function shareOverAllowance(commodity, load, allowance) {
  const rows = ownFeedLoads()
  const ids = load.ids.map(same).filter(Boolean)
  const saved = rows.find((row) => row.commodity === commodity && row.ids.some((id) => ids.includes(same(id)) && text(id)))
  const day = load.date || require('../harvest-day/figuring.cjs').localDay()
  // A load being typed in comes after everything hauled that year up to its day.
  const before = saved ? saved.before : rows.filter((row) => row.date.slice(0, 4) === day.slice(0, 4) && row.date <= day).reduce((sum, row) => sum + row.bushels, 0)
  const bushels = saved ? saved.bushels : num(load.bushels)
  if (!(bushels > 0)) return before > allowance ? 1 : 0
  return Math.min(1, Math.max(0, (before + bushels - allowance) / bushels))
}

/** Bushels bought for own feed in a calendar year. */
function ownFeedBushels(year) {
  return ownFeedLoads().filter((row) => row.date.startsWith(String(year))).reduce((sum, row) => sum + row.bushels, 0)
}

/* ---------- what the screens say ---------- */

/** The state's entry at the rate this company is charged on new High Moisture Corn loads. */
function companyConfig() {
  const cfg = Checkoff.getStateConfig(Checkoff.getActiveState())
  if (!cfg.hasAssessment) return cfg
  const now = hmcRule(null)
  const hasMixedRates = context().loads.some((load) => {
    const rule = hmcRule(load)
    return rule.per !== now.per || rule.rate !== now.rate || rule.share != null
  })
  const freeBushels = now.use === 'feeds' && cfg.ownFeed?.allowanceBu
  if (freeBushels) {
    const free = freeBushels.toLocaleString('en-US')
    return { ...cfg, isCompanyRate: true, hasMixedRates: true, freeBushels, rateLabel: `$0 on the first ${free} bu a year, then ${cfg.rateLabel}` }
  }
  const isNotHeld = now.per === 'none'
  if (!hasMixedRates && !isNotHeld && now.rate === (now.per === 'pct' ? cfg.ratePct : cfg.ratePerBu)) return cfg
  const rateLabel = isNotHeld ? 'Not held: corn fed to your own livestock' : now.rate === cfg.unansweredRatePerBu ? cfg.unansweredRateLabel : cfg.rateLabel
  return { ...cfg, isCompanyRate: true, hasMixedRates, isNotHeld, rateLabel, ...(now.per === 'bu' ? { ratePerBu: now.rate } : {}) }
}

/** True when the answer changes what is held in this state, so the company is reminded until it answers. */
const needsAnswer = (cfg) => cfg.hasAssessment && cfg.ownFeed?.effect === 'exempt'

/** What the answer for one commodity does: { tone: 'warn' | 'info', text }, or null. */
function useNote(commodity, { state = Checkoff.getActiveState(), profile = context().profile } = {}) {
  const cfg = Checkoff.getStateConfig(state)
  if (!cfg.hasAssessment) return null
  const label = USE_COMMODITIES.find((item) => item.id === commodity)?.label || commodity
  const use = useOf(commodity, profile)
  const feed = cfg.ownFeed
  if (!use) {
    if (!needsAnswer(cfg)) return null
    return { tone: 'warn', text: `Answer this for ${label}. ${cfg.name} charges a different amount when you feed the corn to your own livestock. Until you answer, ${cfg.unansweredRateLabel || cfg.rateLabel} is held.` }
  }
  if (use === 'resells') return { tone: 'info', text: `${cfg.rateLabel} is held on ${label}.` }
  if (feed?.effect === 'ask') return { tone: 'info', text: `${cfg.rateLabel} is still held. Ask the ${cfg.councilName || 'state board'} whether you must hold it on corn you feed to your own livestock. ${feed.note} (${feed.citation})` }
  if (feed?.effect !== 'exempt') return { tone: 'info', text: `${cfg.rateLabel} is held on ${label}. No exemption for your own feed is on file for ${cfg.name}.` }
  if (use === 'both') return { tone: 'info', text: `${cfg.rateLabel} is held on every load of ${label}, because the app cannot tell which loads you feed. Ask the ${cfg.councilName} about the part you feed.` }
  return { tone: feed.growerPays || feed.allowanceBu ? 'warn' : 'info', text: `${feed.note} (${feed.citation})` }
}

/** Commodities still waiting for an answer that changes what is held. */
function unanswered(profile = context().profile, state = Checkoff.getActiveState()) {
  return needsAnswer(Checkoff.getStateConfig(state)) ? USE_COMMODITIES.filter((item) => !useOf(item.id, profile)) : []
}

/** What to tell a company whose Dry Corn rate was typed in, or ''. */
function customRateNote(assessment, state = Checkoff.getActiveState()) {
  if (isStateRate(assessment, state)) return ''
  const cfg = Checkoff.getStateConfig(state)
  const rule = settingsRule(assessment, state)
  const typed = rule.per === 'none' ? 'turned off' : rule.per === 'pct' ? `${Checkoff.formatPct(rule.rate)} of value` : `${Checkoff.formatPerBu(rule.rate)} / bu`
  const listed = cfg.hasAssessment ? `The ${cfg.name} rate on file is ${cfg.rateLabel}` : `No assessment is on file for ${cfg.name}`
  return `Your Dry Corn assessment is ${rule.per === 'none' ? typed : `set to ${typed}`}, which someone set by hand, so it was not changed. ${listed}. Check it in Dry Corn Pricing rules.`
}

/* ---------- paid before rules were saved ---------- */

/**
 * What to keep on the company profile before the state or the Dry Corn rate is
 * changed, so loads paid before rules were saved stay at their old rate. Null
 * when it is already kept or there is nothing to keep it for.
 */
function legacyToKeep({ profile, loads, cass }) {
  if (profile?.legacyAssessment) return null
  const { normalizeSettings } = require('./dryCorn.cjs')
  const online = cass?.quickbooksOnline || {}
  const isBare = (record) => (list(record?.payments).length ? record.payments : [record]).some((payment) => !payment?.assessment)
  const has =
    list(loads).some((load) => load.settledAs === 'paid' && !load.paidAssessment) ||
    Object.values(cass?.harvests?.dry_corn?.assign || {}).some((item) => item?.settledAs === 'paid' && !item.paidAssessment) ||
    Object.values(online.postedLoads || {}).some(isBare) ||
    Object.values(online.posted || {}).some((record) => (list(record?.transactions).length ? record.transactions : [record]).some((tx) => !tx?.loadIds)) ||
    list(cass?.closedSeasons).length > 0
  if (!has) return null
  return { state: Checkoff.normalizeStateCode(profile?.state), dry_corn: normalizeSettings(cass?.pricing?.dry_corn?.dryCorn).assessment }
}

/**
 * The rule a paid row goes on the state's form at. Rows from before rules were
 * saved are at the state's old rate, so a filed month keeps its total.
 */
function reportRule(rule, state) {
  if (rule && !rule.old && !rule.isOld) return { ...rule, state: rule.state || state }
  return oldCatalogRule(rule?.state || context().profile.legacyAssessment?.state || state)
}

module.exports = {
  USES,
  USE_COMMODITIES,
  SORGHUM_NOTE,
  OLD,
  bindContext,
  useOf,
  isStateRate,
  currentCornRule,
  currentDryRule,
  normalizeRule,
  chargedUnits,
  amountFor,
  savedRule,
  ruleKey,
  withRule,
  withPaidAssessments,
  stampPaidAssessments,
  lineRule,
  hmcRule,
  hmcAssessment,
  ownFeedBushels,
  companyConfig,
  useNote,
  unanswered,
  customRateNote,
  legacyToKeep,
  reportRule,
}
