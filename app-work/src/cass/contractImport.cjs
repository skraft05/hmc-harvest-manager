/**
 * Reads a signed or blank contract (Word, PDF, or plain text)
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

/** First capture that still has a letter after the blanks are removed. */
function named(text, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const re = new RegExp(pattern.source, flags)
  for (const match of text.matchAll(re)) {
    const value = clean(match[1])
    if (/[A-Za-z]/.test(value)) return value
  }
  return ''
}

/** Value on the same line as a label, so a blank line does not swallow the next section. */
function lineValue(text, label) {
  const re = new RegExp(`(?:^|\\n)[^\\n]*${label}[^\\n]*`, 'gi')
  let blank = ''
  for (const match of text.matchAll(re)) {
    const value = clean(match[0].split(new RegExp(label, 'i')).slice(1).join(' '))
    if (!blank) blank = value
    if (/[A-Za-z0-9]/.test(value)) return value
  }
  return blank
}

/** First variety that still has a name after the blank form line is skipped. */
function varietyValue(text) {
  const labels = [
    ['Varieties Planted:', /Year Planted/i],
    ['Variety\\(s\\):', /Brand/i],
  ]
  for (const [label, stop] of labels) {
    const re = new RegExp(`(?:^|\\n)[^\\n]*${label}[^\\n]*`, 'gi')
    for (const match of text.matchAll(re)) {
      const raw = clean(match[0].split(new RegExp(label, 'i')).slice(1).join(' '))
      const value = clean(raw.split(stop)[0])
      if (/[A-Za-z0-9]/.test(value)) return value
    }
  }
  return ''
}

function checked(text, label) {
  const mark = '(?:☑|☒|✓|✔|\\[\\s*[xX]\\s*\\]|[xX]\\s*\\))'
  return new RegExp(`${mark}\\s*${label}|${label}\\s*${mark}`).test(text)
}

