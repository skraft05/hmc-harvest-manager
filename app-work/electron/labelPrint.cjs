/**
 * The label print path, split out of main.cjs so it can be tested without Electron.
 *
 * One label goes out as exactly one page:
 *   1. the label HTML is laid out at the real page size (the Star media size on the CUPS path),
 *   2. the fit check shrinks it a little if a long name made it too tall, and refuses it if it
 *      still does not fit,
 *   3. the PDF is made in inches (Electron's printToPDF takes inches; print() takes microns),
 *   4. the page count is read from the PDF itself, and only page 1 is kept if there are more.
 * No Python or pypdf is involved.
 */
const { measureLabelFit, fitLabelToPage, scriptFor, MIN_SCALE } = require('../src/cass/labelFit.cjs')

const STAR_HEIGHTS_MM = [30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200]

/** The Star TSP media name that matches a label size. The Star only takes discrete mm heights. */
function starMedia(widthIn, heightIn) {
  const widthMm = Math.round(widthIn * 25.4)
  const heightMmWanted = heightIn * 25.4
  // Prefer the shorter valid height when nearly equidistant so the page never overruns the die-cut.
  const heightMm = STAR_HEIGHTS_MM.reduce((best, n) => {
    const dN = Math.abs(n - heightMmWanted)
    const dB = Math.abs(best - heightMmWanted)
    if (dN < dB - 0.05) return n
    if (Math.abs(dN - dB) <= 0.05) return Math.min(best, n)
    return best
  })
  const media = widthMm >= 70 ? `X80MMY${heightMm}MM` : widthMm >= 50 ? `X72MMY${heightMm}MM` : `X52MMY${heightMm}MM`
  const mediaWidthMm = widthMm >= 70 ? 80 : widthMm >= 50 ? 72 : 52
  return { media, widthMm: mediaWidthMm, heightMm }
}

/** The page the PDF is made at on the CUPS path: exactly the media, in inches. */
function mediaPageIn(media) {
  return { widthIn: Math.round((media.widthMm / 25.4) * 10000) / 10000, heightIn: Math.round((media.heightMm / 25.4) * 10000) / 10000 }
}

/** Pages in a PDF buffer, read from the page objects. Returns 0 when it cannot tell. */
function pdfPageCount(buffer) {
  const text = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : String(buffer || '')
  const pages = text.match(/\/Type\s*\/Page(?![A-Za-z])/g)
  if (pages && pages.length) return pages.length
  const counts = [...text.matchAll(/\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/g)].map((m) => Number(m[1]))
  return counts.length ? Math.max(...counts) : 0
}

/** The MediaBox of each page, in inches, rounded to 0.001. */
function pdfPageBoxesIn(buffer) {
  const text = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : String(buffer || '')
  const boxes = []
  for (const match of text.matchAll(/\/MediaBox\s*\[\s*([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s*\]/g)) {
    const [x0, y0, x1, y1] = match.slice(1).map(Number)
    boxes.push({ widthIn: Math.round(((x1 - x0) / 72) * 1000) / 1000, heightIn: Math.round(((y1 - y0) / 72) * 1000) / 1000 })
  }
  return boxes
}

/** CSS that makes the page and the label exactly the printable page, whatever size the label HTML asked for. */
function pageBoxCss(widthIn, heightIn) {
  return `@page { size: ${widthIn}in ${heightIn}in; margin: 0; } html, body { width: ${widthIn}in !important; height: ${heightIn}in !important; margin: 0 !important; padding: 0 !important; overflow: hidden !important; }`
}

/**
 * The page the preview shows: the label page with the same page-box rule the print step inserts,
 * at the page size the print will use (the Star media size on Mac and Linux, the label size on
 * Windows). So what the preview measures is what the print step lays out.
 */
function previewPage(html, widthIn, heightIn, isWindows) {
  let page = { widthIn, heightIn }
  let media = null
  if (!isWindows) {
    media = starMedia(widthIn, heightIn)
    page = mediaPageIn(media)
  }
  const style = `<style>${pageBoxCss(page.widthIn, page.heightIn)}</style>`
  const at = String(html).lastIndexOf('</head>')
  const withBox = at >= 0 ? `${html.slice(0, at)}${style}${html.slice(at)}` : `${style}${html}`
  return { html: withBox, widthIn: page.widthIn, heightIn: page.heightIn, media: media ? media.media : null }
}

/** Options for webContents.printToPDF. pageSize is in INCHES here (print() is the one that takes microns). */
function pdfOptions(widthIn, heightIn, { firstPageOnly = false } = {}) {
  return {
    printBackground: true,
    pageSize: { width: widthIn, height: heightIn },
    landscape: false,
    margins: { marginType: 'none' },
    // The page size comes from the option, not from the label's own @page rule, so the PDF is the
    // page the print path asked for (a later @page rule does not override the first one).
    preferCSSPageSize: false,
    ...(firstPageOnly ? { pageRanges: '1' } : {}),
  }
}

/**
 * Lays the label out at the page size, fits it, and makes the one-page PDF.
 * `contents` is the webContents holding the label HTML. Resolves
 *   { ok: true, pdf, pages, layoutPages, boxes, fit } or { ok: false, message, fit }.
 */
async function renderOneLabelPdf(contents, widthIn, heightIn) {
  await contents.insertCSS(pageBoxCss(widthIn, heightIn))
  const fit = await contents.executeJavaScript(scriptFor(fitLabelToPage, [MIN_SCALE]))
  if (fit && fit.checked && !fit.fits) {
    return {
      ok: false,
      fit,
      message: `This label does not fit on ${widthIn.toFixed(2)} x ${heightIn.toFixed(2)} in: ${fit.cutOff.join(', ')} would be cut off. Shorten the text or hide a field, then print again.`,
    }
  }
  let pdf = await contents.printToPDF(pdfOptions(widthIn, heightIn))
  const layoutPages = pdfPageCount(pdf)
  let pages = layoutPages
  if (layoutPages > 1) {
    pdf = await contents.printToPDF(pdfOptions(widthIn, heightIn, { firstPageOnly: true }))
    pages = pdfPageCount(pdf)
  }
  return { ok: true, pdf, pages, layoutPages, boxes: pdfPageBoxesIn(pdf), fit }
}

/** The options for webContents.print() (silent, Windows and the fallback): one page, sized in microns. */
function silentPrintOptions({ deviceName, silent, widthIn, heightIn }) {
  const hasSize = Number.isFinite(widthIn) && Number.isFinite(heightIn) && widthIn > 0 && heightIn > 0
  return {
    silent: Boolean(silent),
    deviceName: deviceName || undefined,
    printBackground: true,
    margins: { marginType: 'none' },
    pageRanges: [{ from: 0, to: 0 }],
    ...(hasSize ? { pageSize: { width: Math.round(widthIn * 25400), height: Math.round(heightIn * 25400) }, landscape: false } : {}),
  }
}

module.exports = {
  STAR_HEIGHTS_MM,
  starMedia,
  mediaPageIn,
  pdfPageCount,
  pdfPageBoxesIn,
  pageBoxCss,
  previewPage,
  pdfOptions,
  renderOneLabelPdf,
  silentPrintOptions,
  measureLabelFit,
  fitLabelToPage,
}
