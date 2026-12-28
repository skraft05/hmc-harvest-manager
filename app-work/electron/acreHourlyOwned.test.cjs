const { test } = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const T = require('../src/cass/auditTrace.cjs')
const Checks = require('../src/cass/auditChecks.cjs')
const Rfv = require('../src/cass/rfvCpht.cjs')

const { F } = M
const HAY = 'alfalfa_silage'

const load = (n, wetTons, dryMatterPct = 44) => ({ id: `l${n}`, ticketNumber: String(n), customer: 'Sample Farm', arrivedAt: `2026-05-0${n}T09:00:00`, wetTons, dryMatterPct, moisturePct: 100 - dryMatterPct })

function context({ program = {}, choppers = [], tons = [20, 30, 50], commodity = HAY, defaultChopperId = choppers[0]?.id || '' } = {}) {
  const loads = tons.map((value, index) => load(index + 1, value))
  return {
    commodity,
    harvest: {
      loads,
      samples: [],
      excluded: {},
      holds: {},
      assign: Object.fromEntries(loads.map((row) => [row.ticketNumber, { fieldId: 'f1', cutting: 'first' }])),
    },
    program: { ...F.defaultSilageProgram(), ...program },
    pricing: { ...M.defaultPricing(commodity), defaultChopperId },
    contracts: [],
    growers: [],
    fields: [{ id: 'f1', name: 'Sample Field', acres: 40, year: '2026', active: true }],
    choppers,
  }
}

const total = (lines, pick) => M.money(lines.reduce((sum, line) => sum + pick(line), 0))
const other = (row) => context({ program: { extras: [{ id: 'x', name: 'Raking', perMile: 0, ...row }] } })

test('swathing and merging start per acre, and an empty rate saved per ton becomes per acre', () => {
  const fresh = F.defaultSilageProgram()
  const old = F.normalizeProgram({ swathing: { basis: 'adjusted_ton', rate: 0 }, mergingInhouse: { basis: 'straight_ton', rate: 0 } })
  for (const program of [fresh, old]) {
    for (const key of ['swathing', 'merging', 'swathingInhouse', 'mergingInhouse']) assert.deepEqual(program[key], { basis: 'acre', rate: 0 }, key)
  }
  const card = M.describeChopperRates(fresh, { id: 'c', rates: { [HAY]: { swathing: { basis: 'adjusted_ton', rate: 0 } } } }, HAY)
  assert.equal(card.swathing.basis, 'acre')
  assert.equal(card.merging.basis, 'acre')
})

test('swathing and merging pay the field acres once', () => {
  const chopper = { id: 'c', name: 'Sample Chopping', rates: { [HAY]: { swathing: { rate: 18, basis: 'acre' }, merging: { rate: 7, basis: 'acre' } } } }
  const { lines } = M.presentHarvest(context({ choppers: [chopper] }))
  assert.equal(total(lines, (line) => line.pgcil.swathing), 720)
  assert.equal(total(lines, (line) => line.pgcil.merging), 280)
  assert.equal(M.settlementFor('chopper', 'c', lines, { commodity: HAY, company: chopper }).net, 1000)
})

test('a rate saved per ton keeps its pay and is flagged until a $ / acre rate replaces it', () => {
  const chopper = { id: 'c', name: 'Sample Chopping', rates: { [HAY]: { chopping: { basis: 'adjusted_ton', rate: 9 }, swathing: { basis: 'straight_ton', rate: 2 }, merging: { basis: 'acre', rate: 7 } } } }
  const ctx = context({ choppers: [chopper] })
  const { lines } = M.presentHarvest(ctx)
  assert.equal(total(lines, (line) => line.pgcil.swathing), 200, '100 wet tons at $2, not 40 acres at $2')
  assert.ok(F.needsAcreRate(lines[0].rateCard.swathing))
  assert.ok(!F.needsAcreRate(lines[0].rateCard.merging))
  const audit = (choppers) => Checks.auditAll({ cassContexts: { [HAY]: { ...ctx, choppers } } }).findings.filter((item) => /still per ton/.test(item.title))
  assert.deepEqual(audit([chopper]).map((item) => item.title), ['Swathing is still per ton'])
  assert.match(audit([chopper])[0].message, /Sample Chopping: swathing is saved at \$2\.00 per straight ton/)
  const fixed = { ...chopper, rates: { [HAY]: { ...chopper.rates[HAY], swathing: { basis: 'acre', rate: 18 } } } }
  assert.deepEqual(audit([fixed]), [])
})

