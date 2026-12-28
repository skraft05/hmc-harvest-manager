const test = require('node:test')
const assert = require('node:assert/strict')
const forms = require('../src/cass/contractForms.cjs')
const fs = require('fs')
const path = require('path')
const { parseContractText, pdfToText } = require('../src/cass/contractImport.cjs')
const { fillSilageContractDocx, plainText } = require('./silageContractDocx.cjs')

const grower = {
  name: 'Bernie Hoogland',
  contactName: 'Bernie',
  phone: '9705550100',
  address: '123 County Road 21',
  cityStateZip: 'Fort Morgan, CO',
  lienHolder: 'Bank of Colorado',
  lienHolderPhone: '9705550199',
  lienHolderAddress: '100 Main Street',
  landownerSplit: true,
  landownerName: 'Land Co',
  landownerPhone: '9705550188',
  landownerAddress: '200 Main Street',
}

test('corn and sorghum payout options are the dates on those contracts', () => {
  assert.deepEqual(
    forms.payoutOptions('sorghum_silage').map((option) => [option.label, option.due]),
    [
      ['30 days after harvest completion', ''],
      ['December 10th, 2026', '2026-12-10'],
      ['January 10th, 2027', '2027-01-10'],
      ['February 10th, 2027', '2027-02-10'],
    ],
  )
  assert.deepEqual(
    forms.payoutOptions('corn_silage').map((option) => [option.label, option.due]),
    [
      ['30 days after harvest completion', ''],
      ['December 10th, 2026', '2026-12-10'],
      ['January 10th, 2027', '2027-01-10'],
      ['February 10th, 2027', '2027-02-10'],
      ['March 10th, 2027', '2027-03-10'],
      ['May 10th, 2027', '2027-05-10'],
      ['July 10th, 2027', '2027-07-10'],
    ],
  )
  const early = forms.trancheDue({ lastHarvestDate: '2026-09-20' }, { option: 'days_30', payoutDueDate: '2026-10-01' }, 'corn_silage')
  assert.equal(early, '2026-10-20')
  assert.match(forms.payoutWarning({ lastHarvestDate: '2026-09-20' }, { option: 'days_30', payoutDueDate: '2026-10-01' }, 'corn_silage'), /30 days/)
  const locked = forms.trancheDue({}, { option: 'dec_2026', payoutDueDate: '2026-01-01' }, 'sorghum_silage')
  assert.equal(locked, '2026-12-10')
})

test('alfalfa and small grains keep every contract provision, including Exhibit B', () => {
  for (const commodity of ['alfalfa_silage', 'small_grains_silage']) {
    const html = forms.contractHtml(commodity, {
      grower,
      contract: { pricePerPayTon: 110, acres: 40, contractDate: '2026-04-02', cuttings: { first: true, second: false }, varieties: 'Pioneer', yearPlanted: '2023' },
    })
    const required = commodity === 'alfalfa_silage'
      ? ['Haylage with a moisture content higher than 66.9% will be refused.', 'maturity of hay, bloom, and dryness of field', 'Exhibit B, as attached hereto is an example of the pricing formula', '$70/ton dry hay @ 12% moisture', '0.03977 cents per pound DM', '28.63/wet ton delivered', '79.54/dry ton']
      : ['Silage with a moisture content higher than 66.9% will be refused.', "Base up to 80 miles from the buyer's yard, then .15/ton/mile deduct", 'Triticale or Rye or Wheat', '0.03977 cents per pound DM', '28.63/wet ton delivered', '79.54/dry ton']
    for (const sentence of required) assert.ok(html.includes(sentence), `${commodity} dropped: ${sentence}`)
    assert.match(html, /0\.03977/)
    assert.match(html, /28\.63/)
    assert.match(html, /79\.54/)
    assert.match(html, /66\.9%/)
  }
  assert.equal(forms.dryHayPerLb(70), 0.03977)
  assert.equal(forms.wetTonFromDryHay(70, 36), 28.63)
  assert.match(forms.contractHtml('alfalfa_silage', { grower, contract: { cuttings: { first: true, second: false } } }), /☑1st/)
  const cuttings = forms.contractHtml('alfalfa_silage', {
    grower,
    contract: {
      cuttings: {
        first: { on: true, acres: 120, price: 180 },
        second: { on: true, acres: 80, price: 0 },
        third: { on: true, acres: 40, price: 140 },
        fourth: { on: false, acres: 10, price: 100 },
      },
    },
  })
  assert.match(cuttings, /☑1st/)
  assert.match(cuttings, /☑2nd/)
  assert.match(cuttings, /☑3rd/)
  assert.match(cuttings, /☐4th/)
  assert.match(cuttings, /1st cutting, 120 ac, \$180\.00 \/dry ton/)
  assert.match(cuttings, /2nd cutting, 80 ac/)
  assert.match(cuttings, /3rd cutting, 40 ac, \$140\.00 \/dry ton/)
  assert.equal(cuttings.includes('4th cutting, 10 ac'), false)
  const corn = forms.contractHtml('corn_silage', {
    grower,
    contract: { pricePerPayTon: 55, acres: 80, contractDate: '2026-03-15', tranches: [{ option: 'jan_2027', percentOfTons: 1, payoutDueDate: '2027-01-10' }] },
  })
  for (const sentence of [
    'Silage over 68% moisture will not be accepted.',
    'standing at 30% dry matter',
    "Base up to 80 miles from the buyer's yard, then $.15/ton/mile deduct to grower.",
    'Gain another $0.50/ton',
    'April 15th, 2026',
    'December 10th, 2026',
    'January 10th, 2027,  ☑',
    'this 15th day of March 2026',
  ]) {
    assert.ok(corn.includes(sentence), `corn dropped: ${sentence}`)
  }
  assert.equal(corn.includes('2025'), false)
})

