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

async function ocrImages(images) {
  const engine = await worker()
  const parts = []
  for (const image of images) {
    const bytes = Buffer.from(image.bytes)
    const { data } = await engine.recognize(bytes)
    const text = String(data?.text || '').replace(/[ \t]+\n/g, '\n').trim()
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
