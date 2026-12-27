/**
 * Board prices locked on the day a High Moisture Corn contract is signed.
 *
 * The rule: the day the contract is signed is the day the prices are locked,
 * for every pricing month that has a price. From then on the contract is priced
 * only from the lock.
 *
 * contract.priceLock is the source of truth:
 *   { v, rev, status: 'open' | 'signed', inferred, signedOn, seasonYear, updatedAt,
 *     months:  { ZCZ26: { price, source, provider, quotedAt, lockedAt } },
 *     average: { price, source, lockedAt } | null,   the average typed from the paper
 *     rows:    { trancheId: { option, price, source, lockedAt } },
 *     lightLimit: 54 | 52,   Exhibit B's light corn limit on the signed paper; none means 52
 *     history: [{ at, what, from, to, reason }] }
 *
 * tranche.cmePrice is worked out from it, so every settlement, calendar, export
 * and report that already reads cmePrice follows the lock. A price that is not
 * known is $0, which every one of them already holds as UNPRICED.
 *
 * `rows` is only for older contracts where two pricing rows used the same month
 * at different prices: each keeps the price it already had.
 *
 * Pure functions: `now` is passed in, nothing here reads the store.
 */

'use strict'

const rfvMath = require('./rfvMath.cjs')
const R = require('./hmcRules.cjs')

const VERSION = 1
/** Weekends and holidays have no trading, so the last market day can be this many days back. */
const MAX_MARKET_AGE_DAYS = 4
const MONTH_OPTIONS = ['opt1_sept_2026', 'opt2_dec_2026', 'opt3_mar_2027', 'opt4_may_2027', 'opt5_jul_2027']
const AVERAGE = 'average'
const SET_OFFER = 'opt7_set_offer'
/** Contracts printed from this day on say 54 lb/bu in Exhibit B; older paper says 52. */
const LIGHT_54_FROM = '2026-12-25'

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function round4(value) {
  return Math.round((num(value) + Number.EPSILON) * 1e4) / 1e4
}