test('a filled Word contract imports back onto the form', async () => {
  const filled = await fillSilageContractDocx({
    grower,
    contract: {
      commodity: 'sorghum_silage',
      contractDate: '2026-03-15',
      pricePerPayTon: 48,
      acres: 200,
      fields: [{ name: 'North', location: 'CR Q', acres: 200 }],
      tranches: [
        { option: 'jan_2027', percentOfTons: 0.4, payoutDueDate: '2027-01-10' },
        { option: 'feb_2027', percentOfTons: 0.6, payoutDueDate: '2027-02-10' },
      ],
    },
  })
  assert.equal(filled.ok, true)
  const JSZip = require('jszip')
  const xml = await JSZip.loadAsync(filled.buffer).then((zip) => zip.file('word/document.xml').async('string'))
  const text = plainText(xml)
  assert.match(text, /Bernie Hoogland/)
  assert.equal((text.match(/WHEREAS/g) || []).length, 4)
  assert.match(text, /standing at 30% dry matter/)
  assert.match(text, /January 10th, 2027,\s*☑/)
  assert.match(text, /February 10th ,2027 ☑/)
  const { docxToText } = require('../src/cass/contractImport.cjs')
  const imported = parseContractText(await docxToText(filled.buffer))
  assert.equal(imported.growerName, 'Bernie Hoogland')
  assert.equal(imported.price, 48)
  assert.equal(imported.acres, 200)
  assert.deepEqual(imported.payouts, ['jan_2027', 'feb_2027'])
  assert.equal(imported.landownerAddress, '200 Main Street')
})

test('the 2026 corn silage PDF reads back as text', async () => {
  const file = path.join(__dirname, '..', '..', 'incoming', '2026 Corn Silage Contract.pdf')
  const text = await pdfToText(fs.readFileSync(file))
  assert.match(text, /Silage over 68% moisture will not be accepted/)
  assert.match(text, /80 miles from KFD yard/)
  assert.match(text, /\$0\.50/)
  assert.match(text, /December 10th, 2026/)
  assert.match(text, /April 15th, 2026/)
  const parsed = parseContractText(`${text}\nBetween Bernie Hoogland, (“Grower”)\nPricing: $42 / ton, standing at 30% dry matter\nNumber of Acres Contracted: 90`)
  assert.equal(parsed.growerName, 'Bernie Hoogland')
  assert.equal(parsed.price, 42)
  assert.equal(parsed.acres, 90)
  assert.equal(parsed.infoPremium, false)
})

test('the information premium CS form PDF and a filled copy extract the add-on', async () => {
  const file = path.join(__dirname, '..', '..', 'incoming', '2026 Information Premium CS Form.pdf')
  const text = await pdfToText(fs.readFileSync(file))
  assert.match(text, /Information Premium CS Form:\s*\$0\.50/)
  assert.match(text, /April 15th, 2026/)
  assert.match(text, /Grower Name:/)
  const filled = parseContractText(`${text}\nGrower Name: Bernie Hoogland Primary County: Morgan\nCorn Acres: 90\nVariety(s): Pioneer 1366 Brand(s): Pioneer\nField 1 North pivot Lat 40.251 Long -103.812`)
  assert.equal(filled.growerName, 'Bernie Hoogland')
  assert.equal(filled.acres, 90)
  assert.equal(filled.varieties, 'Pioneer 1366')
  assert.equal(filled.infoPremium, true)
  assert.equal(filled.fields[0].latitude, 40.251)
  assert.equal(filled.fields[0].longitude, -103.812)
})

