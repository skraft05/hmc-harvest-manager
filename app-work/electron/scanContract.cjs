/**
 * Reads a printer scan of a contract. The PDF is a picture of the page,
 * so the words are recognized from each page image.
 */

'use strict'

const os = require('os')
const path = require('path')
const { pdfPageImages, encodePng } = require('../src/cass/pdfImages.cjs')

let workerPromise = null

function tessdataDir() {
  return path.join(__dirname, 'tessdata')
}

async function worker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = require('tesseract.js')
      return createWorker('eng', 1, {
        langPath: tessdataDir(),
        cachePath: path.join(os.tmpdir(), 'hmc-tesscache'),
        gzip: true,
      })
    })()
  }
  return workerPromise
}

function linesOf(blocks) {
  const lines = []
  const visit = (node) => {
    if (!node) return
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (node.words && node.bbox) lines.push(node)
    for (const key of ['paragraphs', 'lines', 'blocks']) if (node[key]) visit(node[key])
  }
  visit(blocks)
  return lines
}

function wordText(word) {
  return String(word?.text || '').replace(/[.,:;]+$/g, '')
}

function rectangle(box, pad) {
  const left = Math.max(0, Math.floor(box.x0 - pad))
  const top = Math.max(0, Math.floor(box.y0 - pad))
  return {
    left,
    top,
    width: Math.max(12, Math.ceil(box.x1 + pad) - left),
    height: Math.max(12, Math.ceil(box.y1 + pad) - top),
  }
}

async function readBlank(engine, bytes, box) {
  const reads = []
  for (const mode of ['7', '8']) {
    await engine.setParameters({ tessedit_pageseg_mode: mode })
    const { data } = await engine.recognize(Buffer.from(bytes), { rectangle: rectangle(box, 12) })
    reads.push(String(data?.text || '').replace(/\s+/g, ' ').trim())
  }
  return reads
}

function acresFrom(reads) {
  for (const read of reads) {
    const compact = read.replace(/\s/g, '')
    if (/^\d{1,4}(?:\.\d+)?$/.test(compact) && Number(compact) > 0) return compact
  }
  return ''
}

/**
 * The printed contract is read with the whole page. A handwritten acre number
 * is read again from just that blank, and kept only when the second read is digits.
 */
async function refineBlanks(engine, bytes, blocks, text) {
  const lines = linesOf(blocks)
  const acres = lines.find((line) => /Number of Acres Contracted/i.test(line.text))
  if (!acres) return text
  const label = acres.words.findIndex((word) => /Contracted/i.test(word.text))
  if (label < 0) return text
  const token = acres.words[label + 1]
  if (!token || /^\d+(?:\.\d+)?$/.test(wordText(token))) return text
  const compact = acresFrom(await readBlank(engine, bytes, { ...token.bbox, x0: token.bbox.x0 - 28 }))
  await engine.setParameters({ tessedit_pageseg_mode: '3' })
  if (!compact) return text
  return text.replace(/Number of Acres Contracted:\s*\S+/i, `Number of Acres Contracted: ${compact}`)
}

function isHand(word) {
  const text = String(word?.text || '').trim()
  if (!text) return false
  const confidence = Number(word?.confidence || 0)
  return confidence > 0 && confidence < 88
}

/** Fill-in lines on the starting contract. A sentence that only mentions those words is not a picture. */
function isBlankLine(line) {
  const text = String(line.text || '').replace(/\s+/g, ' ').trim()
  if (/Between/i.test(text) && /day of/i.test(text)) return true
  return /^(?:Pricing:|Number of Acres|Field location|Grower Contact|Grower Address|Grower['’]s Lien|Lien holder|Landowner (?:Contact|Address|Split)|Preferred Payment|Telephone number:)/i.test(text)
    || /30 days after harvest completion|January 10th, 2027/i.test(text)
}

function lineBox(line) {
  const words = line.words || []
  if (!words.length) return line.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 }
  return words.reduce((box, word) => ({
    x0: Math.min(box.x0, word.bbox.x0),
    y0: Math.min(box.y0, word.bbox.y0),
    x1: Math.max(box.x1, word.bbox.x1),
    y1: Math.max(box.y1, word.bbox.y1),
  }), { x0: Infinity, y0: Infinity, x1: 0, y1: 0 })
}

function meanConfidence(line) {
  const words = line.words || []
  if (!words.length) return 100
  return words.reduce((sum, word) => sum + Number(word.confidence || 0), 0) / words.length
}

/** A handwritten blank, plus the printed words on that line so the picture can be matched to the form. */
function handwritingGroups(lines) {
  const rows = lines.filter((line) => line.words?.length && line.bbox)
  const used = new Set()
  const groups = []
  for (let index = 0; index < rows.length; index += 1) {
    if (used.has(index) || !isBlankLine(rows[index])) continue
    const next = rows[index + 1]
    const nextGap = next ? lineBox(next).y0 - lineBox(rows[index]).y1 : 999
    const nextIsInk = Boolean(next) && !isBlankLine(next) && nextGap >= 0 && nextGap < 90 && meanConfidence(next) < 80
    if (!rows[index].words.some(isHand) && !nextIsInk) continue
    const chosen = [rows[index]]
    used.add(index)
    if (nextIsInk) {
      chosen.push(next)
      used.add(index + 1)
    }
    groups.push(chosen)
  }
  return groups.sort((a, b) => lineBox(a[0]).y0 - lineBox(b[0]).y0).slice(0, 8)
}

function groupTitle(lines) {
  const words = lines.flatMap((line) => line.words)
  const shown = []
  let blank = false
  for (const word of words) {
    const text = String(word.text || '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (isHand(word)) {
      blank = true
      continue
    }
    if (blank) {
      shown.push('___')
      blank = false
    }
    shown.push(text)
  }
  if (blank) shown.push('___')
  return shown.join(' ').replace(/\s+/g, ' ').trim().slice(0, 180)
}

function decodePage(image) {
  const bytes = Buffer.from(image.bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const decoded = require('jpeg-js').decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 })
    return { width: decoded.width, height: decoded.height, data: decoded.data }
  }
  if (bytes[0] === 137 && bytes[1] === 80) {
    const decoded = require('pngjs').PNG.sync.read(bytes)
    return { width: decoded.width, height: decoded.height, data: decoded.data }
  }
  return null
}

