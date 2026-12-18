/**
 * Dry corn figuring, modelled on high moisture corn (HMC): moisture shrink to a
 * base moisture, corrected tons and bushels at 35.71 bu / ton, a moisture
 * premium or discount per bushel, and the Colorado corn assessment. What HMC
 * hard-codes (15.5% base, 1 point of shrink per point of moisture, the HMC
 * moisture bands, -$0.01 / bu) is a company setting here.
 *
 * Moisture is a percent exactly as typed (15 is 15%). Every calculation returns
 * `steps` in the same shape the Audit all and Math Check walkthroughs use
 * (id, group, title, formula, plugged, result, shown, expected, checked, ok,
 * note), so a walkthrough can show the steps without knowing dry corn.
 *
 * Moisture comes from a GAC reading with the ticket as its Sample ID (see
 * dryCornSamples.cjs), or is typed per load.
 */

'use strict'

const Fx = require('./mathFormulas.cjs')
const Checkoff = require('./cornCheckoffStates.cjs')

/** Same constant HMC uses: 2,000 lb / 56 lb bushel. */
const BUSHELS_PER_TON = 35.71

const LIMITS = {
  baseMoisturePct: { min: 8, max: 30 },
  shrinkPctPerPoint: { min: 0, max: 5 },
  perBuAbs: 2,
  assessmentPerBu: { min: 0, max: 0.25 },
  defaultPricePerBu: { min: 0, max: 50 },
  maxMoisturePct: { min: 10, max: 60 },
  fmFreePct: { min: 0, max: 20 },
  fmDockPerBuPerPoint: { min: 0, max: 0.5 },
  overnightPoints: { min: 0, max: 10 },
  bands: 20,
}

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function isNumber(value) {
  return value !== '' && value != null && Number.isFinite(Number(value))
}

function money(value) {
  const cents = Math.round(num(value) * 100) / 100
  return cents === 0 ? 0 : cents
}

function round(value, places) {
  const scale = 10 ** places
  return Math.round(num(value) * scale) / scale
}

/**
 * The starting moisture premium / discount table. These dollar amounts are
 * placeholders for the company to replace; a range is "from" (included) to
 * "up to" (not included), in percent moisture.
 */
function defaultBands() {
  return [
    { id: 'dry-1', label: 'Under 15%', minPct: 0, maxPct: 15, perBu: 0 },
    { id: 'dry-2', label: 'Slightly wet', minPct: 15, maxPct: 17, perBu: -0.02 },
    { id: 'dry-3', label: 'Wet', minPct: 17, maxPct: 20, perBu: -0.05 },
    { id: 'dry-4', label: 'Very wet', minPct: 20, maxPct: 25, perBu: -0.1 },
    { id: 'dry-5', label: 'Over 25%', minPct: 25, maxPct: 100, perBu: -0.2 },
  ]
}

function defaultSettings() {
  return {
    baseMoisturePct: 15.5,
    shrinkPctPerPoint: 1,
    creditBelowBase: false,
    maxMoisturePct: 25,
    defaultPricePerBu: 0,
    assessment: { enabled: true, perBu: 0.01 },
    foreignMaterial: { freePct: 2, dockPerBuPerPoint: 0 },
    overnight: { pointsOff: 0 },
    bands: defaultBands(),
  }
}

function clampNumber(value, fallback, limit) {
  if (!isNumber(value)) return fallback
  const n = Number(value)
  return Math.min(limit.max, Math.max(limit.min, n))
}

function normalizeBand(row, index) {
  const source = row || {}
  return {
    id: String(source.id || `dry-${index + 1}`),
    label: String(source.label || '').slice(0, 60),
    minPct: isNumber(source.minPct) ? round(source.minPct, 2) : NaN,
    maxPct: isNumber(source.maxPct) ? round(source.maxPct, 2) : NaN,
    perBu: isNumber(source.perBu) ? round(source.perBu, 4) : NaN,
  }
}