test('a checked January payout written as X is kept, and a misread name is not', () => {
  const parsed = parseContractText('Between Ye Hh 3:44 (“Grower”)\nPricing: $37 / ton, standing at 30% dry matter\nNumber of Acres Contracted: 384\nPreferred Payment Date: (30 days after harvest completion [J ) (December 10th, 2026, [J) (January 10th, 2027, X) (February 10,2027 J)\nGrower Contact: clin 4 Telephone number: 920 28 133')
  assert.equal(parsed.price, 37)
  assert.equal(parsed.acres, 384)
  assert.deepEqual(parsed.payouts, ['jan_2027'])
  assert.equal(parsed.growerName, '')
  assert.equal(parsed.contactName, '')
  assert.equal(parsed.phone, '')
  assert.match(parsed.notes.join(' '), /handwritten grower name/)
})

test('a printer scan of a corn contract is read from the page picture', async () => {
  const { pdfPageImages } = require('../src/cass/pdfImages.cjs')
  const { readScannedPdf, closeScanner } = require('./scanContract.cjs')
  const file = path.join(__dirname, 'fixtures', 'scanned-corn-contract.pdf')
  const bytes = fs.readFileSync(file)
  const images = pdfPageImages(bytes)
  assert.equal(images.length, 1)
  assert.equal(images[0].mime, 'image/png')
  assert.equal(String.fromCharCode(images[0].bytes[0], images[0].bytes[1]), '\u0089P')
  try {
    const scanned = await readScannedPdf(bytes)
    assert.equal(scanned.ok, true, scanned.message)
    const parsed = parseContractText(scanned.text)
    assert.equal(parsed.growerName, 'Bernie Hoogland')
    assert.equal(parsed.price, 42)
    assert.equal(parsed.acres, 90)
  } finally {
    await closeScanner()
  }
})

test('a two-page printer scan is read all the way through, including Exhibit A', async () => {
  const { pdfPageImages } = require('../src/cass/pdfImages.cjs')
  const { readScannedPdf, closeScanner } = require('./scanContract.cjs')
  const file = path.join(__dirname, 'fixtures', 'keith-bath-2026-scan.pdf')
  const bytes = fs.readFileSync(file)
  const images = pdfPageImages(bytes)
  assert.equal(images.length, 2)
  assert.equal(images[0].mime, 'image/jpeg')
  assert.equal(images[1].mime, 'image/jpeg')
  assert.equal(images[0].width, 2525)
  assert.equal(images[0].height, 3276)
  assert.ok(images[1].bytes.length > 500000)
  try {
    const scanned = await readScannedPdf(bytes)
    assert.equal(scanned.ok, true, scanned.message)
    assert.match(scanned.text, /4\(e\)/)
    assert.match(scanned.text, /EXHIBIT A/i)
    assert.ok(scanned.text.length > 5000)
    const parsed = parseContractText(scanned.text)
    assert.equal(parsed.price, 37)
    assert.equal(parsed.acres, 384)
    assert.deepEqual(parsed.payouts, ['jan_2027'])
    if (parsed.contractDate) assert.equal(parsed.contractDate, '2026-03-02')
    else assert.match(parsed.notes.join(' '), /date/i)
    if (parsed.growerName) assert.equal(parsed.growerName, 'Keith Bath')
    else assert.match(parsed.notes.join(' '), /grower/i)
    if (parsed.phone) assert.equal(parsed.phone.replace(/\D/g, ''), '9707681331')
    assert.ok(scanned.snippets.length >= 2, 'handwriting pictures')
    assert.ok(scanned.snippets.some((shot) => /Between|day of/i.test(shot.title)))
    assert.ok(scanned.snippets.some((shot) => /Acres|Contact|Address|Field location/i.test(shot.title)))
    for (const shot of scanned.snippets) {
      assert.match(shot.dataUrl, /^data:image\/png;base64,/)
      assert.ok(shot.page === 1 || shot.page === 2)
    }
  } finally {
    await closeScanner()
  }
})

function loadMainBundle() {
  const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8')
  const mainName = html.match(/assets\/(main-[\w-]+\.js)/)?.[1]
  assert.ok(mainName, 'dist/index.html must reference main-*.js')
  return fs.readFileSync(path.join(__dirname, '../dist/assets', mainName), 'utf8')
}

