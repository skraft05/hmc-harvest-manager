/**
 * Reads a signed or blank Kraft silage contract (Word or plain text)
 * back into the contract page. Only values the form can place are returned.
 */

'use strict'

function clean(value) {
  return String(value || '')
    .replace(/[_\u2610\u2611]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function grab(text, pattern) {
  const match = pattern.exec(text)
  return match ? clean(match[1]) : ''
}

/** Value on the same line as a label, so a blank line does not swallow the next section. */
function lineValue(text, label) {
  const match = new RegExp(`(?:^|\\n)[^\\n]*${label}[^\\n]*`, 'i').exec(text)
  if (!match) return ''
  return clean(match[0].split(new RegExp(label, 'i')).slice(1).join(' '))
}

function checked(text, label) {
  return new RegExp(`☑\\s*${label}`).test(text)
}

function parseContractText(text) {
  const source = String(text || '').replace(/\r/g, '')
  const flat = source.replace(/\n+/g, ' ')
  const notes = []
  const date = flat.match(/this\s+(\d{1,2})(?:st|nd|rd|th)?\s+day of\s+([A-Za-z]+)\s+(\d{4})/i)
  const months = { january: '01', february: '02', march: '03', april: '04', may: '05', june: '06', july: '07', august: '08', september: '09', october: '10', november: '11', december: '12' }
  let contractDate = ''
  if (date && months[date[2].toLowerCase()]) {
    contractDate = `${date[3]}-${months[date[2].toLowerCase()]}-${String(date[1]).padStart(2, '0')}`
  } else notes.push('Could not find the contract date — enter it on the form.')
  const growerName = grab(flat, /Between\s+([^,(]{2,80}?)\s*,\s*\(/i)
  if (!growerName) notes.push('Could not find the grower name — enter it on the form.')
  const priceText = grab(flat, /Pricing:\s*\$\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*ton/i) || grab(flat, /Agreed dry (?:hay|Cereal hay) base Price:\s*\$\s*([0-9]+(?:\.[0-9]+)?)/i)
  const price = priceText ? Number(priceText) : 0
  if (!price) notes.push('Could not find the price — enter it on the form.')
  const acresText = grab(flat, /Number of Acres Contracted:\s*([0-9]+(?:\.[0-9]+)?)/i)
  const acres = acresText ? Number(acresText) : 0
  if (!acres) notes.push('Could not find the acres — enter them on the form.')
  const fieldLocation = lineValue(source, 'Field location\\(s\\)[^:\\n]*:')
  const varietyLine = lineValue(source, 'Varieties Planted:')
  const varieties = clean(varietyLine.split(/Year Planted/i)[0])
  const yearPlanted = grab(source, /Year Planted:\s*(\d{4})/i)
  const crop = clean(lineValue(source, 'Crop Planted:').split(/Varieties/i)[0])
  const plantedSeason = /Spring or Fall Planted:\s*Fall/i.test(flat) ? 'Fall' : /Spring or Fall Planted:\s*Spring/i.test(flat) ? 'Spring' : ''
  const lienHolder = grab(flat, /Grower’s Lien holder\/Lender:?\s*([^:]{2,80}?)(?:\s+Telephone|$)/i)
  const lienHolderPhone = grab(flat, /Lien holder\/Lender:?\s*[^:]*Telephone number:\s*([0-9() .\-]{7,})/i)
  const lienHolderAddress = lineValue(source, 'Lien holder\\/Lender Address:')
  const contactName = grab(flat, /Grower Contact:?\s*([^:]{2,80}?)(?:\s+Telephone|$)/i)
  const phone = grab(flat, /Grower Contact:?\s*[^:]*Telephone number:\s*([0-9() .\-]{7,})/i)
  const address = lineValue(source, 'Grower Address:')
  const landownerSplit = /Landowner Split:\s*☑\s*Yes/i.test(flat)
  const landownerName = grab(flat, /Landowner Contact:\s*([^:]{2,80}?)(?:\s+Telephone|$)/i)
  const landownerPhone = grab(flat, /Landowner Contact:\s*[^:]*Telephone number:\s*([0-9() .\-]{7,})/i)
  const landownerAddress = lineValue(source, 'Landowner Address:?')
  const payouts = []
  if (/30 days after harvest completion\s*☑/.test(flat)) payouts.push('days_30')
  if (/December 10th, 2026,\s*☑/.test(flat)) payouts.push('dec_2026')
  if (/January 10th, 2027,\s*☑/.test(flat)) payouts.push('jan_2027')
  if (/February 10th\s*,\s*2027\s*☑/.test(flat)) payouts.push('feb_2027')
  return {
    growerName,
    contractDate,
    price,
    acres,
    fieldLocation,
    varieties,
    yearPlanted,
    crop,
    plantedSeason,
    cuttings: { first: checked(flat, '1st'), second: checked(flat, '2nd') },
    lienHolder,
    lienHolderPhone,
    lienHolderAddress,
    contactName,
    phone,
    address,
    landownerSplit,
    landownerName,
    landownerPhone,
    landownerAddress,
    payouts,
    notes,
    rawText: source.slice(0, 20000),
  }
}

function xmlToText(xml) {
  return String(xml || '')
    .replace(/<w:p\b[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Pull word/document.xml out of a .docx (ArrayBuffer or Uint8Array). */
async function docxToText(buffer) {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let offset = 0
  while (offset + 30 < data.length) {
    if (view.getUint32(offset, true) !== 0x04034b50) break
    const method = view.getUint16(offset + 8, true)
    const compSize = view.getUint32(offset + 18, true)
    const nameLen = view.getUint16(offset + 26, true)
    const extraLen = view.getUint16(offset + 28, true)
    const name = new TextDecoder().decode(data.subarray(offset + 30, offset + 30 + nameLen))
    const start = offset + 30 + nameLen + extraLen
    const compressed = data.subarray(start, start + compSize)
    if (name === 'word/document.xml') {
      const xml = method === 0 ? new TextDecoder().decode(compressed) : new TextDecoder().decode(await inflateRaw(compressed))
      return xmlToText(xml)
    }
    offset = start + compSize
  }
  throw new Error('This Word file has no contract text.')
}

module.exports = { parseContractText, xmlToText, docxToText, clean }
