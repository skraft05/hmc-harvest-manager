/**
 * The buyer's details on every contract form come from Company & Access.
 * The Word templates and the contract wording carry {{buyer…}} marks where
 * those details print. A blank setting prints as a line to write on.
 */

'use strict'

const LINE = '____________________'
/** The second and third phone are optional, so their row stays but prints empty. */
const EMPTY_ROW = '\u00a0'

const MARKS = {
  buyerName: { key: 'legalName', blank: LINE },
  buyerContact: { key: 'contactName', blank: LINE },
  buyerAddress: { key: 'mailingAddress', blank: LINE },
  buyerCity: { key: 'cityStateZip', blank: LINE },
  buyerCityCaps: { key: 'cityStateZip', blank: LINE, caps: true },
  buyerPhone: { key: 'phone', blank: LINE },
  buyerPhone2: { key: 'phone2', blank: EMPTY_ROW },
  buyerPhone3: { key: 'phone3', blank: EMPTY_ROW },
}

function escapeMarkup(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function fillBuyer(text, company, escape = (value) => value) {
  return String(text).replace(/\{\{(\w+)\}\}/g, (whole, name) => {
    const mark = MARKS[name]
    if (!mark) return whole
    const saved = String(company?.[mark.key] ?? '').trim()
    if (!saved) return mark.blank
    return escape(mark.caps ? saved.toUpperCase() : saved)
  })
}

/** For Word XML and HTML, where a saved name such as "A & B Farms" has to be escaped. */
function fillBuyerMarkup(markup, company) {
  return fillBuyer(markup, company, escapeMarkup)
}

module.exports = { fillBuyer, fillBuyerMarkup }
