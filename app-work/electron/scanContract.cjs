/**
 * Reads a printer scan of a contract. The PDF is a picture of the page,
 * so the words are recognized from each page image.
 */

'use strict'

const os = require('os')
const path = require('path')
const { pdfPageImages } = require('../src/cass/pdfImages.cjs')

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

async function ocrImages(images) {
  const engine = await worker()
  const parts = []
  for (const image of images) {
    const bytes = Buffer.from(image.bytes)
    await engine.setParameters({ tessedit_pageseg_mode: '3' })
    const { data } = await engine.recognize(bytes, {}, { text: true, blocks: true })
    let text = String(data?.text || '')
    try {
      text = await refineBlanks(engine, bytes, data?.blocks, text)
    } catch {
      /* the full page read still stands when a blank cannot be read again */
    }
    text = text.replace(/[ \t]+\n/g, '\n').trim()
    if (text) parts.push(text)
  }
  return parts.join('\n\n')
}

async function readScannedPdf(buffer) {
  const images = pdfPageImages(buffer)
  if (!images.length) {
    return { ok: false, message: 'This scan has no page picture to read. Paste the text below.' }
  }
  try {
    const text = await ocrImages(images)
    if (text.trim().length < 20) {
      return { ok: false, message: 'Could not read the words on that scan. Try a clearer copy, or paste the text below.' }
    }
    return { ok: true, text }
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