/** A person written in letters. A misread handwriting token such as "Ye Hh 3:44" is left blank. */
function personName(value) {
  const text = clean(value)
  if (!/^[A-Za-z][A-Za-z .'\-]{1,60}$/.test(text)) return ''
  const words = text.split(/\s+/).filter((word) => /[A-Za-z]{2}/.test(word))
  if (!words.length) return ''
  return text
}

/** A phone with a full 10-digit number. A partial misread is left blank. */
function phoneNumber(value) {
  const text = clean(value)
  const digits = text.replace(/\D/g, '')
  if (digits.length < 10 || digits.length > 11) return ''
  return text
}

/** A line that is still readable. Odd symbols from a bad handwriting read are left blank. */
function plainLine(value) {
  const text = clean(value)
  const odd = text.match(/[^A-Za-z0-9 .,#/&()\-':]/g) || []
  if (odd.length > 1) return ''
  return text
}

function firstPercent(text, pattern) {
  const match = pattern.exec(text)
  if (!match) return null
  const value = Number(match[1])
  return value > 0 && value < 100 ? value : null
}

/** Pay-basis dry matter. A hay basis written as moisture (12%) becomes the dry-matter percent. */
function dryMatterPercent(flat) {
  const standing = firstPercent(flat, /standing at\s+([0-9]+(?:\.[0-9]+)?)\s*%\s*dry matter/i)
  if (standing) return standing
  const named = firstPercent(flat, /([0-9]+(?:\.[0-9]+)?)\s*%\s*dry matter/i)
  if (named) return named
  const basis = firstPercent(flat, /delivered at\s+([0-9]+(?:\.[0-9]+)?)\s*%\s*moisture/i)
  if (basis) return Math.round((100 - basis) * 1000) / 1000
  return null
}

function moistureCap(flat) {
  return firstPercent(flat, /(?:over|higher than|above|more than)\s+([0-9]+(?:\.[0-9]+)?)\s*%\s*moisture/i)
}

const PAYMENT_MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 }

/** The commodity a contract form is for, from its title. '' when no title is readable. */
const FORM_TITLES = [
  ['corn_silage', /\bcorn\s+silage\s+contract/i],
  ['sorghum_silage', /\bsorghum\s+silage\s+contract/i],
  ['alfalfa_silage', /\balfalfa\s+haylage\s+contract/i],
  ['small_grains_silage', /\bsmall\s+grains\s+(?:cereal\s+)?silage\s+contract/i],
  ['hmc', /\bhigh\s+moisture\s+(?:shelled\s+|ground\s+)?corn\s+contract/i],
]
function formCommodity(flat) {
  const found = FORM_TITLES.map(([id, title]) => [id, flat.search(title)]).filter(([, at]) => at >= 0)
  return found.sort((a, b) => a[1] - b[1])[0]?.[0] || ''
}

/** The harvest year the form is printed for: its payment dates name it, or the year printed over the initials. */
function formYear(flat) {
  const december = /December 10th,?\s*(20\d{2})/i.exec(flat)
  if (december) return Number(december[1])
  const after = /(?:January|February) 10th\s*,?\s*(20\d{2})/i.exec(flat)
  if (after) return Number(after[1]) - 1
  const printed = /\b(20\d{2})\s+Initials/i.exec(flat)
  return printed ? Number(printed[1]) : 0
}

/** Checked payment dates that are not the dates printed on the form for its year. */
function customPaymentDates(source, year) {
  const printed = new Set([`${year}-12-10`, `${year + 1}-01-10`, `${year + 1}-02-10`])
  const start = String(source || '').search(/Preferred Payment Date|Payment schedule/i)
  if (start < 0) return []
  const section = String(source).slice(start, start + 900)
  const mark = /☑|☒|✓|✔|\[\s*[xX]\s*\]|[xX]\s*\)/
  const re = /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(\d{4})/gi
  const found = []
  for (const match of section.matchAll(re)) {
    const around = section.slice(Math.max(0, match.index - 4), match.index + match[0].length + 4)
    if (!mark.test(around)) continue
    const month = PAYMENT_MONTHS[match[1].toLowerCase()]
    const day = Number(match[2])
    const year = Number(match[3])
    if (!month || !day || !year) continue
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    if (printed.has(iso)) continue
    found.push(iso)
  }
  return [...new Set(found)]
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
  } else if (/this\s+\S+\s+day of\s+\S+/i.test(flat)) notes.push('Could not read the handwritten date exactly — enter it on the form.')
  else notes.push('Could not find the contract date — enter it on the form.')
  const growerName = personName(named(flat, /Between\s+([^,(]{2,80}?)\s*,\s*(?:\(|“|"|Grower\b)/i)) || personName(named(flat, /Grower Name:\s*([A-Za-z0-9][^:\n]{1,80}?)(?:\s+Primary County|\s+Total Acres|$)/i))
  if (!growerName && /Between\s+\S+/i.test(flat)) notes.push('Could not read the handwritten grower name exactly — type it on the form.')
  else if (!growerName) notes.push('Could not find the grower name — enter it on the form.')
  const priceText = grab(flat, /Pricing:\s*\$\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*ton/i) || grab(flat, /Agreed dry (?:hay|Cereal hay) base Price:\s*\$\s*([0-9]+(?:\.[0-9]+)?)/i)
  const price = priceText ? Number(priceText) : 0
  if (!price) notes.push('Could not find the price — enter it on the form.')
  const acresText = grab(flat, /Number of Acres Contracted:\s*([0-9]+(?:\.[0-9]+)?)/i) || grab(flat, /Corn Acres:\s*([0-9]+(?:\.[0-9]+)?)/i)
  const acres = acresText ? Number(acresText) : 0
  if (!acres) notes.push('Could not find the acres — enter them on the form.')
  const fieldLocation = plainLine(lineValue(source, 'Field location\\(s\\)[^:\\n]*:'))
  const varieties = varietyValue(source)
  const yearPlanted = grab(source, /Year Planted:\s*(\d{4})/i)
  const crop = plainLine(lineValue(source, 'Crop Planted:').split(/Varieties/i)[0])
  const plantedSeason = /Spring or Fall Planted:\s*Fall/i.test(flat) ? 'Fall' : /Spring or Fall Planted:\s*Spring/i.test(flat) ? 'Spring' : ''
  const lienHolder = grab(flat, /Grower’s Lien holder\/Lender:?\s*([^:]{2,80}?)(?:\s+Telephone|$)/i)
  const lienHolderPhone = phoneNumber(grab(flat, /Lien holder\/Lender:?\s*[^:]*Telephone number:\s*([0-9() .\-]{7,})/i))
  const lienHolderAddress = plainLine(lineValue(source, 'Lien holder\\/Lender Address:'))
  const contactName = personName(grab(flat, /Grower Contact:?\s*([^:]{2,80}?)(?:\s+Telephone|$)/i))
  const phone = phoneNumber(grab(flat, /Grower Contact:?\s*[^:]*Telephone number:\s*([0-9() .\-]{7,})/i))
  const address = plainLine(lineValue(source, 'Grower Address:'))
  const landownerSplit = /Landowner Split:\s*☑\s*Yes/i.test(flat)
  const landownerName = personName(grab(flat, /Landowner Contact:\s*([^:]{2,80}?)(?:\s+Telephone|$)/i))
  const landownerPhone = phoneNumber(grab(flat, /Landowner Contact:\s*[^:]*Telephone number:\s*([0-9() .\-]{7,})/i))
  const landownerAddress = plainLine(lineValue(source, 'Landowner Address:?'))
  const payouts = []
  const year = formYear(flat)
  const mark = '(?:☑|☒|✓|✔|\\[\\s*[xX]\\s*\\]|[xX]\\s*\\))'
  if (new RegExp(`30 days after harvest completion\\s*${mark}`).test(flat)) payouts.push('days_30')
  if (new RegExp(`December 10th, ${year},\\s*${mark}`).test(flat)) payouts.push('dec_2026')
  if (new RegExp(`January 10th, ${year + 1},\\s*${mark}`).test(flat)) payouts.push('jan_2027')
  if (new RegExp(`February 10th\\s*,\\s*${year + 1}\\s*${mark}`).test(flat)) payouts.push('feb_2027')
  const infoPremium = /Information Premium CS Form:\s*\$0\.50/i.test(flat) && Boolean(growerName)
  const fields = []
  for (const hit of source.matchAll(/Field\s+(\d+)\s+([^\n]*?)\s+Lat\s+(-?\d+(?:\.\d+)?)\s+Long\s+(-?\d+(?:\.\d+)?)/gi)) {
    fields.push({
      name: `Field ${hit[1]}`,
      location: clean(hit[2]),
      latitude: Number(hit[3]),
      longitude: Number(hit[4]),
    })
  }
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
    cuttings: {
      first: checked(flat, '1st'),
      second: checked(flat, '2nd'),
      third: checked(flat, '3rd'),
      fourth: checked(flat, '4th'),
    },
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
    infoPremium,
    fields,
    notes,
    payTargetDmPct: dryMatterPercent(flat),
    maxMoisturePct: moistureCap(flat),
    customDueDates: customPaymentDates(source, year),
    harvestYear: year ? String(year) : '',
    commodity: formCommodity(flat),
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

function decodePdfLiteral(body) {
  let out = ''
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== '\\') {
      out += body[i]
      continue
    }
    const next = body[i + 1]
    if (next == null) break
    i += 1
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'b' || next === 'f') out += ' '
    else if (next >= '0' && next <= '7') {
      let oct = next
      while (oct.length < 3 && body[i + 1] >= '0' && body[i + 1] <= '7') {
        i += 1
        oct += body[i]
      }
      out += String.fromCharCode(parseInt(oct, 8))
    } else out += next
  }
  return out
}

function parseCMap(text) {
  const map = new Map()
  const put = (code, value, width) => {
    map.set(code, value)
    if (width > (map.byteWidth || 0)) map.byteWidth = width
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const row of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([^\]]+)\]/g)) {
      const start = parseInt(row[1], 16)
      const width = row[1].length > 2 ? 4 : 2
      const dests = [...row[3].matchAll(/<([0-9A-Fa-f]+)>/g)]
      dests.forEach((dest, index) => put(start + index, String.fromCodePoint(parseInt(dest[1], 16)), width))
    }
    for (const row of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const start = parseInt(row[1], 16)
      const end = parseInt(row[2], 16)
      const dest = parseInt(row[3], 16)
      const width = row[1].length > 2 ? 4 : 2
      for (let code = start; code <= end && code - start < 200; code += 1) put(code, String.fromCodePoint(dest + (code - start)), width)
    }
  }
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const row of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      put(parseInt(row[1], 16), String.fromCodePoint(parseInt(row[2], 16)), row[1].length > 2 ? 4 : 2)
    }
  }
  return map
}