function cropPng(page, box) {
  const left = Math.max(0, Math.floor(box.x0))
  const top = Math.max(0, Math.floor(box.y0))
  const right = Math.min(page.width, Math.ceil(box.x1))
  const bottom = Math.min(page.height, Math.ceil(box.y1))
  const width = right - left
  const height = bottom - top
  if (width < 40 || height < 16) return null
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    const from = ((top + y) * page.width + left) * 4
    rgba.set(page.data.subarray(from, from + width * 4), y * width * 4)
  }
  const maxWidth = 1400
  const fitted = width <= maxWidth ? { width, height, rgba } : fitWidth(width, height, rgba, maxWidth)
  const rgb = new Uint8Array(fitted.width * fitted.height * 3)
  for (let i = 0, j = 0; i < fitted.rgba.length; i += 4, j += 3) {
    rgb[j] = fitted.rgba[i]
    rgb[j + 1] = fitted.rgba[i + 1]
    rgb[j + 2] = fitted.rgba[i + 2]
  }
  return encodePng(fitted.width, fitted.height, rgb, 3)
}

function fitWidth(width, height, rgba, maxWidth) {
  const outW = maxWidth
  const outH = Math.max(1, Math.round(height * (maxWidth / width)))
  const out = new Uint8Array(outW * outH * 4)
  for (let y = 0; y < outH; y += 1) {
    const sy = Math.min(height - 1, Math.floor((y * height) / outH))
    for (let x = 0; x < outW; x += 1) {
      const sx = Math.min(width - 1, Math.floor((x * width) / outW))
      const from = (sy * width + sx) * 4
      const to = (y * outW + x) * 4
      out[to] = rgba[from]
      out[to + 1] = rgba[from + 1]
      out[to + 2] = rgba[from + 2]
      out[to + 3] = rgba[from + 3]
    }
  }
  return { width: outW, height: outH, rgba: out }
}

function snippetsFor(image, blocks, pageNumber) {
  let page
  try {
    page = decodePage(image)
  } catch {
    return []
  }
  if (!page) return []
  const snippets = []
  for (const group of handwritingGroups(linesOf(blocks))) {
    const box = group.reduce((total, line) => {
      const item = lineBox(line)
      return {
        x0: Math.min(total.x0, item.x0),
        y0: Math.min(total.y0, item.y0),
        x1: Math.max(total.x1, item.x1),
        y1: Math.max(total.y1, item.y1),
      }
    }, { x0: Infinity, y0: Infinity, x1: 0, y1: 0 })
    const png = cropPng(page, { x0: 12, y0: box.y0 - 36, x1: page.width - 12, y1: box.y1 + 34 })
    if (!png) continue
    const title = groupTitle(group)
    if (!title) continue
    snippets.push({
      page: pageNumber,
      title,
      dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    })
  }
  return snippets
}

async function ocrImages(images) {
  const engine = await worker()
  const parts = []
  const snippets = []
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index]
    const bytes = Buffer.from(image.bytes)
    await engine.setParameters({ tessedit_pageseg_mode: '3' })
    const { data } = await engine.recognize(bytes, {}, { text: true, blocks: true })
    let text = String(data?.text || '')
    try {
      text = await refineBlanks(engine, bytes, data?.blocks, text)
    } catch {
      /* the full page read still stands when a blank cannot be read again */
    }
    try {
      snippets.push(...snippetsFor(image, data?.blocks, index + 1))
    } catch {
      /* the words still stand when a picture of a blank cannot be cut */
    }
    text = text.replace(/[ \t]+\n/g, '\n').trim()
    if (text) parts.push(text)
  }
  return { text: parts.join('\n\n'), snippets }
}

async function readScannedPdf(buffer) {
  const images = pdfPageImages(buffer)
  if (!images.length) {
    return { ok: false, message: 'This scan has no page picture to read. Paste the text below.' }
  }
  try {
    const read = await ocrImages(images)
    const text = read.text
    if (text.trim().length < 20) {
      return { ok: false, message: 'Could not read the words on that scan. Try a clearer copy, or paste the text below.' }
    }
    return { ok: true, text, snippets: read.snippets }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Could not read that scan.' }
  }
}

async function closeScanner() {
  if (!workerPromise) return
  const engine = await workerPromise
  workerPromise = null
  await engine.terminate()
}

module.exports = { readScannedPdf, ocrImages, closeScanner }
