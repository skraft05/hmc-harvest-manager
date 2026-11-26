/**
 * Silage cost program.
 * Packing, cover, inoculant, and labour use the HMC PGCIL formulas.
 * Electricity is not part of these silage commodities. Chopping and trucking
 * keep the silage breakouts.
 */

'use strict'

const figuring = require('../src/harvest-day/figuring.cjs')

module.exports = {
  defaultSilageProgram: figuring.defaultSilageProgram,
  normalizeProgram: figuring.normalizeProgram,
  calculatePgcil: figuring.calculateSilagePgcil,
  calculateHmcPgcil: figuring.calculateHmcPgcil,
}