function applyFont(text, map) {
  if (!map || !map.size) return text
  let hits = 0
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (map.has(code)) {
      out += map.get(code)
      hits += 1
    } else out += text[i]
  }
  return hits ? out : text
}

function applyHex(digits, map) {
  const width = map?.byteWidth === 4 ? 4 : 2
  let out = ''
  for (let i = 0; i + width <= digits.length; i += width) {
    const code = parseInt(digits.slice(i, i + width), 16)
    if (map && map.has(code)) out += map.get(code)
    else if (!map || !map.size) out += String.fromCharCode(code)
  }
  return out
}

/** Linear scan. Text on the same baseline stays one line, so a split word stays whole. */
function stringsFromContent(content, fontFor) {
  const lines = []
  let current = ''
  let baseline = null
  let font = null
  const breakLine = () => {
    const text = current.replace(/[ \t]+/g, ' ').trim()
    if (text && text !== 'en-US') lines.push(text)
    current = ''
  }
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === '/') {
      const name = /^[A-Za-z][A-Za-z0-9]*/.exec(content.slice(i + 1))
      if (name && /^\s+\d+(?:\.\d+)?\s+Tf/.test(content.slice(i + 1 + name[0].length, i + 1 + name[0].length + 18))) {
        font = fontFor ? fontFor(name[0]) : null
      }
    }
    if (content.startsWith('Tm', i) || content.startsWith('Td', i) || content.startsWith('TD', i)) {
      const before = content.slice(Math.max(0, i - 48), i)
      const nums = before.match(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*$/)
      if (nums) {
        const next = Number(nums[2])
        if (baseline != null && Math.abs(next - baseline) > 2) breakLine()
        baseline = next
      }
    }
    if (content[i] === '<') {
      const hex = /^([0-9A-Fa-f]{2,})>/.exec(content.slice(i + 1))
      if (hex) {
        const after = content.slice(i + 1 + hex[0].length, i + 8 + hex[0].length)
        if (/^\s*(?:\]|TJ|Tj|-?\d|<)/.test(after)) {
          const text = applyHex(hex[1], font)
          if (text && text !== 'en-US') current += text
          i += hex[0].length
        }
      }
      continue
    }
    if (content[i] !== '(') continue
    if (font?.byteWidth === 4) {
      let j = i + 1
      for (; j < content.length && j < i + 4000; j += 1) {
        if (content[j] === '\\') {
          j += 1
          continue
        }
        if (content[j] === ')') {
          i = j
          break
        }
      }
      continue
    }
    let body = ''
    let closed = false
    for (let j = i + 1; j < content.length && j < i + 4000; j += 1) {
      if (content[j] === '\\') {
        body += content[j]
        if (j + 1 < content.length) {
          j += 1
          body += content[j]
        }
        continue
      }
      if (content[j] === ')') {
        const text = applyFont(decodePdfLiteral(body), font)
        if (text !== 'en-US') current += text
        i = j
        closed = true
        break
      }
      body += content[j]
    }
    if (!closed) break
  }
  breakLine()
  for (let i = 1; i < lines.length; i += 1) {
    const suffix = /^(st|nd|rd|th)$/i.test(lines[i]) && /\d$/.test(lines[i - 1])
    const cont = /^[,.]/.test(lines[i])
    if (suffix || cont) {
      lines[i - 1] += lines[i]
      lines.splice(i, 1)
      i -= 1
    }
  }
  return lines.join('\n')
}

