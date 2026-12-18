'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const M = require('../src/cass/cassMath.cjs')
const QbIif = require('../src/cass/quickbooksIif.cjs')
const { decomposeCassState, rehydrateCassState } = require('./syncDecompose.cjs')

function parseIifRows(iif) {
  assert.ok(iif.includes('\r\n'), 'IIF must use CRLF line endings')
  return iif
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split('\t'))
}

function assertEveryTransactionBalanced(iif) {
  const rows = parseIifRows(iif)
  let inTxn = false
  let sum = 0
  let txnCount = 0
  for (const cols of rows) {
    const tag = cols[0]
    if (tag === 'TRNS') {
      assert.equal(inTxn, false, 'TRNS opened before previous ENDTRNS')
      inTxn = true
      sum = Number(cols[6])
      assert.ok(sum < 0, `TRNS amount should be negative, got ${cols[6]}`)
    } else if (tag === 'SPL') {
      assert.equal(inTxn, true, 'SPL outside TRNS')
      assert.equal(cols[4], '', 'SPL NAME column must stay blank so QB does not treat it as a customer/job')
      sum += Number(cols[6])
    } else if (tag === 'ENDTRNS') {
      assert.equal(inTxn, true, 'ENDTRNS without TRNS')
      assert.ok(Math.abs(sum) < 0.005, `Transaction must balance to 0.00, got ${sum.toFixed(4)}`)
      inTxn = false
      txnCount += 1
    }
  }
  assert.equal(inTxn, false, 'Unclosed TRNS block')
  assert.ok(txnCount > 0, 'Expected at least one transaction')
  return txnCount
}

test('generates balanced QuickBooks Desktop CHECK IIF with TOPRINT=Y and sanitized fields', () => {
  const entries = [
    {
      id: 'corn_silage:grower:g1',
      role: 'grower',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('grower', 'g1'),
      payeeName: 'River Bend Farms',
      dueDate: '2026-12-10',
      net: 12500.5,
      memo: 'Corn Silage\tsettlement\nfinal',
      lines: [{ accountKey: 'grower', amount: 12500.5, memo: 'Corn Silage payout' }],
    },
  ]

  const config = {
    bankAccount: 'Operating Checking',
    apAccount: 'Accounts Payable',
    accounts: { grower: 'Feed Purchases:Corn Silage' },
    vendors: { 'grower:g1': 'River Bend Farms LLC' },
  }

  const res = QbIif.generateIif({ entries, config, entryType: 'check', txnDate: '2026-11-15' })
  assert.equal(res.ok, true)
  assert.equal(res.count, 1)
  assert.equal(res.total, 12500.5)
  assert.equal(assertEveryTransactionBalanced(res.iif), 1)

  const rows = parseIifRows(res.iif)
  assert.equal(rows[0][0], '!TRNS')
  assert.equal(rows[1][0], '!SPL')
  assert.equal(rows[2][0], '!ENDTRNS')

  const trns = rows[3]
  assert.equal(trns[0], 'TRNS')
  assert.equal(trns[1], 'CHECK')
  assert.equal(trns[2], '11/15/2026')
  assert.equal(trns[3], 'Operating Checking')
  assert.equal(trns[4], 'River Bend Farms LLC')
  assert.equal(trns[6], '-12500.50')
  assert.equal(trns[7], '') // blank DOCNUM when TOPRINT=Y
  assert.equal(trns[8], 'Corn Silage settlement final')
  assert.equal(trns[10], 'Y')

  const spl = rows[4]
  assert.equal(spl[0], 'SPL')
  assert.equal(spl[1], 'CHECK')
  assert.equal(spl[3], 'Feed Purchases:Corn Silage')
  assert.equal(spl[4], '')
  assert.equal(spl[6], '12500.50')
})