/**
 * Any saved shape (older data without dry corn, a partly filled object, or
 * nothing) becomes a complete settings object. Numbers outside the sane limits
 * are pulled back to the nearest limit. A range that is not a number, or whose
 * end is not above its start, is dropped. Ranges are sorted by start. Overlaps
 * are kept so validateSettings can report them.
 */
function normalizeSettings(input) {
  const base = defaultSettings()
  const src = input && typeof input === 'object' ? input : {}
  const hasBands = Array.isArray(src.bands)
  const bands = (hasBands ? src.bands : base.bands)
    .map(normalizeBand)
    .filter((band) => Number.isFinite(band.minPct) && Number.isFinite(band.maxPct) && Number.isFinite(band.perBu) && band.minPct >= 0 && band.maxPct <= 100 && band.maxPct > band.minPct)
    .map((band) => ({ ...band, perBu: Math.min(LIMITS.perBuAbs, Math.max(-LIMITS.perBuAbs, band.perBu)) }))
    .sort((a, b) => a.minPct - b.minPct || a.maxPct - b.maxPct)
    .slice(0, LIMITS.bands)
  const assessment = src.assessment && typeof src.assessment === 'object' ? src.assessment : {}
  const fm = src.foreignMaterial && typeof src.foreignMaterial === 'object' ? src.foreignMaterial : {}
  const overnight = src.overnight && typeof src.overnight === 'object' ? src.overnight : {}
  return {
    baseMoisturePct: clampNumber(src.baseMoisturePct, base.baseMoisturePct, LIMITS.baseMoisturePct),
    shrinkPctPerPoint: clampNumber(src.shrinkPctPerPoint, base.shrinkPctPerPoint, LIMITS.shrinkPctPerPoint),
    creditBelowBase: src.creditBelowBase === true,
    maxMoisturePct: clampNumber(src.maxMoisturePct, base.maxMoisturePct, LIMITS.maxMoisturePct),
    defaultPricePerBu: clampNumber(src.defaultPricePerBu, base.defaultPricePerBu, LIMITS.defaultPricePerBu),
    assessment: {
      enabled: assessment.enabled === undefined ? base.assessment.enabled : assessment.enabled !== false,
      perBu: clampNumber(assessment.perBu, base.assessment.perBu, LIMITS.assessmentPerBu),
      ...(assessment.rateType ? { rateType: assessment.rateType } : {}),
      ...(assessment.ratePct != null ? { ratePct: Math.min(0.1, Math.max(0, Number(assessment.ratePct) || 0)) } : {}),
    },
    foreignMaterial: {
      freePct: clampNumber(fm.freePct, base.foreignMaterial.freePct, LIMITS.fmFreePct),
      dockPerBuPerPoint: clampNumber(fm.dockPerBuPerPoint, base.foreignMaterial.dockPerBuPerPoint, LIMITS.fmDockPerBuPerPoint),
    },
    overnight: {
      pointsOff: clampNumber(overnight.pointsOff, base.overnight.pointsOff, LIMITS.overnightPoints),
    },
    bands,
  }
}

/**
 * Checks what a person typed in settings before it is saved. Works on the raw
 * draft, not the normalized copy, so a bad number is reported instead of being
 * quietly pulled into range. Returns { errors, warnings }; errors block saving.
 */
