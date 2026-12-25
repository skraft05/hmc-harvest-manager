/**
 * Who cut how much of a field when more than one chopper worked it.
 *
 * By tons (the default): a chopper's share is the tons they delivered off the
 * field divided by the field's tons. By percentage: the office enters each
 * chopper's percent, and it has to total 100. Until the shares are known the
 * field is on hold and no chopper is paid for it.
 */

'use strict'

const LISTED_TICKETS = 6

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Drops floating-point dust so 33.33 + 33.33 + 33.34 is 100. */
function clean(value) {
  return Math.round(num(value) * 1e4) / 1e4
}

/**
 * Round a list of amounts so they still add up to their rounded total. Each
 * amount moves by less than one unit; the largest fractions get the extra units.
 */
function roundTogether(amounts, unitsPerOne) {
  const raw = amounts.map((amount) => num(amount) * unitsPerOne)
  const total = Math.round(raw.reduce((sum, value) => sum + value, 0) + 1e-6)
  const units = raw.map((value) => Math.floor(value + 1e-6))
  let left = total - units.reduce((sum, value) => sum + value, 0)
  const order = raw.map((value, index) => ({ index, part: value - units[index] })).sort((a, b) => b.part - a.part || a.index - b.index)
  for (const { index } of order) {
    if (left <= 0) break
    units[index] += 1
    left -= 1
  }
  return units.map((value) => value / unitsPerOne)
}

/** `total` divided by `weights`, in steps of 1 / unitsPerOne, adding back up to `total`. */
function divide(total, weights, unitsPerOne = 1e4) {
  const sum = weights.reduce((all, weight) => all + num(weight), 0)
  if (!(sum > 0)) return weights.map(() => 0)
  return roundTogether(weights.map((weight) => (num(total) * num(weight)) / sum), unitsPerOne)
}

function savedShares(saved) {
  return (Array.isArray(saved?.shares) ? saved.shares : []).map((row) => ({ chopperId: String(row?.chopperId || ''), percent: row?.percent === '' || row?.percent == null ? '' : clean(row.percent) }))
}

function percentTotal(shares) {
  return clean((shares || []).reduce((sum, row) => sum + num(row.percent), 0))
}

function percentText(value) {
  return `${clean(value)}%`
}

/** What is wrong with the entered percentages, or '' when the field can be paid. */
function percentProblem(shares, choppers) {
  if (!shares.length) return 'No percentages are entered. Enter each chopper and their percent of the field.'
  if (shares.some((row) => !row.chopperId)) return 'Pick a chopper for every percentage.'
  if (new Set(shares.map((row) => row.chopperId)).size !== shares.length) return 'The same chopper is listed twice. List each chopper once.'
  if (shares.some((row) => !(choppers || []).some((chopper) => chopper.id === row.chopperId))) return 'A chopper with a percentage is no longer on CPHT. Pick another chopper.'
  const total = percentTotal(shares)
  if (total !== 100) return `The percentages add up to ${percentText(total)}. They must total 100% before any chopper on this field is paid.`
  if (shares.some((row) => !(num(row.percent) > 0))) return 'Every chopper listed needs a percentage above 0. Remove a chopper who did not cut this field.'
  return ''
}

function ticketList(tickets) {
  const shown = tickets.slice(0, LISTED_TICKETS).join(', ')
  return tickets.length > LISTED_TICKETS ? `${shown} and ${tickets.length - LISTED_TICKETS} more` : shown
}

function tonsProblem(lines, unnamed) {
  if (unnamed.length) {
    const one = unnamed.length === 1
    return `${unnamed.length} of ${lines.length} loads ${one ? 'does' : 'do'} not name a chopper (ticket${one ? '' : 's'} ${ticketList(unnamed)}). Name the chopper on ${one ? 'it' : 'them'}, or split the field by percentage.`
  }
  const empty = lines.filter((line) => !(num(line.wetTons) > 0)).map((line) => line.ticketNumber)
  if (empty.length) return `Ticket${empty.length === 1 ? '' : 's'} ${ticketList(empty)} ${empty.length === 1 ? 'has' : 'have'} no delivered tons, so each chopper's share is not known. Enter the tons, or split the field by percentage.`
  return ''
}

/**
 * Every field with loads on it, and how its chopper cost is shared.
 * `status` is 'single' (one chopper, or none at all), 'tons', 'percent', or 'hold'.
 *
 * On a field with more than one chopper, the company-wide default from Pricing
 * Rules does not count as naming the chopper on a load: it is a guess there.
 */
function planFields(lines, { splits, keyOf, choppers }) {
  const fields = new Map()
  for (const line of lines) {
    const key = keyOf(line)
    if (!key) continue
    if (!fields.has(key)) fields.set(key, { key, lines: [] })
    fields.get(key).lines.push(line)
  }
  for (const field of fields.values()) {
    const saved = (splits || {})[field.key]
    field.shares = savedShares(saved)
    field.mode = saved?.mode === 'percent' ? 'percent' : 'tons'
    field.chopperIds = [...new Set(field.lines.map((line) => line.chopperId || ''))]
    field.unnamed = []
    field.problem = ''
    if (field.mode === 'percent') {
      field.problem = percentProblem(field.shares, choppers)
      field.status = field.problem ? 'hold' : 'percent'
      continue
    }
    if (field.chopperIds.length < 2) {
      field.status = 'single'
      continue
    }
    field.unnamed = field.lines.filter((line) => !line.chopperId || line.chopperSource === 'default').map((line) => line.ticketNumber)
    field.problem = tonsProblem(field.lines, field.unnamed)
    field.status = field.problem ? 'hold' : 'tons'
  }
  return [...fields.values()]
}

/** Saves how a field is shared. A field left on tons with no percentages keeps nothing. */
function saveSplit(harvest, key, next) {
  const splits = { ...(harvest.chopperSplit || {}) }
  const shares = savedShares(next)
  if (next?.mode !== 'percent' && !shares.length) delete splits[key]
  else splits[key] = { mode: next?.mode === 'percent' ? 'percent' : 'tons', shares }
  harvest.chopperSplit = splits
}

module.exports = { roundTogether, divide, percentTotal, percentText, percentProblem, planFields, saveSplit, savedShares }