test('generates balanced QuickBooks Desktop BILL IIF with TOPRINT=N and DUEDATE', () => {
  const entries = [
    {
      id: 'corn_silage:grower:g1',
      role: 'grower',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('grower', 'g1'),
      payeeName: 'River Bend Farms',
      dueDate: '2026-12-10',
      net: 8400,
      memo: 'Corn Silage settlement',
      lines: [{ accountKey: 'grower', amount: 8400, memo: 'Corn Silage payout' }],
    },
  ]

  const config = {
    bankAccount: '',
    apAccount: 'Accounts Payable',
    accounts: { grower: 'Feed Purchases:Corn Silage' },
    vendors: { 'grower:g1': 'River Bend Farms LLC' },
  }

  const res = QbIif.generateIif({ entries, config, entryType: 'bill', txnDate: '2026-11-15' })
  assert.equal(res.ok, true)
  assert.equal(assertEveryTransactionBalanced(res.iif), 1)

  const rows = parseIifRows(res.iif)
  const trns = rows[3]
  assert.equal(trns[1], 'BILL')
  assert.equal(trns[3], 'Accounts Payable')
  assert.equal(trns[6], '-8400.00')
  assert.equal(trns[10], 'N')
  assert.equal(trns[11], '12/10/2026')
})

test('collects grower, landowner split, hauler, and chopper settlements from cassMath with mobilization and fuel deduct', () => {
  const growers = [
    {
      id: 'g1',
      name: 'Prairie View Farm',
      landownerSplit: true,
      landownerSplitPercent: 25,
      landownerName: 'Clara Miller',
    },
  ]
  const contracts = [
    {
      id: 'c1',
      commodity: 'corn_silage',
      growerId: 'g1',
      name: 'North 80',
      pricePerPayTon: 50,
      landownerSplit: true,
      landownerSplitPercent: 25,
      landownerName: 'Clara Miller',
      tranches: [{ id: 't1', percentOfTons: 1, payoutDueDate: '2026-12-10', label: 'Dec 10' }],
    },
  ]
  const choppers = [
    {
      id: 'ch1',
      name: 'High Plains Chopping',
      fuelUse: {
        corn_silage: { mobilizationFee: 500, redGallons: 100, redPricePerGallon: 3 },
      },
    },
  ]
  const truckingCompanies = [
    {
      id: 'tco1',
      name: 'Valley Hauling Co',
      fuelUse: {
        corn_silage: { mobilizationFee: 0, clearGallons: 50, clearPricePerGallon: 4 },
      },
    },
  ]
  const fields = [
    {
      id: 'f1',
      name: 'Prairie View Farm',
      milesManual: 10,
      truckingCompanyId: 'tco1',
      chopperId: 'ch1',
    },
  ]
  const presented = M.presentHarvest({
    commodity: 'corn_silage',
    harvest: {
      loads: [
        {
          ticketNumber: '1001',
          customer: 'Prairie View Farm',
          arrivedAt: '2026-09-15T10:00:00',
          wetTons: 100,
          truckNumber: 'T1',
        },
      ],
      samples: [
        {
          sampleId: 'S1',
          customer: 'Prairie View Farm',
          sampledAt: '2026-09-15T10:05:00',
          moisturePct: 70,
          dryMatterPct: 30,
        },
      ],
      assign: {
        '1001': { contractId: 'c1', chopperId: 'ch1', truckingCompanyId: 'tco1' },
      },
    },
    program: {
      ...M.F.defaultSilageProgram(),
      chopping: { basis: 'adjusted_ton', rate: 8 },
      trucking: { ...M.F.defaultSilageProgram().trucking, mode: 'adjusted_ton', adjustedTonRate: 6 },
    },
    pricing: { ...M.defaultPricing('corn_silage'), growerPerPayTon: 50 },
    contracts,
    growers,
    fields,
    truckUnits: [],
    truckingCompanies,
    choppers,
    pileScales: [],
  })

  const entries = QbIif.collectCommodityEntries({
    commodity: 'corn_silage',
    lines: presented.lines,
    contracts,
    growers,
    choppers,
    truckingCompanies,
  })

  const byRole = Object.fromEntries(entries.map((e) => [e.role, e]))
  assert.ok(byRole.grower, 'Expected grower entry')
  assert.ok(byRole.landowner, 'Expected landowner split entry')
  assert.ok(byRole.hauler, 'Expected hauler entry')
  assert.ok(byRole.chopper, 'Expected chopper entry')

  // Grower net = 100 pay tons * $50 = $5000 -> 75% grower ($3750) + 25% landowner ($1250)
  assert.equal(byRole.grower.net, 3750)
  assert.equal(byRole.landowner.net, 1250)
  assert.equal(byRole.landowner.payeeName, 'Clara Miller')

  // Chopper has mobilization (+500) and fuel deduct (-300) as separate SPL lines
  const chopperAccountKeys = byRole.chopper.lines.map((l) => l.accountKey)
  assert.ok(chopperAccountKeys.includes('chopper'))
  assert.ok(chopperAccountKeys.includes('mobilization'))
  assert.ok(chopperAccountKeys.includes('fuelDeduct'))

  // Hauler has fuel deduct (-200)
  const haulerAccountKeys = byRole.hauler.lines.map((l) => l.accountKey)
  assert.ok(haulerAccountKeys.includes('hauler'))
  assert.ok(haulerAccountKeys.includes('fuelDeduct'))

  const config = {
    bankAccount: 'Main Checking',
    apAccount: 'Accounts Payable',
    accounts: {
      grower: 'Feed:Grower Silage',
      landowner: 'Feed:Landowner Share',
      hauler: 'Harvest:Hauling',
      chopper: 'Harvest:Chopping',
      mobilization: 'Harvest:Mobilization',
      fuelDeduct: 'Harvest:Fuel Offset',
    },
    vendors: {
      [byRole.grower.payeeKey]: 'Prairie View Farm',
      [byRole.landowner.payeeKey]: 'Clara Miller',
      [byRole.hauler.payeeKey]: 'Valley Hauling Co',
      [byRole.chopper.payeeKey]: 'High Plains Chopping',
    },
  }

  const res = QbIif.generateIif({ entries, config, entryType: 'check', txnDate: '2026-10-01' })
  assert.equal(res.ok, true)
  assert.equal(res.count, 4)
  assert.equal(assertEveryTransactionBalanced(res.iif), 4)
})