test('HMC Word contract template fill preserves XML entities without double-escaping', async () => {
  const main = loadMainBundle()
  const slice = main.slice(main.indexOf('var rr=/<w:t'), main.indexOf('async function Sr('))
  const factory = new Function(
    'ae',
    'ue',
    'K',
    '__hrLight',
    `${slice}; return { xr, pr };`,
  )
  const ae = (t) => (t?.option === 'opt7_set_offer' ? t.setPricePerBu || 0 : (t?.cmePrice || 0) + (t?.basis || 0))
  const K = (n, d = 2) => (Number.isFinite(Number(n)) ? Number(n).toFixed(d) : '0.00')
  const { xr, pr } = factory(ae, 35.71, K, require('../src/cass/hmcRules.cjs').hmcRuleLightLimit)

  const JSZip = require('jszip')
  const tpl = fs.readFileSync(path.join(__dirname, '../dist/templates/2026_HMC_Contract.docx'))
  const zip = await JSZip.loadAsync(tpl)
  const rawXml = await zip.file('word/document.xml').async('string')
  const filledXml = xr(
    rawXml,
    {
      name: 'Smith & Sons Farm',
      address: '100 County Rd',
      cityStateZip: 'Brush, CO',
      contactName: 'Jane Smith',
      phone: '9705550101',
      landownerSplit: false,
    },
    {
      contractDate: '2026-04-01',
      acres: 120,
      fields: [{ id: 'f1', name: 'North & East', acres: 120, active: true }],
      tranches: [{ option: 'opt2_dec_2026', cmePrice: 4.35, basis: 0.25, percentOfTons: 1, payoutDueDate: '2026-12-10' }],
    },
  )

  assert.equal(pr(filledXml), true, 'filled word/document.xml must remain valid balanced OOXML')
  assert.equal(/&amp;(?:lt|gt|amp);/.test(filledXml), false, 'must not double-escape XML entities')
  const text = plainText(filledXml)
  assert.match(text, /<=23\.99%/)
  assert.match(text, /Moisture > 35%/)
  assert.match(text, /2\. Notes & Disclaimers/)
  assert.match(text, /Smith & Sons Farm/)
})

test('HMC scale import handles plain Net/Gross and Quantity+Units headers without duplicate empty warning', async () => {
  const XLSX = require('xlsx')
  const main = loadMainBundle()
  const slice = main.slice(main.indexOf('function RS('), main.indexOf('function US('))
  const factory = new Function(
    '_S',
    'LS',
    '__hrTonsPatch',
    `${slice}; return { VS, HS };`,
  )
  const { VS, HS } = factory(XLSX.read, XLSX.utils, require('../src/cass/hmcRules.cjs').hmcRuleTonsPatch)

  const map = VS(['Ticket Number', 'Product', 'Gross', 'Tare', 'Net', 'Quantity', 'Units', 'Date'])
  assert.equal(map.ticket, 0)
  assert.equal(map.commodity, 1)
  assert.equal(map.grossLbs, 2)
  assert.equal(map.tareLbs, 3)
  assert.equal(map.netLbs, 4)
  assert.equal(map.quantity, 5)
  assert.equal(map.units, 6)
  assert.equal(map.date, 7)

  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Ticket Number', 'Product', 'Gross', 'Tare', 'Net', 'Quantity', 'Units'],
    ['33066', 'HMC', 80000, 25000, 55000, 27.5, 'TON'],
    ['33067', 'High Moisture Corn', '', '', '', 24.94, 'TON'],
    ['33068', 'Corn Silage', 78000, 28000, 50000, 25, 'TON'],
  ])
  XLSX.utils.book_append_sheet(wb, sheet, 'Badger')
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const fakeFile = { arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }

  const res = await HS(fakeFile)
  assert.equal(res.hmcRows.length, 2)
  assert.equal(res.hmcRows[0].ticketNumber, '33066')
  assert.equal(res.hmcRows[0].deliveredTons, 27.5)
  assert.equal(res.hmcRows[1].ticketNumber, '33067')
  assert.equal(res.hmcRows[1].deliveredTons, 24.94)
  assert.equal(res.skippedNonHmc, 1)

  const emptyWb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    emptyWb,
    XLSX.utils.aoa_to_sheet([
      ['Ticket Number', 'Product', 'Gross', 'Tare', 'Net', 'Quantity', 'Units'],
      ['33068', 'Corn Silage', 78000, 28000, 50000, 25, 'TON'],
    ]),
    'SilageOnly',
  )
  const emptyBuf = XLSX.write(emptyWb, { type: 'buffer', bookType: 'xlsx' })
  const emptyRes = await HS({ arrayBuffer: async () => emptyBuf.buffer.slice(emptyBuf.byteOffset, emptyBuf.byteOffset + emptyBuf.byteLength) })
  assert.equal(emptyRes.hmcRows.length, 0)
  assert.deepEqual(emptyRes.warnings, [])
})

