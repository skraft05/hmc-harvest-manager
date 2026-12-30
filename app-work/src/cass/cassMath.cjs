/**
 * CASS (corn, alfalfa, sorghum, small grains silage) figuring shared by the
 * screens and the Electron tests.
 *
 * Grower pay = pay tons × the contract price (or the commodity default).
 * Chopping, trucking, and fuel are what the chopper and hauler are paid.
 * Trucking on "adjusted ton + miles" = pay tons × $/adjusted ton + miles × $/mile.
 * Packing, cover, inoculant, and labour are the dairy's own PGCIL costs.
 * A moisture reading over the cap is a harvest stop; the load is still paid.
 */

'use strict'

const F = require('../harvest-day/figuring.cjs')
const forms = require('./contractForms.cjs')
const R = require('./hmcRules.cjs')
const HmcSettled = require('./hmcSettled.cjs')
const Rules = require('./assessmentRules.cjs')
const DC = require('./dryCorn.cjs')
const DS = require('./dryCornSamples.cjs')
const Alloc = require('./dryCornAlloc.cjs')
const Moist = require('./inhouseMoisture.cjs')
const Held = require('./heldLoads.cjs')
const Split = require('./chopperSplit.cjs')
const { COMMODITIES } = require('./commodities.cjs')

const CASS_IDS = COMMODITIES.filter((c) => c.cass).map((c) => c.id)

/**
 * Dry Corn keeps its loads, contracts, and pricing in the CASS book, but it is
 * worked on the Harvest Day screen. The CASS pickers, dashboard, export, and
 * printed statement list only these. Dairy Analytics lists every commodity.
 */
const HARVEST_DAY_IDS = COMMODITIES.filter((c) => c.cass && c.opens?.screen === 'harvest').map((c) => c.id)
const CASS_SCREEN_IDS = CASS_IDS.filter((id) => !HARVEST_DAY_IDS.includes(id))
const CASS_SCREEN_COMMODITIES = COMMODITIES.filter((c) => !HARVEST_DAY_IDS.includes(c.id))

function commodityLabel(id) {
  if (id === 'all') return 'All commodities'
  const hit = COMMODITIES.find((c) => c.id === id)
  return hit ? hit.label : String(id || '')
}

function isCass(id) {
  return CASS_IDS.includes(id)
}

/** Dry corn is paid on corrected bushels like HMC, not on pay tons like silage. */
function isDryCorn(id) {
  return id === 'dry_corn'
}

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function money(value) {
  return Math.round(num(value) * 100) / 100
}

function cuttingPrices(src) {
  const rows = {}
  for (const cutting of forms.CUTTINGS) rows[cutting.id] = num(src?.cuttings?.[cutting.id])
  return rows
}

function defaultPricing(commodity) {
  const rule = F.contractRule(commodity) || {}
  const pricing = {
    growerPerPayTon: 0,
    payTargetDmPct: rule.payTargetDmPct || 30,
    maxMoisturePct: rule.maxMoisturePct || 68,
    includedMiles: commodity === 'small_grains_silage' || commodity === 'corn_silage' ? 80 : 0,
    extraMileDeductPerTon: commodity === 'small_grains_silage' || commodity === 'corn_silage' ? 0.15 : 0,
    infoPremiumPerPayTon: commodity === 'corn_silage' ? 0.5 : 0,
    defaultChopperId: '',
    defaultTruckingCompanyId: '',
    privatePacker: false,
    inhouseRangeHours: Moist.DEFAULT_RANGE_HOURS,
  }
  if (commodity === 'alfalfa_silage') pricing.cuttings = cuttingPrices()
  if (isDryCorn(commodity)) {
    pricing.dryCorn = DC.defaultSettings()
    pricing.maxMoisturePct = pricing.dryCorn.maxMoisturePct
  }
  return pricing
}

function normalizePricing(commodity, input) {
  const base = defaultPricing(commodity)
  const src = input || {}
  const pricing = {
    growerPerPayTon: num(src.growerPerPayTon ?? base.growerPerPayTon),
    payTargetDmPct: num(src.payTargetDmPct) > 0 ? num(src.payTargetDmPct) : base.payTargetDmPct,
    maxMoisturePct: num(src.maxMoisturePct) > 0 ? num(src.maxMoisturePct) : base.maxMoisturePct,
    includedMiles: src.includedMiles == null ? base.includedMiles : num(src.includedMiles),
    extraMileDeductPerTon: src.extraMileDeductPerTon == null ? base.extraMileDeductPerTon : num(src.extraMileDeductPerTon),
    infoPremiumPerPayTon: src.infoPremiumPerPayTon == null ? base.infoPremiumPerPayTon : Math.max(0, num(src.infoPremiumPerPayTon)),
    defaultChopperId: String(src.defaultChopperId || ''),
    defaultTruckingCompanyId: String(src.defaultTruckingCompanyId || ''),
    privatePacker: src.privatePacker === true,
    inhouseRangeHours: Moist.normalizeRangeHours(src.inhouseRangeHours),
  }
  if (commodity === 'alfalfa_silage') pricing.cuttings = cuttingPrices(src)
  if (isDryCorn(commodity)) {
    pricing.dryCorn = DC.normalizeSettings(src.dryCorn)
    pricing.maxMoisturePct = pricing.dryCorn.maxMoisturePct
  }
  return pricing
}

function alfalfaCutting(assigned, contract) {
  const chosen = String(assigned?.cutting || '')
  if (forms.CUTTINGS.some((cutting) => cutting.id === chosen)) return chosen
  const selected = forms.selectedCuttingIds(contract)
  return selected.length === 1 ? selected[0] : ''
}

/** Moisture typed on a dry corn load, else the matched sample's moisture. Percent, or null when neither is known. */
function typedMoisture(load, sample) {
  const typed = load && load.moisturePct
  if (typed !== '' && typed != null && Number.isFinite(Number(typed)) && Number(typed) > 0) return Number(typed)
  const lab = sample && sample.moisturePct
  if (lab !== '' && lab != null && Number.isFinite(Number(lab)) && Number(lab) > 0) return Number(lab)
  return null
}

/**
 * Dry corn price: the contract's $ / bu, else the Pricing Rules default. Turning a
 * contract off only stops new loads going to it; the loads on it keep its price.
 */
function dryCornRate(contract, pricing) {
  if (contract && contract.live !== false && num(contract.pricePerBu) > 0) return { rate: num(contract.pricePerBu), source: 'contract' }
  return { rate: num(pricing.dryCorn?.defaultPricePerBu), source: 'pricing' }
}

/** A new contract starts as a blank template. It counts once a file is imported onto it or a price is typed on it. */
function contractIsLive(contract) {
  if (!contract || contract.active === false) return false
  return contract.live !== false || hasPayTonPrice(contract)
}

function hasPayTonPrice(contract) {
  return num(contract.pricePerPayTon) > 0 || Object.values(forms.contractCuttings(contract)).some((row) => row.on && num(row.price) > 0)
}

/**
 * A live customer contract replaces the starting contract's basis only for the numbers it names.
 * Haylage and small grains growers are always paid on the 12% moisture basis, whatever a paper was read as.
 */
function contractTerms(pricing, contract) {
  if (!contractIsLive(contract)) return pricing
  const next = { ...pricing }
  if (!forms.isHay(contract.commodity) && num(contract.payTargetDmPct) > 0) next.payTargetDmPct = num(contract.payTargetDmPct)
  if (num(contract.maxMoisturePct) > 0) next.maxMoisturePct = num(contract.maxMoisturePct)
  return next
}

/** The contract's own prices come first: its price for the cutting, then its agreed price. Pricing Rules fill in only what it leaves out. */
function growerRate(contract, pricing, cutting) {
  if (contractIsLive(contract)) {
    const row = forms.cuttingRecord(cutting ? contract.cuttings?.[cutting] : null)
    if (num(row.price) > 0) return { rate: num(row.price), source: 'contract_cutting' }
    if (num(contract.pricePerPayTon) > 0) return { rate: num(contract.pricePerPayTon), source: 'contract' }
    if (cutting && num(pricing.cuttings?.[cutting]) > 0) return { rate: num(pricing.cuttings[cutting]), source: 'pricing_cutting' }
  }
  return { rate: num(pricing.growerPerPayTon), source: 'pricing' }
}

/**
 * A load paid in full keeps the price it was paid at (harvest.paid, worked out in
 * paidSilage.cjs). A load waiting for a contract has no price, not the default one.
 */
function silageRate({ paid, contractProblem, contract, terms, cutting }) {
  if (paid) return { rate: paid.rate, source: 'paid' }
  if (contractProblem) return { rate: 0, source: '' }
  return growerRate(contract, terms, cutting)
}

/** The payments on a load when they cover it at the price they were made at, within rounding. `deduct` is all that came off the check. */
function paidInFull(paid, deduct) {
  return paid && paid.net >= paid.tons * paid.rate - deduct - 0.05 ? paid : null
}

function samePayTons(paidTons, tons) {
  return tons != null && Math.abs(num(paidTons) - num(tons)) < 0.005
}

/** Optional step recorder for Audit all. Set only while presentHarvest runs with ctx.trace. */
let tracer = null

function note(ticket, key, data) {
  if (tracer) tracer(String(ticket || ''), key, data)
}

function acreBasis(cutting, field, contract, customer) {
  if (!cutting) return { pool: '', acres: null }
  const listed = (contract?.fields || []).filter((item) => num(item.acresByCutting?.[cutting]) > 0)
  const named = listed.find((item) => F.namesMatch(item.name, field?.name) || F.namesMatch(item.name, customer))
  const chosen = named || (listed.length === 1 ? listed[0] : null)
  if (chosen) return { pool: 'field', acres: num(chosen.acresByCutting[cutting]) }
  if (listed.length) return { pool: 'field', acres: null }
  const contracted = num(forms.cuttingRecord(contract?.cuttings?.[cutting]).acres)
  if (contracted > 0) return { pool: 'contract', acres: contracted }
  return { pool: 'field', acres: null }
}

function yearOf(load) {
  return F.localDay(load?.arrivedAt || '').slice(0, 4)
}

function payTons(wetTons, dryMatterPct, commodity, pricing) {
  return F.payTonsFor(wetTons, dryMatterPct, commodity, pricing?.payTargetDmPct)
}

function moistureStatus(moisturePct, pricing) {
  if (moisturePct == null || !Number.isFinite(Number(moisturePct))) return 'missing'
  return Number(moisturePct) > num(pricing.maxMoisturePct) ? 'refused' : 'accepted'
}

/**
 * Silage mileage deduct: $ / wet ton / mile past the included miles (80) comes off the
 * grower check, and only when the field is more than the included miles from the
 * company's home location. At or under that distance there is no deduct, whatever the
 * delivery miles are. With no home distance on the field the deduct is figured on the
 * delivery miles as before (Audit all flags the missing distance).
 */
function mileageDeduct(wetTons, miles, pricing, homeMiles) {
  const included = num(pricing?.includedMiles)
  const rate = num(pricing?.extraMileDeductPerTon)
  const extra = Math.max(0, num(miles) - included)
  if (!(rate > 0) || !(extra > 0) || !(num(wetTons) > 0)) return 0
  if (homeMiles != null && Number.isFinite(Number(homeMiles)) && Number(homeMiles) <= included) return 0
  return money(extra * rate * num(wetTons))
}

/** A field's road distance from the company's home location: a typed distance wins over the route. */
function homeMilesOf(field) {
  if (!field) return { miles: null, source: 'unmapped' }
  if (field.homeMilesManual !== '' && field.homeMilesManual != null && Number.isFinite(Number(field.homeMilesManual))) {
    return { miles: Number(field.homeMilesManual), source: 'manual' }
  }
  if (field.homeMiles != null && Number.isFinite(Number(field.homeMiles))) return { miles: Number(field.homeMiles), source: 'route' }
  return { miles: null, source: 'unset' }
}

/**
 * Corrected bushels for one high moisture corn load, from the same calculateLoad the Load
 * audit and Dairy Analytics use. The Dashboard shows these; it keeps no bushel math of its own.
 */
function hmcLoadBushels(load, calculateLoad) {
  if (!load || typeof calculateLoad !== 'function') return 0
  const result = calculateLoad({
    testedBushelWeight: load.testedBushelWeight,
    testedMoisture: load.testedMoisture,
    foreignMaterial: load.foreignMaterial,
    deliveredTons: load.deliveredTons,
    nightBefore: load.nightBefore,
    ...R.hmcRuleQuality(load, null),
  })
  return num(result && result.correctedBushels)
}

function nameTokens(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

function tokenClose(left, right) {
  if (left === right) return true
  if (left.length < 6 || left.length !== right.length) return false
  let diffs = 0
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) diffs += 1
    if (diffs > 1) return false
  }
  return diffs === 1
}

function hasToken(tokens, token) {
  return tokens.some((item) => tokenClose(item, token))
}

/**
 * A scale customer is often the grower plus the field ("Bath Home Sprinkler",
 * "Bernie Hoogland 3T"). The grower matches when that name is inside the
 * customer, or when the customer starts with the grower's last name.
 */
function growerFit(name, customer) {
  const known = nameTokens(name).filter((token) => token.length >= 2)
  const have = nameTokens(customer)
  if (!known.length || !have.length) return null
  const found = known.filter((token) => hasToken(have, token))
  if (!found.some((token) => token.length >= 4)) return null
  const missing = known.filter((token) => !found.includes(token))
  const startsWithGrower = hasToken(found, have[0])
  if (missing.length && !(missing.length === 1 && missing[0] === known[0] && startsWithGrower)) return null
  return { matched: found.length, score: found.length + (missing.length ? 0 : 0.25) }
}

function bestGrower(customer, growers) {
  const matched = (growers || []).find((grower) => grower && grower.active !== false && knownAs(grower, customer))
  if (matched) return matched
  let best = null
  let tied = false
  for (const grower of growers || []) {
    if (!grower || grower.active === false) continue
    const fit = growerFit(grower.name, customer)
    if (!fit) continue
    if (!best || fit.score > best.fit.score) {
      best = { grower, fit }
      tied = false
    } else if (fit.score === best.fit.score && grower.id !== best.grower.id) tied = true
  }
  return best && !tied ? best.grower : null
}

function aliasScore(alias, customer) {
  const known = nameTokens(alias)
  const have = nameTokens(customer)
  if (!known.length || !have.length || !known.every((token) => hasToken(have, token))) return 0
  return known.length
}

/** The contract the office chose for a load, or undefined when the scale name decides. Silage saved with no contract was never a choice. */
function chosenContractId(assigned, commodity) {
  if (!assigned || !Object.prototype.hasOwnProperty.call(assigned, 'contractId')) return undefined
  return assigned.contractId || isDryCorn(commodity) ? assigned.contractId || '' : undefined
}

/** The scale names typed on a contract, and how much of a load's scale name they account for. */
function scaleNamesOn(contract) {
  return String(contract.scaleNames || '')
    .split(/[,;\n]/)
    .map((name) => name.trim())
    .filter(Boolean)
}

function scaleNameScore(contract, customer) {
  return scaleNamesOn(contract).reduce((best, alias) => Math.max(best, aliasScore(alias, customer)), 0)
}

function activeFields(contract) {
  return (contract.fields || []).filter((field) => field && field.active !== false)
}

/**
 * The field a silage load came from: the one set on the load, then the field named
 * on its scale ticket, then a field name inside the scale customer ("Test Farm North").
 */
function fieldOfLoad(load, assigned, contracts, growers, book) {
  const set = assigned?.fieldId && (book || []).find((field) => field.id === assigned.fieldId)
  if (set) return set
  const growerIds = new Set(contracts.map((contract) => contract.growerId))
  const saved = (book || []).filter((field) => field && field.active !== false && (!field.growerId || growerIds.has(field.growerId)))
  const ticketField = String(load.ticketField || load.fieldName || '').trim()
  if (ticketField) return saved.find((field) => isNamed(field, ticketField)) || { name: ticketField }
  const have = nameTokens(load.customer)
  const growerWords = new Set((growers || []).filter((grower) => growerIds.has(grower.id)).flatMap((grower) => nameTokens(grower.name)))
  const hits = new Map()
  for (const field of [...saved, ...contracts.flatMap(activeFields)]) {
    const words = nameTokens(field.name)
    if (genericFieldName(field.name) || !words.every((word) => have.includes(word)) || words.every((word) => growerWords.has(word))) continue
    if (!hits.has(fieldNameKey(field.name))) hits.set(fieldNameKey(field.name), { field, words: words.length })
  }
  const most = Math.max(...[...hits.values()].map((hit) => hit.words))
  const best = [...hits.values()].filter((hit) => hit.words === most)
  return best.length === 1 ? best[0].field : null
}

/** The contracts that list a field: by its name, or by its legal piece or entrance pin when no name matches. */
function contractsWithField(contracts, field) {
  if (!field) return []
  const byName = contracts.filter((contract) => activeFields(contract).some((row) => !genericFieldName(row.name) && isNamed(field, row.name)))
  if (byName.length) return byName
  const place = claimFromField({}, field)
  return contracts.filter((contract) => activeFields(contract).some((row) => sameGround(place, claimFromField({}, row))))
}

/**
 * Which of a grower's contracts for the year a silage load belongs to: the one that
 * lists its field. `why` tells the office what is missing when that is not one contract.
 */
function pickContract(contracts, load, assigned, growers, book) {
  const field = fieldOfLoad(load, assigned, contracts, growers, book)
  const name = field ? String(field.name || '').trim() || 'This field' : ''
  const listed = contractsWithField(contracts, field)
  if (listed.length === 1) return hasPayTonPrice(listed[0]) ? { contract: listed[0], field: name } : { problem: 'price', candidates: listed, field: name }
  if (listed.length) return { problem: 'choose', candidates: listed, why: `${name} is on more than one contract` }
  if (field) return { problem: 'choose', why: `${name} is on no contract` }
  // Scale names typed on every contract tell the fields apart when the load names no field.
  if (contracts.every((contract) => scaleNamesOn(contract).length)) {
    const best = Math.max(...contracts.map((contract) => scaleNameScore(contract, load.customer)))
    const named = best > 0 ? contracts.filter((contract) => scaleNameScore(contract, load.customer) === best) : []
    if (named.length === 1 && hasPayTonPrice(named[0])) return { contract: named[0] }
  }
  return { problem: 'choose', why: 'No field on this load' }
}

/**
 * The contract a load belongs to, from its scale name and crop year, and for silage
 * from its field when the grower has more than one contract that year.
 * With no single answer `contract` is null and `problem` says why:
 *   'choose' - more than one fits and the field does not settle it, listed in `candidates`
 *   'price'  - the contract that lists the field has no price
 *   'year'   - the grower only has contracts for other years, listed in `candidates`
 */