function inflateZlib(bytes) {
  const zlib = globalThis.process?.getBuiltinModule?.('zlib')
  if (zlib) return zlib.inflateSync(Buffer.from(bytes))
  return null
}

async function inflateZlibAsync(bytes) {
  const sync = inflateZlib(bytes)
  if (sync) return sync
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function inflatePdf(bytes) {
  const cuts = [bytes, bytes.subarray(0, Math.max(0, bytes.length - 1)), bytes.subarray(0, Math.max(0, bytes.length - 2))]
  for (const cut of cuts) {
    try {
      return new TextDecoder('latin1').decode(await inflateZlibAsync(cut))
    } catch {
      /* try the next cut */
    }
  }
  return ''
}

function bytesToBase64(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + chunk)))
  }
  return btoa(binary)
}

/** Pull the text out of a PDF. A printer scan is a picture, read in the desktop app. */
async function pdfToContract(buffer) {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const raw = new TextDecoder('latin1').decode(data)
  const objects = []
  const marker = /(\d+)\s+0\s+obj/g
  let found
  while ((found = marker.exec(raw))) {
    const id = Number(found[1])
    const from = found.index + found[0].length
    const end = raw.indexOf('endobj', from)
    if (end < 0) break
    const body = raw.slice(from, end)
    const streamAt = body.search(/stream\r?\n/)
    const dict = streamAt >= 0 ? body.slice(0, streamAt) : body
    let streamText = ''
    if (streamAt >= 0 && /\/FlateDecode/.test(dict) && !/\/Subtype\s*\/Image/.test(dict)) {
      const nl = body[streamAt + 6] === '\r' ? 8 : 7
      const length = /\/Length\s+(\d+)/.exec(dict)
      const size = length ? Number(length[1]) : 0
      if (size > 0 && size < 1500000) {
        const abs = from + streamAt + nl
        streamText = await inflatePdf(data.subarray(abs, abs + size))
      }
    }
    objects.push({ id, dict, streamText })
  }
  const cmaps = new Map()
  for (const obj of objects) {
    if (obj.streamText.includes('beginbfchar') || obj.streamText.includes('beginbfrange')) cmaps.set(obj.id, parseCMap(obj.streamText))
  }
  const fontMaps = new Map()
  for (const obj of objects) {
    const ref = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(obj.dict)
    if (ref && cmaps.has(Number(ref[1]))) fontMaps.set(obj.id, cmaps.get(Number(ref[1])))
  }
  const pieces = []
  for (const obj of objects) {
    if (!obj.streamText.includes('Tj') && !obj.streamText.includes('TJ')) continue
    const alias = new Map()
    const readFonts = (dict) => {
      const fontBlock = /\/Font\s*<<([\s\S]*?)>>/.exec(dict || '')
      if (!fontBlock) return
      for (const hit of fontBlock[1].matchAll(/\/([A-Za-z][A-Za-z0-9]*)\s+(\d+)\s+0\s+R/g)) {
        alias.set(hit[1], fontMaps.get(Number(hit[2])) || null)
      }
    }
    for (const owner of objects) {
      if (!new RegExp(`(?:/Contents\\s+${obj.id}\\s+0\\s+R|/Contents\\s+\\[[^\\]]*\\b${obj.id}\\s+0\\s+R)`).test(owner.dict)) continue
      readFonts(owner.dict)
      const resource = /\/Resources\s+(\d+)\s+0\s+R/.exec(owner.dict)
      if (resource) readFonts(objects.find((item) => item.id === Number(resource[1]))?.dict)
    }
    pieces.push(stringsFromContent(obj.streamText, (name) => alias.get(name) || null))
  }
  const joined = pieces.filter(Boolean).join('\n').replace(/\u0000/g, '').trim()
  if (joined.length >= 40) return { text: joined, snippets: [] }
  const desktop = typeof window !== 'undefined' ? window.hmcDesktop : null
  if (desktop?.readScannedPdf) {
    const result = await desktop.readScannedPdf(bytesToBase64(data))
    if (result?.ok && String(result.text || '').trim().length >= 20) {
      const snippets = Array.isArray(result.snippets) ? result.snippets.filter((item) => typeof item?.dataUrl === 'string' && item.dataUrl.startsWith('data:image/')).slice(0, 8) : []
      return { text: result.text, snippets }
    }
    throw new Error(result?.message || 'Could not read the words on that scan. Paste the text below.')
  }
  throw new Error('This PDF has no contract text. If it is a scan, open it in the desktop app, or paste the text below.')
}

async function pdfToText(buffer) {
  return (await pdfToContract(buffer)).text
}

async function fileToContract(file) {
  const name = String(file?.name || '')
  const type = String(file?.type || '')
  const buffer = await file.arrayBuffer()
  if (/\.docx$/i.test(name)) return { text: await docxToText(buffer), snippets: [] }
  if (/\.pdf$/i.test(name) || type === 'application/pdf') return pdfToContract(buffer)
  return { text: new TextDecoder().decode(buffer), snippets: [] }
}

async function fileToText(file) {
  return (await fileToContract(file)).text
}

module.exports = { parseContractText, xmlToText, docxToText, pdfToText, pdfToContract, fileToText, fileToContract, clean }
