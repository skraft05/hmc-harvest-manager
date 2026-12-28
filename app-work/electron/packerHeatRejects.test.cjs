/**
 * node --test app-work/electron/packerHeatRejects.test.cjs
 *
 * A packer paid by the ton is not paid for an HMC load rejected for heat,
 * because that load never went in the pile. Every name here is made up.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const M = require('../src/cass/cassMath.cjs')
const Closed = require('../src/cass/closedSeasons.cjs')

const load = (id, deliveredTons, extra = {}) => ({ id, ticketNumber: id, growerId: 'g1', contractId: 'c1', testedMoisture: 28, testedBushelWeight: 56, foreignMaterial: 1, deliveredTons, ...extra })
const HEAT = { heatDamage: 3, heatDecision: 'reject' }
const good = [load('101', 25), load('102', 30)]
const withReject = [...good, load('103', 20, HEAT)]

const packer = (service, id = 'pk1') => ({ id, name: `Test Packing ${id}`, operatorType: 'custom', active: true, service: { hmc: { payBasis: 'ton', rate: 2, ...service } } })

function closedPackers(loads, packers) {
  const hmc = { growers: [{ id: 'g1', name: 'Test Grower' }], contracts: [], loads }
  const cass = { packers, programs: { hmc: { privatePacker: true } } }
  const { season, summary } = Closed.closeSeason({ commodity: 'hmc', hmc, cass })
  return { nets: season.payments.filter((payment) => payment.role === 'packer').map((payment) => payment.net), total: summary.total }
}

async function sheet(loads, one) {
  const { buildCassExport } = await import(pathToFileURL(path.join(__dirname, '../src/cass/cassExport.js')).href)
  const built = buildCassExport({ commodity: 'hmc', kinds: ['packerSettlements'], packers: [one], privatePacker: true, packerTons: M.hmcPackerTons(loads), packerTonLabel: 'delivered ton', company: {}, lines: [] })
  return built.files.find((file) => file.relativePath.includes('10 Packer settlement')).content
}

test('a load rejected for heat adds no tons and no dollars to per-ton packer pay', () => {
  assert.equal(M.hmcPackerTons(withReject), 55)
  assert.equal(M.campaignPackerBills([packer()], 'hmc', M.hmcPackerTons(withReject), true)[0].pay, 110)
  assert.equal(M.hmcPackerTons([load('103', 20, HEAT)]), 0)
  assert.equal(M.hmcPackerTons([]), 0)
  assert.equal(M.hmcPackerTons(undefined), 0)
})

test('only a load the office rejected is left out', () => {
  const tons = (extra) => M.hmcPackerTons([load('1', 20, extra)])
  assert.equal(tons({ heatDamage: 3, heatDecision: 'dock' }), 20, 'docked')
  assert.equal(tons({ heatDamage: 3 }), 20, 'not decided yet')
  assert.equal(tons({ heatDamage: 1, heatDecision: 'reject' }), 20, 'not over 1%')
  assert.equal(tons({ ...HEAT, settled: true, docksApply: true }), 0, 'a rejected load that was closed out stays rejected')
  assert.equal(tons({ ...HEAT, settled: true }), 20, 'settled and paid before heat rules applied')
})

test('the packer sheet is the same with or without the rejected load', async () => {
  const html = await sheet(withReject, packer())
  assert.equal(html, await sheet(good, packer()))
  assert.match(html, /55\.0/)
  assert.match(html, /\$110\.00/)
  assert.doesNotMatch(html, /75\.0|\$150\.00/)
})

test('season closing carries the packer pay without the rejected load', () => {
  assert.deepEqual(closedPackers(withReject, [packer()]), { nets: [110], total: 110 })
  assert.deepEqual(closedPackers([load('103', 20, HEAT)], [packer()]), { nets: [], total: 0 })
})

test('hourly pay, a ton amount typed on the packer, and mobilization do not change', () => {
  const packers = [packer({ payBasis: 'hour', rate: 80, hours: 10 }, 'hour'), packer({ tonsOverride: 40 }, 'typed'), packer({ mobilizationFee: 50 }, 'mobilized')]
  assert.deepEqual(closedPackers(withReject, packers).nets, [800, 80, 160])
})

test('every HMC packer screen takes its tons from the same rule', () => {
  const src = (name) => fs.readFileSync(path.join(__dirname, '../src/cass', name), 'utf8')
  for (const name of ['settlements.jsx', 'exportScreen.jsx', 'pgcil.jsx', 'closedSeasons.cjs']) {
    assert.match(src(name), /M\.hmcPackerTons\(/, name)
    assert.doesNotMatch(src(name), /reduce\([^\n]*deliveredTons/, name)
  }
  const built = fs.readFileSync(path.join(__dirname, '../dist/assets/cass.js'), 'utf8')
  assert.match(built, /except loads rejected for heat/)
})