function matchContract(load, contracts, growers, commodity, { assigned, fields } = {}) {
  const year = yearOf(load)
  const ranked = []
  for (const contract of contracts || []) {
    if (contract.commodity !== commodity || !contractIsLive(contract)) continue
    const named = scaleNameScore(contract, load.customer)
    const grower = (growers || []).find((item) => item.id === contract.growerId)
    const fit = named || !grower ? null : knownAs(grower, load.customer) ? { score: 10 } : growerFit(grower.name, load.customer)
    const score = named ? 10 + named : fit ? fit.score : 0
    if (!score) continue
    const contractYear = String(contract.harvestYear || '').trim()
    ranked.push({ contract, score, sameYear: !contractYear || contractYear === year })
  }
  const strict = !isDryCorn(commodity)
  const inYear = ranked.filter((row) => row.sameYear || (strict && !year))
  const usable = inYear.length || strict ? inYear : ranked
  const best = Math.max(...usable.map((row) => row.score))
  const candidates = usable.filter((row) => row.score === best).map((row) => row.contract)
  if (!strict) return { contract: candidates.length === 1 ? candidates[0] : null, problem: '', candidates: [] }
  if (candidates.length) {
    // A scale name typed on one contract, or a price missing from another, does not hide the grower's other contracts.
    const growerIds = new Set(candidates.map((contract) => contract.growerId).filter(Boolean))
    const others = contractsForYear(contracts, commodity, year).filter((contract) => contract.commodity === commodity && contract.active !== false && growerIds.has(contract.growerId) && !candidates.includes(contract))
    const live = [...candidates, ...others.filter(contractIsLive)]
    const drafts = others.filter((contract) => !contractIsLive(contract))
    const field = drafts.length ? fieldOfLoad(load, assigned, [...live, ...drafts], growers, fields) : null
    const fits = [...live, ...contractsWithField(drafts, field)]
    if (fits.length === 1) return { contract: fits[0], problem: '', candidates: [] }
    return { contract: null, problem: '', candidates: fits, ...pickContract(fits, load, assigned, growers, fields) }
  }
  return { contract: null, problem: ranked.length ? 'year' : '', candidates: ranked.map((row) => row.contract) }
}

function contractFor(load, contracts, growers, commodity) {
  return matchContract(load, contracts, growers, commodity).contract
}

/** The contracts a silage load of this year can be put on. Dry corn is not held to its contract's year. */
function contractsForYear(contracts, commodity, year) {
  if (isDryCorn(commodity) || !year) return contracts
  return contracts.filter((contract) => !String(contract.harvestYear || '').trim() || String(contract.harvestYear).trim() === String(year))
}

/** Why a load waits for a contract, in the words every screen uses. '' when it does not. */
function contractProblemText(line) {
  if (line.contractProblem === 'choose') return `${line.contractCandidates.length} contracts fit. Choose one`
  if (line.contractProblem === 'price') return `The contract for ${line.contractField} has no price`
  if (line.contractProblem === 'year') return `No ${yearOf(line)} contract`
  return ''
}

function sharedGrower(contracts) {
  const ids = new Set(contracts.map((contract) => contract.growerId))
  return ids.size === 1 ? [...ids][0] : ''
}

function prettyName(customer, count) {
  const parts = String(customer || '').trim().split(/[^A-Za-z0-9]+/).filter(Boolean)
  return parts.slice(0, count).join(' ') || String(customer || '').trim()
}

function stripFieldSuffix(customer, fields) {
  const tokens = nameTokens(customer)
  let end = tokens.length
  for (const field of fields || []) {
    const known = nameTokens(field?.name)
    if (!known.length || known.length >= tokens.length) continue
    const start = tokens.length - known.length
    if (known.every((token, index) => tokenClose(token, tokens[start + index]))) end = Math.min(end, start)
  }
  while (end > 1 && /\d/.test(tokens[end - 1])) end -= 1
  return prettyName(customer, Math.max(1, end))
}

/** Group scale customers that still have no grower, keeping the shared grower words. */
function proposeGrowers(customers, growers, fields) {
  const pending = [...new Set((customers || []).map((customer) => String(customer || '').trim()).filter(Boolean))]
    .filter((customer) => !bestGrower(customer, growers))
  const rows = pending.map((customer) => ({ customer, tokens: nameTokens(customer) }))
  const used = new Set()
  const groups = []
  for (const row of rows) {
    if (used.has(row.customer) || !row.tokens.length || row.tokens[0].length < 4) continue
    const share = rows.filter((other) => !used.has(other.customer) && other.tokens.length && tokenClose(other.tokens[0], row.tokens[0]))
    if (share.length < 2) continue
    let prefix = share[0].tokens.slice()
    for (const other of share) {
      const next = []
      for (let i = 0; i < prefix.length && i < other.tokens.length; i++) {
        if (!tokenClose(prefix[i], other.tokens[i])) break
        next.push(other.tokens[i])
      }
      prefix = next
    }
    if (!prefix.some((token) => token.length >= 4)) continue
    share.forEach((other) => used.add(other.customer))
    groups.push({ name: prettyName(share[0].customer, prefix.length), customers: share.map((other) => other.customer) })
  }
  for (const row of rows) {
    if (used.has(row.customer)) continue
    groups.push({ name: stripFieldSuffix(row.customer, fields), customers: [row.customer] })
  }
  return groups
}

/** "03" and "3" are the same truck. Blank stays blank. */
function truckKey(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (/^\d+$/.test(raw)) return String(Number(raw))
  return raw.toLowerCase()
}

function sameName(a, b) {
  const left = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ')
  const right = String(b || '').trim().toLowerCase().replace(/\s+/g, ' ')
  return Boolean(left) && left === right
}

/** A scale file spelling a person matched to this grower, company, truck, or field. */
function knownAs(item, name) {
  return Array.isArray(item?.scaleAliases) && item.scaleAliases.some((alias) => sameName(alias, name))
}

function isNamed(item, name) {
  return sameName(item.name, name) || knownAs(item, name)
}

function isTruck(unit, number) {
  const key = truckKey(number)
  return Boolean(key) && (truckKey(unit.truckNumber) === key || knownAs(unit, number))
}

function companyIdByName(ctx, name) {
  const hit = (ctx.truckingCompanies || []).find((company) => company.active !== false && isNamed(company, name))
  return hit ? hit.id : ''
}

function truckingCompanyFor(load, ctx, field, assigned) {
  if (assigned && assigned.truckingCompanyId) return assigned.truckingCompanyId
  const named = companyIdByName(ctx, load.haulerName)
  if (named) return named
  const truck = truckKey(load.truckNumber)
  if (truck) {
    const unit = (ctx.truckUnits || []).find(
      (u) => u.active !== false && u.companyId && isTruck(u, truck),
    )
    if (unit) return unit.companyId
  }
  if (field && field.truckingCompanyId) return field.truckingCompanyId
  return ctx.pricing.defaultTruckingCompanyId || ''
}

function chopperFor(ctx, field, assigned) {
  if (assigned && assigned.chopperId) return assigned.chopperId
  if (field && field.chopperId) return field.chopperId
  return ctx.pricing.defaultChopperId || ''
}

function chopperSourceFor(ctx, field, assigned) {
  if (assigned && assigned.chopperId) return 'load'
  if (field && field.chopperId) return 'field'
  return ctx.pricing.defaultChopperId ? 'default' : ''
}

/**
 * Pair each scale load with its lab sample (or the moisture already on the load).
 * A sample saved for one ticket (Lab Import) is that load's sample and no other's.
 */
function matchedLoads(harvest) {
  const excluded = harvest?.excluded || {}
  const byTicket = new Map(
    (harvest?.samples || [])
      .filter((sample) => sample.ticketNumber && !excluded[sample.sampleId] && !excluded[sample.labNumber])
      .map((sample) => [String(sample.ticketNumber).trim(), sample]),
  )
  return customerMatchedLoads(harvest).map((pair) => {
    const sample = byTicket.get(String(pair.load.ticketNumber || '').trim())
    return sample ? { load: pair.load, sample, gapMinutes: null } : pair
  })
}

function customerMatchedLoads(harvest) {
  const base = harvest?.loads || []
  const samples = (harvest?.samples || []).filter((sample) => !sample.ticketNumber)
  const excluded = Object.keys(harvest?.excluded || {}).filter((id) => harvest.excluded[id])
  const tagged = samples.some((sample) => sample.customer)
  if (!tagged) {
    return base.map((load) => ({
      load,
      sample:
        load.dryMatterPct != null || load.moisturePct != null
          ? {
              sampleId: load.sampleId || '',
              labNumber: load.labNumber || '',
              moisturePct: load.moisturePct ?? (load.dryMatterPct != null ? 100 - load.dryMatterPct : null),
              dryMatterPct: load.dryMatterPct ?? (load.moisturePct != null ? 100 - load.moisturePct : null),
              sampledAt: load.arrivedAt,
            }
          : null,
      gapMinutes: load.gapMinutes ?? null,
    }))
  }
  return F.rematchLoads(base, samples, excluded)
}

/**
 * Every CASS load for one commodity with its grower, chopper, hauler, and
 * PGCIL dollars.
 * @param {object} ctx
 * @param {string} ctx.commodity
 * @param {object} ctx.harvest   { loads, samples, holds, excluded, assign }
 * @param {object} ctx.program   PGCIL program (packing, cover, inoculant, labour, chopping, trucking, fuel)
 * @param {object} ctx.pricing   Pricing rules for the commodity
 * @param {object[]} [ctx.contracts]
 * @param {object[]} [ctx.growers]
 * @param {object[]} [ctx.fields]
 * @param {object[]} [ctx.truckUnits]
 * @param {object[]} [ctx.truckingCompanies]
 * @param {boolean} [ctx.oldChopperMath]  figure choppers the way the app did before fields were shared
 * @param {boolean} [ctx.haulOnGrowerTons]  figure truckers and choppers on the grower's tons, the way the app did before they had their own
 */
function presentHarvest(ctx) {
  const paid = paidOnGrowerTons(ctx)
  if (typeof ctx?.trace !== 'function') return presentHarvestLines(ctx, paid)
  const previous = tracer
  tracer = ctx.trace
  try {
    return presentHarvestLines(ctx, paid)
  } finally {
    tracer = previous
  }
}

const NONE_PAID = { hauler: new Map(), chopper: new Map() }
const isPaidOnGrowerTons = (paid, role, partyId, ticket) => Boolean(paid[role].get(partyId || '')?.has(String(ticket || '')))

/**
 * Haylage and small grains loads whose trucker or chopper was already paid on
 * the grower's 12% tons. They keep those tons, so what was paid does not move.
 *
 * A payment is one total for all of a company's loads (harvest.paidHauling, see
 * paidHauling.cjs). It covers their loads in the order they arrived, up to the
 * day it was made, for as long as it reaches the whole load.
 */
function paidOnGrowerTons(ctx) {
  const payments = ctx?.harvest?.paidHauling
  if (!payments || ctx.haulOnGrowerTons || !F.contractRule(ctx.commodity)?.haulTargetDmPct) return NONE_PAID
  const { lines } = presentHarvest({ ...ctx, trace: null, haulOnGrowerTons: true })
  const covered = (kind, companies, byParty, amountOf) =>
    new Map(
      Object.entries(byParty || {}).map(([id, payment]) => {
        const settlement = settlementFor(kind, id, lines, { company: (companies || []).find((item) => item.id === id), commodity: ctx.commodity })
        const reach = num(payment.amount) - num(settlement.mobilization) + num(settlement.deductions) + 0.05
        const loads = settlement.lines
          .filter((line) => !line.chopperHold && F.localDay(line.arrivedAt || '') <= payment.through)
          .sort((a, b) => String(a.arrivedAt).localeCompare(String(b.arrivedAt)))
        const tickets = new Set()
        let used = 0
        for (const line of loads) {
          used += amountOf(line.pgcil)
          if (used > reach) break
          tickets.add(line.ticketNumber)
        }
        return [id, tickets]
      }),
    )
  return {
    hauler: covered('trucking', ctx.truckingCompanies, payments.hauler, (pgcil) => num(pgcil.trucking) + num(pgcil.fuelSurcharge)),
    chopper: covered('chopper', ctx.choppers, payments.chopper, chopperPay),
  }
}

/**
 * Dry Corn takes the moisture on the load itself: typed, or filled in from a GAC reading whose
 * Sample ID is the ticket. It has no in-house range readings, so only the load's own moisture is reported.
 */
function typedMoistureSources(pairs) {
  return {
    report: null,
    pairs: pairs.map((pair) => {
      const missing = typedMoisture(pair.load, pair.sample) == null
      const source = missing ? 'none' : DS.sourceOf(pair.load) || 'typed'
      return {
        ...pair,
        moisture: {
          source,
          label: missing ? 'Moisture needed' : source === 'typed' ? 'Typed on the load' : DS.sourceText(pair.load),
          needed: missing,
          reason: missing ? 'Type the moisture on the load, or apply a GAC reading with the ticket as its Sample ID.' : '',
          overridden: false,
          choice: '',
          readingId: '',
          fieldKey: '',
          fieldLabel: '',
          fieldAliases: [],
          alternatives: {},
          conflict: false,
        },
      }
    }),
  }
}

/**
 * The Dry Corn pay of one load, whole or split across contracts. A split load
 * (see dryCornAlloc.cjs) is figured once per contract on that contract's share
 * of the tons, at that contract's own price; the load's figures are the sums.
 */
function dryCornParts(line, assigned, contract, contracts, pricing) {
  const split = Alloc.validSplit(assigned, contracts)
  const base = { moisturePct: line.moisturePct, foreignMaterialPct: line.foreignMaterial, overnight: line.nightBefore, settings: pricing.dryCorn }
  if (!split) {
    const rated = dryCornRate(contract, pricing)
    const calc = DC.calculateDryCornLoad({ ...base, wetTons: line.wetTons, pricePerBu: rated.rate })
    return { split: false, rated, calc, parts: [{ contractId: contract ? contract.id : '', share: 1, calc, rated }] }
  }
  const priced = split.map((part) => {
    const owner = (contracts || []).find((item) => item.id === part.contractId) || null
    return { contractId: part.contractId, share: part.share, rated: dryCornRate(owner, pricing) }
  })
  const out = DC.calculateSplitLoad({ ...base, wetTons: line.wetTons }, priced.map((part) => ({ share: part.share, pricePerBu: part.rated.rate })))
  const parts = priced.map((part, index) => ({ ...part, calc: out.parts[index].calc }))
  return { split: true, rated: { rate: out.calc.pricePerBu, source: 'split' }, calc: out.calc, parts }
}

/** The calculator result for a presented Dry Corn line, split across contracts when the line is. For the audit and math-check walkthroughs. */
function dryCornCalcForLine(line, pricing) {
  const base = { moisturePct: line.moisturePct, foreignMaterialPct: line.foreignMaterial, overnight: line.nightBefore, settings: dryCornLineSettings(line, pricing), wetTons: line.wetTons }
  if ((line.portions || []).length > 1) return DC.calculateSplitLoad(base, line.portions.map((part) => ({ share: part.share, pricePerBu: part.pricePerBu }))).calc
  return DC.calculateDryCornLoad({ ...base, pricePerBu: line.growerPrice })
}

/** The Dry Corn pricing rules with the state assessment this load is charged. */
function dryCornLineSettings(line, pricing) {
  return line.assessmentRule ? Rules.withRule(pricing.dryCorn, line.assessmentRule) : pricing.dryCorn
}

/**
 * What each contract is owed for one load and when. The mileage deduction is
 * shared by share; the last contract takes the cents left, and each contract's
 * amount is divided over its payout months to the cent the same way.
 */
function dryCornPayouts(parts, growerAmount, deduct, held, contracts) {
  const count = parts.length
  let running = 0
  const portions = parts.map((part, index) => {
    let amount = null
    if (growerAmount != null) {
      const net = part.rated.rate > 0 ? num(part.calc.netPay) : 0
      amount = index === count - 1 ? money(growerAmount - running) : money(net - num(deduct) * part.share)
      running = money(running + amount)
    }
    return { contractId: part.contractId, share: part.share, pricePerBu: part.rated.rate, correctedBushels: num(part.calc.correctedBushels), amount }
  })
  const payouts = held || growerAmount == null ? [] : portions.flatMap((portion) => dryCornSchedule(portion, contracts))
  return { portions: portions.filter((portion) => portion.contractId), payouts }
}

function dryCornSchedule(portion, contracts) {
  const contract = (contracts || []).find((item) => item.id === portion.contractId)
  if (!portion.contractId || !contract) return []
  const rows = Alloc.payoutSchedule(contract)
  const amounts = Alloc.splitCents(portion.amount, rows.map((row) => row.percent))
  return rows.map((row, index) => ({ contractId: portion.contractId, date: row.date, percent: row.percent, amount: amounts[index] }))
}

