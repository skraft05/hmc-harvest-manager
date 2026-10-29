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
      : ['Silage with a moisture content higher than 66.9% will be refused.', 'Base up to 80 miles from KFD yard, then .15/ton/mile deduct', 'Triticale or Rye or Wheat', '0.03977 cents per pound DM', '28.63/wet ton delivered', '79.54/dry ton']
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
    'Base up to 80 miles from KFD yard, then $.15/ton/mile deduct to grower.',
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
