/**
 * Formulas the Math Check page can show, verify and (on this computer only)
 * replace.
 *
 * Each editable step has a stock formula written as plain arithmetic over named
 * numbers. The app's own math calls apply() at that step: with no local change
 * it runs the original code, with a local change it evaluates the written
 * formula instead. A formula that fails to evaluate, or gives a number that is
 * not finite, is ignored and the stock result is used, so a typo can never
 * blank a payout.
 *
 * Nothing here is sent anywhere. The active changes are the ones saved in this
 * install's own CASS data (mathOverrides); a new app version never touches them.
 *
 * The expression language is deliberately tiny and is parsed here, never passed
 * to eval or Function: numbers, names, + - * / ^, parentheses, and
 * min, max, abs, round, floor, ceil, sqrt.
 */

'use strict'

const MAX_LENGTH = 300
const MAX_DEPTH = 24

const FUNCTIONS = {
  min: (...args) => Math.min(...args),
  max: (...args) => Math.max(...args),
  abs: (value) => Math.abs(value),
  round: (value, places = 0) => {
    const scale = 10 ** Math.max(0, Math.min(8, Math.trunc(places)))
    return Math.round(value * scale) / scale
  },
  floor: (value) => Math.floor(value),
  ceil: (value) => Math.ceil(value),
  sqrt: (value) => Math.sqrt(value),
}

/** Turns what people type or print (× ÷ − thin spaces) into the plain operators the parser reads. */
function normalizeExpression(text) {
  return String(text ?? '')
    .replace(/[×✕✖]/g, '*')
    .replace(/[÷]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/[\u00a0\u2009\u202f]/g, ' ')
    .trim()
}

function tokenize(source) {
  const tokens = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t') {
      i += 1
    } else if (/[0-9.]/.test(ch)) {
      const match = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i))
      if (!match) throw new Error(`A number is not written correctly near "${source.slice(i, i + 6)}".`)
      tokens.push({ type: 'num', value: Number(match[0]) })
      i += match[0].length
    } else if (/[A-Za-z_]/.test(ch)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i))
      tokens.push({ type: 'name', value: match[0] })
      i += match[0].length
    } else if ('+-*/^(),'.includes(ch)) {
      tokens.push({ type: ch })
      i += 1
    } else {
      throw new Error(`"${ch}" cannot be used in a formula. Use numbers, names, + - * / ^ and parentheses.`)
    }
  }
  return tokens
}

/** Parses to a small tree: {num}, {name}, {op, left, right}, {neg}, {call, args}. */
function parse(text) {
  const source = normalizeExpression(text)
  if (!source) throw new Error('The formula is empty.')
  if (source.length > MAX_LENGTH) throw new Error(`The formula is longer than ${MAX_LENGTH} characters.`)
  const tokens = tokenize(source)
  let pos = 0
  const peek = () => tokens[pos]
  const take = (type) => {
    if (peek() && peek().type === type) {
      pos += 1
      return true
    }
    return false
  }

  function expression(depth) {
    if (depth > MAX_DEPTH) throw new Error('The formula nests too deeply.')
    let left = term(depth)
    while (peek() && (peek().type === '+' || peek().type === '-')) {
      const op = tokens[pos++].type
      left = { op, left, right: term(depth) }
    }
    return left
  }

  function term(depth) {
    let left = unary(depth)
    while (peek() && (peek().type === '*' || peek().type === '/')) {
      const op = tokens[pos++].type
      left = { op, left, right: unary(depth) }
    }
    return left
  }

  function unary(depth) {
    if (take('-')) return { neg: unary(depth + 1) }
    if (take('+')) return unary(depth + 1)
    return power(depth)
  }

  function power(depth) {
    const base = atom(depth)
    if (take('^')) return { op: '^', left: base, right: unary(depth + 1) }
    return base
  }

  function atom(depth) {
    const token = tokens[pos]
    if (!token) throw new Error('The formula ends too soon. A number or name is missing at the end.')
    if (token.type === 'num') {
      pos += 1
      return { num: token.value }
    }
    if (token.type === 'name') {
      pos += 1
      if (take('(')) {
        const args = []
        if (!take(')')) {
          do args.push(expression(depth + 1))
          while (take(','))
          if (!take(')')) throw new Error(`The ( after ${token.value} is never closed.`)
        }
        if (!Object.prototype.hasOwnProperty.call(FUNCTIONS, token.value)) {
          throw new Error(`"${token.value}" is not a function here. You can use ${Object.keys(FUNCTIONS).join(', ')}.`)
        }
        return { call: token.value, args }
      }
      return { name: token.value }
    }
    if (take('(')) {
      const inner = expression(depth + 1)
      if (!take(')')) throw new Error('A ( is never closed.')
      return inner
    }
    throw new Error(`A number or name was expected but "${token.type}" was found.`)
  }

  const tree = expression(0)
  if (pos < tokens.length) throw new Error(`The formula has something extra after it: "${tokens[pos].type === 'num' ? tokens[pos].value : tokens[pos].value || tokens[pos].type}".`)
  return tree
}