function presentHarvestLines(ctx, paid = NONE_PAID) {
  const commodity = ctx.commodity
  const pricing = normalizePricing(commodity, ctx.pricing)
  const harvest = ctx.harvest || {}
  const holds = harvest.holds || {}
  const assign = harvest.assign || {}
  const fields = ctx.fields || []
  const full = { ...ctx, pricing }
  const dry = isDryCorn(commodity)
  const pairs = matchedLoads(harvest)
  const moisture = dry
    ? typedMoistureSources(pairs)
    : Moist.resolveMoisture({
        pairs,
        readings: harvest.readings,
        choices: harvest.moistureChoice,
        rangeMaxHours: pricing.inhouseRangeHours,
        fieldFor: (load) => {
          const found = lineMiles(load, fields, yearOf(load), assign[String(load.ticketNumber || '')] || {}, ctx.pileScales)
          return Moist.fieldIdentity(found.field, load.customer)
        },
      })
  const settled = moisture.pairs.map(({ load, sample, gapMinutes, moisture: source }) => {
    const typed = dry ? typedMoisture(load, sample) : null
    const matched = dry ? typed != null : Boolean(sample && sample.dryMatterPct != null)
    const moisturePct = matched ? (dry ? typed : num(sample.moisturePct)) : null
    const dryMatterPct = matched ? (dry ? 100 - typed : num(sample.dryMatterPct)) : null
    const status = matched ? moistureStatus(moisturePct, pricing) : 'unmatched'
    return {
      loadId: String(load.id || ''),
      ticketNumber: String(load.ticketNumber || ''),
      customer: load.customer || '',
      arrivedAt: load.arrivedAt || '',
      arrivedWall: load.arrivedWall || '',
      truckNumber: load.truckNumber || '',
      haulerName: load.haulerName || '',
      grossLb: load.grossLb ?? null,
      tareLb: load.tareLb ?? null,
      netLb: load.netLb ?? null,
      wetTons: num(load.wetTons),
      moisturePct,
      dryMatterPct,
      sampleId: matched && sample ? sample.sampleId || '' : '',
      labNumber: matched && sample ? sample.labNumber || '' : '',
      gapMinutes: matched ? gapMinutes : null,
      matched,
      contractStatus: status,
      overCap: status === 'refused',
      payTons: matched && !dry ? payTons(load.wetTons, dryMatterPct, commodity, pricing) : null,
      moistureSource: source.source,
      ticketField: load.fieldName || '',
      moistureSourceLabel: source.label,
      moistureNeeded: source.needed,
      moistureNote: source.reason,
      moistureOverridden: source.overridden,
      moistureChoice: source.choice,
      moistureReadingId: source.readingId,
      moistureFieldKey: source.fieldKey,
      moistureFieldLabel: source.fieldLabel,
      moistureFieldAliases: source.fieldAliases,
      moistureAlternatives: source.alternatives,
      moistureConflict: source.conflict,
      ...(dry
        ? {
            testWeightLbsBu: load.testWeightLbsBu ?? null,
            foreignMaterial: num(load.foreignMaterial),
            nightBefore: Boolean(load.nightBefore),
            temperatureF: load.temperatureF ?? null,
            gacUnit: load.gacUnit || '',
            gacSampleId: load.gacSampleId || '',
            gacReadingId: load.gacReadingId || '',
            sampleDate: load.sampleDate || '',
            sampleTime: load.sampleTime || '',
            sampledAt: load.sampledAt || '',
          }
        : {}),
    }
  })
  const program = F.normalizeProgram(ctx.program || F.defaultSilageProgram())
  if (program.labourDetail.useActualCampaign) {
    program.campaign = { ...program.campaign, ...F.campaignFromLines(settled) }
  }
  const shares = F.acreShares(settled, fields, yearOf)
  const lines = settled.map((line) => {
    const assigned = assign[line.ticketNumber] || {}
    const mileage = lineMiles(line, fields, yearOf(line), assigned, ctx.pileScales)
    const field = mileage.field
    const chosenId = chosenContractId(assigned, commodity)
    const contractPinned = chosenId !== undefined
    const match = contractPinned
      ? { contract: (ctx.contracts || []).find((c) => c.id === chosenId) || null, problem: '', candidates: [] }
      : matchContract(line, ctx.contracts, ctx.growers, commodity, { assigned, fields })
    const { contract } = match
    const home = homeMilesOf(field)
    const mileageOff = mileageDeduct(line.wetTons, mileage.miles, pricing, home.miles)
    const assessmentRule = ctx.withoutAssessment
      ? null
      : Rules.lineRule(commodity, { line, assigned, contract, harvest, assessment: pricing.dryCorn?.assessment })
    // Silage is charged on the tons that crossed the scale.
    const stateHeld = !dry && assessmentRule ? money(Rules.amountFor(assessmentRule, { tons: line.wetTons })) : 0
    const paidGrower = dry ? null : paidInFull(harvest.paid?.[line.ticketNumber], mileageOff + stateHeld)
    const contractProblem = paidGrower ? '' : match.problem
    const cutting = commodity === 'alfalfa_silage' ? alfalfaCutting(assigned, contract) : ''
    const basis = commodity === 'alfalfa_silage' ? acreBasis(cutting, field, contract, line.customer) : { pool: '', acres: null }
    const terms = paidGrower && samePayTons(paidGrower.tons, line.payTons) ? pricing : contractTerms(pricing, contract)
    const dryParts = dry && line.matched ? dryCornParts(line, assigned, contract, ctx.contracts, assessmentRule ? { ...pricing, dryCorn: Rules.withRule(pricing.dryCorn, assessmentRule) } : pricing) : null
    const rated = dry ? (dryParts ? dryParts.rated : dryCornRate(contract, pricing)) : silageRate({ paid: paidGrower, contractProblem, contract, terms, cutting })
    const dryCalc = dryParts ? dryParts.calc : null
    const payTonsNow = dryCalc ? dryCalc.correctedTons : dry ? null : line.matched ? payTons(line.wetTons, line.dryMatterPct, commodity, terms) : line.payTons
    const statusNow = line.matched ? moistureStatus(line.moisturePct, terms) : line.contractStatus
    line = { ...line, payTons: payTonsNow, contractStatus: statusNow, overCap: statusNow === 'refused' }
    let price = rated.rate
    const infoPremium = price > 0 && !paidGrower && contract?.infoPremiumAddon && commodity === 'corn_silage' ? num(pricing.infoPremiumPerPayTon) : 0
    price += infoPremium
    note(line.ticketNumber, 'grower', { basePrice: rated.rate, priceSource: rated.source, infoPremium, cutting, contractId: contract ? contract.id : '' })
    const growerGross = dryCalc ? (price > 0 ? dryCalc.netPay : null) : line.payTons != null && price > 0 ? money(line.payTons * price) : null
    const deduct = line.payTons != null ? mileageOff : 0
    const silageAssessment = growerGross == null ? 0 : stateHeld
    const growerAmount = growerGross == null ? null : money(growerGross - deduct - silageAssessment)
    const holdGrower = Boolean(holds[line.ticketNumber])
    const dryPay = dryParts ? dryCornPayouts(dryParts.parts, growerAmount, deduct, holdGrower, ctx.contracts) : { portions: [], payouts: [] }
    const chopperId = chopperFor(full, field, assigned)
    const chopper = (ctx.choppers || []).find((item) => item.id === chopperId)
    const inhouse = chopper?.operatorType === 'inhouse'
    const card = rateCardFor(program, chopper, commodity)
    const rateCard = lineRateCard(card, commodity)
    const ownedChop = inhouse && rateCard.chopping?.costMode === 'owned'
    const truckingCompanyId = truckingCompanyFor(line, full, field, assigned)
    const work = workTons(line, commodity, {
      hauler: ctx.haulOnGrowerTons || isPaidOnGrowerTons(paid, 'hauler', truckingCompanyId, line.ticketNumber),
      chopper: ctx.haulOnGrowerTons || isPaidOnGrowerTons(paid, 'chopper', chopperId, line.ticketNumber),
    })
    const metrics = {
      adjustedTons: line.payTons || 0,
      ...(work ? { haulTons: work.haulTons || 0, chopTons: work.chopTons || 0 } : {}),
      straightTons: line.wetTons || 0,
      acres: shares.get(line.ticketNumber) || 0,
      miles: mileage.miles || 0,
    }
    const used = {
      ...program,
      chopping: ownedChop ? { basis: 'adjusted_ton', rate: 0 } : { basis: rateCard.chopping?.basis || 'adjusted_ton', rate: num(rateCard.chopping?.rate) },
      swathing: rateCard.swathing,
      merging: rateCard.merging,
      supportVehicles: card.own ? { rate: 0 } : program.supportVehicles,
    }
    const costs = F.calculateSilagePgcil(metrics, used)
    const support = supportRatesFor(program, card, inhouse)
    const supportInhouse = money((metrics.chopTons ?? metrics.adjustedTons) * support.perPayTon)
    const customSupport = card.own ? money(support.perLoad) : 0
    if (tracer) {
      note(line.ticketNumber, 'pgcil', {
        metrics,
        chopping: used.chopping,
        swathing: used.swathing,
        merging: used.merging,
        supportVehicles: used.supportVehicles,
        trucking: { ...program.trucking },
        fuelSurcharge: { ...program.fuelSurcharge },
        extras: (program.extras || []).map((row) => ({ ...row })),
        ownedChop,
        ownRates: card.own,
        inhouse,
        supportRate: supportInhouse ? support.perPayTon : 0,
        supportInhouse,
        customSupport,
        costs: { ...costs, extras: (costs.extras || []).map((row) => ({ ...row })) },
      })
    }
    if (supportInhouse) {
      costs.supportVehiclesInhouse = supportInhouse
      costs.supportVehicles = money(num(costs.supportVehicles) + supportInhouse)
      costs.total = money(costs.total + supportInhouse)
    }
    if (customSupport) {
      costs.supportVehicles = money(num(costs.supportVehicles) + customSupport)
      costs.total = money(costs.total + customSupport)
    }
    return {
      ...line,
      ...work,
      fieldId: field ? field.id : '',
      fieldName: field ? field.name : '',
      miles: mileage.miles,
      mileSource: mileage.source,
      destinationId: mileage.destinationId || '',
      destinationName: placeName(ctx.pileScales, mileage.destinationId),
      cutting,
      acrePool: basis.pool,
      spreadAcres: basis.acres,
      contractId: contract ? contract.id : '',
      contractPinned,
      contractProblem,
      contractCandidates: contractProblem ? match.candidates.map((item) => item.id) : [],
      contractField: match.field || '',
      contractWhy: contractProblem ? match.why || '' : '',
      growerId: contract ? contract.growerId : bestGrower(line.customer, ctx.growers)?.id || sharedGrower(match.candidates),
      growerPrice: price,
      dryCorn: dryCalc ? DC.lineFigures(dryCalc) : null,
      ...(dry ? { portions: dryPay.portions, payouts: dryPay.payouts, splitContracts: dryParts && dryParts.split ? dryParts.parts.length : 0, contractAuto: Boolean(assigned.auto), settled: Boolean(assigned.settled || assigned.settledAt), settledAs: assigned.settledAs || '', settledAt: assigned.settledAt || '', paidDate: assigned.paidDate || '', contractProvisional: Boolean(assigned.auto && !assigned.settled && (assigned.provisional || !(num(line.wetTons) > 0))) } : {}),
      growerGross,
      mileageDeduct: deduct,
      ...(assessmentRule && (dry || assessmentRule.per !== 'none') ? { assessmentRule } : {}),
      ...(silageAssessment ? { silageAssessment } : {}),
      homeMiles: home.miles,
      homeMilesSource: home.source,
      growerAmount,
      holdGrower,
      growerOnCheck: !holdGrower && growerAmount != null ? growerAmount : null,
      growerHeld: holdGrower ? growerAmount : null,
      chopperId,
      chopperSource: chopperSourceFor(full, field, assigned),
      ...chopperTerms(card, inhouse, rateCard),
      truckingCompanyId,
      pgcil: costs,
    }
  })
  const planned = dry || ctx.oldChopperMath ? [] : Split.planFields(lines, { splits: harvest.chopperSplit, keyOf: sharedFieldKey, choppers: ctx.choppers })
  for (const plan of planned) {
    plan.acres = acreTargetFor(plan.lines, fields)
    plan.label = fieldLabel(plan.lines[0], ctx.contracts)
    if (plan.status === 'hold') holdChoppers(plan)
    else if (plan.status === 'percent') splitByPercent(plan, { program, choppers: ctx.choppers, commodity, haulOnGrowerTons: ctx.haulOnGrowerTons, paid })
    else if (plan.status === 'tons') shareByTons(plan)
  }
  spreadAcreCharges(lines, fields, program)
  spreadCampaignExtras(lines, program)
  const charged = chopperLines(lines).filter((line) => !line.chopperHold)
  const sharedInhouse = charged.filter((line) => line.inhouse && !line.ownRates)
  spreadOwnedCost(sharedInhouse, () => true, program.choppingInhouse, 'chopping')
  spreadOwnedCost(sharedInhouse, () => true, program.supportVehiclesInhouse, 'supportVehiclesInhouse', 'supportVehicles')
  const ownedByChopper = new Map()
  for (const line of charged) {
    if (!line.ownRates || !line.inhouse) continue
    const key = line.chopperId || ''
    if (!ownedByChopper.has(key)) ownedByChopper.set(key, [])
    ownedByChopper.get(key).push(line)
  }
  for (const group of ownedByChopper.values()) {
    spreadOwnedCost(group, () => true, group[0].ownedChopConfig, 'chopping')
    spreadOwnedCost(group, () => true, group[0].ownedSupportConfig, 'supportVehiclesInhouse', 'supportVehicles')
  }
  lines.forEach(addUpParts)
  const chopperFields = planned.map((plan) => describeField(plan, { program, choppers: ctx.choppers, commodity }))
  return { lines, program, pricing, rates: lines[0]?.pgcil.rates || F.calculateHmcPgcil(program), moisture: moisture.report, chopperFields }
}

/**
 * The tons a load's trucker and chopper are paid on, or null when the commodity
 * pays them on the grower's tons. `onGrowerTons` says which of them was already
 * paid that way for this load.
 */
function workTons(line, commodity, onGrowerTons) {
  if (!F.contractRule(commodity)?.haulTargetDmPct) return null
  const tons = line.payTons == null ? null : F.haulTonsFor(line.wetTons, line.dryMatterPct, commodity)
  return {
    haulTons: onGrowerTons.hauler ? line.payTons : tons,
    chopTons: onGrowerTons.chopper ? line.payTons : tons,
    haulOnGrowerTons: Boolean(onGrowerTons.hauler),
    chopOnGrowerTons: Boolean(onGrowerTons.chopper),
  }
}

/* ---------------------- fields with more than one chopper ---------------------- */

const CHOPPER_SERVICES = ['chopping', 'swathing', 'merging']
const CHOPPER_COSTS = [...CHOPPER_SERVICES, 'supportVehicles', 'supportVehiclesInhouse']

function lineRateCard(card, commodity) {
  const alfalfa = commodity === 'alfalfa_silage'
  return {
    chopping: card.chopping,
    swathing: alfalfa ? card.swathing : F.acreService(),
    merging: alfalfa ? card.merging : F.acreService(),
  }
}

function chopperTerms(card, inhouse, rateCard) {
  return {
    inhouse,
    ownRates: card.own,
    ownedChopConfig: card.own && inhouse ? card.chopping : null,
    ownedSupportConfig: card.own && inhouse ? card.support : null,
    rateCard,
  }
}

/** Support equipment: a flat charge per load, and an in-house rate per ton the chopper is paid on. */
function supportRatesFor(program, card, inhouse) {
  const config = card.own ? card.support : program.supportVehiclesInhouse || {}
  return {
    perLoad: card.own ? (inhouse ? 0 : num(card.support?.rate)) : num(program.supportVehicles?.rate),
    perPayTon: inhouse && config && config.costMode !== 'owned' ? num(config.rate) : 0,
  }
}

/** Loads with no field cannot be shared, so they have no key. */
function sharedFieldKey(line) {
  if (line.acrePool === 'contract' && line.cutting) return line.contractId ? acreGroupKey(line) : ''
  return line.fieldId ? acreGroupKey(line) : ''
}

function fieldLabel(line, contracts) {
  const contract = line.acrePool === 'contract' ? (contracts || []).find((item) => item.id === line.contractId) : null
  const cutting = forms.CUTTINGS.find((item) => item.id === line.cutting)
  return [contract ? contract.name || 'Contract acres' : line.fieldName || 'Unnamed field', cutting ? cutting.label : ''].filter(Boolean).join(', ')
}

/** Takes the chopper's costs off a load. Returns whether any of them were outside of chopping. */
function clearChopperCosts(line) {
  const beside = num(line.pgcil.swathing) + num(line.pgcil.merging) + num(line.pgcil.supportVehicles)
  line.pgcil.total = money(num(line.pgcil.total) - num(line.pgcil.chopping) - beside)
  for (const key of CHOPPER_COSTS) line.pgcil[key] = 0
  return beside > 0
}

function holdChoppers(plan) {
  const hold = { key: plan.key, label: plan.label, message: plan.problem, other: false }
  for (const line of plan.lines) {
    if (clearChopperCosts(line)) hold.other = true
    line.chopperHold = hold
  }
}

function shareByTons(plan) {
  const byChopper = groupBy(plan.lines, (line) => line.chopperId)
  const tons = [...byChopper.values()].map((group) => sum(group, (line) => line.wetTons))
  const fieldTons = tons.reduce((all, value) => all + value, 0)
  const acres = Split.divide(plan.acres, tons)
  plan.parts = [...byChopper].map(([chopperId, group], index) => ({
    chopperId,
    lines: group,
    acres: acres[index],
    share: tons[index] / fieldTons,
  }))
  for (const part of plan.parts) {
    const share = { key: plan.key, label: plan.label, mode: 'tons', acres: part.acres, fieldAcres: plan.acres, tons: sum(part.lines, (line) => line.wetTons), fieldTons, percent: part.share * 100 }
    for (const line of part.lines) line.chopperShare = share
  }
  for (const key of CHOPPER_SERVICES) {
    const paid = plan.parts.filter((part) => part.lines[0].rateCard[key]?.basis === 'acre' && num(part.lines[0].rateCard[key].rate) > 0)
    const targets = Split.roundTogether(paid.map((part) => part.acres * num(part.lines[0].rateCard[key].rate)), 100)
    paid.forEach((part, index) => {
      const rate = num(part.lines[0].rateCard[key].rate)
      spreadTarget(part.lines, targets[index], (line, amount, info) => {
        const before = num(line.pgcil[key])
        note(line.ticketNumber, 'acreSpread', { key, amount, ...info, acres: part.acres, rate, before, share: line.chopperShare })
        line.pgcil[key] = amount
        line.pgcil.total = money(line.pgcil.total + amount - before)
      })
    })
  }
}

/**
 * Each load is carried as one part per chopper: their percent of its tons at
 * their own rates. The load's chopper costs are the sum of its parts.
 */