test('an Other piece with an actual cost is shared by pay tons and adds up to the cent', () => {
  const { lines } = M.presentHarvest(other({ method: 'campaign_total', rate: 1000.01 }))
  assert.deepEqual(lines.map((line) => line.pgcil.other), [200, 300, 500.01])
  assert.deepEqual(lines.map((line) => line.pgcil.extras[0].amount), [200, 300, 500.01])
  assert.equal(total(lines, (line) => line.pgcil.total), 1000.01)
  assert.equal(M.summarize(lines).other, 1000.01)
})

test('an Other piece can be hours times dollars an hour, and hours are kept on save', () => {
  const ctx = other({ method: 'campaign_hours', rate: 85, hours: 12 })
  assert.equal(F.normalizeProgram(ctx.program).extras[0].hours, 12)
  assert.deepEqual(M.presentHarvest(ctx).lines.map((line) => line.pgcil.other), [204, 306, 510])
  assert.equal(total(M.presentHarvest(other({ method: 'campaign_hours', rate: 85 })).lines, (line) => line.pgcil.other), 0)
})

test('an Other piece saved per ton before keeps its method, also when the method is missing', () => {
  for (const row of [{ method: 'adjusted_ton', rate: 2 }, { rate: 2 }]) {
    const { lines } = M.presentHarvest(other(row))
    assert.deepEqual(lines.map((line) => line.pgcil.other), [20, 30, 50])
  }
})

test('the walkthrough and Audit all check the harvest total and each share', () => {
  const ctx = other({ method: 'campaign_hours', rate: 85.55, hours: 12.5 })
  for (const ticket of ['1', '3']) {
    const steps = T.traceCassLoad(ctx, ticket).steps
    assert.ok(steps.some((step) => step.id === 'extra-x-campaign-cost' && step.result === 1069.38))
    assert.ok(steps.some((step) => step.id === 'extra-x-campaign-share' && step.checked))
    assert.deepEqual(steps.filter((step) => !step.ok), [])
  }
  const findings = Checks.auditAll({ cassContexts: { [HAY]: ctx } }).findings
  assert.deepEqual(findings.filter((item) => /reconcile|add up/.test(item.title)), [])
})

test('new in-house costs start as owned depreciation, and a saved per-ton choice stays', () => {
  assert.equal(F.blankOwnedCost().costMode, 'owned')
  assert.equal(F.normalizeOwnedCost(undefined).costMode, 'owned')
  assert.equal(F.normalizeOwnedCost({ rate: 3 }).costMode, 'adjusted_ton')
  assert.equal(F.normalizeOwnedCost({ costMode: 'adjusted_ton', rate: 0 }).costMode, 'adjusted_ton', 'picking Adjusted ton has to stick before a rate is typed')
  const oldDefault = { costMode: 'adjusted_ton', basis: 'adjusted_ton', rate: 0 }
  const program = F.normalizeProgram({ supportVehiclesInhouse: oldDefault, choppingInhouse: { ...oldDefault, rate: 4 } })
  assert.equal(program.supportVehiclesInhouse.costMode, 'owned')
  assert.equal(program.choppingInhouse.costMode, 'adjusted_ton')
  const typed = F.normalizeProgram({ supportVehiclesInhouse: { ...oldDefault, purchasePrice: 50000 } })
  assert.equal(typed.supportVehiclesInhouse.costMode, 'adjusted_ton', 'numbers left on an unused owned form never turn into a cost')
})

test('the per-ton estimate lists a harvest cost as left out, and stays quiet about an empty in-house cost', () => {
  const ctx = other({ method: 'campaign_total', rate: 500 })
  const out = Rfv.perTonRatesFor(HAY, { programs: { [HAY]: ctx.program }, pricing: { [HAY]: { defaultChopperId: 'h' } }, choppers: [{ id: 'h', name: 'Home Crew', operatorType: 'inhouse' }] })
  assert.match(JSON.stringify(out), /Raking \(one cost for the whole harvest\)/)
  assert.doesNotMatch(JSON.stringify(out), /owned equipment cost/)
})
