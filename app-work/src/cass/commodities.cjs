/**
 * The one list of commodities in the program. Scale import (sorting, counts,
 * links, and the questions asked after a save) reads everything it needs from
 * here, so a commodity added to this list imports without other changes.
 *
 * - `cass`: loads are kept in the CASS book, one list per commodity. HMC is the
 *   exception: its loads are in the main store and need moisture and bushel
 *   weight to exist, so a ticket without them waits on Harvest Day.
 * - `scaleNames`: words in a product name that mean this commodity. Without
 *   them the label and short name are used.
 * - `customerNames`: words in a scale customer that say what was hauled, used
 *   only when the product does not.
 * - `plainNames`: whole product names that usually mean this commodity. They
 *   are preselected on the import screen, where a person can change them.
 * - `asks`: values each load needs that the scale does not know. A commodity
 *   without them gets its moisture from a lab file or an in-house reading.
 * - `opens`: the screen, and its saved view, that shows the load list. The CASS
 *   screen by default. `savedIn` is where HMC loads go once complete.
 */

'use strict'

const { limitsFor } = require('./moistureLimits.cjs')

const moistureOf = (commodity, key) => ({ key, label: 'Moisture', unit: '%', max: limitsFor(commodity).max, moistureOf: commodity })

const COMMODITIES = [
  {
    id: 'hmc',
    label: 'High Moisture Corn',
    short: 'HMC',
    cass: false,
    scaleNames: ['HMC', 'HIGH MOISTURE CORN', 'HIGH-MOISTURE CORN', 'HM CORN', 'HIGH MOISTURE', 'HI MOISTURE', 'MOISTURE CORN'],
    asks: [moistureOf('hmc', 'testedMoisture'), { key: 'testedBushelWeight', label: 'Bushel weight', unit: 'lb', max: 80 }],
    opens: { screen: 'harvest', views: { harvestDay: 'hmc' } },
    savedIn: { screen: 'audit', label: 'Load audit' },
  },
  {
    id: 'dry_corn',
    label: 'Dry Corn',
    short: 'Dry corn',
    cass: true,
    scaleNames: ['DRY CORN', 'DRY GRAIN CORN', 'SHELLED CORN'],
    asks: [moistureOf('dry_corn', 'moisturePct')],
    opens: { screen: 'harvest', views: { harvestDay: 'dry_corn', dryCornMore: 'loads' } },
  },
  {
    id: 'corn_silage',
    label: 'Corn Silage',
    short: 'Corn silage',
    cass: true,
    scaleNames: ['CORN SILAGE', 'CORN SIL', 'CSILAGE', 'SILAGE CORN'],
    plainNames: ['SILAGE'],
  },
  {
    id: 'alfalfa_silage',
    label: 'Alfalfa Haylage',
    short: 'Alfalfa haylage',
    cass: true,
    scaleNames: ['ALFALFA SILAGE', 'ALFALFA HAYLAGE', 'HAYLAGE', 'ALF SILAGE', 'SILAGE ALFALFA'],
    customerNames: ['ALFALFA'],
  },
  {
    id: 'sorghum_silage',
    label: 'Sorghum Silage',
    short: 'Sorghum silage',
    cass: true,
    scaleNames: ['SORGHUM SIL', 'SILAGE SORGHUM', 'FORAGE SORGHUM', 'SORGHUM SUDAN', 'SUDAN SILAGE'],
    customerNames: ['SORGHUM'],
  },
  {
    id: 'small_grains_silage',
    label: 'Small Grains Silage',
    short: 'Small grains',
    cass: true,
    scaleNames: ['SMALL GRAIN', 'SMALL GRAINS', 'WHEAT SILAGE', 'BARLEY SILAGE', 'TRITICALE', 'OAT SILAGE', 'RYE SILAGE', 'CEREAL SILAGE', 'SG SILAGE'],
  },
]

/** "Corn-Silage" and "Corn, High Moisture" read like "CORN SILAGE" and "CORN HIGH MOISTURE". */
const plainWords = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()

function commodityById(id) {
  return COMMODITIES.find((item) => item.id === id) || null
}

function scaleNamesOf(item) {
  return item.scaleNames?.length ? item.scaleNames : [item.label, item.short].filter(Boolean)
}

const hasWords = (text, words) => ` ${text} `.includes(` ${plainWords(words)} `)

/** The commodity a scale customer names ("Test Farm 2 Sorghum"), or ''. Two different ones say nothing. */
function commodityInCustomer(customer) {
  const text = plainWords(customer)
  const hits = COMMODITIES.filter((item) => [...scaleNamesOf(item), ...(item.customerNames || [])].some((name) => hasWords(text, name)))
  return hits.length === 1 ? hits[0].id : ''
}

/** The commodity a bare product name such as "Silage" usually is, or ''. */
function commodityOfPlainName(product) {
  const text = plainWords(product)
  return COMMODITIES.find((item) => (item.plainNames || []).some((name) => plainWords(name) === text))?.id || ''
}

/** A scale customer without the commodity: "HMC Test Farm North" is "Test Farm North". */
function customerWithoutCommodity(customer) {
  const words = String(customer || '').trim().split(/\s+/).filter(Boolean)
  const names = COMMODITIES.flatMap((item) => [...scaleNamesOf(item), ...(item.customerNames || []), ...(item.plainNames || [])])
    .map((name) => plainWords(name).split(' '))
    .sort((a, b) => b.length - a.length)
  let kept = words
  for (const name of names) {
    const at = kept.findIndex((_, index) => name.every((word, offset) => plainWords(kept[index + offset]) === word))
    if (at >= 0 && kept.length > name.length) kept = [...kept.slice(0, at), ...kept.slice(at + name.length)]
  }
  return kept.join(' ')
}

module.exports = { COMMODITIES, commodityById, scaleNamesOf, plainWords, commodityInCustomer, commodityOfPlainName, customerWithoutCommodity }