function splitByPercent(plan, { program, choppers, commodity, haulOnGrowerTons, paid }) {
  const acres = Split.divide(plan.acres, plan.shares.map((row) => row.percent))
  plan.lines.forEach(clearChopperCosts)
  plan.parts = plan.shares.map((row, index) => {
    const chopper = choppers.find((item) => item.id === row.chopperId)
    const inhouse = chopper.operatorType === 'inhouse'
    const card = rateCardFor(program, chopper, commodity)
    const terms = chopperTerms(card, inhouse, lineRateCard(card, commodity))
    const share = row.percent / 100
    const chopperShare = { key: plan.key, label: plan.label, mode: 'percent', acres: acres[index], fieldAcres: plan.acres, percent: row.percent }
    const lines = plan.lines.map((line) => ({
      ...line,
      ...workTons(line, commodity, { hauler: line.haulOnGrowerTons, chopper: haulOnGrowerTons || isPaidOnGrowerTons(paid, 'chopper', row.chopperId, line.ticketNumber) }),
      ...terms,
      chopperId: row.chopperId,
      chopperShare,
      wetTons: num(line.wetTons) * share,
      payTons: line.payTons == null ? null : line.payTons * share,
    })).map((line) => ({
      ...line,
      ...(line.chopTons == null ? {} : { chopTons: line.chopTons * share }),
      pgcil: Object.fromEntries([...CHOPPER_COSTS, 'packing', 'cover', 'inoculant', 'labour', 'trucking', 'fuelSurcharge', 'other', 'total'].map((key) => [key, 0])),
    }))
    return { chopperId: row.chopperId, name: chopper.name || 'Chopper', share, acres: acres[index], lines, support: supportRatesFor(program, card, inhouse) }
  })
  plan.lines.forEach((line, index) => {
    line.chopperParts = plan.parts.map((part) => part.lines[index])
  })
  const fieldWetTons = sum(plan.lines, (line) => line.wetTons)
  // A chopper already paid on the grower's tons for some of these loads keeps them there. Each
  // way of counting tons is spread over the whole field, and a load takes the one it is paid on.
  const paidWays = [...new Set(plan.parts.flatMap((part) => part.lines.map((line) => Boolean(line.chopOnGrowerTons))))]
  const charge = (keys, pick) => {
    for (const onGrowerTons of paidWays) {
      const tonsOf = (line) => (onGrowerTons ? null : F.haulTonsFor(line.wetTons, line.payTons == null ? 0 : line.dryMatterPct, commodity)) ?? num(line.payTons)
      const fieldTons = sum(plan.lines, tonsOf)
      const terms = plan.parts.map((part) => pick(part, fieldTons))
      const targets = Split.roundTogether(terms.map((term) => term.quantity * term.rate), 100)
      plan.parts.forEach((part, index) => {
        if (!targets[index]) return
        const perTon = terms[index].basis === 'adjusted_ton'
        const spread = (line, amount, info) => {
          if (Boolean(line.chopOnGrowerTons) !== onGrowerTons) return
          note(line.ticketNumber, 'chopperPart', { key: keys[0], chopperId: part.chopperId, name: part.name, percent: part.share * 100, amount, payTons: perTon ? tonsOf(line) : num(line.payTons), tonsUnit: tonsUnit(line.chopTons, onGrowerTons), ...info, ...terms[index] })
          for (const key of keys) line.pgcil[key] = money(line.pgcil[key] + amount)
          line.pgcil.total = money(line.pgcil.total + amount)
        }
        spreadTarget(part.lines, targets[index], spread, perTon ? tonsOf : undefined)
      })
    }
  }
  for (const key of CHOPPER_SERVICES) {
    charge([key], (part, fieldTons) => {
      const service = part.lines[0].rateCard[key]
      const rate = service?.costMode === 'owned' ? 0 : num(service?.rate)
      if (service?.basis === 'acre') return { basis: 'acre', field: plan.acres, quantity: part.acres, rate }
      const straight = service?.basis === 'straight_ton'
      const field = straight ? fieldWetTons : fieldTons
      return { basis: straight ? 'straight_ton' : 'adjusted_ton', field, quantity: field * part.share, rate }
    })
  }
  charge(['supportVehicles'], (part) => ({ basis: 'flat_load', field: plan.lines.length, quantity: plan.lines.length * part.share, rate: part.support.perLoad }))
  charge(['supportVehicles', 'supportVehiclesInhouse'], (part, fieldTons) => ({ basis: 'adjusted_ton', field: fieldTons, quantity: fieldTons * part.share, rate: part.support.perPayTon }))
}

function addUpParts(line) {
  if (!line.chopperParts) return
  for (const key of CHOPPER_COSTS) line.pgcil[key] = money(sum(line.chopperParts, (part) => part.pgcil[key]))
  line.pgcil.total = money(line.pgcil.total + line.pgcil.chopping + line.pgcil.swathing + line.pgcil.merging + line.pgcil.supportVehicles)
}

/** The loads as the choppers are paid for them: a load split by percentage counts once per chopper. */
function chopperLines(lines) {
  return (lines || []).flatMap((line) => line.chopperParts || [line])
}

/** What to call the tons a trucker or chopper is paid on. Without tons of their own they are pay tons. */
function tonsUnit(tons, onGrowerTons) {
  if (tons === undefined) return 'pay tons'
  return onGrowerTons ? 'tons at 12% moisture' : 'tons at 30% moisture'
}

/** The loads as a trucker or chopper settles them: their pay tons are the tons they are paid on. */
function onWorkTons(lines, key) {
  return lines.map((line) => (line[key] === undefined ? line : { ...line, payTons: line[key] }))
}

/**
 * The moisture a trucker's or chopper's tons are figured at on a settlement, in
 * words, or '' when they are paid on the grower's tons.
 */
function workTonsNote(kind, lines) {
  const flag = kind === 'chopper' ? 'chopOnGrowerTons' : kind === 'trucking' || kind === 'truck' ? 'haulOnGrowerTons' : ''
  const list = flag ? (lines || []).filter((line) => line[flag] !== undefined) : []
  if (!list.length) return ''
  const paid = list.filter((line) => line[flag]).length
  if (!paid) return '30% moisture'
  if (paid === list.length) return '12% moisture, as already paid'
  return `30% moisture, ${paid} already paid at 12%`
}

/** What a chopper is paid for: custom support equipment is a cost, not part of their check. */
function chopperPay(pgcil) {
  return money(num(pgcil.chopping) + num(pgcil.swathing) + num(pgcil.merging) + num(pgcil.supportVehiclesInhouse))
}

/** One field for the screen, with a row per chopper. A field on hold has no pay. */
function describeField(plan, { program, choppers, commodity }) {
  const tons = sum(plan.lines, (line) => line.wetTons)
  const held = plan.status === 'hold'
  const parts = plan.parts || (plan.mode === 'percent'
    ? plan.shares.filter((row) => row.chopperId).map((row) => ({ chopperId: row.chopperId, lines: [], share: num(row.percent) / 100 }))
    : [...groupBy(plan.lines, (line) => (plan.unnamed.includes(line.ticketNumber) ? '' : line.chopperId))].map(([chopperId, lines]) => ({ chopperId, lines, share: tons > 0 ? sum(lines, (line) => line.wetTons) / tons : null })))
  return {
    key: plan.key,
    label: plan.label,
    status: plan.status,
    mode: plan.mode,
    shares: plan.shares,
    problem: plan.problem,
    unnamed: plan.unnamed,
    chopperIds: plan.chopperIds.filter(Boolean),
    acres: plan.acres,
    loads: plan.lines.length,
    wetTons: tons,
    pay: held ? null : money(sum(parts.flatMap((part) => part.lines), (line) => chopperPay(line.pgcil))),
    rows: parts.map((part) => {
      const totals = { chopping: 0, swathing: 0, merging: 0, supportVehiclesInhouse: 0 }
      for (const key of Object.keys(totals)) totals[key] = money(sum(part.lines, (line) => line.pgcil[key]))
      const card = rateCardFor(program, (choppers || []).find((item) => item.id === part.chopperId), commodity)
      return {
        chopperId: part.chopperId,
        loads: plan.mode === 'percent' ? null : part.lines.length,
        wetTons: plan.mode === 'percent' ? tons * num(part.share) : sum(part.lines, (line) => line.wetTons),
        percent: part.share == null ? null : part.share * 100,
        acres: held ? null : part.acres ?? plan.acres,
        rateCard: part.chopperId ? lineRateCard(card, commodity) : null,
        ...totals,
        pay: held ? null : chopperPay(totals),
      }
    }),
  }
}

/** Fields whose choppers cannot be paid yet, each once, with what is missing. */
function chopperHolds(lines) {
  const holds = new Map()
  for (const line of lines || []) {
    if (!line.chopperHold) continue
    const { key, label, message } = line.chopperHold
    if (!holds.has(key)) holds.set(key, { key, label, message, loads: 0 })
    holds.get(key).loads += 1
  }
  return [...holds.values()]
}

/**
 * What each chopper on a shared field was figured at before fields were shared,
 * and what they are figured at now, on the same loads. For settling up with a
 * chopper who was already paid; nothing is saved.
 */
function chopperPayChange(ctx, present) {
  const shared = present.chopperFields.filter((field) => field.status !== 'single')
  if (!shared.length) return []
  const oldLines = presentHarvest({ ...ctx, trace: null, oldChopperMath: true }).lines
  const ids = new Set(shared.flatMap((field) => [...field.chopperIds, ...field.rows.map((row) => row.chopperId)]).filter(Boolean))
  return [...ids].map((chopperId) => {
    const extras = { company: (ctx.choppers || []).find((item) => item.id === chopperId), commodity: ctx.commodity }
    const now = settlementFor('chopper', chopperId, present.lines, extras)
    const old = settlementFor('chopper', chopperId, oldLines, extras)
    const before = old.lines.length ? old.net : 0
    const net = now.lines.length ? now.net : 0
    const waiting = shared.some((field) => field.status === 'hold' && (field.chopperIds.includes(chopperId) || field.rows.some((row) => row.chopperId === chopperId)))
    return { chopperId, before, now: net, waiting, difference: waiting ? null : money(net - before) }
  })
}

function spreadOwnedCost(lines, predicate, config, field, also) {
  if (!config || config.costMode !== 'owned') return
  const cost = F.ownedCampaignCost(config)
  if (!(cost > 0)) return
  const group = (lines || []).filter(predicate)
  if (!group.length) return
  const tons = group.reduce((sum, line) => sum + num(line.payTons), 0)
  let running = 0
  group.forEach((line, index) => {
    const share = tons > 0 ? cost * (num(line.payTons) / tons) : cost / group.length
    const amount = index === group.length - 1 ? money(cost - running) : money(share)
    note(line.ticketNumber, 'ownedSpread', { field, cost, config: F.normalizeOwnedCost(config), groupPayTons: tons, groupLoads: group.length, last: index === group.length - 1, running, amount, payTons: num(line.payTons), before: num(line.pgcil[field]) })
    if (index !== group.length - 1) running += amount
    line.pgcil[field] = money(num(line.pgcil[field]) + amount)
    if (also) line.pgcil[also] = money(num(line.pgcil[also]) + amount)
    line.pgcil.total = money(line.pgcil.total + amount)
  })
}

/**
 * An acre charge is the field's acres × rate, once. The per-load share is adjusted
 * so the cents on that field's loads add up to that total.
 */
function acreGroupKey(line) {
  if (line.acrePool === 'contract' && line.cutting) return `contract:${line.contractId || ''}|${line.cutting}`
  if (line.cutting) return `field:${line.fieldId || ''}|${line.cutting}`
  return `field:${line.fieldId || ''}`
}

function acreTargetFor(group, fields) {
  const line = group[0]
  if (line.acrePool === 'contract') return num(line.spreadAcres)
  if (line.cutting && line.spreadAcres != null) return num(line.spreadAcres)
  const field = fields.find((item) => item.id === line.fieldId)
  return field ? num(field.acres) : 0
}

function spreadAcreCharge(lines, fields, rate, read, write) {
  const groups = new Map()
  for (const line of lines) {
    const key = acreGroupKey(line)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(line)
  }
  for (const group of groups.values()) {
    const acres = acreTargetFor(group, fields)
    spreadTarget(group, money(acres * num(rate)), (line, amount, info) => {
      const current = read(line)
      write(line, amount, money(amount - current), { acres, rate: num(rate), ...info, before: current })
    })
  }
}

/** One amount over a group of loads by pay tons, or by `tonsOf`. The last load takes the cents left. */
function spreadTarget(group, target, write, tonsOf = (line) => num(line.payTons)) {
  const tons = group.reduce((sum, line) => sum + tonsOf(line), 0)
  let running = 0
  group.forEach((line, index) => {
    const share = tons > 0 ? target * (tonsOf(line) / tons) : target / group.length
    const last = index === group.length - 1
    const amount = last ? money(target - running) : money(share)
    write(line, amount, { target, groupPayTons: tons, groupLoads: group.length, last, running })
    if (!last) running += amount
  })
}

function cloneService(src) {
  return { ...(src || { basis: 'adjusted_ton', rate: 0 }) }
}

function fieldServiceCopy(src) {
  const bases = ['adjusted_ton', 'straight_ton', 'acre']
  return {
    basis: bases.includes(src?.basis) ? src.basis : 'adjusted_ton',
    rate: num(src?.rate),
  }
}

function ownRateRow(chopper, commodity) {
  const row = chopper && chopper.rates && chopper.rates[commodity]
  return row && typeof row === 'object' ? row : null
}

function rateCardFor(program, chopper, commodity) {
  const own = ownRateRow(chopper, commodity)
  const inhouse = chopper?.operatorType === 'inhouse'
  if (own) {
    return {
      own: true,
      chopping: inhouse ? F.normalizeOwnedCost(own.chopping) : fieldServiceCopy(own.chopping),
      swathing: F.acreService(own.swathing),
      merging: F.acreService(own.merging),
      support: inhouse ? F.normalizeOwnedCost(own.support) : { rate: Math.max(0, num(own.support?.rate)) },
    }
  }
  if (inhouse) {
    return {
      own: false,
      chopping: cloneService(program.choppingInhouse || program.chopping),
      swathing: F.acreService(program.swathingInhouse || program.swathing),
      merging: F.acreService(program.mergingInhouse || program.merging),
      support: null,
    }
  }
  return {
    own: false,
    chopping: cloneService(program.chopping),
    swathing: F.acreService(program.swathing),
    merging: F.acreService(program.merging),
    support: null,
  }
}

function describeChopperRates(program, chopper, commodity) {
  const card = rateCardFor(program, chopper, commodity)
  const inhouse = chopper?.operatorType === 'inhouse'
  return {
    source: card.own ? 'company' : 'program',
    inhouse,
    chopping: card.chopping,
    swathing: commodity === 'alfalfa_silage' ? card.swathing : null,
    merging: commodity === 'alfalfa_silage' ? card.merging : null,
    support: card.own ? card.support : inhouse ? program.supportVehiclesInhouse || F.blankOwnedCost() : program.supportVehicles || { rate: 0 },
    supportKind: inhouse ? 'inhouse' : 'flat',
  }
}

function spreadAcreCharges(lines, fields, program) {
  for (const key of ['chopping', 'swathing', 'merging']) {
    const buckets = new Map()
    for (const line of lines) {
      if (line.chopperHold || line.chopperShare || line.chopperParts) continue
      const service = line.rateCard?.[key] || program[key]
      if (service?.basis !== 'acre' || !(num(service.rate) > 0)) continue
      const id = `${key}|${num(service.rate)}|${acreGroupKey(line)}`
      if (!buckets.has(id)) buckets.set(id, { rate: service.rate, lines: [] })
      buckets.get(id).lines.push(line)
    }
    for (const bucket of buckets.values()) {
      spreadAcreCharge(
        bucket.lines,
        fields,
        bucket.rate,
        (line) => line.pgcil[key] || 0,
        (line, amount, delta, info) => {
          note(line.ticketNumber, 'acreSpread', { key, amount, ...info })
          line.pgcil[key] = amount
          line.pgcil.total = money(line.pgcil.total + delta)
        },
      )
    }
  }
  for (const extra of program.extras || []) {
    if (extra.method !== 'acre') continue
    spreadAcreCharge(
      lines,
      fields,
      extra.rate,
      (line) => line.pgcil.extras?.find((row) => row.id === extra.id)?.amount || 0,
      (line, amount, delta, info) => {
        note(line.ticketNumber, 'acreSpread', { key: 'extra', extraId: extra.id, name: extra.name || 'Other', amount, ...info })
        const row = line.pgcil.extras?.find((item) => item.id === extra.id)
        if (row) row.amount = amount
        line.pgcil.other = money((line.pgcil.other || 0) + delta)
        line.pgcil.total = money(line.pgcil.total + delta)
      },
    )
  }
}

/** An "Other" piece with one cost for the whole harvest, shared by every load by pay tons. */
function spreadCampaignExtras(lines, program) {
  for (const extra of program.extras || []) {
    const cost = F.extraCampaignCost(extra)
    if (!cost) continue
    spreadTarget(lines, cost, (line, amount, info) => {
      note(line.ticketNumber, 'campaignSpread', { extraId: extra.id, name: extra.name || 'Other', method: extra.method, rate: extra.rate, hours: extra.hours, amount, ...info })
      line.pgcil.extras.find((row) => row.id === extra.id).amount = amount
      line.pgcil.other = money(line.pgcil.other + amount)
      line.pgcil.total = money(line.pgcil.total + amount)
    })
  }
}

function sum(lines, pick) {
  return lines.reduce((total, line) => {
    const value = pick(line)
    return value == null || !Number.isFinite(Number(value)) ? total : total + Number(value)
  }, 0)
}

function summarize(lines) {
  const list = lines || []
  const matched = list.filter((line) => line.matched)
  const wet = sum(list, (l) => l.wetTons)
  const pay = sum(list, (l) => l.payTons)
  const matchedWet = sum(matched, (l) => l.wetTons)
  const weightedMoisture = matchedWet > 0 ? sum(matched, (l) => l.moisturePct * l.wetTons) / matchedWet : null
  const days = new Set(list.map((l) => F.localDay(l.arrivedAt || '')).filter(Boolean))
  const totals = {
    loads: list.length,
    matched: matched.length,
    moistureNeeded: list.filter((l) => l.moistureNeeded).length,
    overCap: list.filter((l) => l.overCap).length,
    held: list.filter((l) => l.holdGrower).length,
    days: days.size,
    wetTons: wet,
    payTons: pay,
    avgMoisturePct: weightedMoisture,
    avgDryMatterPct: weightedMoisture == null ? null : 100 - weightedMoisture,
    growerGross: sum(list, (l) => l.growerGross),
    mileageDeduct: sum(list, (l) => l.mileageDeduct),
    growerOnCheck: sum(list, (l) => l.growerOnCheck),
    growerHeld: sum(list, (l) => l.growerHeld),
    chopping: sum(list, (l) => l.pgcil.chopping),
    swathing: sum(list, (l) => l.pgcil.swathing),
    merging: sum(list, (l) => l.pgcil.merging),
    other: sum(list, (l) => l.pgcil.other),
    supportVehicles: sum(list, (l) => l.pgcil.supportVehicles),
    supportVehiclesInhouse: sum(list, (l) => l.pgcil.supportVehiclesInhouse),
    trucking: sum(list, (l) => l.pgcil.trucking),
    fuelSurcharge: sum(list, (l) => l.pgcil.fuelSurcharge),
    packing: sum(list, (l) => l.pgcil.packing),
    cover: sum(list, (l) => l.pgcil.cover),
    inoculant: sum(list, (l) => l.pgcil.inoculant),
    labour: sum(list, (l) => l.pgcil.labour),
    pgcil: sum(list, (l) => l.pgcil.total),
    chopperHeld: list.filter((l) => l.chopperHold).length,
    miles: sum(list, (l) => l.miles),
    correctedBushels: sum(list, (l) => l.dryCorn?.correctedBushels),
    cornValue: sum(list, (l) => l.dryCorn?.cornValue),
    moistureAdjust: sum(list, (l) => l.dryCorn?.premium),
    fmDock: sum(list, (l) => l.dryCorn?.fmDock),
    assessment: sum(list, (l) => l.dryCorn?.assessment),
    silageAssessment: sum(list, (l) => l.silageAssessment),
  }
  totals.growerTotal = totals.growerOnCheck + totals.growerHeld
  // What is held from a silage check still goes to the state board, so it stays a cost of the feed.
  totals.allIn = money(totals.growerTotal + totals.silageAssessment + totals.pgcil)
  totals.perPayTon = pay > 0 ? totals.allIn / pay : null
  totals.perWetTon = wet > 0 ? totals.allIn / wet : null
  totals.perBushel = totals.correctedBushels > 0 ? totals.allIn / totals.correctedBushels : null
  return totals
}