function localDay(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function isDay(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`))
}

function openLock() {
  return { v: VERSION, rev: 0, status: 'open' }
}

function isSigned(contract) {
  return Boolean(contract && contract.priceLock && contract.priceLock.status === 'signed')
}

function isAverage(tranche) {
  return Boolean(tranche && tranche.option === 'opt6_average')
}

function isBoardPriced(tranche) {
  return Boolean(tranche && tranche.option !== SET_OFFER)
}

/**
 * A contract with no harvest year takes its season from today's date or a payout
 * date, and both move. A signed one keeps the season it was signed in.
 */
function inSeason(contract) {
  const year = isSigned(contract) && !contract.harvestYear ? contract.priceLock.seasonYear : 0
  return year ? { ...contract, harvestYear: String(year) } : contract
}

/** The five board months of a contract's harvest year, September to July. */
function monthSpecs(contract, now = new Date()) {
  const dated = inSeason(contract)
  return MONTH_OPTIONS.map((option) => ({ ...rfvMath.cornContractForTranche(dated, { option }, { now }), option }))
}

/** Mean of the five months to a hundredth of a cent, or 0 when any month has no price. */
function averageOf(prices) {
  if (prices.length !== MONTH_OPTIONS.length || !prices.every((price) => num(price) > 0)) return 0
  return round4(prices.reduce((sum, price) => sum + num(price), 0) / prices.length)
}

/** The locked price of one pricing row: { price, key, source, lockedAt, provider, symbol }. `price` is 0 when it is not known. */
function lockedFor(contract, tranche, now = new Date()) {
  const lock = contract.priceLock
  const row = lock.rows && lock.rows[tranche.id]
  if (row && row.option === tranche.option && num(row.price) > 0) return { ...row, key: `row:${tranche.id}` }
  if (isAverage(tranche)) {
    if (lock.average && num(lock.average.price) > 0) return { ...lock.average, key: AVERAGE }
    const months = monthSpecs(contract, now).map((spec) => (lock.months || {})[spec.symbol])
    const price = averageOf(months.map((month) => month && month.price))
    return price > 0
      ? { price, key: AVERAGE, source: 'months', provider: 'Average of the five locked months', lockedAt: months.map((month) => month.lockedAt || '').sort().pop() }
      : { price: 0, key: AVERAGE }
  }
  const spec = rfvMath.cornContractForTranche(inSeason(contract), tranche, { now })
  if (!spec) return { price: 0, key: '' }
  const month = (lock.months || {})[spec.symbol]
  return month && num(month.price) > 0 ? { ...month, key: spec.symbol, symbol: spec.symbol } : { price: 0, key: spec.symbol, symbol: spec.symbol }
}

/** Keys (a month symbol, 'average') the contract prices from but has no locked price for. */
function missingKeys(contract, now = new Date()) {
  if (!isSigned(contract)) return []
  const keys = (contract.tranches || []).filter(isBoardPriced).map((tranche) => lockedFor(contract, tranche, now)).filter((locked) => !(locked.price > 0) && locked.key)
  return [...new Set(keys.map((locked) => locked.key))]
}

function describeKey(contract, key, now = new Date()) {
  if (key === AVERAGE) return 'Average Sept–July'
  if (String(key).startsWith('row:')) {
    const tranche = (contract.tranches || []).find((item) => `row:${item.id}` === key)
    return tranche ? `${tranche.label || 'Pricing row'} (its own price)` : 'Pricing row'
  }
  const spec = monthSpecs(contract, now).find((item) => item.symbol === key)
  return spec ? `${spec.monthName} ${spec.year}` : key
}

/**
 * The contract with every pricing row carrying its locked price. The same object
 * comes back when nothing changes. cmeSource is 'manual' because that is what an
 * older version of the app on another station already leaves alone.
 */
function applyLock(contract, now = new Date()) {
  if (!isSigned(contract)) return contract
  let changed = false
  const tranches = (contract.tranches || []).map((tranche) => {
    if (!isBoardPriced(tranche)) return tranche
    const locked = lockedFor(contract, tranche, now)
    const next = {
      cmePrice: num(locked.price),
      cmeSource: 'manual',
      cmeSymbol: locked.symbol || '',
      cmeUpdatedAt: locked.lockedAt || '',
      cmeProvider: locked.provider || '',
      cmeStale: false,
      cmeError: '',
    }
    if (Object.keys(next).every((key) => (tranche[key] ?? (key === 'cmeStale' ? false : '')) === next[key])) return tranche
    changed = true
    return { ...tranche, ...next }
  })
  return changed ? { ...contract, tranches } : contract
}

/** The light corn limit printed on a contract signed that day. */
function lightLimitOn(signedOn) {
  return isDay(signedOn) && signedOn >= LIGHT_54_FROM ? 54 : 52
}

function withLock(contract, patch, now) {
  const lock = contract.priceLock || openLock()
  return applyLock({ ...contract, priceLock: { ...lock, ...patch, v: VERSION, rev: num(lock.rev) + 1, updatedAt: now.toISOString() } }, now)
}

/**
 * Why a board quote cannot be locked as that day's price, or '' when it can.
 * It has to be fetched today and be from the current market day.
 */
function quoteProblem(quote, now = new Date()) {
  if (!quote || !(num(quote.pricePerBu) > 0)) return 'not on the board'
  if (quote.stale) return 'the board price is old'
  const fetched = new Date(quote.fetchedAt || '')
  if (Number.isNaN(fetched.getTime()) || localDay(fetched) !== localDay(now)) return 'the board price is not from today'
  const market = Date.parse(quote.marketTimestamp || '')
  if (Number.isFinite(market) && now.getTime() - market > MAX_MARKET_AGE_DAYS * 86400000) return 'the board has not traded lately'
  return ''
}

/**
 * Mark a contract signed.
 *   signedOn  'YYYY-MM-DD'; today or earlier
 *   quotes    { symbol: quote } fetched just now; only used when signedOn is today
 *   paper     { symbol | 'average': price } typed from the signed paper; wins over the board
 *   usePaper  the paper was printed with other prices, so the board is not used
 *   lightLimit  52 or 54, the light corn limit on the paper; worked out from signedOn when left out
 * Months with no usable price are left out, and are asked for when the contract
 * prices from them. A price is never filled in for another day.
 */
function signContract(contract, { signedOn, quotes = {}, paper = {}, usePaper = false, lightLimit, now = new Date() } = {}) {
  if (isSigned(contract)) throw new Error('This contract is already signed.')
  if (!isDay(signedOn)) throw new Error('Enter the date the contract was signed.')
  const today = localDay(now)
  if (signedOn > today) throw new Error('The signing date cannot be in the future.')
  const lockedAt = now.toISOString()
  const months = {}
  let average = null
  if (signedOn === today && !usePaper) {
    for (const spec of monthSpecs(contract, now)) {
      const quote = quotes[spec.symbol]
      if (quoteProblem(quote, now)) continue
      months[spec.symbol] = {
        price: num(quote.pricePerBu),
        source: 'board',
        provider: quote.providerLabel || quote.provider || 'CME board',
        quotedAt: quote.marketTimestamp || quote.fetchedAt,
        lockedAt,
      }
    }
  }
  for (const [key, value] of Object.entries(paper)) {
    if (!(num(value) > 0)) continue
    const entry = { price: num(value), source: 'paper', provider: 'Signed paper', lockedAt }
    if (key === AVERAGE) average = entry
    else months[key] = entry
  }
  const history = [...((contract.priceLock && contract.priceLock.history) || []), { at: lockedAt, what: 'Marked signed', from: null, to: null, reason: `Signed ${signedOn}` }]
  return withLock(contract, { status: 'signed', inferred: false, signedOn, lightLimit: [52, 54].includes(Number(lightLimit)) ? Number(lightLimit) : lightLimitOn(signedOn), seasonYear: rfvMath.deriveTrancheSeasonYear(contract, null, { now }), months, average, rows: {}, history }, now)
}

/** Enter a price from the signed paper where nothing is locked yet. */
function enterPaperPrice(contract, key, price, now = new Date()) {
  if (!isSigned(contract)) throw new Error('Mark the contract signed first.')
  if (!(num(price) > 0)) throw new Error('Enter the price printed on the signed paper.')
  const lock = contract.priceLock
  if (key === AVERAGE ? lock.average : (lock.months || {})[key]) throw new Error('That price is already locked.')
  return putPrice(contract, key, num(price), { what: 'Entered from the signed paper', from: null, reason: '' }, now)
}

function putPrice(contract, key, price, note, now) {
  const lock = contract.priceLock
  const lockedAt = now.toISOString()
  const entry = note.from ? { price, source: 'edited', provider: 'Changed by admin', lockedAt } : { price, source: 'paper', provider: 'Signed paper', lockedAt }
  const patch = { history: [...(lock.history || []), { at: lockedAt, key, to: price, ...note }] }
  if (key === AVERAGE) patch.average = entry
  else if (String(key).startsWith('row:')) patch.rows = { ...lock.rows, [key.slice(4)]: { ...lock.rows[key.slice(4)], ...entry } }
  else patch.months = { ...lock.months, [key]: entry }
  return withLock(contract, patch, now)
}

function currentPrice(contract, key, now) {
  const lock = contract.priceLock
  if (String(key).startsWith('row:')) return num((lock.rows || {})[key.slice(4)] && lock.rows[key.slice(4)].price)
  if (key === AVERAGE) return lockedFor({ ...contract, priceLock: { ...lock, rows: {} } }, { id: '', option: 'opt6_average' }, now).price
  return num((lock.months || {})[key] && lock.months[key].price)
}

/** Change a locked price: admin only, with a reason, keeping the old price and the date. */
function changeLockedPrice(contract, { key, price, reason, admin, now = new Date() }) {
  if (!isSigned(contract)) throw new Error('This contract has no locked prices.')
  if (!admin) throw new Error('Unlock admin to change a locked price.')
  if (!String(reason || '').trim()) throw new Error('Enter the reason for the change.')
  if (!(num(price) > 0)) throw new Error('Enter the new price.')
  const from = currentPrice(contract, key, now)
  if (!(from > 0)) throw new Error('That month has no locked price to change.')
  if (from === num(price)) throw new Error('That is already the locked price.')
  return putPrice(contract, key, num(price), { what: 'Locked price changed', from, reason: String(reason).trim() }, now)
}

/** Correct the light corn limit when the signed paper says something else: admin only, with a reason. */
function changeLightLimit(contract, { reason, admin, now = new Date() }) {
  if (!isSigned(contract)) throw new Error('Mark the contract signed first.')
  if (!admin) throw new Error('Unlock admin to change the light corn limit.')
  if (!String(reason || '').trim()) throw new Error('Enter the reason for the change.')
  const from = R.hmcRuleLightLimit(contract)
  const to = from === 54 ? 52 : 54
  const history = [...(contract.priceLock.history || []), { at: now.toISOString(), what: `Light corn limit changed from ${from} to ${to} lb/bu`, from: null, to: null, reason: String(reason).trim() }]
  return withLock(contract, { lightLimit: to, history }, now)
}

/**
 * Take back "signed". Admin only with a reason, unless the app only worked out
 * from old data that the contract was signed and nobody has touched it since.
 */
function unsignContract(contract, { reason, admin, now = new Date() } = {}) {
  if (!isSigned(contract)) return contract
  const lock = contract.priceLock
  const free = lock.inferred && !num(lock.rev)
  if (!free && !admin) throw new Error('Unlock admin to undo the signing.')
  if (!free && !String(reason || '').trim()) throw new Error('Enter the reason for the change.')
  const at = now.toISOString()
  const old = Object.entries(lock.months || {}).map(([symbol, month]) => ({ at, what: 'Lock removed', key: symbol, from: month.price, to: null, reason: String(reason || 'Not signed yet').trim() }))
  if (lock.average) old.push({ at, what: 'Lock removed', key: AVERAGE, from: lock.average.price, to: null, reason: String(reason || 'Not signed yet').trim() })
  const tranches = (contract.tranches || []).map((tranche) =>
    // A price nobody locked goes back to following the board; a price kept from before stays as typed.
    isBoardPriced(tranche) && !(free && num(tranche.cmePrice) > 0) ? { ...tranche, cmePrice: 0, cmeSource: undefined, cmeSymbol: '', cmeUpdatedAt: '', cmeProvider: '' } : tranche,
  )
  return {
    ...contract,
    tranches,
    priceLock: {
      v: VERSION,
      rev: num(lock.rev) + 1,
      status: 'open',
      updatedAt: at,
      history: [...(lock.history || []), ...(old.length ? old : [{ at, what: 'Marked not signed', from: null, to: null, reason: String(reason || 'Not signed yet').trim() }])],
    },
  }
}

/**
 * First look at a contract from before price locks. There was no "signed" mark,
 * so a contract date on the grower, or loads on the contract, is taken as signed.
 * A price somebody typed or locked is kept. A price that only followed the board
 * is not a signing-day price, so it is not kept: the paper price is asked for.
 */
function adoptContract(contract, { grower, loads = [], now = new Date() } = {}) {
  if (contract.priceLock) return contract
  const date = contract.contractDate || (grower && grower.contractDate) || ''
  if (!date && !loads.some((load) => load && load.contractId === contract.id)) return { ...contract, priceLock: openLock() }
  const lockedAt = now.toISOString()
  const months = {}
  const rows = {}
  let average = null
  const kept = new Map()
  for (const tranche of (contract.tranches || []).filter(isBoardPriced)) {
    if (tranche.cmeSource === 'auto' || !(num(tranche.cmePrice) > 0)) continue
    const spec = isAverage(tranche) ? null : rfvMath.cornContractForTranche(contract, tranche, { now })
    const key = spec ? spec.symbol : AVERAGE
    kept.set(key, [...(kept.get(key) || []), tranche])
  }
  for (const [key, list] of kept) {
    const entry = (tranche) => ({ price: num(tranche.cmePrice), source: 'kept', provider: 'Already on the contract', lockedAt })
    if (new Set(list.map((tranche) => num(tranche.cmePrice))).size > 1) for (const tranche of list) rows[tranche.id] = { ...entry(tranche), option: tranche.option }
    else if (key === AVERAGE) average = entry(list[0])
    else months[key] = entry(list[0])
  }
  return applyLock(
    { ...contract, priceLock: { v: VERSION, rev: 0, status: 'signed', inferred: true, signedOn: isDay(date) ? date : '', lightLimit: lightLimitOn(date), seasonYear: rfvMath.deriveTrancheSeasonYear(contract, null, { now }), updatedAt: lockedAt, months, average, rows, history: [] } },
    now,
  )
}

/**
 * Which of two copies of a contract's lock stands. The later edit wins. Two
 * stations that edited at the same time agree on the earlier one, so both end
 * up with the same prices whatever order they sync in.
 */
function newerLock(a, b) {
  if (!a || !b) return a || b
  if (num(a.rev) !== num(b.rev)) return num(a.rev) > num(b.rev) ? a : b
  const order = (lock) => `${lock.status === 'signed' ? 0 : 1}|${lock.updatedAt || ''}|${JSON.stringify(lock)}`
  return order(a) <= order(b) ? a : b
}

function paidPricing(contract) {
  return ((contract && contract.tranches) || []).map((tranche) => ({
    id: tranche.id,
    option: tranche.option,
    label: tranche.label,
    cmePrice: num(tranche.cmePrice),
    basis: num(tranche.basis),
    setPricePerBu: num(tranche.setPricePerBu),
    percentOfTons: num(tranche.percentOfTons),
    payoutDueDate: tranche.payoutDueDate,
    ...(num(tranche.infoPremium) > 0 ? { infoPremium: num(tranche.infoPremium) } : {}),
  }))
}

/** Every pricing option carries the information premium only while the form is ticked as returned and its recorded return/sign-off date is on or before April 15 of the contract's season year. */
function applyInfoPremium(contract) {
  const rate = contract.infoPremiumAddon === true && R.hmcRuleInfoPremiumDue(contract.infoPremiumReturnedOn, contract.harvestYear) ? R.hmcRuleInfoPremiumRate() : 0
  if (!Array.isArray(contract.tranches) || contract.tranches.every((tranche) => !tranche || num(tranche.infoPremium) === rate)) return contract
  return {
    ...contract,
    tranches: contract.tranches.map((tranche) => {
      if (!tranche) return tranche
      const { infoPremium: _old, ...rest } = tranche
      return rate ? { ...rest, infoPremium: rate } : rest
    }),
  }
}

/**
 * Bring contracts and loads in line with the locks after anything changed them:
 * opening the app, an edit, a CME refresh, sync, an import or a restore.
 *   known   locks seen before, by contract id; a lock is never lost to older data
 * Returns the same arrays when nothing has to change, plus the locks to remember.
 */
function reconcile({ contracts, loads, growers, known = {}, now = new Date() }) {
  const list = contracts || []
  const byGrower = new Map((growers || []).map((grower) => [grower.id, grower]))
  const locks = { ...known }
  let contractsChanged = false
  let locksChanged = false
  const nextContracts = list.map((contract) => {
    if (!contract || !contract.id) return contract
    const lock = newerLock(contract.priceLock, known[contract.id])
    let next = lock && lock !== contract.priceLock && JSON.stringify(lock) !== JSON.stringify(contract.priceLock) ? { ...contract, priceLock: lock } : contract
    next = next.priceLock ? applyLock(next, now) : adoptContract(next, { grower: byGrower.get(next.growerId), loads, now })
    next = applyInfoPremium(next)
    // Only a lock somebody made, or a price kept, has to outlive the contract it is on.
    if (next.priceLock !== known[next.id] && (isSigned(next) || num(next.priceLock.rev) > 0)) {
      locks[next.id] = next.priceLock
      locksChanged = true
    }
    if (next !== contract) contractsChanged = true
    return next
  })
  const before = new Map(list.filter(Boolean).map((contract) => [contract.id, contract]))
  let loadsChanged = false
  const nextLoads = (loads || []).map((load) => {
    if (!load || load.settledAs !== 'paid' || load.paidPricing) return load
    const contract = before.get(load.contractId)
    if (!R.hmcRuleContractPriced(contract)) return load
    loadsChanged = true
    return { ...load, paidPricing: paidPricing(contract) }
  })
  return { contracts: contractsChanged ? nextContracts : contracts, loads: loadsChanged ? nextLoads : loads, locks: locksChanged ? locks : known }
}

/** An option's payout date for this contract's harvest year. The defaults are written for 2026. */
function dueDateFor(contract, defaultDue, now = new Date()) {
  const match = /^(\d{4})(-\d{2}-\d{2})$/.exec(String(defaultDue || ''))
  if (!match) return defaultDue || ''
  const year = rfvMath.deriveTrancheSeasonYear(inSeason(contract), null, { now })
  return `${Number(match[1]) + (num(year) || 2026) - 2026}${match[2]}`
}

/** A board price as it is printed: three decimals, or four when the board has them. */
function priceText(value) {
  const n = num(value)
  if (!(n > 0)) return ''
  const four = n.toFixed(4)
  return four.endsWith('0') ? four.slice(0, -1) : four
}

/**
 * The contract the way the printed copy needs it. Each board row gets `cmeText`;
 * a signed contract also gets a `boardOnly` row for the locked months it does not
 * price from, so the paper lists every price that was locked.
 */
function printContract(contract, now = new Date()) {
  if (!contract) return contract
  const signed = isSigned(contract)
  // Exhibit A prints the option's own price; the information premium has its own form on the paper.
  const tranches = (contract.tranches || []).map(({ infoPremium: _premium, ...tranche }) => {
    if (!isBoardPriced(tranche)) return tranche
    const text = priceText(tranche.cmePrice)
    return { ...tranche, cmeText: text && !signed ? `${text} (not locked)` : text, noPrice: !text }
  })
  if (signed) {
    for (const spec of monthSpecs(contract, now)) {
      const month = (contract.priceLock.months || {})[spec.symbol]
      if (month && num(month.price) > 0 && !tranches.some((tranche) => tranche.option === spec.option)) {
        tranches.push({ id: `print-${spec.symbol}`, option: spec.option, percentOfTons: 0, boardOnly: true, cmeText: priceText(month.price) })
      }
    }
  }
  return { ...contract, tranches }
}

/** What the printed contract is filled from: a signed contract carries its own signing date. */
function printParts(grower, contract) {
  const signedOn = isSigned(contract) ? contract.priceLock.signedOn : ''
  return [signedOn ? { ...grower, contractDate: signedOn } : grower, printContract(contract)]
}

module.exports = {
  AVERAGE,
  MONTH_OPTIONS,
  localDay,
  openLock,
  isSigned,
  monthSpecs,
  averageOf,
  lockedFor,
  missingKeys,
  describeKey,
  applyLock,
  quoteProblem,
  signContract,
  enterPaperPrice,
  changeLockedPrice,
  lightLimitOn,
  changeLightLimit,
  unsignContract,
  adoptContract,
  newerLock,
  paidPricing,
  reconcile,
  dueDateFor,
  priceText,
  printContract,
  printParts,
}