function validateSettings(draft) {
  const src = draft && typeof draft === 'object' ? draft : {}
  const errors = []
  const warnings = []
  const check = (label, value, limit, unit = '') => {
    if (!isNumber(value)) {
      errors.push(`${label} must be a number.`)
      return
    }
    const n = Number(value)
    if (n < limit.min || n > limit.max) errors.push(`${label} must be between ${limit.min} and ${limit.max}${unit}.`)
  }
  check('Base moisture', src.baseMoisturePct, LIMITS.baseMoisturePct, '%')
  check('Shrink per point of moisture', src.shrinkPctPerPoint, LIMITS.shrinkPctPerPoint, '%')
  check('Moisture limit', src.maxMoisturePct, LIMITS.maxMoisturePct, '%')
  check('Default price per bushel', src.defaultPricePerBu ?? 0, LIMITS.defaultPricePerBu)
  check('Colorado corn assessment per bushel', src.assessment?.perBu ?? 0, LIMITS.assessmentPerBu)
  check('Foreign material allowed', src.foreignMaterial?.freePct ?? 2, LIMITS.fmFreePct, '%')
  check('Foreign material dock per bushel per point', src.foreignMaterial?.dockPerBuPerPoint ?? 0, LIMITS.fmDockPerBuPerPoint)
  check('Overnight moisture points', src.overnight?.pointsOff ?? 0, LIMITS.overnightPoints, ' points')

  const rows = Array.isArray(src.bands) ? src.bands : []
  if (rows.length > LIMITS.bands) errors.push(`Use ${LIMITS.bands} ranges or fewer.`)
  const usable = []
  rows.forEach((row, index) => {
    const name = `Range ${index + 1}`
    const min = row && row.minPct
    const max = row && row.maxPct
    const amount = row && row.perBu
    let bad = false
    if (!isNumber(min) || !isNumber(max)) {
      errors.push(`${name}: enter both the From and Up to moisture.`)
      bad = true
    } else {
      if (Number(min) < 0 || Number(max) > 100) {
        errors.push(`${name}: moisture must be between 0% and 100%.`)
        bad = true
      }
      if (Number(max) <= Number(min)) {
        errors.push(`${name}: Up to (${max}%) must be above From (${min}%).`)
        bad = true
      }
    }
    if (!isNumber(amount)) {
      errors.push(`${name}: enter the premium or discount per bushel (use a minus for a discount, 0 for none).`)
      bad = true
    } else if (Math.abs(Number(amount)) > LIMITS.perBuAbs) {
      errors.push(`${name}: ${amount} per bushel is outside plus or minus $${LIMITS.perBuAbs.toFixed(2)}.`)
      bad = true
    }
    if (!bad) usable.push({ name, min: Number(min), max: Number(max) })
  })
  const sorted = usable.slice().sort((a, b) => a.min - b.min || a.max - b.max)
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]
    const next = sorted[i]
    if (next.min < prev.max) {
      errors.push(`${prev.name} (${prev.min}% to ${prev.max}%) overlaps ${next.name} (${next.min}% to ${next.max}%).`)
    } else if (next.min > prev.max) {
      warnings.push(`No range covers ${prev.max}% to ${next.min}%, so a load there gets no premium or discount.`)
    }
  }
  if (sorted.length) {
    if (sorted[0].min > 0) warnings.push(`No range covers 0% to ${sorted[0].min}%, so a load there gets no premium or discount.`)
    const last = sorted[sorted.length - 1]
    if (last.max < 100) warnings.push(`No range covers ${last.max}% and up, so a load there gets no premium or discount.`)
  } else {
    warnings.push('There are no ranges, so no load gets a moisture premium or discount.')
  }
  return { errors, warnings }
}

/** The range holding a moisture percent (From included, Up to not included; 100 is included). */
function bandFor(moisturePct, bands) {
  const value = round(moisturePct, 2)
  const list = Array.isArray(bands) ? bands : []
  for (const band of list) {
    if (value >= band.minPct && (value < band.maxPct || (band.maxPct >= 100 && value <= 100))) return band
  }
  return null
}

function bandText(band) {
  if (!band) return 'No range'
  return `${band.minPct}% to ${band.maxPct}%`
}

function dollars(value, digits = 2) {
  const n = num(value)
  const out = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return `${n < 0 ? '−' : ''}$${out}`
}