function statementRate(value, payTons, dmPounds) {
  return {
    total: value,
    perPayTon: payTons > 0 ? value / payTons : null,
    perDmPound: dmPounds > 0 ? value / dmPounds : null,
  }
}

/**
 * One commodity statement. Shrink is the extra cost of the feed that remains
 * after the dairy feed-shrink percent. Interest runs from the first load
 * through the statement date at the annual rate.
 */
function commodityStatement(lines, options = {}) {
  const list = lines || []
  const totals = summarize(list)
  const growers = new Set(list.map((line) => String(line.growerId || line.customer || '').trim()).filter(Boolean))
  const trucks = new Set(list.map((line) => truckKey(line.truckNumber)).filter(Boolean))
  const dates = list.map((line) => F.localDay(line.arrivedAt || '')).filter(Boolean).sort()
  const dateKeys = [...new Set(dates)]
  const growerKeys = [...growers]
  const truckKeys = [...trucks]
  const moistureWeight = totals.avgMoisturePct == null ? 0 : sum(list.filter((line) => line.matched), (line) => line.wetTons)
  const shrinkPercent = Math.min(40, Math.max(0, num(options.shrinkPercent)))
  const annualInterestPercent = num(options.annualInterestPercent)
  const dayCountBasis = Number(options.dayCountBasis) === 360 ? 360 : 365
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(options.asOf || '')) ? String(options.asOf) : F.localDay()
  const start = dates[0] || asOf
  const interestDays = Math.max(0, Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000))
  const dmPounds = totals.avgDryMatterPct != null && totals.wetTons > 0 ? totals.wetTons * (totals.avgDryMatterPct / 100) * 2000 : null
  const facility = money(totals.packing + totals.cover + totals.inoculant + totals.labour)
  const trucking = money(totals.trucking + totals.fuelSurcharge)
  const other = money(totals.swathing + totals.merging + totals.other + totals.supportVehicles + totals.silageAssessment)
  const base = money(totals.growerTotal + totals.chopping + trucking + facility + other)
  const shrink = shrinkPercent > 0 && shrinkPercent < 100 ? money((base * shrinkPercent) / (100 - shrinkPercent)) : 0
  const interest = money((base + shrink) * (annualInterestPercent / 100) * (interestDays / dayCountBasis))
  return {
    loads: totals.loads,
    days: dateKeys.length,
    growers: growerKeys.length,
    trucks: truckKeys.length,
    growerKeys,
    truckKeys,
    dateKeys,
    moistureWeight,
    wetTons: totals.wetTons,
    payTons: totals.payTons,
    avgMoisturePct: totals.avgMoisturePct,
    avgDryMatterPct: totals.avgDryMatterPct,
    dmPounds,
    first: dateKeys[0] || '',
    last: dateKeys[dateKeys.length - 1] || '',
    asOf,
    shrinkPercent,
    annualInterestPercent,
    interestDays,
    dayCountBasis,
    chopperHeld: totals.chopperHeld,
    grower: statementRate(money(totals.growerTotal), totals.payTons, dmPounds),
    chopping: statementRate(money(totals.chopping), totals.payTons, dmPounds),
    trucking: statementRate(trucking, totals.payTons, dmPounds),
    pgcil: statementRate(facility, totals.payTons, dmPounds),
    other: statementRate(other, totals.payTons, dmPounds),
    shrink: statementRate(shrink, totals.payTons, dmPounds),
    interest: statementRate(interest, totals.payTons, dmPounds),
    allIn: statementRate(money(base + shrink + interest), totals.payTons, dmPounds),
  }
}

const HMC_BANDS = [
  { minMoisture: 0, maxMoisture: 0.2399, payoutPerBu: -0.15 },
  { minMoisture: 0.24, maxMoisture: 0.2499, payoutPerBu: -0.05 },
  { minMoisture: 0.25, maxMoisture: 0.2799, payoutPerBu: 0 },
  { minMoisture: 0.28, maxMoisture: 0.2999, payoutPerBu: 0.05 },
  { minMoisture: 0.3, maxMoisture: 0.35, payoutPerBu: 0.1 },
  { minMoisture: 0.3501, maxMoisture: 1, payoutPerBu: -0.05 },
]

/** Moisture is a percent as typed: 35 is 35%, 1 is 1%. */
function asFraction(value) {
  return R.hmcRuleEntryFraction(value)
}

function hmcBandPayout(moisture, bands) {
  if (!Number.isFinite(moisture) || moisture === 0) return 0
  const rounded = Math.round(moisture * 10000) / 10000
  const list = bands && bands.length ? bands : HMC_BANDS
  for (const band of list) {
    if (rounded >= num(band.minMoisture) && rounded <= num(band.maxMoisture)) return num(band.payoutPerBu)
  }
  return -0.05
}

function hmcDaySpan(start, end) {
  const from = Date.parse(String(start || '').slice(0, 10))
  const to = Date.parse(String(end || '').slice(0, 10))
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0
  return Math.max(0, Math.round((to - from) / 86400000))
}

function hmcCarry(principal, start, end, interest) {
  const rate = num(interest?.annualRatePercent) / 100
  const basis = Number(interest?.dayCountBasis) === 360 ? 360 : 365
  return Math.max(0, num(principal)) * rate * (hmcDaySpan(start, end) / basis)
}

function hmcPgcilPerTon(pgcil) {
  const row = pgcil || {}
  return (
    num(row.packingPerTon) +
    num(row.grindingPerTon) +
    num(row.coveringPerTon) +
    num(row.inoculantPerTon) +
    num(row.labourPerTon) +
    num(row.electricityPerTon)
  )
}

function hmcTranchePrice(tranche) {
  return R.hmcRuleTranchePrice(tranche)
}

/** The state corn checkoff held from a grower's pay (negative), each load at its own rule. */
function hmcAssessment(tranches, pool) {
  return Rules.hmcAssessment({
    items: pool.items,
    bushels: pool.correctedBushels,
    gross: () => R.hmcRuleBlend(tranches, 0, pool.correctedBushels, pool.premium - num(pool.qualityDock), 0).gross,
  })
}

function hmcPool(loads, bands, fees, contract) {
  const pool = {
    deliveredTons: 0,
    correctedTons: 0,
    correctedBushels: 0,
    premium: 0,
    qualityDock: 0,
    padDock: 0,
    pullOut: 0,
    moistureWeighted: 0,
    moistureW: 0,
    dmPounds: 0,
    items: [],
  }
  for (const load of loads) {
    const moisture = asFraction(load.testedMoisture ?? load.moisturePct)
    const premiumMoisture = load.nightBefore ? Math.max(0, moisture - 0.02) : moisture
    const corrected = num(load.deliveredTons) * (1 - (moisture - 0.155))
    const bushels = corrected * 35.71
    pool.deliveredTons += num(load.deliveredTons)
    pool.correctedTons += corrected
    pool.correctedBushels += bushels
    pool.items.push({ load, bushels })
    pool.premium += bushels * hmcBandPayout(premiumMoisture, bands)
    pool.qualityDock += R.hmcRuleLoadDock(load, contract, moisture, bushels)
    if (load.padDockApplied ?? num(load.padDockFee) > 0) pool.padDock += R.hmcRulePadDock(load, fees)
    if (load.pullOutApplied ?? num(load.pullOutFee) > 0) pool.pullOut += R.hmcRulePullOut(load, fees)
    if (moisture > 0 && corrected > 0) {
      pool.moistureWeighted += moisture * corrected
      pool.moistureW += corrected
    }
    if (moisture > 0 && num(load.deliveredTons) > 0) pool.dmPounds += num(load.deliveredTons) * (1 - moisture) * 2000
  }
  return pool
}

function hmcFirstDate(loads) {
  let first = ''
  for (const load of loads || []) {
    const day = F.localDay(load.date || load.receivedAt || '')
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && (!first || day < first)) first = day
  }
  return first
}

function statementFromParts(parts) {
  const pay = Math.round(num(parts.payTons) * 1000) / 1000
  const dm = parts.dmPounds == null ? null : Math.round(num(parts.dmPounds) * 1000) / 1000
  const moisture = parts.avgMoisturePct == null ? null : Math.round(parts.avgMoisturePct * 10000) / 10000
  const grower = money(parts.grower)
  const chopping = money(parts.chopping)
  const trucking = money(parts.trucking)
  const pgcil = money(parts.pgcil)
  const other = money(parts.other)
  const shrink = money(parts.shrink)
  const interest = money(parts.interest)
  const dates = [...(parts.dateKeys || [])].sort()
  return {
    loads: parts.loads,
    days: dates.length,
    growers: (parts.growerKeys || []).length,
    trucks: (parts.truckKeys || []).length,
    growerKeys: [...(parts.growerKeys || [])],
    truckKeys: [...(parts.truckKeys || [])],
    dateKeys: dates,
    moistureWeight: num(parts.moistureWeight),
    wetTons: Math.round(num(parts.wetTons) * 1000) / 1000,
    payTons: pay,
    avgMoisturePct: moisture,
    avgDryMatterPct: moisture == null ? null : Math.round((100 - moisture) * 10000) / 10000,
    dmPounds: dm,
    first: dates[0] || '',
    last: dates[dates.length - 1] || '',
    asOf: parts.asOf,
    shrinkPercent: parts.shrinkPercent,
    annualInterestPercent: parts.annualInterestPercent,
    interestDays: parts.interestDays,
    dayCountBasis: parts.dayCountBasis,
    chopperHeld: num(parts.chopperHeld),
    carryNote: parts.carryNote || '',
    grower: statementRate(grower, pay, dm),
    chopping: statementRate(chopping, pay, dm),
    trucking: statementRate(trucking, pay, dm),
    pgcil: statementRate(pgcil, pay, dm),
    other: statementRate(other, pay, dm),
    shrink: statementRate(shrink, pay, dm),
    interest: statementRate(interest, pay, dm),
    allIn: statementRate(money(grower + chopping + trucking + pgcil + other + shrink + interest), pay, dm),
  }
}

/**
 * High moisture corn statement using the same shrink, PGCIL, and interest
 * as Dairy Analytics. A load is priced on its contract. A load with no
 * contract, or on a contract with no CME price, is unpriced: it adds tons and no dollars.
 */
function hmcCommodityStatement(input = {}) {
  const [contracts, saved] = R.hmcRulePaidView(input.contracts || [], input.loads || [])
  // A rejected load never went in the pile, so it adds no tons and no dollars.
  const loads = saved.filter((load) => !R.hmcRuleRejected(load))
  const settings = input.settings || {}
  const interest = settings.interest || {}
  const fees = settings.fees || {}
  const bands = settings.moistureBands
  const shrinkPercent = Math.min(40, Math.max(0, num(settings.feedShrinkPercent)))
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(input.asOf || '')) ? String(input.asOf) : F.localDay()
  const through = /^\d{4}-\d{2}-\d{2}$/.test(String(interest.carryThroughDate || '').slice(0, 10))
    ? String(interest.carryThroughDate).slice(0, 10)
    : asOf
  const buckets = new Map()
  const loose = []
  for (const load of loads) {
    const mine = contracts.filter((contract) => contract && contract.growerId && contract.growerId === load.growerId)
    const contract = mine.find((item) => item.id && item.id === load.contractId)
    if (!contract || !R.hmcRuleContractPriced(contract)) {
      loose.push(load)
      continue
    }
    if (!buckets.has(contract.id)) buckets.set(contract.id, { contract, loads: [] })
    buckets.get(contract.id).loads.push(load)
  }
  const growerKeys = new Set()
  const truckKeys = new Set()
  const dateKeys = new Set()
  const seen = new Set()
  let wetTons = 0
  let payTons = 0
  let dmPounds = 0
  let moistureWeight = 0
  let moistureSum = 0
  let grower = 0
  let pgcil = 0
  let shrink = 0
  let interestTotal = 0
  const remember = (load) => {
    const id = load.id || `${load.ticketNumber || ''}|${load.date || ''}|${load.growerId || ''}`
    seen.add(id)
    const day = F.localDay(load.date || load.receivedAt || '')
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) dateKeys.add(day)
    const growerId = String(load.growerId || '').trim()
    if (growerId) growerKeys.add(growerId)
    const truck = truckKey(load.truckNumber)
    if (truck) truckKeys.add(truck)
  }
  for (const bucket of buckets.values()) {
    const pool = hmcPool(bucket.loads, bands, fees, bucket.contract)
    const start =
      interest.pgcilStartMode === 'fixed'
        ? String(interest.carryStartDate || '').slice(0, 10)
        : hmcFirstDate(bucket.loads) || String(interest.carryStartDate || '').slice(0, 10)
    const tranches = bucket.contract.tranches && bucket.contract.tranches.length
      ? bucket.contract.tranches
      : [{ option: 'opt2_dec_2026', cmePrice: 0, basis: 0, setPricePerBu: 0, percentOfTons: 1, payoutDueDate: '2026-12-10' }]
    const assessment = hmcAssessment(tranches, pool)
    const average = pool.moistureW > 0 ? pool.moistureWeighted / pool.moistureW : null
    for (const load of bucket.loads) remember(load)
    for (const tranche of tranches) {
      const share = num(tranche.percentOfTons)
      const price = hmcTranchePrice(tranche)
      const delivered = pool.deliveredTons * share
      const corrected = pool.correctedTons * share
      const bushels = pool.correctedBushels * share
      const netAfter = price * bushels + pool.premium * share - pool.qualityDock * share + assessment * share - pool.padDock * share - pool.pullOut * share
      const rate = hmcPgcilPerTon(settings.pgcil)
      const finish = Math.max(0, (price / 56) * 2000 + rate)
      const remain = 1 - shrinkPercent / 100
      const grossUp = 1 + shrinkPercent / 100
      const before = Math.max(0, corrected * remain) * finish
      const after = Math.max(0, corrected) * finish * grossUp
      const pgcilCost = corrected * rate
      const due = String(tranche.payoutDueDate || '').slice(0, 10)
      grower += netAfter
      pgcil += pgcilCost
      shrink += Math.max(0, after - before)
      interestTotal += hmcCarry(pgcilCost, start, through, interest) + hmcCarry(netAfter, due, through, interest)
      wetTons += delivered
      payTons += corrected
      dmPounds += pool.dmPounds * share
      if (average != null && corrected > 0) {
        moistureSum += average * corrected
        moistureWeight += corrected
      }
    }
  }
  for (const load of loose) {
    remember(load)
    const moisture = asFraction(load.testedMoisture ?? load.moisturePct)
    const delivered = num(load.deliveredTons)
    const corrected = delivered * (1 - (moisture - 0.155))
    wetTons += delivered
    payTons += corrected
    if (moisture > 0 && corrected > 0) {
      moistureSum += moisture * corrected
      moistureWeight += corrected
      dmPounds += delivered * (1 - moisture) * 2000
    }
  }
  const dates = [...dateKeys].sort()
  return statementFromParts({
    loads: seen.size,
    growerKeys: [...growerKeys],
    truckKeys: [...truckKeys],
    dateKeys: dates,
    moistureWeight,
    wetTons,
    payTons,
    avgMoisturePct: moistureWeight > 0 ? (moistureSum / moistureWeight) * 100 : null,
    dmPounds: dmPounds > 0 ? dmPounds : null,
    asOf,
    shrinkPercent,
    annualInterestPercent: num(interest.annualRatePercent),
    interestDays: hmcDaySpan(dates[0] || asOf, through),
    dayCountBasis: Number(interest.dayCountBasis) === 360 ? 360 : 365,
    carryNote: `Shrink ${shrinkPercent}% · HMC shrink extra, PGCIL interest, and payout interest at ${num(interest.annualRatePercent)}%`,
    grower,
    chopping: 0,
    trucking: 0,
    pgcil,
    other: 0,
    shrink,
    interest: interestTotal,
  })
}

/** One total row. Days, growers, and trucks are counted once across commodities. */
function combineCommodityStatements(statements) {
  const list = (statements || []).filter(Boolean)
  const growerKeys = [...new Set(list.flatMap((statement) => statement.growerKeys || []))]
  const truckKeys = [...new Set(list.flatMap((statement) => statement.truckKeys || []))]
  const dateKeys = [...new Set(list.flatMap((statement) => statement.dateKeys || []))].sort()
  const moistureWeight = list.reduce((sum, statement) => sum + num(statement.moistureWeight), 0)
  const moistureSum = list.reduce(
    (sum, statement) => sum + (statement.avgMoisturePct == null ? 0 : statement.avgMoisturePct * num(statement.moistureWeight)),
    0,
  )
  const dmKnown = list.some((statement) => statement.dmPounds != null)
  const first = list.find((statement) => statement.asOf) || {}
  return statementFromParts({
    loads: list.reduce((sum, statement) => sum + num(statement.loads), 0),
    growerKeys,
    truckKeys,
    dateKeys,
    moistureWeight,
    wetTons: list.reduce((sum, statement) => sum + num(statement.wetTons), 0),
    payTons: list.reduce((sum, statement) => sum + num(statement.payTons), 0),
    avgMoisturePct: moistureWeight > 0 ? moistureSum / moistureWeight : null,
    dmPounds: dmKnown ? list.reduce((sum, statement) => sum + num(statement.dmPounds), 0) : null,
    asOf: first.asOf || '',
    shrinkPercent: first.shrinkPercent || 0,
    annualInterestPercent: first.annualInterestPercent || 0,
    interestDays: hmcDaySpan(dateKeys[0] || first.asOf, first.asOf),
    dayCountBasis: first.dayCountBasis || 365,
    chopperHeld: list.reduce((sum, statement) => sum + num(statement.chopperHeld), 0),
    carryNote: 'Each commodity keeps its own shrink and interest. The total adds those dollars.',
    grower: list.reduce((sum, statement) => sum + num(statement.grower?.total), 0),
    chopping: list.reduce((sum, statement) => sum + num(statement.chopping?.total), 0),
    trucking: list.reduce((sum, statement) => sum + num(statement.trucking?.total), 0),
    pgcil: list.reduce((sum, statement) => sum + num(statement.pgcil?.total), 0),
    other: list.reduce((sum, statement) => sum + num(statement.other?.total), 0),
    shrink: list.reduce((sum, statement) => sum + num(statement.shrink?.total), 0),
    interest: list.reduce((sum, statement) => sum + num(statement.interest?.total), 0),
  })
}

function groupBy(lines, keyOf) {
  const groups = new Map()
  for (const line of lines || []) {
    const key = keyOf(line) || ''
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(line)
  }
  return groups
}