function names(tree, into = new Set()) {
  if (tree.name) into.add(tree.name)
  if (tree.neg) names(tree.neg, into)
  if (tree.left) names(tree.left, into)
  if (tree.right) names(tree.right, into)
  if (tree.args) for (const arg of tree.args) names(arg, into)
  return into
}

function run(tree, vars) {
  if (tree.num !== undefined) return tree.num
  if (tree.name) {
    if (!Object.prototype.hasOwnProperty.call(vars, tree.name)) throw new Error(`"${tree.name}" is not one of the numbers this step has.`)
    return Number(vars[tree.name])
  }
  if (tree.neg) return -run(tree.neg, vars)
  if (tree.call) return FUNCTIONS[tree.call](...tree.args.map((arg) => run(arg, vars)))
  const left = run(tree.left, vars)
  const right = run(tree.right, vars)
  switch (tree.op) {
    case '+':
      return left + right
    case '-':
      return left - right
    case '*':
      return left * right
    case '/':
      return left / right
    default:
      return left ** right
  }
}

/** Evaluates a formula over named numbers. Throws a plain-language Error on a bad formula or a non-finite answer. */
function evaluate(text, vars = {}) {
  const value = run(parse(text), vars)
  if (!Number.isFinite(value)) throw new Error('The formula does not give a usable number (it divides by zero or overflows).')
  return value
}

