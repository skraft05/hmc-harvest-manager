const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const JSZip = require('jszip')
const forms = require('../src/cass/contractForms.cjs')
const { fillBuyer, fillBuyerMarkup } = require('../src/cass/contractBuyer.cjs')
const { fillSilageContractDocx, plainText } = require('./silageContractDocx.cjs')

const root = path.join(__dirname, '..')
const SILAGE = Object.keys(forms.BODIES)
const company = {
  legalName: 'Willow & Fern Feeders, Inc.',
  contactName: 'Jordan Example',
  mailingAddress: '12 Sample Road',
  cityStateZip: 'Testville, NE 00000',
  phone: '(555) 555-0101',
  phone2: '(555) 555-0102',
  phone3: '(555) 555-0103',
}
const grower = { name: 'Test Grower' }
const SAMPLE_BUYER = /Cedar Ridge|Alex Morgan|Harvest Lane|Harrow Bend|555-01(?:48|49|50)/i
const LINE = '____________________'

const mainBundle = () => {
  const html = fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8')
  return fs.readFileSync(path.join(root, 'dist/assets', html.match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')
}

async function silageXml(commodity, buyer) {
  const built = await fillSilageContractDocx({ grower, company: buyer, contract: { commodity } })
  assert.equal(built.ok, true)
  return (await JSZip.loadAsync(built.buffer)).file('word/document.xml').async('string')
}

for (const commodity of SILAGE) {
  test(`${commodity}: the page and the Word contract print the buyer from company settings`, async () => {
    const page = forms.fillParagraphs(commodity, { grower, company, contract: { commodity } }).join('\n')
    const word = plainText(await silageXml(commodity, company))
    for (const text of [page, word]) {
      for (const value of [company.legalName, company.mailingAddress, 'TESTVILLE, NE 00000', company.phone, company.phone2, company.phone3]) {
        assert.ok(text.includes(value), `${value} is missing`)
      }
      assert.doesNotMatch(text, SAMPLE_BUYER)
      assert.doesNotMatch(text, /\{\{/)
      if (commodity === 'corn_silage') assert.match(text, /Attn: Jordan Example/)
    }
  })

  test(`${commodity}: blank company settings leave lines to write on, and the grower stays in the grower's blank`, async () => {
    const page = forms.fillParagraphs(commodity, { grower, company: {}, contract: { commodity } }).join('\n')
    const word = plainText(await silageXml(commodity, undefined))
    for (const text of [page, word]) {
      assert.doesNotMatch(text, SAMPLE_BUYER)
      assert.doesNotMatch(text, /\{\{/)
      assert.match(text, /Between\s+Test Grower/)
      assert.match(text, /and _{20}, \(“Buyer”\)/)
      assert.match(text, /BUYER:\s+_{20}/)
    }
  })
}

test('the buyer header in a Word contract keeps the template font, bold and escaping', async () => {
  const xml = await silageXml('sorghum_silage', company)
  const header = xml.split('</w:p>').find((part) => part.includes('Willow &amp; Fern Feeders, Inc.'))
  assert.match(header, /<w:b\/>/)
  assert.match(header, /<w:rFonts /)
  assert.doesNotMatch(plainText(xml), /Inc\., LLC/)
})

test('the High Moisture Corn contract, on the page and in Word, takes the buyer from company settings', async () => {
  const main = mainBundle()
  const start = main.indexOf('var _i=`') + 'var _i=`'.length
  const body = main.slice(start, main.indexOf('`', start))
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(root, 'dist/templates/2026_HMC_Contract.docx')))
  const word = await zip.file('word/document.xml').async('string')
  for (const source of [body, word]) {
    const filled = fillBuyerMarkup(source, company)
    assert.ok(filled.includes('Willow &amp; Fern Feeders, Inc.'))
    for (const value of ['Attn: Jordan Example', company.mailingAddress, company.cityStateZip, 'TESTVILLE, NE 00000', company.phone, company.phone2, company.phone3]) {
      assert.ok(filled.includes(value), `${value} is missing`)
    }
    const blank = fillBuyerMarkup(source, {})
    assert.ok(blank.includes(`Attn: ${LINE}`))
    for (const text of [filled, blank]) {
      assert.doesNotMatch(text, /\{\{/)
      assert.doesNotMatch(text, SAMPLE_BUYER)
    }
  }
  assert.ok(main.includes('fillBuyerMarkup(n,Y.getState().companyProfile)}</div>`}function wi('))
  assert.ok(main.includes('fillBuyerMarkup(xr(await i.async(`string`),e,t),Y.getState().companyProfile)'))
})

test('no contract template or wording carries a fixed buyer or phone number', async () => {
  for (const commodity of SILAGE) assert.doesNotMatch(forms.BODIES[commodity].join('\n'), /Cedar Ridge|\d{3}-\d{4}/)
  const dir = path.join(root, 'dist/templates')
  for (const name of fs.readdirSync(dir).filter((file) => file.startsWith('2026_'))) {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(dir, name)))
    const xml = await zip.file('word/document.xml').async('string')
    const text = [...xml.matchAll(/<w:(?:t|delText)(?:\s[^>]*)?>([^<]*)</g)].map((match) => match[1]).join('\n')
    assert.doesNotMatch(text, /LLC|\(\d{3}\) \d{3}-\d{4}/, name)
  }
})

test('blank settings: the optional phones print empty, every other detail prints a line', () => {
  assert.equal(fillBuyer('{{buyerName}}|{{buyerPhone}}|{{buyerPhone2}}', { legalName: '  ' }), `${LINE}|${LINE}|\u00a0`)
  assert.equal(fillBuyer('{{other}}', {}), '{{other}}')
})

test('Company & access holds the two optional contract phones, blank on a new install', () => {
  const main = mainBundle()
  assert.ok(main.includes('onChange:e=>n({phone2:e.target.value})'))
  assert.ok(main.includes('onChange:e=>n({phone3:e.target.value})'))
  const runtime = fs.readFileSync(path.join(root, 'dist/assets', main.match(/jsx-runtime-[\w-]+\.js/)[0]), 'utf8')
  assert.ok(runtime.includes('phone2:``,phone3:``'))
})