/**
 * One settlement for a grower, chopper, or trucking company.
 * @param {'grower' | 'chopper' | 'trucking'} kind
 */
function displayTruck(lines) {
  const counts = new Map()
  for (const line of lines || []) {
    const label = String(line.truckNumber || '').trim()
    if (!label) continue
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  if (!counts.size) return 'No truck number'
  return [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], undefined, { numeric: true }),
  )[0][0]
}

/** One group per truck number, with hauling dollars. Blank truck numbers stay together. */
function truckGroups(lines) {
  const groups = new Map()
  for (const line of lines || []) {
    const key = truckKey(line.truckNumber)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(line)
  }
  return [...groups.entries()]
    .map(([key, groupLines]) => {
      const totals = summarize(groupLines)
      return {
        key,
        label: displayTruck(groupLines),
        lines: groupLines,
        totals,
        net: money(totals.trucking + totals.fuelSurcharge),
      }
    })
    .sort((a, b) => {
      if (!a.key) return 1
      if (!b.key) return -1
      return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' })
    })
}

function haulSettlement(kind, id, mine, extra = {}) {
  const totals = summarize(mine)
  const gross = money(totals.trucking + totals.fuelSurcharge)
  return {
    kind,
    id,
    lines: mine,
    totals,
    gross,
    deductions: 0,
    held: 0,
    net: gross,
    trucks: truckGroups(mine),
    ...extra,
  }
}

function blankFuelUse() {
  return {
    redGallons: 0,
    redPricePerGallon: 0,
    clearGallons: 0,
    clearPricePerGallon: 0,
    defGallons: 0,
    defPricePerGallon: 0,
    mobilizationFee: 0,
  }
}

function readFuelUse(record, commodity) {
  const row = (record && record.fuelUse && record.fuelUse[commodity]) || {}
  const blank = blankFuelUse()
  const out = { ...blank }
  for (const key of Object.keys(blank)) out[key] = num(row[key])
  return out
}

/** Gallons × the entered price, plus the mobilization fee for the trip to and from the job. */
function fuelCharges(usage, fuelKind) {
  const row = usage || blankFuelUse()
  const red = money(num(row.redGallons) * num(row.redPricePerGallon))
  const clear = money(num(row.clearGallons) * num(row.clearPricePerGallon))
  const def = money(num(row.defGallons) * num(row.defPricePerGallon))
  const mobilization = money(row.mobilizationFee)
  const deduct = money((fuelKind === 'clear' ? clear : red) + def)
  return { red, clear, def, mobilization, deduct }
}

function blankPackerService() {
  return {
    payBasis: 'ton',
    rate: 0,
    hours: 0,
    tonsOverride: 0,
    comeFullLeaveFull: true,
    redGallons: 0,
    redPricePerGallon: 0,
    defGallons: 0,
    defPricePerGallon: 0,
    mobilizationFee: 0,
  }
}

function readPackerService(company, commodity) {
  const row = (company && company.service && company.service[commodity]) || {}
  return {
    payBasis: row.payBasis === 'hour' ? 'hour' : 'ton',
    rate: num(row.rate),
    hours: num(row.hours),
    tonsOverride: num(row.tonsOverride),
    comeFullLeaveFull: row.comeFullLeaveFull !== false,
    redGallons: num(row.redGallons),
    redPricePerGallon: num(row.redPricePerGallon),
    defGallons: num(row.defGallons),
    defPricePerGallon: num(row.defPricePerGallon),
    mobilizationFee: num(row.mobilizationFee),
  }
}

/**
 * Hired packer bill. Come Full Leave Full means the main company supplies fuel
 * and DEF, so those gallons are not deducted. Otherwise red diesel and DEF
 * bought from the main company come off the packing check.
 */
function packerBill(company, commodity, tons) {
  const service = readPackerService(company, commodity)
  const pay = service.payBasis === 'hour' ? money(service.hours * service.rate) : money(num(tons) * service.rate)
  const fuel = service.comeFullLeaveFull ? { ...fuelCharges({}, 'red'), mobilization: money(service.mobilizationFee) } : fuelCharges(service, 'red')
  return {
    companyId: company?.id || '',
    name: company?.name || 'Packer',
    operatorType: company?.operatorType === 'inhouse' ? 'inhouse' : 'custom',
    service,
    tons: num(tons),
    pay,
    mobilization: fuel.mobilization,
    red: service.comeFullLeaveFull ? 0 : fuel.red,
    def: service.comeFullLeaveFull ? 0 : fuel.def,
    fuelDeduct: service.comeFullLeaveFull ? 0 : fuel.deduct,
    net: money(pay + fuel.mobilization - (service.comeFullLeaveFull ? 0 : fuel.deduct)),
  }
}

function privatePackerCompany(company) {
  if (!company || company.active === false) return false
  if (company.operatorType === 'inhouse') return false
  if (company.privatePacker === false) return false
  return true
}

function campaignPackerTons(service, campaignTons) {
  if (service.payBasis === 'hour') return 0
  if (num(service.tonsOverride) > 0) return num(service.tonsOverride)
  return num(campaignTons)
}

/** Delivered tons a per-ton packer is paid for on HMC. A load rejected for heat never went in the pile, so it adds none. */
function hmcPackerTons(loads) {
  return (loads || []).reduce((total, load) => total + (R.hmcRuleRejected(load) ? 0 : num(load?.deliveredTons)), 0)
}

/** Private packer bills for one commodity. Off until the commodity says yes. */
function campaignPackerBills(packers, commodity, campaignTons, enabled) {
  if (enabled !== true) return []
  return (packers || []).filter(privatePackerCompany).map((company) => {
    const service = readPackerService(company, commodity)
    return packerBill(company, commodity, campaignPackerTons(service, campaignTons))
  })
}

function applyFuel(settlement, usage, fuelKind) {
  const fuel = fuelCharges(usage, fuelKind)
  return {
    ...settlement,
    fuel,
    mobilization: fuel.mobilization,
    deductions: fuel.deduct,
    net: money(settlement.gross + fuel.mobilization - fuel.deduct),
  }
}

function settlementFor(kind, id, lines, extras = {}) {
  if (kind === 'truck') {
    const key = truckKey(id)
    const mine = onWorkTons((lines || []).filter((line) => truckKey(line.truckNumber) === key), 'haulTons')
    return haulSettlement(kind, key, mine, { truckLabel: displayTruck(mine) })
  }
  const pick =
    kind === 'grower' ? (l) => l.growerId : kind === 'chopper' ? (l) => l.chopperId : (l) => l.truckingCompanyId
  const theirs = (kind === 'chopper' ? chopperLines(lines) : lines || []).filter((line) => (pick(line) || '') === (id || ''))
  const mine = kind === 'grower' ? theirs : onWorkTons(theirs, kind === 'chopper' ? 'chopTons' : 'haulTons')
  const totals = summarize(mine)
  if (kind === 'grower') {
    return {
      kind,
      id,
      lines: mine,
      totals,
      gross: money(totals.growerGross),
      deductions: money(totals.mileageDeduct),
      silageAssessment: money(totals.silageAssessment),
      held: money(totals.growerHeld),
      net: money(totals.growerOnCheck),
    }
  }
  if (kind === 'chopper') {
    const gross = chopperPay(totals)
    const heldFields = chopperHolds(mine)
    const settlement = { kind, id, lines: mine, totals, gross, deductions: 0, held: 0, net: gross, heldFields }
    // Nothing is payable yet, so the trip fee and fuel wait for the first field that is.
    if (mine.length && mine.every((line) => line.chopperHold)) return { ...settlement, fuel: fuelCharges({}, 'red'), mobilization: 0 }
    return applyFuel(
      settlement,
      extras.fuelUse || readFuelUse(extras.company, extras.commodity),
      'red',
    )
  }
  return applyFuel(haulSettlement(kind, id, mine), extras.fuelUse || readFuelUse(extras.company, extras.commodity), 'clear')
}

function settlementParties(kind, lines) {
  if (kind === 'truck') return truckGroups(lines).map((group) => group.key)
  const pick =
    kind === 'grower' ? (l) => l.growerId : kind === 'chopper' ? (l) => l.chopperId : (l) => l.truckingCompanyId
  return [...groupBy(kind === 'chopper' ? chopperLines(lines) : lines, pick).keys()]
}

function addCell(cells, key, amount) {
  const id = key || 'unscheduled'
  cells[id] = money(num(cells[id]) + num(amount))
}

/**
 * What one high moisture corn load pays, by pricing option, before its docks.
 * `calculateLoad` is the main window's load math, the one the Settlements screen
 * pays from. Without the main window (node, or before it has loaded) the same
 * rules are worked out here.
 */
function hmcLoadPay(load, contract, settings, calculateLoad) {
  const testedMoisture = load.testedMoisture ?? load.moisturePct
  const priced = R.hmcRuleContractPriced(contract)
  const tranches = priced ? contract.tranches.filter(Boolean) : []
  let result
  if (typeof calculateLoad === 'function') {
    result = calculateLoad({
      testedBushelWeight: load.testedBushelWeight,
      testedMoisture,
      foreignMaterial: load.foreignMaterial,
      deliveredTons: load.deliveredTons,
      nightBefore: load.nightBefore,
      ...R.hmcRuleQuality(load, contract),
      correctionSlope: contract?.correctionSlope ?? 0.25,
      contractPricePerBu: 0,
      tranches,
      moistureBands: settings.moistureBands,
    })
  } else {
    const pool = hmcPool([load], settings.moistureBands, {}, contract)
    const blend = R.hmcRuleBlend(tranches, 0, pool.correctedBushels, pool.premium - pool.qualityDock, hmcAssessment(tranches, pool))
    result = { correctedBushels: pool.correctedBushels, blendedPricePerBu: blend.price, tranchePayouts: blend.rows, grossPayout: blend.gross }
  }
  const fees = settings.fees || {}
  const padDock = (load.padDockApplied ?? num(load.padDockFee) > 0) ? R.hmcRulePadDock(load, fees) : 0
  const pullOut = (load.pullOutApplied ?? num(load.pullOutFee) > 0) ? R.hmcRulePullOut(load, fees) : 0
  const shares = tranches.reduce((sum, tranche) => sum + num(tranche.percentOfTons), 0)
  return {
    bushels: num(result.correctedBushels),
    assessment: Rules.savedRule(Rules.hmcRule(load), { bushels: result.correctedBushels, gross: result.grossPayout }),
    pricePerBu: num(result.blendedPricePerBu),
    byTranche: tranches.map((tranche, index) => {
      const row = result.tranchePayouts[index]
      return { tranche, amount: num(row.share) * num(row.net) - ((padDock + pullOut) * num(tranche.percentOfTons)) / shares }
    }),
  }
}

/** The assessment rule of one high moisture corn load with what it held, as kept when the load is paid. */
function hmcLoadAssessment(load, contracts, settings, calculateLoad) {
  const contract = (contracts || []).find((item) => item && item.id === load.contractId) || null
  return hmcLoadPay(load, contract, settings || {}, calculateLoad).assessment
}

