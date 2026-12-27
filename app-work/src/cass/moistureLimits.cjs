/**
 * The moistures a load can really have, per crop. Every place a moisture is
 * typed or read from a file asks here before it is saved, so 0.27, 2.7 and 270
 * for a 27% load are stopped the same way everywhere.
 *
 * A moisture is always a percent. A typed 0.27 is never turned into 27: it is
 * refused, and the message says what to type.
 */

'use strict'

const LIMITS = {
  hmc: { name: 'High Moisture Corn', min: 10, max: 45 },
  dry_corn: { name: 'Dry Corn', min: 5, max: 60 },
}
/** Silage and haylage, and a lab result whose crop is not known yet. Hay can be near 10%; 8 still stops a 65% typed as 6.5. */
const ANY = { name: '', min: 8, max: 90 }

const limitsFor = (commodity) => LIMITS[commodity] || ANY

/** What was probably meant when the decimal point is in the wrong place, or null. Below 1 it can only be a fraction. */
function meant(value, { min, max }) {
  const fits = (number) => (number >= min && number <= max ? Math.round(number * 1e4) / 1e4 : null)
  if (value > 0 && value < 1) return fits(value * 100)
  return value < min ? fits(value * 10) : fits(value / 10)
}

/** Why a moisture cannot be right, or ''. Blank is not a problem here; each form says itself when it needs one. */
function moistureProblem(value, commodity) {
  const typed = String(value ?? '').trim()
  if (typed === '') return ''
  const limits = limitsFor(commodity)
  const number = Number(typed)
  if (!Number.isFinite(number)) return 'Moisture must be a number, such as 27.'
  if (number >= limits.min && number <= limits.max) return ''
  const guess = meant(number, limits)
  return `Moisture ${number}% can’t be right${limits.name ? ` for ${limits.name}` : ''}. It must be from ${limits.min}% to ${limits.max}%.${guess == null ? '' : ` For ${guess}%, enter ${guess}.`}`
}

module.exports = { limitsFor, moistureProblem }
