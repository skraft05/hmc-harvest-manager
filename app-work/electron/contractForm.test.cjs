const test = require('node:test')
const assert = require('node:assert/strict')
const forms = require('../src/cass/contractForms.cjs')
const { parseContractText } = require('../src/cass/contractImport.cjs')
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
  assert.deepEqual(forms.payoutOptions('corn_silage').map((option) => option.id), ['days_30'])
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
  assert.match(forms.contractHtml('corn_silage', { grower, contract: { pricePerPayTon: 55 } }), /standing at 30% dry matter/)
  assert.match(forms.contractHtml('corn_silage', { grower, contract: {} }), /Silage over 68% moisture will not be accepted/)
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