/** What the calendar says under a grower: loads held off the check, and payout shares that do not add up. */
function calendarNotes(row, commodity) {
  const usd = (value) => num(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  const notes = []
  for (const reason of new Set(row.held.map((load) => load.reason))) {
    const loads = row.held.filter((load) => load.reason === reason)
    notes.push(`Held, not in the totals: ${loads.length} load${loads.length === 1 ? '' : 's'} ${reason}, ${usd(loads.reduce((sum, load) => sum + load.amount, 0))} (ticket ${loads.map((load) => load.ticketNumber).join(', ')})`)
  }
  for (const reason of new Set(row.waiting.map((load) => load.reason))) {
    const loads = row.waiting.filter((load) => load.reason === reason)
    notes.push(`Not priced, not in the totals: ${loads.length} load${loads.length === 1 ? '' : 's'} (ticket ${loads.map((load) => load.ticketNumber).join(', ')}). ${reason}${reason.startsWith('No ') ? ' for this grower' : ' on the load list'}.`)
  }
  for (const { contractName, percent } of row.shareWarnings) {
    const effect =
      commodity === 'hmc' || isDryCorn(commodity)
        ? 'Fix the shares on the contract before you pay.'
        : percent < 100
          ? 'The rest is owed and listed as not scheduled.'
          : 'Each payment is scaled down to the total owed.'
    notes.push(`Payout shares on ${contractName} add up to ${percent}%, not 100%. ${effect}`)
  }
  return notes
}

/**
 * A contract's loads by harvest window, with the last day of each. The 30 days
 * run from that day, so each alfalfa cutting has its own payment date.
 */
function harvestWindows(contract, lines, commodity) {
  if (commodity !== 'alfalfa_silage' || !lines.length) return [{ cutting: '', end: forms.harvestEnd(contract, lines), lines }]
  return [...groupBy(lines, (line) => line.cutting || '')].map(([cutting, group]) => ({ cutting, end: forms.harvestEnd(contract, group, cutting), lines: group }))
}

/** Splits a total to the cent over loads in proportion to what each one figures to. The parts always add up to the total. */
function shareCents(total, weights) {
  const target = Math.round(num(total) * 100)
  const parts = weights.map((weight) => Math.max(0, num(weight)))
  const sum = parts.reduce((acc, part) => acc + part, 0)
  if (!(sum > 0) || !(target > 0)) return parts.map(() => 0)
  const exact = parts.map((part) => (part * target) / sum)
  const out = exact.map(Math.floor)
  const left = target - out.reduce((acc, value) => acc + value, 0)
  const order = exact.map((value, index) => index).sort((a, b) => exact[b] - out[b] - (exact[a] - out[a]) || a - b)
  for (let i = 0; i < left; i++) out[order[i % order.length]] += 1
  return out.map((value) => value / 100)
}

/** The facts of a load a payment is made on: which load it is and what it was paid for. */
function payFacts(line) {
  return {
    loadId: line.loadId || line.ticketNumber || '',
    ticketNumber: String(line.ticketNumber || line.loadId || ''),
    date: F.localDay(line.arrivedAt || '') || String(line.arrivedWall || line.sampleDate || '').slice(0, 10),
    // Payments of a load with no ticket number are recorded under this day, so it stays as it was.
    keyDate: String(line.arrivedAt || line.arrivedWall || line.sampleDate || '').slice(0, 10),
    tons: line.payTons != null ? num(line.payTons) : num(line.wetTons),
    moisturePct: line.moisturePct ?? null,
    rate: num(line.growerPrice),
    deduct: num(line.mileageDeduct),
    onCheck: num(line.growerOnCheck),
    ...(line.assessmentRule ? { assessment: lineAssessment(line) } : {}),
  }
}

/** The assessment rule of a Dry Corn or silage line with what it held, as kept with a payment. */
function lineAssessment(line) {
  return line.assessmentRule ? Rules.savedRule(line.assessmentRule, { bushels: line.dryCorn?.correctedBushels, gross: line.dryCorn?.grossPay, tons: line.wetTons }) : null
}

/**
 * What every grower is paid and when. This is the one payable figure: the
 * calendar shows it, and the QuickBooks export and sync send it.
 *
 * One row per grower. Columns are payout dates from the contract tranches.
 * `row.shares` is each load's part of each payout, and always adds up to the
 * cells. `row.held` is the loads the settlement holds off the check.
 * A landowner split, when the contract asks for separate checks, is a sub row.
 * The lien holder is a sub row on the grower's check, not a second payment.
 */
function payoutCalendar(input = {}) {
  const growers = input.growers || []
  const commodity = input.commodity
  const columns = new Map()
  const rows = []
  const remember = (key, label) => {
    if (!columns.has(key)) columns.set(key, label || key)
  }
  remember('unscheduled', 'Not scheduled')

  /** Contracts whose payout shares do not add up to 100%. */
  function badShares(contracts) {
    const out = []
    for (const contract of contracts) {
      const tranches = (contract.tranches || []).filter(Boolean)
      const percent = Math.round(tranches.reduce((sum, tranche) => sum + num(tranche.percentOfTons), 0) * 10000) / 100
      if (tranches.length && Math.abs(percent - 100) > 0.05) out.push({ contractId: contract.id, contractName: contract.name || 'Contract', percent })
    }
    return out
  }

  function pushRow(grower, payments, held, shareWarnings, waiting = []) {
    const growerCells = {}
    const shares = []
    const owners = new Map()
    for (const payment of payments) {
      const owner = R.hmcRuleLandowner(payment.contract, grower)
      const share = R.hmcRuleSplit(payment.amount, owner)
      const key = payment.date || 'unscheduled'
      remember(key, key === 'unscheduled' ? 'Not scheduled' : payment.label || payment.date)
      addCell(growerCells, key, share.grower)
      const weights = payment.items.map((item) => item.amount)
      const growerParts = shareCents(share.grower, weights)
      const ownerParts = shareCents(share.landowner, weights)
      payment.items.forEach((item, index) => {
        shares.push({ load: item.load, key, contractId: payment.contract?.id || '', grower: growerParts[index], landowner: ownerParts[index] })
      })
      if (!owner.on) continue
      const id = payment.contract?.id || ''
      if (!owners.has(id)) {
        owners.set(id, {
          contractId: id,
          contractName: payment.contract?.name || '',
          name: owner.name,
          percent: share.percent,
          percentMissing: owner.percentMissing,
          phone: owner.phone,
          address: owner.address,
          cells: {},
        })
      }
      addCell(owners.get(id).cells, key, share.landowner)
    }
    const landowners = [...owners.values()].map((owner) => ({
      ...owner,
      total: money(Object.values(owner.cells).reduce((sum, value) => sum + num(value), 0)),
    }))
    const combinedCells = {}
    for (const owner of landowners) for (const [key, value] of Object.entries(owner.cells)) addCell(combinedCells, key, value)
    const names = [...new Set(landowners.map((owner) => owner.name))]
    const lienName = String(grower?.lienHolder || '').trim()
    rows.push({
      growerId: grower?.id || '',
      growerName: grower?.name || 'Grower',
      cells: growerCells,
      total: money(Object.values(growerCells).reduce((sum, value) => sum + num(value), 0)),
      shares,
      held,
      waiting: waiting.map((line) => ({ ticketNumber: line.ticketNumber, reason: contractProblemText(line) })),
      shareWarnings,
      landowners,
      landowner: landowners.length
        ? {
            name: names.join(' / ') || 'Landowner',
            percent: landowners[0].percent,
            percentMissing: landowners.some((owner) => owner.percentMissing),
            phone: landowners[0].phone,
            address: landowners[0].address,
            cells: combinedCells,
            total: money(landowners.reduce((sum, owner) => sum + owner.total, 0)),
          }
        : null,
      lien: lienName
        ? {
            name: lienName,
            phone: grower?.lienHolderPhone || '',
            address: grower?.lienHolderAddress || '',
            joint: true,
            cells: { ...growerCells },
            total: money(Object.values(growerCells).reduce((sum, value) => sum + num(value), 0)),
          }
        : null,
    })
  }

  if (commodity === 'hmc') {
    const [allContracts, saved] = R.hmcRulePaidView(input.contracts || [], input.loads || [])
    const loads = saved.filter((load) => !R.hmcRuleRejected(load))
    // A contract turned off still owes what was delivered on it.
    const inUse = new Set(loads.map((load) => load.contractId))
    const contracts = allContracts.filter((contract) => contract && (contract.active !== false || inUse.has(contract.id)))
    const settings = input.settings || {}
    const { calculateLoad } = input
    const byGrower = new Map()
    for (const load of loads) {
      const id = load.growerId || ''
      if (!byGrower.has(id)) byGrower.set(id, [])
      byGrower.get(id).push(load)
    }
    const growerIds = [...byGrower.keys()].filter(Boolean)
    for (const contract of contracts) {
      if (contract.growerId && !growerIds.includes(contract.growerId)) growerIds.push(contract.growerId)
    }
    for (const growerId of growerIds) {
      const grower = growers.find((item) => item.id === growerId) || { id: growerId, name: 'Grower' }
      const mine = contracts.filter((contract) => contract.growerId === growerId)
      const figured = new Map()
      for (const load of byGrower.get(growerId) || []) {
        figured.set(load, hmcLoadPay(load, mine.find((contract) => contract.id === load.contractId) || null, settings, calculateLoad))
      }
      const over = HmcSettled.overContract(growerId, mine, [...figured.keys()], (load) => figured.get(load).bushels)
      const payments = []
      const held = []
      for (const contract of mine) {
        const rows = new Map()
        for (const [load, pay] of figured) {
          if (load.contractId !== contract.id || !pay.byTranche.length) continue
          const facts = {
            loadId: String(load.id || load.ticketNumber || ''),
            ticketNumber: String(load.ticketNumber || load.id || ''),
            date: String(load.date || '').slice(0, 10),
            tons: num(load.deliveredTons),
            moisturePct: load.testedMoisture ?? load.moisturePct ?? null,
            rate: pay.pricePerBu,
            assessment: pay.assessment,
            deduct: 0,
            onCheck: 0,
          }
          if (over.has(load)) {
            held.push({ ...facts, amount: money(pay.byTranche.reduce((sum, row) => sum + row.amount, 0)), reason: 'over the contracted bushels' })
            continue
          }
          for (const { tranche, amount } of pay.byTranche) {
            if (!rows.has(tranche)) rows.set(tranche, [])
            rows.get(tranche).push({ load: facts, amount })
          }
        }
        for (const [tranche, items] of rows) {
          const date = String(tranche.payoutDueDate || '').slice(0, 10)
          payments.push({ date, label: date ? forms.formatLong(date) : tranche.label || 'Payout', amount: items.reduce((sum, item) => sum + item.amount, 0), items, contract })
        }
      }
      const rounded = R.hmcRuleReconcile(payments.map((payment) => payment.amount))
      payments.forEach((payment, index) => {
        payment.amount = rounded[index]
      })
      if (payments.length || held.length || mine.length) pushRow(grower, payments, held, badShares(mine.filter((contract) => [...figured.keys()].some((load) => load.contractId === contract.id))))
    }
  } else {
    const lines = input.lines || []
    const inUse = new Set(isDryCorn(commodity) ? lines.flatMap((line) => [line.contractId, ...(line.portions || []).map((part) => part.contractId)]) : [])
    const contracts = (input.contracts || []).filter((contract) => contract && contract.commodity === commodity && (contract.active !== false || inUse.has(contract.id)))
    const byGrower = new Map()
    for (const line of lines) {
      const id = line.growerId || ''
      if (!id) continue
      if (!byGrower.has(id)) byGrower.set(id, [])
      byGrower.get(id).push(line)
    }
    const growerIds = [...byGrower.keys()]
    for (const contract of contracts) {
      if (contract.growerId && !growerIds.includes(contract.growerId)) growerIds.push(contract.growerId)
    }
    for (const growerId of growerIds) {
      const grower = growers.find((item) => item.id === growerId) || { id: growerId, name: 'Grower' }
      const mine = contracts.filter((contract) => contract.growerId === growerId)
      const growerLines = byGrower.get(growerId) || []
      const payments = []
      const used = new Set()
      for (const contract of mine) {
        const priced = growerLines.filter((line) => line.contractId === contract.id || (line.portions || []).some((part) => part.contractId === contract.id))
        priced.forEach((line) => used.add(line))
        if (isDryCorn(commodity)) {
          // Each load already carries what this contract is owed and when (line.payouts), split by payout month.
          const dates = new Map(Alloc.payoutSchedule(contract).map((row) => [row.date, []]))
          for (const line of priced) {
            for (const row of line.payouts || []) {
              if (row.contractId !== contract.id) continue
              if (!dates.has(row.date)) dates.set(row.date, [])
              dates.get(row.date).push({ load: payFacts(line), amount: num(row.amount) })
            }
          }
          for (const [date, items] of dates) {
            payments.push({ date, label: date ? forms.formatLong(date) : 'Payout', amount: money(items.reduce((sum, item) => sum + item.amount, 0)), items, contract })
          }
          continue
        }
        const tranches = contract.tranches && contract.tranches.length ? contract.tranches : [forms.blankTranche(commodity)]
        const percents = tranches.reduce((sum, tranche) => sum + num(tranche.percentOfTons), 0)
        const scale = percents > 1 ? 1 / percents : 1
        for (const { end, lines: windowLines } of harvestWindows(contract, priced, commodity)) {
          const parts = tranches
            .filter((tranche) => num(tranche.percentOfTons) > 0)
            .map((tranche) => {
              const date = forms.trancheDue(contract, tranche, commodity, end)
              return { date, label: date ? forms.formatLong(date) : tranche.label || 'Payout', percent: num(tranche.percentOfTons) * scale }
            })
          // Shares that do not reach 100% leave part of the settlement with no date. It is still owed.
          if (percents < 0.9999) parts.push({ date: '', label: 'Not scheduled', percent: 1 - percents })
          const owed = windowLines.reduce((sum, line) => sum + num(line.growerOnCheck), 0)
          const amounts = R.hmcRuleReconcile(parts.map((part) => owed * part.percent))
          parts.forEach(({ date, label, percent }, index) => {
            payments.push({ date, label, amount: amounts[index], items: windowLines.map((line) => ({ load: payFacts(line), amount: num(line.growerOnCheck) * percent })), contract })
          })
        }
      }
      const loose = growerLines.filter((line) => !used.has(line))
      if (loose.length) {
        const items = loose.map((line) => ({ load: payFacts(line), amount: num(line.growerOnCheck) }))
        payments.push({ date: '', label: 'Not scheduled', amount: items.reduce((sum, item) => sum + item.amount, 0), items })
      }
      const held = growerLines.filter((line) => line.holdGrower && num(line.growerHeld) > 0).map((line) => ({ ...payFacts(line), amount: num(line.growerHeld), reason: 'held by the office' }))
      const warned = mine.filter((contract) => growerLines.some((line) => line.contractId === contract.id || (line.portions || []).some((part) => part.contractId === contract.id)))
      if (payments.length) pushRow(grower, payments, held, badShares(warned), growerLines.filter((line) => line.contractProblem))
    }
  }

  const dates = [...columns.entries()]
    .filter(([key]) => key === 'unscheduled' || rows.some((row) => num(row.cells[key]) || num(row.landowner?.cells?.[key])))
    .map(([key, label]) => ({ key, label: key === 'unscheduled' ? 'Not scheduled' : label }))
    .sort((a, b) => {
      if (a.key === 'unscheduled') return 1
      if (b.key === 'unscheduled') return -1
      return String(a.key).localeCompare(String(b.key))
    })
  if (dates.length && dates[dates.length - 1].key === 'unscheduled' && !rows.some((row) => num(row.cells.unscheduled) || num(row.landowner?.cells?.unscheduled))) {
    dates.pop()
  }
  return { dates, rows }
}

/* ---------- resell: quotes, sales, bills of lading, invoices ---------- */

function weightNumber(value) {
  if (value === '' || value == null) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** Gross and tare are pounds. Net is gross minus tare, or the net that was typed. Tons are net pounds divided by 2,000. */
function scaleTicket(weights = {}) {
  const gross = weightNumber(weights.grossLb)
  const tare = weightNumber(weights.tareLb)
  const enteredNet = weightNumber(weights.netLb)
  const fromScale = gross != null && tare != null && gross > tare
  const net = fromScale ? gross - tare : enteredNet != null && enteredNet > 0 ? enteredNet : 0
  return {
    grossLb: gross,
    tareLb: tare,
    netLb: net > 0 ? net : null,
    wetTons: net > 0 ? Math.round((net / 2000) * 1000) / 1000 : 0,
    fromScale,
    netMismatch: Boolean(fromScale && enteredNet != null && enteredNet > 0 && Math.abs(enteredNet - (gross - tare)) > 1),
  }
}

function netFromWeights(load) {
  const gross = num(load.grossLb)
  const tare = num(load.tareLb)
  if (gross > 0 && tare >= 0 && gross > tare) return gross - tare
  if (num(load.netLb) > 0) return num(load.netLb)
  if (num(load.tons) > 0) return num(load.tons) * 2000
  return 0
}

function loadTons(load) {
  return Math.round((netFromWeights(load) / 2000) * 1000) / 1000
}

function freightFor(sale, load) {
  const rate = num(sale.freightRate)
  if (!(rate > 0)) return 0
  if (sale.freightMode === 'per_ton') return money(loadTons(load) * rate)
  if (sale.freightMode === 'per_mile') return money(num(load.miles ?? sale.miles) * rate)
  if (sale.freightMode === 'per_load') return money(rate)
  return 0
}

function saleLoadAmount(sale, load) {
  const product = money(loadTons(load) * num(sale.pricePerTon))
  const freight = freightFor(sale, load)
  return { tons: loadTons(load), product, freight, total: money(product + freight) }
}

function quoteEstimate(sale) {
  const tons = num(sale.tons)
  const loads = Math.max(0, Math.round(num(sale.estimatedLoads)))
  const product = money(tons * num(sale.pricePerTon))
  let freight = 0
  const rate = num(sale.freightRate)
  if (sale.freightMode === 'per_ton') freight = money(tons * rate)
  if (sale.freightMode === 'per_mile') freight = money(num(sale.miles) * rate * loads)
  if (sale.freightMode === 'per_load') freight = money(rate * loads)
  return { tons, product, freight, total: money(product + freight) }
}

function saleTotals(sale) {
  const loads = sale.loads || []
  const delivered = loads.reduce(
    (acc, load) => {
      const amount = saleLoadAmount(sale, load)
      acc.tons += amount.tons
      acc.product += amount.product
      acc.freight += amount.freight
      acc.total += amount.total
      return acc
    },
    { tons: 0, product: 0, freight: 0, total: 0 },
  )
  const invoiced = new Set((sale.invoices || []).flatMap((inv) => inv.loadIds || []))
  const unbilled = loads.filter((load) => !invoiced.has(load.id))
  return {
    quote: quoteEstimate(sale),
    delivered: {
      tons: Math.round(delivered.tons * 1000) / 1000,
      product: money(delivered.product),
      freight: money(delivered.freight),
      total: money(delivered.total),
    },
    loads: loads.length,
    unbilledLoads: unbilled,
    billed: money(sum(sale.invoices || [], (inv) => inv.amount)),
    paid: money(sum((sale.invoices || []).filter((inv) => inv.paidAt), (inv) => inv.amount)),
    remainingTons: Math.max(0, Math.round((num(sale.tons) - delivered.tons) * 1000) / 1000),
  }
}

function fieldNameKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

const FIELD_PIECES = [
  ['NE', 'NE 1/4'],
  ['NW', 'NW 1/4'],
  ['SE', 'SE 1/4'],
  ['SW', 'SW 1/4'],
  ['N2', 'N 1/2'],
  ['S2', 'S 1/2'],
  ['E2', 'E 1/2'],
  ['W2', 'W 1/2'],
  ['ALL', 'Whole section'],
  ['NENE', 'NE of the NE'],
  ['NENW', 'NW of the NE'],
  ['NESW', 'SW of the NE'],
  ['NESE', 'SE of the NE'],
  ['NWNE', 'NE of the NW'],
  ['NWNW', 'NW of the NW'],
  ['NWSW', 'SW of the NW'],
  ['NWSE', 'SE of the NW'],
  ['SENE', 'NE of the SE'],
  ['SENW', 'NW of the SE'],
  ['SESW', 'SW of the SE'],
  ['SESE', 'SE of the SE'],
  ['SWNE', 'NE of the SW'],
  ['SWNW', 'NW of the SW'],
  ['SWSW', 'SW of the SW'],
  ['SWSE', 'SE of the SW'],
]

const PIECE_LABEL = Object.fromEntries(FIELD_PIECES)

function normPlssDirection(value, directions) {
  const raw = String(value || '').toUpperCase().replace(/[^0-9NSEW]/g, '')
  const match = raw.match(new RegExp(`(\\d{1,3})([${directions}])`))
  return match ? `${Number(match[1])}${match[2]}` : ''
}

function normSection(value) {
  const section = parseInt(String(value || '').replace(/\D/g, ''), 10)
  if (!section || section < 1 || section > 36) return ''
  return String(section)
}

function normPiece(value) {
  const raw = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const aliases = {
    NE14: 'NE', NORTHEAST: 'NE', NW14: 'NW', NORTHWEST: 'NW', SE14: 'SE', SOUTHEAST: 'SE', SW14: 'SW', SOUTHWEST: 'SW',
    N12: 'N2', NORTHHALF: 'N2', S12: 'S2', SOUTHHALF: 'S2', E12: 'E2', EASTHALF: 'E2', W12: 'W2', WESTHALF: 'W2',
    SECTION: 'ALL', WHOLE: 'ALL', WHOLESECTION: 'ALL',
  }
  const piece = aliases[raw] || raw
  return PIECE_LABEL[piece] ? piece : ''
}

function legalKey(field) {
  const township = normPlssDirection(field?.township, 'NS')
  const range = normPlssDirection(field?.range, 'EW')
  const section = normSection(field?.section)
  const piece = normPiece(field?.piece)
  if (!township || !range || !section || !piece) return ''
  return `${township}|${range}|${section}|${piece}`
}

function legalLabel(field) {
  const township = normPlssDirection(field?.township, 'NS')
  const range = normPlssDirection(field?.range, 'EW')
  const section = normSection(field?.section)
  const piece = normPiece(field?.piece)
  if (!township && !range && !section && !piece) return ''
  return [township, range, section ? `Sec ${section}` : '', piece ? PIECE_LABEL[piece] : ''].filter(Boolean).join(' ')
}

function pinNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function pinMiles(a, b) {
  const lat1 = pinNumber(a?.lat)
  const lng1 = pinNumber(a?.lng)
  const lat2 = pinNumber(b?.lat)
  const lng2 = pinNumber(b?.lng)
  if ([lat1, lng1, lat2, lng2].some((value) => value == null)) return null
  const radius = 3958.8
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const north = (lat1 * Math.PI) / 180
  const south = (lat2 * Math.PI) / 180
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(north) * Math.cos(south) * Math.sin(dLng / 2) ** 2
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)))
}

function genericFieldName(name) {
  return /^field\s*\d*$/i.test(String(name || '').trim())
}

function sameHarvestYear(a, b) {
  if (!a?.year || !b?.year) return true
  return String(a.year) === String(b.year)
}

function claimFromField(contract, field, commodity, growers) {
  const grower = (growers || []).find((item) => item.id === contract.growerId)
  return {
    contractId: contract.id || '',
    fieldId: field.id || '',
    growerId: contract.growerId || '',
    growerName: grower?.name || 'Unknown grower',
    commodity: commodity || contract.commodity || '',
    year: String(contract.harvestYear || ''),
    name: String(field.name || '').trim(),
    acres: num(field.acres),
    pieceAcres: num(field.pieceAcres),
    splitCrop: field.splitCrop === true,
    legalKey: legalKey(field),
    legalLabel: legalLabel(field),
    lat: field.latitude ?? field.lat ?? null,
    lng: field.longitude ?? field.lng ?? null,
  }
}

function collectFieldClaims({ silageContracts, hmcContracts, growers } = {}) {
  const claims = []
  const take = (contract, commodity) => {
    if (!contract || contract.active === false) return
    for (const field of contract.fields || []) {
      if (!field) continue
      const claim = claimFromField(contract, field, commodity, growers)
      const named = claim.name && !genericFieldName(claim.name)
      if (!claim.legalKey && !named && !(claim.acres > 0) && claim.lat == null) continue
      claims.push(claim)
    }
  }
  for (const contract of silageContracts || []) take(contract, contract.commodity)
  for (const contract of hmcContracts || []) take(contract, 'hmc')
  return claims
}

function sameGround(a, b) {
  if (!sameHarvestYear(a, b)) return ''
  if (a.legalKey && b.legalKey) return a.legalKey === b.legalKey ? 'legal' : ''
  const miles = pinMiles(a, b)
  if (miles != null && miles <= 400 / 5280) return 'pin'
  return ''
}

function duplicateFieldName(a, b) {
  if (!sameHarvestYear(a, b)) return false
  if (!a.growerId || a.growerId !== b.growerId) return false
  if (a.commodity !== b.commodity) return false
  if (!a.name || genericFieldName(a.name) || fieldNameKey(a.name) !== fieldNameKey(b.name)) return false
  return a.contractId !== b.contractId || a.fieldId !== b.fieldId
}

