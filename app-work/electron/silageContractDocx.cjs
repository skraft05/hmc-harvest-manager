/**
 * Fills the starting Word contract for a commodity.
 * The legal paragraphs stay the file's own words. Blanks are filled from
 * the contract page, and the Word checkbox controls are checked to match.
 */

'use strict'

const fs = require('fs')
const path = require('path')
const forms = require('../src/cass/contractForms.cjs')

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function plainText(xml) {
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
    .map((match) => match[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
    .join('')
}

function rewriteParagraph(chunk, text) {
  const open = chunk.match(/<w:p\b[^>]*>/)
  if (!open) return chunk
  const props = chunk.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)
  const body = `${props ? props[0] : ''}<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`
  return `${open[0]}${body}`
}

function applyChecks(chunk, before, after) {
  const boxes = [...before].filter((char) => char === '☐' || char === '☑')
  const next = [...after].filter((char) => char === '☐' || char === '☑')
  if (!boxes.length || boxes.length !== next.length) return chunk
  let index = 0
  return chunk.replace(/<w:sdt>[\s\S]*?<\/w:sdt>/g, (control) => {
    if (!control.includes('w14:checkbox') || index >= next.length) return control
    const on = next[index] === '☑'
    index += 1
    return control
      .replace(/<w14:checked w14:val="[01]"\/>/, `<w14:checked w14:val="${on ? '1' : '0'}"/>`)
      .replace(/<w:t>[☐☑]<\/w:t>/, `<w:t>${on ? '☑' : '☐'}</w:t>`)
  })
}

function fillDocumentXml(xml, model) {
  const parts = xml.split('</w:p>')
  const filled = parts.map((part, index) => {
    if (index === parts.length - 1 || !part.includes('<w:t')) return part
    const before = plainText(part)
    if (!before.trim()) return part
    const after = forms.fillBlanks(before, model)
    if (after === before) return part
    if (part.includes('w14:checkbox')) {
      // Ticking the form's own boxes is enough only when no other words changed.
      const words = (text) => text.replace(/[☐☑]/g, '')
      const checked = applyChecks(part, before, after)
      if (checked !== part && words(before) === words(after)) return checked
    }
    return rewriteParagraph(part, after)
  })
  // The buyer goes in run by run, so those lines keep the template's fonts and tabs.
  let next = forms.fillBuyerMarkup(filled.join('</w:p>'), model.company)
  const additions = [
    model.contract?.specialRecitals ? ['Special recitals: ', model.contract.specialRecitals] : null,
    model.contract?.contractAdditions ? ['Contract additions: ', model.contract.contractAdditions] : null,
  ].filter(Boolean)
  if (additions.length) {
    const extra = additions
      .map(([label, text]) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(label + text)}</w:t></w:r></w:p>`)
      .join('')
    next = next.replace('</w:body>', `${extra}</w:body>`)
  }
  return next
}

function templateFile(commodity) {
  const name = forms.TEMPLATE_FILES[commodity]
  if (!name) return ''
  return path.join(__dirname, '..', 'dist', 'templates', name)
}

async function fillSilageContractDocx(model) {
  const commodity = model?.contract?.commodity
  const file = templateFile(commodity)
  if (!file || !fs.existsSync(file)) {
    return { ok: false, message: 'No Word template for this commodity.' }
  }
  const JSZip = require('jszip')
  const zip = await JSZip.loadAsync(fs.readFileSync(file))
  const xml = await zip.file('word/document.xml').async('string')
  zip.file('word/document.xml', fillDocumentXml(xml, model))
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  const who = String(model.grower?.name || 'Grower').replace(/[^\w\-]+/g, '_')
  return {
    ok: true,
    fileName: `${forms.TEMPLATE_FILES[commodity].replace(/\.docx$/, '').replace(/^\d{4}/, forms.contractYear(model.contract))}_${who}.docx`,
    base64: buffer.toString('base64'),
    buffer,
  }
}

module.exports = { fillDocumentXml, fillSilageContractDocx, templateFile, plainText }
