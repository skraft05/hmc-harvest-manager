const { test } = require('node:test')
const assert = require('node:assert/strict')
const GS = require('../src/cass/growerSummary.cjs')

function sampleInput() {
  return {
    asOf: '2026-10-15',
    company: { legalName: 'Kraft Family Dairies', cityStateZip: 'Fort Morgan, CO 80701' },
    growers: [
      {
        id: 'g1',
        name: 'Rivera Family Farms',
        active: true,
        contactName: 'Carlos Rivera',
        agent: 'Jane Agent',
        phone: '970-555-0101',
        email: 'carlos@riverafarms.com',
        address: '1234 County Rd 18',
        cityStateZip: 'Fort Morgan, CO 80701',
        lienHolder: 'First Farm Credit',
        lienHolderPhone: '970-555-0199',
        lienHolderAddress: '500 Main St',
        landownerSplit: true,
        landownerSplitPercent: 25,
        landownerName: 'Evelyn Brooks',
        landownerPhone: '970-555-0122',
        landownerAddress: '888 Ridge Rd',
      },
      {
        id: 'g2',
        name: 'Inactive Acres LLC',
        active: false,
        phone: '970-555-0202',
      },
    ],
    hmcContracts: [
      {
        id: 'c_hmc_1',
        growerId: 'g1',
        name: 'HMC 2026',
        harvestYear: '2026',
        contractDate: '2026-03-01',
        acres: 100,
        contractedBushels: 20000,
        fields: [
          { id: 'f1', name: 'North Pivot', acres: 60, landownerName: 'Evelyn Brooks' },
          { id: 'f2', name: 'South Pivot', acres: 40, landownerName: 'Field Owner B', landownerPhone: '970-555-0188', landownerAddress: '900 Lane' },
        ],
        tranches: [{ fixedPricePerBu: 4.5, payoutDueDate: '2026-12-10' }],
        varieties: 'P1185Q',
        infoPremiumAddon: true,
        active: true,
      },
    ],
    cassContracts: [
      {
        id: 'c_cs_1',
        growerId: 'g1',
        commodity: 'corn_silage',
        name: 'Corn Silage 2026',
        harvestYear: '2026',
        contractDate: '2026-03-10',
        acres: 0, // falls back to field acres
        contractedTons: 2500,
        pricePerPayTon: 48,
        payoutDueDate: '2026-12-10',
        fields: [
          { id: 'f3', name: 'East Circle', acres: 80 },
          { id: 'f4', name: 'West Circle', acres: 20 },
        ],
        active: true,
      },
    ],
    hmcLoads: [
      { id: 'l1', growerId: 'g1', correctedBushels: 12000, wetTons: 350, arrivedAt: '2026-09-20T10:00:00Z' },
      { id: 'l2', growerId: 'g1', correctedBushels: 8000, wetTons: 230, arrivedAt: '2026-09-21T10:00:00Z' },
    ],
    linesByCommodity: {
      corn_silage: [
        { id: 'sl1', growerId: 'g1', payTons: 1500, wetTons: 1600, arrivedAt: '2026-09-10T08:00:00Z' },
        { id: 'sl2', growerId: 'g1', payTons: 1000, wetTons: 1100, arrivedAt: '2026-09-11T08:00:00Z' },
      ],
    },
    archivedSeasons: [
      {
        manifest: { year: '2024' },
        data: { hmc: { state: { growers: [{ id: 'g1', name: 'Rivera Family Farms' }], contracts: [{ id: 'old1', growerId: 'g1', harvestYear: '2024' }] } } },
      },
      {
        manifest: { year: '2025' },
        data: { hmc: { state: { growers: [{ id: 'g_old', name: 'rivera family farms' }], contracts: [{ id: 'old2', growerId: 'g_old', harvestYear: '2025' }] } } },
      },
    ],
  }
}

test('buildGrowerSummary computes acres, fields, years, yields, landowner and split payees', () => {
  const summary = GS.buildGrowerSummary(sampleInput())
  assert.equal(summary.rows.length, 1, 'inactive growers excluded by default')
  const g = summary.rows[0]
  assert.equal(g.name, 'Rivera Family Farms')
  assert.equal(g.fullAddress, '1234 County Rd 18, Fort Morgan, CO 80701')
  assert.equal(g.phone, '970-555-0101')
  assert.equal(g.contactName, 'Carlos Rivera')
  assert.equal(g.agent, 'Jane Agent')

  // Acres & fields per commodity + totals
  assert.equal(g.byCommodity.hmc.acres, 100)
  assert.equal(g.byCommodity.hmc.fields, 2)
  assert.equal(g.byCommodity.corn_silage.acres, 100, 'falls back to sum of field acres when contract.acres is 0')
  assert.equal(g.byCommodity.corn_silage.fields, 2)
  assert.equal(g.totalAcres, 200)
  assert.equal(g.totalFields, 4)

  // Years contracting (2024, 2025 from archives + 2026 current)
  assert.deepEqual(g.years, ['2024', '2025', '2026'])
  assert.equal(g.yearsCount, 3)

  // Average yields per acre
  assert.equal(g.avgBushelsPerAcre, 200) // 20,000 bu / 100 ac
  assert.equal(g.avgPayTonsPerAcre, 25) // 2,500 pay tons / 100 ac
  assert.equal(g.avgWetTonsPerAcre, 27) // 2,700 wet tons / 100 ac

  // Landowners & split payees
  assert.equal(g.landowners.length, 2)
  assert.ok(g.splitPayees.some((s) => s.includes('25% Landowner / 75% Grower')))
  assert.ok(g.splitPayees.some((s) => s.includes('First Farm Credit')))

  // Including inactive growers
  const withInactive = GS.buildGrowerSummary({ ...sampleInput(), includeInactive: true })
  assert.equal(withInactive.rows.length, 2)
})

test('growerSummaryHtml and growerSummaryCsv render escaped printable output and files', () => {
  const summary = GS.buildGrowerSummary(sampleInput())
  const html = GS.growerSummaryHtml(summary, { standalone: true })
  assert.ok(html.includes('<!doctype html>'))
  assert.ok(html.includes('Grower Contract Summary'))
  assert.ok(html.includes('Rivera Family Farms'))
  assert.ok(html.includes('Evelyn Brooks'))
  assert.ok(html.includes('200.0 bu/ac'))
  assert.ok(html.includes('25.00 pay t/ac'))

  const csv = GS.growerSummaryCsv(summary)
  const lines = csv.trim().split('\r\n')
  assert.equal(lines.length, 2)
  assert.ok(lines[0].includes('Grower Name'))
  assert.ok(lines[0].includes('Total Acres Contracted'))
  assert.ok(lines[1].includes('Rivera Family Farms'))
  assert.ok(lines[1].includes('2024, 2025, 2026'))

  const files = GS.buildGrowerSummaryFiles(summary)
  assert.equal(files.length, 2)
  assert.equal(files[0].relativePath, 'Grower_Contract_Summary_2026-10-15.html')
  assert.equal(files[1].relativePath, 'Grower_Contract_Summary_2026-10-15.csv')
})