function fieldGroundReport(input = {}) {
  const claims = collectFieldClaims(input)
  const focus = input.focus ? claimFromField(
    { id: input.focus.contractId, growerId: input.focus.growerId, harvestYear: input.focus.harvestYear, commodity: input.focus.commodity },
    input.focus.field || {},
    input.focus.commodity,
    input.growers,
  ) : null
  const rows = focus
    ? claims.filter((claim) => !(claim.contractId === focus.contractId && claim.fieldId === focus.fieldId)).concat(focus)
    : claims
  const findings = []
  for (const claim of focus ? [focus] : rows) {
    const group = rows.filter((other) => other === claim || sameGround(claim, other))
    const seen = new Set()
    for (const other of group) {
      if (other === claim || other.commodity !== claim.commodity) continue
      const id = `${other.contractId}|${other.fieldId}|same-crop`
      if (seen.has(id)) continue
      seen.add(id)
      findings.push({ level: 'block', reason: 'same-crop', claim, other })
    }
    for (const other of rows) {
      if (!duplicateFieldName(claim, other) || sameGround(claim, other)) continue
      findings.push({ level: 'block', reason: 'duplicate-name', claim, other })
    }
    const crops = new Set(group.map((item) => item.commodity).filter(Boolean))
    const others = group.filter((other) => other !== claim && other.commodity !== claim.commodity)
    const unmarkedCrops = new Set(group.filter((item) => !item.splitCrop).map((item) => item.commodity).filter(Boolean))
    const sameCrop = findings.some((item) => item.claim === claim && item.reason === 'same-crop')
    if (crops.size > 4) findings.push({ level: 'block', reason: 'too-many', claim, other: others[0] || claim })
    else if (others.length && !sameCrop) {
      if (!claim.splitCrop && unmarkedCrops.size > 1) findings.push({ level: 'block', reason: 'needs-split', claim, other: others[0] })
      else if (claim.splitCrop) {
        const piece = Math.max(...group.map((item) => item.pieceAcres))
        const used = group.reduce((sum, item) => sum + item.acres, 0)
        if (!(piece > 0) || used > piece + 0.049) findings.push({ level: 'block', reason: 'acres', claim, other: others[0], used, piece })
        else findings.push({ level: 'ok', reason: 'split', claim, other: others[0], used, piece })
      }
    }
  }
  return { claims: rows, findings }
}

function placeName(places, id) {
  if (!id) return ''
  const place = (places || []).find((item) => item.id === id)
  return place ? place.name || '' : ''
}

/**
 * Miles for one load. A destination chosen on the load wins over the field's
 * default pile once those road miles have been calculated.
 */
function milesOnField(field) {
  if (!field) return { miles: null, source: 'unmapped', field: null }
  if (field.milesManual !== '' && field.milesManual != null && Number.isFinite(Number(field.milesManual))) {
    return { miles: Number(field.milesManual), source: 'manual', field }
  }
  if (field.routeMiles != null && Number.isFinite(Number(field.routeMiles))) {
    return { miles: Number(field.routeMiles), source: 'route', field }
  }
  return { miles: null, source: 'unset', field }
}

function lineMiles(load, fields, year, assigned, places) {
  const pinned = assigned?.fieldId ? (fields || []).find((field) => field.id === assigned.fieldId && field.active !== false) : null
  const base = pinned ? milesOnField(pinned) : F.mileageForLoad(load, fields, year)
  const destinationId = String(assigned?.destinationId || base.field?.pileScaleId || '').trim()
  if (!destinationId) return { ...base, destinationId: '' }
  const typed = assigned.destinationMiles
  if (typed !== '' && typed != null && Number.isFinite(Number(typed))) {
    return { miles: Number(typed), source: 'destination', field: base.field, destinationId }
  }
  if (base.field && base.field.pileScaleId === destinationId && base.miles != null) {
    return { ...base, destinationId }
  }
  void places
  return { miles: null, source: 'destination', field: base.field, destinationId }
}

function textOrKeep(value, previous) {
  const text = String(value ?? '').trim()
  return text || previous || ''
}

function coordOrKeep(value, previous) {
  if (value === '' || value == null || Number.isNaN(Number(value))) return previous ?? null
  return Number(value)
}

function contractFieldIsBlank(field) {
  const name = String(field?.name || '').trim()
  if (!name) return true
  const named = name !== 'Field 1'
  const hasPlace = field.location || field.address || field.crossroads || field.latitude != null || field.longitude != null || field.lat != null || field.lng != null || legalKey(field)
  const hasOwner = field.landownerName || field.landownerPhone || field.landownerAddress
  return !named && !hasPlace && !(num(field.acres) > 0) && !hasOwner
}

/** Keep one record per grower and field name so next year's contract can recall it. */
function rememberFields(book, growerId, contractFields, year, idFor) {
  const next = (book || []).map((field) => ({ ...field }))
  const makeId = idFor || ((name) => `field-${fieldNameKey(name) || 'field'}-${growerId || 'none'}`)
  for (const field of contractFields || []) {
    if (contractFieldIsBlank(field)) continue
    const name = String(field.name || '').trim()
    const key = fieldNameKey(name)
    const hit = next.find((item) => item.growerId === growerId && fieldNameKey(item.name) === key)
    const saved = {
      growerId: growerId || '',
      name,
      acres: field.acres === '' || field.acres == null ? (hit ? hit.acres : 0) : num(field.acres),
      year: year || (hit && hit.year) || '',
      lat: coordOrKeep(field.latitude ?? field.lat, hit && hit.lat),
      lng: coordOrKeep(field.longitude ?? field.lng, hit && hit.lng),
      address: textOrKeep(field.location || field.address, hit && hit.address),
      crossroads: textOrKeep(field.crossroads, hit && hit.crossroads),
      landownerName: textOrKeep(field.landownerName, hit && hit.landownerName),
      landownerPhone: textOrKeep(field.landownerPhone, hit && hit.landownerPhone),
      landownerAddress: textOrKeep(field.landownerAddress, hit && hit.landownerAddress),
      township: textOrKeep(field.township, hit && hit.township),
      range: textOrKeep(field.range, hit && hit.range),
      section: textOrKeep(field.section, hit && hit.section),
      piece: textOrKeep(field.piece, hit && hit.piece),
      pieceAcres: field.pieceAcres === '' || field.pieceAcres == null ? (hit ? hit.pieceAcres : 0) : num(field.pieceAcres),
      splitCrop: field.splitCrop === true,
      active: true,
    }
    if (hit) Object.assign(hit, saved)
    else {
      next.push({
        ...saved,
        id: makeId(name),
        pileScaleId: '',
        routeMiles: null,
        milesManual: '',
        truckingCompanyId: '',
        chopperId: '',
      })
    }
  }
  return next
}

function bookFieldsForGrower(book, growerId) {
  return (book || []).filter((field) => field && field.growerId === growerId && field.active !== false && fieldNameKey(field.name))
}

function contractFieldsFromBook(book, growerId, idFor) {
  const makeId = idFor || ((field, index) => `${field.id}-contract-${index}`)
  return bookFieldsForGrower(book, growerId).map((field, index) => ({
    id: makeId(field, index),
    name: field.name,
    location: field.address || '',
    crossroads: field.crossroads || '',
    latitude: field.lat ?? null,
    longitude: field.lng ?? null,
    acres: field.acres || '',
    varieties: field.varieties || '',
    landownerName: field.landownerName || '',
    landownerPhone: field.landownerPhone || '',
    landownerAddress: field.landownerAddress || '',
    township: field.township || '',
    range: field.range || '',
    section: field.section || '',
    piece: field.piece || '',
    pieceAcres: field.pieceAcres || '',
    splitCrop: field.splitCrop === true,
    active: true,
    savedFieldId: field.id,
  }))
}

function filled(value) {
  return String(value || '').trim().length > 0
}

/** A hauler company is finished when the scale name has a contact, phone, and address. */
function companyProfileReady(company) {
  return Boolean(
    company &&
      company.active !== false &&
      filled(company.name) &&
      filled(company.contactName) &&
      filled(company.phone) &&
      filled(company.address) &&
      filled(company.cityStateZip),
  )
}

/** A driver is finished when the name, phone, and hauler company are saved. */
function driverProfileReady(driver) {
  return Boolean(driver && driver.active !== false && filled(driver.name) && filled(driver.phone) && filled(driver.companyId))
}

function silageContractAcres(contract) {
  const cuttings = contract?.cuttings
  if (cuttings && typeof cuttings === 'object') {
    let total = 0
    let used = false
    for (const value of Object.values(cuttings)) {
      if (!value || typeof value !== 'object') continue
      const acres = num(value.acres)
      if (value.on || acres > 0) {
        used = true
        total += acres
      }
    }
    if (used && total > 0) return total
  }
  const fieldAcres = (contract?.fields || []).reduce((sum, field) => sum + num(field?.acres), 0)
  if (fieldAcres > 0) return fieldAcres
  return num(contract?.acres)
}

function progressTone(delivered, contracted) {
  if (!(delivered > 0)) return 'empty'
  if (!(contracted > 0)) return 'active'
  const ratio = delivered / contracted
  if (ratio >= 1.001) return 'over'
  if (ratio >= 0.98) return 'done'
  return 'active'
}

/**
 * Grower delivery progress for one commodity or every commodity together.
 * HMC progress is corrected bushels against the contract. Silage shows
 * contracted acres and delivered tons; those are different units, so there
 * is no blended percent.
 */
function growerProgress(input = {}) {
  const growers = (input.growers || []).filter((grower) => grower && grower.active !== false)
  const filter = input.commodity && input.commodity !== 'all' ? input.commodity : ''
  const rows = []
  for (const grower of growers) {
    if (!filter || filter === 'hmc') {
      const contracts = (input.hmcContracts || []).filter((contract) => contract && contract.growerId === grower.id && contract.active !== false)
      const loads = (input.hmcLoads || []).filter((load) => load && load.growerId === grower.id)
      if (contracts.length || loads.length) {
        const contractedBushels = contracts.reduce((sum, contract) => sum + num(contract.contractedBushels), 0)
        const contractedTons = contracts.reduce((sum, contract) => sum + num(contract.contractedTons), 0)
        const acres = contracts.reduce((sum, contract) => sum + num(contract.acres), 0)
        let correctedBushels = 0
        let deliveredTons = 0
        for (const load of loads) {
          const moisture = asFraction(load.testedMoisture ?? load.moisturePct)
          const corrected = num(load.deliveredTons) * (1 - (moisture - 0.155))
          correctedBushels += corrected * 35.71
          deliveredTons += num(load.deliveredTons)
        }
        rows.push({
          growerId: grower.id,
          growerName: grower.name || '',
          commodity: 'hmc',
          acres,
          contractedBushels,
          contractedTons,
          deliveredTons,
          correctedBushels,
          payTons: null,
          wetTons: deliveredTons,
          loadCount: loads.length,
          contractCount: contracts.length,
          progress: contractedBushels > 0 ? correctedBushels / contractedBushels : null,
          tone: progressTone(correctedBushels, contractedBushels),
        })
      }
    }
    for (const commodity of CASS_IDS) {
      if (filter && filter !== commodity) continue
      const contracts = (input.cassContracts || []).filter(
        (contract) => contract && contract.growerId === grower.id && contract.commodity === commodity && contract.active !== false,
      )
      const lines = (input.linesByCommodity?.[commodity] || []).filter((line) => line && line.growerId === grower.id)
      if (!contracts.length && !lines.length) continue
      const wetTons = lines.reduce((sum, line) => sum + num(line.wetTons), 0)
      const payTons = lines.reduce((sum, line) => sum + num(line.payTons), 0)
      if (isDryCorn(commodity)) {
        const contractedBushels = contracts.reduce((sum, contract) => sum + num(contract.contractedBushels), 0)
        const correctedBushels = lines.reduce((sum, line) => sum + num(line.dryCorn?.correctedBushels), 0)
        rows.push({
          growerId: grower.id,
          growerName: grower.name || '',
          commodity,
          acres: contracts.reduce((sum, contract) => sum + num(contract.acres), 0),
          contractedBushels,
          contractedTons: null,
          deliveredTons: wetTons,
          correctedBushels,
          payTons,
          wetTons,
          loadCount: lines.length,
          contractCount: contracts.length,
          progress: contractedBushels > 0 ? correctedBushels / contractedBushels : null,
          tone: progressTone(correctedBushels, contractedBushels),
        })
        continue
      }
      rows.push({
        growerId: grower.id,
        growerName: grower.name || '',
        commodity,
        acres: contracts.reduce((sum, contract) => sum + silageContractAcres(contract), 0),
        contractedBushels: null,
        contractedTons: null,
        deliveredTons: wetTons,
        correctedBushels: null,
        payTons,
        wetTons,
        loadCount: lines.length,
        contractCount: contracts.length,
        progress: null,
        tone: wetTons > 0 || payTons > 0 ? 'active' : 'empty',
      })
    }
  }
  rows.sort((a, b) => a.growerName.localeCompare(b.growerName) || String(a.commodity).localeCompare(String(b.commodity)))
  return rows
}

function rememberName(map, key, build) {
  const id = String(key || '').trim().toLowerCase()
  if (!id) return null
  if (!map.has(id)) map.set(id, build())
  return map.get(id)
}

/**
 * Scale rows whose grower, hauler, truck, or driver still needs a profile.
 * Known names and truck numbers are returned so the form can start from them.
 * Address, phone, and contact are never guessed.
 */
function profileGaps(input = {}) {
  const growers = input.growers || []
  const companies = input.truckingCompanies || []
  const units = input.truckUnits || []
  const drivers = input.drivers || []
  const dismissed = new Set(input.dismissed || [])
  const customers = []
  const haulers = new Map()
  const trucks = new Map()
  const namedDrivers = new Map()

  for (const load of input.loads || []) {
    const customer = String(load?.customer || '').trim()
    const hauler = String(load?.haulerName || load?.truckingCompanyName || '').trim()
    const truck = String(load?.truckNumber || '').trim()
    const driver = String(load?.driverName || '').trim()
    if (customer) customers.push(customer)
    if (hauler) {
      const row = rememberName(haulers, hauler, () => ({ name: hauler, trucks: new Set(), drivers: new Set() }))
      if (truck) row.trucks.add(truck)
      if (driver) row.drivers.add(driver)
    }
    if (truck) {
      const row = rememberName(trucks, truckKey(truck), () => ({ number: truck, haulers: new Set(), drivers: new Set() }))
      if (hauler) row.haulers.add(hauler)
      if (driver) row.drivers.add(driver)
    }
    if (driver) {
      const row = rememberName(namedDrivers, driver, () => ({ name: driver, haulers: new Set(), trucks: new Set() }))
      if (hauler) row.haulers.add(hauler)
      if (truck) row.trucks.add(truck)
    }
  }

  const growerFlags = proposeGrowers(customers, growers, input.fields || []).map((group) => ({
    kind: 'grower',
    key: `grower:${group.name.toLowerCase()}`,
    name: group.name,
    customers: group.customers,
    message: `${group.name} does not have a grower profile built. Please complete all of the information needed.`,
  }))

  const haulerFlags = []
  for (const row of haulers.values()) {
    const company = companies.find((item) => item && item.active !== false && isNamed(item, row.name))
    if (companyProfileReady(company)) continue
    haulerFlags.push({
      kind: 'hauler',
      key: `hauler:${row.name.toLowerCase()}`,
      name: row.name,
      companyId: company?.id || '',
      trucks: [...row.trucks],
      drivers: [...row.drivers],
      started: Boolean(company),
      message: `${row.name} does not have a hauler company profile built. Please complete all of the information needed.`,
    })
  }

  const truckFlags = []
  for (const row of trucks.values()) {
    const key = truckKey(row.number)
    const matches = units.filter((unit) => unit && unit.active !== false && unit.companyId && isTruck(unit, row.number))
    const named = row.haulers.size
      ? matches.find((unit) => {
          const company = companies.find((item) => item.id === unit.companyId)
          return company && [...row.haulers].some((name) => isNamed(company, name))
        })
      : matches[0]
    if (named) continue
    truckFlags.push({
      kind: 'truck',
      key: `truck:${key}`,
      truckNumber: row.number,
      haulers: [...row.haulers],
      drivers: [...row.drivers],
      message: `Truck ${row.number} does not have a profile built. Please complete all of the information needed.`,
    })
  }

  const driverFlags = []
  for (const row of namedDrivers.values()) {
    const driver = drivers.find((item) => item && item.active !== false && sameName(item.name, row.name))
    if (driverProfileReady(driver)) continue
    driverFlags.push({
      kind: 'driver',
      key: `driver:${row.name.toLowerCase()}`,
      name: row.name,
      driverId: driver?.id || '',
      companyId: driver?.companyId || '',
      truckUnitId: driver?.truckUnitId || '',
      haulers: [...row.haulers],
      trucks: [...row.trucks],
      started: Boolean(driver),
      message: `${row.name} does not have a driver profile built. Please complete all of the information needed.`,
    })
  }

  const keep = (row) => !dismissed.has(row.key)
  return {
    growers: growerFlags.filter(keep),
    haulers: haulerFlags.filter(keep),
    trucks: truckFlags.filter(keep),
    drivers: driverFlags.filter(keep),
  }
}

function invoiceFor(sale, loadIds) {
  const pickedIds = new Set(loadIds)
  const loads = (sale.loads || []).filter((load) => pickedIds.has(load.id))
  const rows = loads.map((load) => ({ load, ...saleLoadAmount(sale, load) }))
  return {
    loadIds: loads.map((load) => load.id),
    rows,
    tons: Math.round(sum(rows, (r) => r.tons) * 1000) / 1000,
    product: money(sum(rows, (r) => r.product)),
    freight: money(sum(rows, (r) => r.freight)),
    amount: money(sum(rows, (r) => r.total)),
  }
}

module.exports = {
  COMMODITIES,
  CASS_IDS,
  HARVEST_DAY_IDS,
  CASS_SCREEN_IDS,
  CASS_SCREEN_COMMODITIES,
  commodityLabel,
  isCass,
  isDryCorn,
  DC,
  DS,
  Held,
  Split,
  chopperLines,
  chopperHolds,
  chopperPayChange,
  tonsUnit,
  workTonsNote,
  Alloc,
  dryCornCalcForLine,
  dryCornLineSettings,
  lineAssessment,
  hmcLoadAssessment,
  defaultPricing,
  normalizePricing,
  payTons,
  moistureStatus,
  mileageDeduct,
  contractTerms,
  homeMilesOf,
  hmcLoadBushels,
  contractFor,
  matchContract,
  contractsWithField,
  chosenContractId,
  contractProblemText,
  contractsForYear,
  contractIsLive,
  sharedGrower,
  harvestWindows,
  bestGrower,
  knownAs,
  isNamed,
  isTruck,
  proposeGrowers,
  companyProfileReady,
  driverProfileReady,
  silageContractAcres,
  growerProgress,
  profileGaps,
  matchedLoads,
  presentHarvest,
  summarize,
  commodityStatement,
  hmcCommodityStatement,
  hmcBandPayout,
  combineCommodityStatements,
  groupBy,
  truckKey,
  truckGroups,
  CUTTINGS: forms.CUTTINGS,
  fieldNameKey,
  FIELD_PIECES,
  legalKey,
  legalLabel,
  collectFieldClaims,
  fieldGroundReport,
  lineMiles,
  rememberFields,
  bookFieldsForGrower,
  contractFieldsFromBook,
  settlementFor,
  settlementParties,
  readFuelUse,
  fuelCharges,
  packerBill,
  hmcPackerTons,
  campaignPackerBills,
  rateCardFor,
  describeChopperRates,
  payoutCalendar,
  calendarNotes,
  scaleTicket,
  netFromWeights,
  loadTons,
  freightFor,
  saleLoadAmount,
  quoteEstimate,
  saleTotals,
  invoiceFor,
  yearOf,
  money,
  num,
  F,
  Moist,
}