test('HMC scale import finds the ticket column by name, whatever the column order', async () => {
  const XLSX = require('xlsx')
  const main = loadMainBundle()
  const slice = main.slice(main.indexOf('function RS('), main.indexOf('function US('))
  const { VS, HS } = new Function('_S', 'LS', '__hrTonsPatch', `${slice}; return { VS, HS };`)(XLSX.read, XLSX.utils, require('../src/cass/hmcRules.cjs').hmcRuleTonsPatch)

  assert.equal(VS(['Ticket Time', 'Ticket Number', 'Product', 'Net']).ticket, 1)
  assert.equal(VS(['Ticket Number', 'Ticket Time', 'Product', 'Net']).ticket, 0)
  assert.deepEqual(VS(['Ticket Number', 'Ticket Date', 'Product', 'Net']), { ticket: 0, date: 1, commodity: 2, netLbs: 3 })
  assert.equal(VS(['Ticket', 'Ticket #', 'Product']).ticket, 1)
  assert.equal(VS(['Ticket No.', 'Ticket', 'Product']).ticket, 0)

  const rows = [
    { 'Ticket Time': 46290.4, 'Ticket Number': '33066', 'Ticket Date': '2026-10-01', Product: 'HMC', Net: 55000, Quantity: 27.5, Units: 'TON' },
    { 'Ticket Time': 46290.5, 'Ticket Number': '33067', 'Ticket Date': '2026-10-01', Product: 'High Moisture Corn', Net: 53900, Quantity: 26.95, Units: 'TON' },
  ]
  for (const columns of [
    ['Ticket Time', 'Ticket Number', 'Product', 'Net', 'Quantity', 'Units'],
    ['Ticket Number', 'Ticket Time', 'Product', 'Net', 'Quantity', 'Units'],
    ['Units', 'Quantity', 'Net', 'Product', 'Ticket Number', 'Ticket Time'],
    ['Ticket Number', 'Ticket Date', 'Product', 'Net', 'Units'],
  ]) {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([columns, ...rows.map((row) => columns.map((column) => row[column]))]), 'Scale')
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
    const res = await HS({ arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) })
    assert.deepEqual(res.hmcRows.map((row) => row.ticketNumber), ['33066', '33067'], columns.join(', '))
    assert.deepEqual(res.hmcRows.map((row) => row.deliveredTons), [27.5, 26.95], columns.join(', '))
  }
})

test('HMC Harvest and Growers UI fixes are active in main bundle', () => {
  const main = loadMainBundle()
  assert.match(main, /accept:`\.docx,\.pdf,.*application\/pdf/)
  assert.match(main, /_hmcScope=/)
  assert.match(main, /G\.blendedPricePerBu/)
})

test('HMC scale import reads pounds in a tons column as pounds and marks the row', async () => {
  const XLSX = require('xlsx')
  const main = loadMainBundle()
  const slice = main.slice(main.indexOf('function RS('), main.indexOf('function US('))
  const { HS } = new Function('_S', 'LS', '__hrTonsPatch', `${slice}; return { VS, HS };`)(XLSX.read, XLSX.utils, require('../src/cass/hmcRules.cjs').hmcRuleTonsPatch)
  const ws = XLSX.utils.json_to_sheet([
    { 'Ticket Number': '33066', Product: 'HMC', Quantity: 55000, Units: 'TON' },
    { 'Ticket Number': '33067', Product: 'HMC', Quantity: 26.95, Units: 'TON' },
    { 'Ticket Number': '33068', Product: 'HMC', Quantity: 250, Units: 'TON' },
  ])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Tickets')
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const res = await HS({ arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) })
  assert.deepEqual(res.hmcRows.map((row) => [row.ticketNumber, row.deliveredTons, row.tonsConvertedFromLb]), [
    ['33066', 27.5, 55000],
    ['33067', 26.95, undefined],
    ['33068', 250, undefined],
  ])
  assert.ok(main.includes('so read as pounds and divided by 2,000 (marked below)'))
  assert.ok(main.includes('tonsConvertedFromLb:e.tonsConvertedFromLb})))'), 'Apply hands the pounds to the store')
})
