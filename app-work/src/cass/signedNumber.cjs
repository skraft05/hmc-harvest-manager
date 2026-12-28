/**
 * What a number box that takes negatives shows while it is typed in.
 *
 * On the way to -0.15 the box reads "-" and then "-0", which are both saved as
 * 0. Redrawing it from the saved 0 wipes the minus sign, so the typed text
 * stays for as long as it means the saved number.
 */
'use strict'

/** The number saved for a box's text. Never -0. */
function toNumber(text) {
  return Number(text) || 0
}

/** `draft` is the text being typed, or null; `zero` is what a saved 0 shows as. */
function shownText(draft, value, zero = '') {
  const saved = toNumber(value)
  if (draft !== null && toNumber(draft) === saved) return draft
  return saved || zero
}

module.exports = { toNumber, shownText }
