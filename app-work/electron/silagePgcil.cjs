/**
 * Silage cost program.
 * Packing, cover, inoculant, labour, and electricity use the HMC PGCIL
 * formulas. Chopping and trucking keep the silage breakouts.
 */

'use strict'

const figuring = require('../src/harvest-day/figuring.cjs')

module.exports = {
  defaultSilageProgram: figuring.defaultSilageProgram,
  normalizeProgram: figuring.normalizeProgram,
  calculatePgcil: figuring.calculateSilagePgcil,
  calculateHmcPgcil: figuring.calculateHmcPgcil,
}