test('blocks export and reports clear errors for unmapped bank account, expense accounts, and vendor names', () => {
  const entries = [
    {
      id: 'corn_silage:grower:g1',
      role: 'grower',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.payeeKey('grower', 'g1'),
      payeeName: 'Unmapped Grower',
      net: 2500,
      lines: [{ accountKey: 'grower', amount: 2500, memo: 'Grower payout' }],
    },
    {
      id: 'corn_silage:landowner:g1:c1',
      role: 'landowner',
      commodity: 'corn_silage',
      commodityName: 'Corn Silage',
      payeeKey: QbIif.landownerPayeeKey('Jane Landowner'),
      payeeName: 'Jane Landowner',
      net: 500,
      lines: [{ accountKey: 'landowner', amount: 500, memo: 'Landowner share' }],
    },
  ]

  const res = QbIif.generateIif({
    entries,
    config: {
      bankAccount: '',
      accounts: { grower: '', landowner: '' },
      vendors: {},
    },
    entryType: 'check',
    txnDate: '2026-11-01',
  })

  assert.equal(res.ok, false)
  assert.equal(res.iif, '')
  assert.equal(res.missingAccounts.length, 3) // bankAccount + grower + landowner
  assert.equal(res.missingVendors.length, 2) // Unmapped Grower + Jane Landowner
  assert.ok(res.errors.some((e) => e.includes('Bank account for checks')))
  assert.ok(res.errors.some((e) => e.includes('Grower payout expense')))
  assert.ok(res.errors.some((e) => e.includes('Landowner split expense')))
  assert.ok(res.errors.some((e) => e.includes('Unmapped Grower')))
  assert.ok(res.errors.some((e) => e.includes('Jane Landowner')))
})

test('syncDecompose preserves quickbooksIif mapping across multi-station sync round-trip', () => {
  const original = {
    version: 1,
    quickbooksIif: {
      bankAccount: 'Operating Checking',
      apAccount: 'Accounts Payable',
      accounts: { grower: 'Feed Purchases' },
      vendors: { 'grower:g1': 'River Bend Farms LLC' },
    },
  }
  const entities = [...decomposeCassState(original).values()]
  const rehydrated = rehydrateCassState(entities, {})
  assert.deepEqual(rehydrated.quickbooksIif, original.quickbooksIif)
})