function fixed(value, digits = 2) {
  return num(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function perBuLabel(value) {
  const n = num(value)
  if (n === 0) return '$0.00 / bu'
  return `${n > 0 ? '+' : '−'}$${Math.abs(n).toFixed(2)} / bu`
}

/** Collects numbered steps. `expected` is recomputed from the plugged-in numbers. */
function stepList() {
  const steps = []
  function add(row) {
    const tolerance = row.tolerance ?? 0.0051
    const hasCheck = row.expected != null && row.result != null && Number.isFinite(Number(row.expected)) && Number.isFinite(Number(row.result))
    const ok = hasCheck ? Math.abs(Number(row.expected) - Number(row.result)) <= tolerance : true
    steps.push({
      n: steps.length + 1,
      id: row.id,
      group: row.group || '',
      title: row.title,
      formula: row.formula || '',
      plugged: row.plugged || '',
      result: row.result ?? null,
      shown: row.shown ?? (row.result == null ? '—' : String(row.result)),
      expected: hasCheck ? Number(row.expected) : null,
      checked: hasCheck,
      ok,
      note: row.note || '',
    })
  }
  return { steps, add }
}

/**
 * One load.
 * @param {object} input
 * @param {number} input.wetTons        delivered (scale) tons
 * @param {number|null} input.moisturePct  percent as typed (15 = 15%); null or 0 when not known
 * @param {number} [input.pricePerBu]   contract or default price
 * @param {number} [input.foreignMaterialPct] foreign material, percent as typed (0.4 is 0.4%)
 * @param {boolean} [input.overnight]   a night-before load
 * @param {object} [input.settings]     dry corn settings (any saved shape)
 *
 * Foreign material docks pay, and an overnight load is read in a drier moisture
 * range, only when the company set those in Pricing rules. With nothing set the
 * result is the same as before they existed.
 */
function calculateDryCornLoad(input = {}) {
  const settings = normalizeSettings(input.settings)
  const wetTons = Math.max(0, num(input.wetTons))
  const moisturePct = isNumber(input.moisturePct) && Number(input.moisturePct) > 0 ? Number(input.moisturePct) : null
  const price = Math.max(0, num(input.pricePerBu))
  const result = {
    matched: moisturePct != null,
    settings,
    wetTons,
    moisturePct,
    pricePerBu: price,
    steps: [],
  }
  if (moisturePct == null) return { ...result, shrinkPoints: 0, factor: 1, correctedTons: 0, correctedBushels: 0, band: null, moisturePerBu: 0, cornValue: 0, premium: 0, fmDock: 0, fmOverPct: 0, premiumMoisturePct: null, overnightApplied: false, grossPay: 0, assessment: 0, netPay: 0 }

  const rawPoints = moisturePct - settings.baseMoisturePct
  const shrinkPoints = settings.creditBelowBase ? rawPoints : Math.max(0, rawPoints)
  const shrinkPctPerPoint = settings.shrinkPctPerPoint
  const factor = Fx.apply('dry_corn', 'dryShrinkFactor', { shrinkPctPerPoint, shrinkPoints }, () => 1 - (shrinkPctPerPoint / 100) * shrinkPoints)
  const correctedTons = Fx.apply('dry_corn', 'dryCorrectedTons', { wetTons, shrinkFactor: factor }, () => wetTons * factor)
  const correctedBushels = Fx.apply('dry_corn', 'dryCorrectedBushels', { correctedTons }, () => correctedTons * BUSHELS_PER_TON)
  const overnightApplied = Boolean(input.overnight) && settings.overnight.pointsOff > 0
  const premiumMoisturePct = overnightApplied ? Math.max(0, moisturePct - settings.overnight.pointsOff) : moisturePct
  const band = bandFor(premiumMoisturePct, settings.bands)
  const moisturePerBu = band ? band.perBu : 0
  const cornValue = Fx.apply('dry_corn', 'dryCornValue', { pricePerBu: price, correctedBushels }, () => price * correctedBushels)
  const premium = Fx.apply('dry_corn', 'dryMoisturePremium', { correctedBushels, moisturePerBu }, () => correctedBushels * moisturePerBu) || 0
  const fmPct = Math.max(0, num(input.foreignMaterialPct))
  const fmOverPct = Math.max(0, fmPct - settings.foreignMaterial.freePct)
  const fmRate = settings.foreignMaterial.dockPerBuPerPoint
  const fmDock = fmRate > 0 && fmOverPct > 0 ? -correctedBushels * fmOverPct * fmRate : 0
  const grossPay = cornValue + premium + fmDock
  const isPctAssessment = settings.assessment.enabled && settings.assessment.rateType === 'percent_of_value' && (Number(settings.assessment.ratePct) || 0) > 0
  const assessmentPerBu = settings.assessment.enabled && !isPctAssessment ? settings.assessment.perBu : 0
  const assessment = isPctAssessment
    ? -(grossPay > 0 ? grossPay * Number(settings.assessment.ratePct) : 0)
    : (Fx.apply('dry_corn', 'dryAssessment', { correctedBushels, assessmentPerBu }, () => -correctedBushels * assessmentPerBu) || 0)
  const netPay = money(Fx.apply('dry_corn', 'dryNetPay', { cornValue, premium, fmDock, assessment }, () => grossPay + assessment))

  const { steps, add } = stepList()
  const base = settings.baseMoisturePct
  const shrinkRate = settings.shrinkPctPerPoint
  add({
    id: 'moisture',
    group: 'Moisture',
    title: 'Moisture over base',
    formula: settings.creditBelowBase ? 'Points = Moisture % − Base moisture %' : 'Points = max(0, Moisture % − Base moisture %)',
    plugged: settings.creditBelowBase ? `${fixed(moisturePct, 2)} − ${fixed(base, 2)}` : `max(0, ${fixed(moisturePct, 2)} − ${fixed(base, 2)})`,
    result: shrinkPoints,
    shown: `${fixed(shrinkPoints, 2)} points`,
    expected: settings.creditBelowBase ? moisturePct - base : Math.max(0, moisturePct - base),
    tolerance: 1e-9,
    note: !settings.creditBelowBase && rawPoints < 0 ? 'Corn drier than the base moisture is not given extra tons (the company setting “Credit corn drier than base” is off).' : '',
  })
  add({
    id: 'shrink',
    group: 'Corrected tons',
    title: `Shrink factor to ${fixed(base, 1)}% moisture`,
    formula: 'Factor = 1 − (Shrink % per point ÷ 100) × Points',
    plugged: `1 − (${fixed(shrinkRate, 2)} ÷ 100) × ${fixed(shrinkPoints, 2)}`,
    result: factor,
    shown: fixed(factor, 4),
    expected: 1 - (shrinkRate / 100) * shrinkPoints,
    tolerance: 1e-9,
  })
  add({
    id: 'correctedTons',
    group: 'Corrected tons',
    title: 'Corrected tons',
    formula: 'Corrected tons = Delivered tons × Factor',
    plugged: `${fixed(wetTons, 3)} × ${fixed(factor, 4)}`,
    result: correctedTons,
    shown: `${fixed(correctedTons, 3)} tons`,
    expected: wetTons * factor,
    tolerance: 1e-6,
  })
  add({
    id: 'correctedBushels',
    group: 'Corrected tons',
    title: 'Corrected bushels',
    formula: `Corrected bushels = Corrected tons × ${BUSHELS_PER_TON}`,
    plugged: `${fixed(correctedTons, 3)} × ${BUSHELS_PER_TON}`,
    result: correctedBushels,
    shown: `${fixed(correctedBushels, 2)} bu`,
    expected: correctedTons * BUSHELS_PER_TON,
    tolerance: 1e-6,
  })
  add({
    id: 'band',
    group: 'Grower pay',
    title: 'Moisture premium / discount range',
    formula: overnightApplied ? 'Find the range holding the moisture less the overnight points (From included, Up to not included)' : 'Find the range holding the moisture (From included, Up to not included)',
    plugged: `${overnightApplied ? `${fixed(moisturePct, 2)}% − ${fixed(settings.overnight.pointsOff, 2)} overnight = ${fixed(premiumMoisturePct, 2)}%` : `${fixed(moisturePct, 2)}%`} → ${band ? `${band.label ? `${band.label}, ` : ''}${bandText(band)}` : 'no range covers this moisture'}`,
    result: moisturePerBu,
    shown: perBuLabel(moisturePerBu),
    expected: band ? band.perBu : 0,
    tolerance: 1e-9,
    note: band ? '' : 'No range in Pricing Rules covers this moisture, so no premium or discount is applied.',
  })
  add({
    id: 'price',
    group: 'Grower pay',
    title: 'Contract $ / bu',
    formula: 'The contract price per bushel, or the Pricing Rules default when the contract has none',
    plugged: dollars(price, 4),
    result: price,
    shown: `${dollars(price, 4)} / bu`,
    expected: null,
  })
  add({
    id: 'cornValue',
    group: 'Grower pay',
    title: 'Corn value',
    formula: 'Corn value = Price × Corrected bushels',
    plugged: `${dollars(price, 4)} × ${fixed(correctedBushels, 2)}`,
    result: cornValue,
    shown: dollars(cornValue),
    expected: price * correctedBushels,
    tolerance: 0.0001,
  })
  add({
    id: 'premium',
    group: 'Grower pay',
    title: moisturePerBu < 0 ? 'Moisture discount' : 'Moisture premium',
    formula: 'Premium / discount = Corrected bushels × Range $ / bu',
    plugged: `${fixed(correctedBushels, 2)} × ${dollars(moisturePerBu, 4)}`,
    result: premium,
    shown: dollars(premium),
    expected: correctedBushels * moisturePerBu,
    tolerance: 0.0001,
  })
  if (fmRate > 0) {
    add({
      id: 'fmDock',
      group: 'Grower pay',
      title: 'Foreign material dock',
      formula: 'Dock = Corrected bushels × max(0, FM % − Allowed FM %) × −Dock $ / bu per point',
      plugged: `${fixed(correctedBushels, 2)} × max(0, ${fixed(fmPct, 2)} − ${fixed(settings.foreignMaterial.freePct, 2)}) × −${dollars(fmRate, 4)}`,
      result: fmDock,
      shown: dollars(fmDock),
      expected: fmOverPct > 0 ? -correctedBushels * fmOverPct * fmRate : 0,
      tolerance: 0.0001,
    })
  }
  add({
    id: 'gross',
    group: 'Grower pay',
    title: 'Gross payout',
    formula: fmRate > 0 ? 'Gross = Corn value + Premium / discount + Foreign material dock' : 'Gross = Corn value + Premium / discount',
    plugged: fmRate > 0 ? `${dollars(cornValue)} + ${dollars(premium)} + ${dollars(fmDock)}` : `${dollars(cornValue)} + ${dollars(premium)}`,
    result: grossPay,
    shown: dollars(grossPay),
    expected: cornValue + premium + fmDock,
    tolerance: 0.0001,
  })
  const stateCfg = Checkoff.getActiveConfig()
  add({
    id: 'cca',
    group: 'Grower pay',
    title: stateCfg.assessmentName,
    formula: !settings.assessment.enabled
      ? `${stateCfg.shortLabel} is turned off in Pricing Rules`
      : isPctAssessment
        ? `${stateCfg.shortLabel} = Gross × −${Checkoff.formatPct(settings.assessment.ratePct)}`
        : `${stateCfg.shortLabel} = Corrected bushels × −Assessment $ / bu`,
    plugged: !settings.assessment.enabled
      ? 'Off'
      : isPctAssessment
        ? `${dollars(grossPay)} × −${Checkoff.formatPct(settings.assessment.ratePct)}`
        : `${fixed(correctedBushels, 2)} × −${dollars(settings.assessment.perBu, 4)}`,
    result: assessment,
    shown: dollars(assessment),
    expected: !settings.assessment.enabled ? 0 : isPctAssessment ? -(grossPay > 0 ? grossPay * Number(settings.assessment.ratePct) : 0) : -correctedBushels * settings.assessment.perBu,
    tolerance: 0.0001,
  })
  add({
    id: 'netPay',
    group: 'Grower pay',
    title: 'Net payout',
    formula: 'Net = Gross + CCA, to the cent',
    plugged: `${dollars(grossPay)} + ${dollars(assessment)}`,
    result: netPay,
    shown: dollars(netPay),
    expected: money(grossPay + assessment),
    tolerance: 0.005,
  })

  return {
    ...result,
    shrinkPoints,
    factor,
    correctedTons,
    correctedBushels,
    band,
    moisturePerBu,
    cornValue,
    premium,
    fmDock,
    fmOverPct,
    premiumMoisturePct,
    overnightApplied,
    grossPay,
    assessment,
    netPay,
    steps,
  }
}

/**
 * One load shared between contracts. Each part is figured on its share of the
 * tons at its own price per bushel; the load's figures are the sums, and the
 * net is the sum of the parts' nets (each to the cent).
 * @param {object} input   as calculateDryCornLoad, without pricePerBu
 * @param {{share:number, pricePerBu:number}[]} parts  shares add to 1
 */
function calculateSplitLoad(input, parts) {
  const list = (parts || []).map((part) => ({
    ...part,
    calc: calculateDryCornLoad({ ...input, wetTons: Math.max(0, num(input.wetTons)) * part.share, pricePerBu: part.pricePerBu }),
  }))
  if (list.length <= 1) return { calc: list.length ? list[0].calc : calculateDryCornLoad(input), parts: list }
  const sum = (key) => list.reduce((total, part) => total + num(part.calc[key]), 0)
  const correctedBushels = sum('correctedBushels')
  const cornValue = sum('cornValue')
  const calc = {
    ...list[0].calc,
    wetTons: Math.max(0, num(input.wetTons)),
    pricePerBu: correctedBushels > 0 ? cornValue / correctedBushels : list[0].pricePerBu,
    correctedTons: sum('correctedTons'),
    correctedBushels,
    cornValue,
    premium: sum('premium'),
    fmDock: sum('fmDock'),
    grossPay: sum('grossPay'),
    assessment: sum('assessment'),
    netPay: money(sum('netPay')),
    steps: [],
  }
  return { calc, parts: list }
}

/** The pay figures a CASS line carries for one load, rounded to the cent. */
function lineFigures(calc) {
  return {
    matched: calc.matched,
    moisturePct: calc.moisturePct,
    shrinkPoints: round(calc.shrinkPoints, 4),
    factor: calc.factor,
    correctedTons: calc.correctedTons,
    correctedBushels: calc.correctedBushels,
    bandLabel: calc.band ? calc.band.label || bandText(calc.band) : '',
    bandRange: calc.band ? bandText(calc.band) : '',
    moisturePerBu: calc.moisturePerBu,
    cornValue: money(calc.cornValue),
    premium: money(calc.premium),
    fmDock: money(calc.fmDock),
    overnightApplied: Boolean(calc.overnightApplied),
    grossPay: money(calc.grossPay),
    assessment: money(calc.assessment),
    netPay: calc.netPay,
  }
}

/**
 * A starting Dry Corn contract. It carries only what Dry Corn pay reads: the
 * price per bushel, the contracted bushels and acres, the scale names that
 * match loads to it, and the payout date.
 */
function blankContract(growerId, count, id, year) {
  return {
    id: id || `dc_${Math.random().toString(36).slice(2, 10)}`,
    growerId,
    commodity: 'dry_corn',
    name: `Dry Corn — Contract ${count + 1}`,
    harvestYear: String(year || new Date().getFullYear()),
    contractDate: '',
    pricePerBu: 0,
    acres: 0,
    contractedBushels: 0,
    scaleNames: '',
    payoutDueDate: '',
    notes: '',
    active: true,
    live: true,
  }
}

module.exports = {
  blankContract,
  BUSHELS_PER_TON,
  LIMITS,
  defaultSettings,
  defaultBands,
  normalizeSettings,
  validateSettings,
  bandFor,
  bandText,
  calculateDryCornLoad,
  calculateSplitLoad,
  lineFigures,
  perBuLabel,
}
