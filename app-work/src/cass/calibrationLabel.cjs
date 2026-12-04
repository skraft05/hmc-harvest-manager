/**
 * The calibration label: a page that shows how much of the label the printer really prints.
 *
 * Print it, then read each edge:
 *  - the outer box is the page edge; if a side of it is missing, the printer cuts that side off
 *  - dashed boxes sit 0.1, 0.2, 0.3, 0.4 and 0.5 in inside the page edge and carry that number on
 *    each side; the lowest number you can still see on a side is how much that side clips
 *  - ruler ticks every 0.1 in along all four edges (long tick and number every 0.5 in; the top and
 *    bottom rulers count from the left corner, the left and right rulers from the top corner)
 *  - the dashed square marked QR is where the QR code sits with the current margins and shift
 *
 * It is drawn in inches with a page the size of the label, so it goes through the same one-page
 * print path as every label. It has no `.st-label` box, so the print step does not shrink it.
 * The ruler is drawn for the page the printer is really sent (the Star media size on Mac and Linux,
 * the label size on Windows), so 0.1 in on paper is 0.1 in.
 */

const Track = require('./simpleTrack.cjs')
const LabelPrint = require('../../electron/labelPrint.cjs')

const QR_IN = 0.62

function fmt(value) {
  return String(Math.round(value * 1000) / 1000)
}

function inches(value) {
  return value.toFixed(1)
}

function calibrationSvg(widthIn, heightIn, placement) {
  const w = widthIn
  const h = heightIn
  const parts = []
  const line = (x1, y1, x2, y2, width = 0.01, extra = '') => parts.push(`<line x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="#000" stroke-width="${width}"${extra}/>`)
  const text = (x, y, value, size = 0.075, anchor = 'middle', extra = '') =>
    parts.push(`<text x="${fmt(x)}" y="${fmt(y)}" font-size="${size}" text-anchor="${anchor}" font-family="Arial,Helvetica,sans-serif" font-weight="700" fill="#000" stroke="#fff" stroke-width="0.025" paint-order="stroke"${extra}>${value}</text>`)

  for (let k = 1; k <= 5; k += 1) {
    const inset = k / 10
    if (inset * 2 >= Math.min(w, h)) break
    parts.push(`<rect x="${fmt(inset)}" y="${fmt(inset)}" width="${fmt(w - inset * 2)}" height="${fmt(h - inset * 2)}" fill="none" stroke="#000" stroke-width="0.008" stroke-dasharray="0.03 0.03"/>`)
    const label = inches(inset)
    text(w * 0.4, inset + 0.07, label, 0.065, 'middle')
    text(w * 0.4, h - inset - 0.015, label, 0.065, 'middle')
    text(inset + 0.015, 0.62 + k * 0.1, label, 0.065, 'start')
    text(w - inset - 0.015, 0.62 + k * 0.1, label, 0.065, 'end')
  }

  parts.push(`<rect x="0.01" y="0.01" width="${fmt(w - 0.02)}" height="${fmt(h - 0.02)}" fill="none" stroke="#000" stroke-width="0.02"/>`)

  for (let i = 1; i * 0.1 < w - 0.05; i += 1) {
    const x = i * 0.1
    const long = i % 5 === 0
    const len = long ? 0.16 : 0.08
    line(x, 0, x, len)
    line(x, h - len, x, h)
    if (long) {
      text(x, len + 0.075, inches(x), 0.07)
      text(x, h - len - 0.02, inches(x), 0.07)
    }
  }
  for (let i = 1; i * 0.1 < h - 0.05; i += 1) {
    const y = i * 0.1
    const long = i % 5 === 0
    const len = long ? 0.16 : 0.08
    line(0, y, len, y)
    line(w - len, y, w, y)
    if (long) {
      text(len + 0.02, y + 0.025, inches(y), 0.07, 'start')
      text(w - len - 0.02, y + 0.025, inches(y), 0.07, 'end')
    }
  }

  const qrRight = w - placement.rightIn + placement.offsetXIn
  const qrBottom = h - placement.bottomIn + placement.offsetYIn
  parts.push(`<rect x="${fmt(qrRight - QR_IN)}" y="${fmt(qrBottom - QR_IN)}" width="${QR_IN}" height="${QR_IN}" fill="none" stroke="#000" stroke-width="0.012" stroke-dasharray="0.05 0.03"/>`)
  text(qrRight - QR_IN / 2, qrBottom - QR_IN / 2 + 0.03, 'QR', 0.09)

  const cx = Math.max(0.9, (0.6 + (w - QR_IN - placement.rightIn - 0.1)) / 2)
  const lines = [
    [`CALIBRATION ${fmt(Math.round(w * 100) / 100)} x ${fmt(Math.round(h * 100) / 100)} in`, 0.085],
    ['Outer box = page edge.', 0.065],
    ['Dashed boxes every 0.1 in. The lowest', 0.065],
    ['number you can see on a side', 0.065],
    ['= inches the printer cuts off.', 0.065],
    [`QR: right ${fmt(placement.rightIn)} bottom ${fmt(placement.bottomIn)} shift ${fmt(placement.offsetXIn)}/${fmt(placement.offsetYIn)}`, 0.055],
  ]
  let y = 0.75
  for (const [value, size] of lines) {
    text(cx, y, value, size, 'middle')
    y += size + 0.04
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" class="cal-svg" width="100%" height="100%" viewBox="0 0 ${fmt(w)} ${fmt(h)}" preserveAspectRatio="none" shape-rendering="crispEdges" style="display:block">${parts.join('')}</svg>`
}

/** The calibration page for the current label settings. Same shape as Track.labelPage. */
function calibrationPage(labelSettings, options = {}) {
  const size = Track.labelSize(labelSettings)
  const placement = Track.placementIn(labelSettings)
  const drawn = options.isWindows ? size : LabelPrint.mediaPageIn(LabelPrint.starMedia(size.widthIn, size.heightIn))
  const svg = calibrationSvg(drawn.widthIn, drawn.heightIn, placement)
  const page = Track.labelPageFor(`<div class="cal-label" data-calibration="1" style="position:relative;width:100%;height:100%;overflow:hidden">${svg}</div>`, 'Calibration label', labelSettings)
  return { ...page, calibration: true }
}

module.exports = { calibrationPage, calibrationSvg, QR_IN }