test('generates balanced QuickBooks Desktop Resell INVOICE IIF with !CUST records and per-load product + freight SPL lines', () => {
  const resellCustomers = [
    {
      id: 'cust1',
      name: 'Platte Valley Feeders',
      contactName: 'Dana Brooks',
      phone: '970-555-0144',
      email: 'ap@plattevalley.com',
      billingAddress: { address: '1200 Main St, Fort Morgan, CO 80701' },
      deliveryAddress: { address: '9800 Hwy 34, Brush, CO 80723' },
    },
  ]
  const sales = [
    {
      id: 'sale1',
      saleNumber: 'S-101',
      quoteNumber: 'Q-101',
      commodity: 'corn_silage',
      customerId: 'cust1',
      buyerName: 'Platte Valley Feeders',
      status: 'confirmed',
      tons: 100,
      pricePerTon: 55,
      freightMode: 'per_ton',
      freightRate: 6,
      loads: [
        { id: 'l1', bolNumber: 'BOL-1', date: '2026-10-05', ticketNumber: 'T-501', grossLb: 80000, tareLb: 30000 },
        { id: 'l2', bolNumber: 'BOL-2', date: '2026-10-06', ticketNumber: 'T-502', grossLb: 76000, tareLb: 30000 },
      ],
      invoices: [
        {
          id: 'inv1',
          number: 'INV-2001',
          date: '2026-10-07',
          dueDate: '2026-11-06',
          loadIds: ['l1', 'l2'],
          tons: 48,
          amount: 2928,
          paidAt: '',
        },
      ],
    },
  ]

  const entries = QbIif.collectResellInvoiceEntries({ sales, resellCustomers, commodity: 'all' })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].amount, 2928)
  assert.equal(entries[0].lines.length, 4)

  // Missing income accounts should block export
  const invalid = QbIif.generateResellIif({ entries, config: { arAccount: 'Accounts Receivable' } })
  assert.equal(invalid.ok, false)
  assert.ok(invalid.errors.some((e) => e.includes('Resell product income account')))
  assert.ok(invalid.errors.some((e) => e.includes('Resell freight income account')))

  const config = {
    arAccount: 'Accounts Receivable',
    resellProductAccount: 'Feed Sales',
    resellFreightAccount: 'Freight Income',
    resellProductItem: 'Resell Silage',
    resellFreightItem: 'Resell Freight',
  }
  const res = QbIif.generateResellIif({ entries, config })
  assert.equal(res.ok, true)
  assert.equal(res.count, 1)
  assert.equal(res.total, 2928)

  const rows = parseIifRows(res.iif)
  const custHeader = rows.find((r) => r[0] === '!CUST')
  const custRow = rows.find((r) => r[0] === 'CUST')
  assert.ok(custHeader, 'Expected !CUST header')
  assert.ok(custRow, 'Expected CUST row for buyer')
  assert.equal(custRow[1], 'Platte Valley Feeders')
  assert.equal(custRow[8], '970-555-0144')
  assert.equal(custRow[9], 'ap@plattevalley.com')

  const trns = rows.find((r) => r[0] === 'TRNS')
  const spls = rows.filter((r) => r[0] === 'SPL')
  assert.equal(trns[1], 'INVOICE')
  assert.equal(trns[2], '10/07/2026')
  assert.equal(trns[3], 'Accounts Receivable')
  assert.equal(trns[4], 'Platte Valley Feeders')
  assert.equal(trns[6], '2928.00')
  assert.equal(trns[7], 'INV-2001')
  assert.equal(trns[11], '11/06/2026')

  assert.equal(spls.length, 4)
  const sum = Number(trns[6]) + spls.reduce((acc, s) => acc + Number(s[6]), 0)
  assert.ok(Math.abs(sum) < 0.005, `INVOICE must balance to 0.00, got ${sum}`)
  assert.equal(spls[0][3], 'Feed Sales')
  assert.equal(spls[0][6], '-1375.00')
  assert.equal(spls[0][12], 'Resell Silage')
  assert.equal(spls[1][3], 'Freight Income')
  assert.equal(spls[1][6], '-150.00')
  assert.equal(spls[1][12], 'Resell Freight')
})