/** Plain-language problems with a formula for one step; empty when it can be used. */
function validate(text, allowed) {
  try {
    const tree = parse(text)
    const unknown = [...names(tree)].filter((name) => !allowed.includes(name))
    if (unknown.length) return `${unknown.map((name) => `"${name}"`).join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not available at this step. The numbers here are: ${allowed.join(', ')}.`
    const probe = {}
    for (const name of allowed) probe[name] = 1.5
    run(tree, probe)
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The same formula with every name replaced by its number, for showing "plugged in". */
function plugIn(text, vars) {
  const tree = parse(text)
  const show = (node, parent) => {
    if (node.num !== undefined) return String(node.num)
    if (node.name) return Object.prototype.hasOwnProperty.call(vars, node.name) ? String(vars[node.name]) : node.name
    if (node.neg) return `-${show(node.neg, 'neg')}`
    if (node.call) return `${node.call}(${node.args.map((arg) => show(arg)).join(', ')})`
    const inner = `${show(node.left, node.op)} ${node.op === '*' ? '×' : node.op === '/' ? '÷' : node.op} ${show(node.right, node.op)}`
    return parent ? `(${inner})` : inner
  }
  return show(tree)
}

/* ------------------------------ editable steps ----------------------------- */

const CASS_IDS = ['corn_silage', 'alfalfa_silage', 'sorghum_silage', 'small_grains_silage']

/**
 * id: the step id used for saving and for the report.
 * trace: the id the Audit all step list uses for the same step.
 * vars: the numbers a formula at this step may use, with what each one means.
 * cents: the app rounds this result to the cent after the formula.
 */
const FORMULAS = [
  {
    id: 'payTons',
    trace: 'payTons',
    commodities: CASS_IDS,
    label: 'Pay tons',
    stock: 'wetTons * (dryMatterPct / payTargetDmPct)',
    vars: {
      wetTons: 'wet tons on the scale ticket',
      dryMatterPct: 'dry matter % from the lab sample (100 minus moisture)',
      payTargetDmPct: 'pay target dry matter % in Pricing Rules (30 for silage, 88 for hay)',
    },
    cents: false,
  },
  {
    id: 'growerGross',
    trace: 'growerGross',
    commodities: CASS_IDS,
    label: 'Grower gross',
    stock: 'payTons * growerPrice',
    vars: {
      payTons: 'pay tons from the step above',
      growerPrice: 'grower $ per pay ton (contract or Pricing Rules, plus any information premium)',
    },
    cents: true,
  },
  {
    id: 'mileageDeduct',
    trace: 'mileageDeduct',
    commodities: CASS_IDS,
    label: 'Extra-mile deduct',
    stock: 'extraMiles * ratePerWetTonMile * wetTons',
    vars: {
      extraMiles: 'miles past the included miles (never below 0)',
      ratePerWetTonMile: 'deduct $ per wet ton per mile from Pricing Rules',
      wetTons: 'wet tons on the scale ticket',
    },
    cents: true,
  },
  {
    id: 'growerAmount',
    trace: 'growerAmount',
    commodities: CASS_IDS,
    label: 'Grower amount',
    stock: 'growerGross - mileageDeduct',
    vars: {
      growerGross: 'grower gross from the step above',
      mileageDeduct: 'extra-mile deduct from the step above',
    },
    cents: true,
  },
  {
    id: 'shrinkFactor',
    trace: 'shrink',
    commodities: ['hmc'],
    label: 'Shrink factor to 15.5% moisture',
    stock: '1 - (moisture - 0.155)',
    vars: { moisture: 'tested moisture as a fraction (24.7% is 0.247)' },
    cents: false,
  },
  {
    id: 'correctedTons',
    trace: 'correctedTons',
    commodities: ['hmc'],
    label: 'Corrected tons',
    stock: 'deliveredTons * shrinkFactor',
    vars: {
      deliveredTons: 'delivered tons on the load',
      shrinkFactor: 'shrink factor from the step above',
    },
    cents: false,
  },
  {
    id: 'correctedBushels',
    trace: 'correctedBushels',
    commodities: ['hmc'],
    label: 'Corrected bushels',
    stock: 'correctedTons * 35.71',
    vars: { correctedTons: 'corrected tons from the step above' },
    cents: false,
  },
  {
    id: 'coloradoCornAssessment',
    trace: 'cca',
    commodities: ['hmc'],
    label: 'Colorado Corn Assessment',
    stock: 'correctedBushels * -0.01',
    vars: { correctedBushels: 'corrected bushels from the step above' },
    cents: false,
  },
  {
    id: 'dryShrinkFactor',
    trace: 'shrink',
    commodities: ['dry_corn'],
    label: 'Dry corn shrink factor',
    stock: '1 - (shrinkPctPerPoint / 100) * shrinkPoints',
    vars: {
      shrinkPctPerPoint: 'shrink % per point of moisture in Pricing rules on Harvest Day, Dry Corn',
      shrinkPoints: 'points of moisture over the base moisture (never below 0 unless corn drier than base is credited)',
    },
    cents: false,
  },
  {
    id: 'dryCorrectedTons',
    trace: 'correctedTons',
    commodities: ['dry_corn'],
    label: 'Dry corn corrected tons',
    stock: 'wetTons * shrinkFactor',
    vars: {
      wetTons: 'delivered tons on the scale ticket',
      shrinkFactor: 'shrink factor from the step above',
    },
    cents: false,
  },
  {
    id: 'dryCorrectedBushels',
    trace: 'correctedBushels',
    commodities: ['dry_corn'],
    label: 'Dry corn corrected bushels',
    stock: 'correctedTons * 35.71',
    vars: { correctedTons: 'corrected tons from the step above' },
    cents: false,
  },
  {
    id: 'dryCornValue',
    trace: 'cornValue',
    commodities: ['dry_corn'],
    label: 'Dry corn value',
    stock: 'pricePerBu * correctedBushels',
    vars: {
      pricePerBu: 'grower $ per bushel (contract, or the Pricing Rules default)',
      correctedBushels: 'corrected bushels from the step above',
    },
    cents: false,
  },
  {
    id: 'dryMoisturePremium',
    trace: 'premium',
    commodities: ['dry_corn'],
    label: 'Dry corn moisture premium / discount',
    stock: 'correctedBushels * moisturePerBu',
    vars: {
      correctedBushels: 'corrected bushels',
      moisturePerBu: 'the premium (+) or discount (-) per bushel for the moisture range this load falls in',
    },
    cents: false,
  },
  {
    id: 'dryAssessment',
    trace: 'cca',
    commodities: ['dry_corn'],
    label: 'Dry corn Colorado Corn Assessment',
    stock: 'correctedBushels * -assessmentPerBu',
    vars: {
      correctedBushels: 'corrected bushels',
      assessmentPerBu: 'assessment $ per bushel in Pricing rules on Harvest Day, Dry Corn (0 when the assessment is off)',
    },
    cents: false,
  },
  {
    id: 'dryNetPay',
    trace: 'netPay',
    commodities: ['dry_corn'],
    label: 'Dry corn net payout',
    stock: 'cornValue + premium + fmDock + assessment',
    vars: {
      cornValue: 'corn value from the steps above',
      premium: 'moisture premium (+) or discount (-) in dollars',
      fmDock: 'foreign material dock in dollars (a negative number; 0 unless Pricing rules sets one)',
      assessment: 'Colorado Corn Assessment in dollars (a negative number)',
    },
    cents: true,
  },
]

function formulaFor(commodity, id) {
  return FORMULAS.find((item) => item.id === id && item.commodities.includes(commodity)) || null
}

function formulaForTrace(commodity, traceId) {
  return FORMULAS.find((item) => item.trace === traceId && item.commodities.includes(commodity)) || null
}

function formulasFor(commodity) {
  return FORMULAS.filter((item) => item.commodities.includes(commodity))
}

/* ---------------------------- active local changes ---------------------------- */

let active = {}
let suspended = 0

/** Sets the local changes the app math uses. Shape: { [commodity]: { [stepId]: { expr } } }. */
function setActive(overrides) {
  active = overrides && typeof overrides === 'object' ? overrides : {}
}

function activeFor(commodity, id) {
  if (suspended) return null
  const row = active[commodity] && active[commodity][id]
  return row && typeof row.expr === 'string' && row.expr.trim() ? row : null
}

function getActive() {
  return active
}

/** The app's own math calls this at an editable step. `stock` runs the original code. */
function apply(commodity, id, vars, stock) {
  const row = activeFor(commodity, id)
  if (!row) return stock()
  try {
    return evaluate(row.expr, vars)
  } catch {
    return stock()
  }
}

/** Runs fn with these changes active (or none), then puts the real ones back. */
function withOverrides(overrides, fn) {
  const before = active
  const hold = suspended
  active = overrides && typeof overrides === 'object' ? overrides : {}
  suspended = 0
  try {
    return fn()
  } finally {
    active = before
    suspended = hold
  }
}

/** Runs fn with every local change switched off: the stock math. */
function stock(fn) {
  suspended += 1
  try {
    return fn()
  } finally {
    suspended -= 1
  }
}

module.exports = {
  FORMULAS,
  formulaFor,
  formulaForTrace,
  formulasFor,
  normalizeExpression,
  evaluate,
  validate,
  plugIn,
  parse,
  setActive,
  getActive,
  activeFor,
  apply,
  withOverrides,
  stock,
}
