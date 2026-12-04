/**
 * Label fit checks. The two functions here run inside the page that holds the label
 * (the offscreen print window in the main process, and the preview frame in the app), so
 * each one is self-contained: it is sent to the page as text and may use only the page's
 * own document, or the document it is handed (the preview passes its frame's document).
 *
 * The label is a `.st-label` box the size of the page. Its padding is the safe margin
 * (right and bottom) the printer needs. Every thing on it carries `data-field`. A field is
 * "cut off" when any part of it is outside the box inside the padding, or when the box is
 * scrolled past its edge. A field whose text was shortened with an ellipsis is "shortened".
 */

/* eslint-disable no-undef */
function measureLabelFit(doc) {
  const page = doc || document
  const label = page.querySelector('.st-label')
  if (!label) return { checked: false, fits: true, cutOff: [], shortened: [], scale: 1 }
  const inner = label.querySelector('.st-inner') || label
  const style = (page.defaultView || window).getComputedStyle(label)
  const box = label.getBoundingClientRect()
  const right = box.right - (parseFloat(style.paddingRight) || 0)
  const bottom = box.bottom - (parseFloat(style.paddingBottom) || 0)
  const left = box.left
  const top = box.top
  const tolerance = 0.75
  const cutOff = []
  const shortened = []
  const nodes = inner.querySelectorAll('[data-field]')
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    const name = node.getAttribute('data-field') || `field${i}`
    const rect = node.getBoundingClientRect()
    const out = rect.right > right + tolerance || rect.bottom > bottom + tolerance || rect.left < left - tolerance || rect.top < top - tolerance
    let clipped = false
    const parts = node.querySelectorAll('.st-v, .st-id')
    for (let j = 0; j < parts.length; j += 1) {
      const part = parts[j]
      if (part.scrollHeight > part.clientHeight + 1 || (part.classList.contains('st-v') && part.scrollWidth > part.clientWidth + 1)) {
        if (!shortened.includes(name)) shortened.push(name)
      }
      if (part.scrollWidth > part.clientWidth + 1 && part.classList.contains('st-id')) clipped = true
    }
    if ((out || clipped) && !cutOff.includes(name)) cutOff.push(name)
  }
  if (inner.scrollHeight > inner.clientHeight + 1 && !cutOff.length) cutOff.push('label')
  const match = /scale\(([0-9.]+)\)/.exec(inner.style.transform || '')
  return { checked: true, fits: cutOff.length === 0, cutOff, shortened, scale: match ? Number(match[1]) : 1 }
}

/**
 * Shrinks the label content a little at a time until it fits, down to `minScale`. Returns
 * what measureLabelFit says afterwards. The page is not changed when it already fits.
 */
function fitLabelToPage(minScale, doc) {
  const page = doc || document
  const label = page.querySelector('.st-label')
  const first = measureLabelFit(page)
  if (!first.checked || first.fits) return first
  const inner = label.querySelector('.st-inner') || label
  let scale = 1
  let result = first
  while (!result.fits && scale > minScale + 0.0001) {
    scale = Math.max(minScale, Math.round((scale - 0.04) * 100) / 100)
    inner.style.transform = `scale(${scale})`
    inner.style.width = `${100 / scale}%`
    inner.style.height = `${100 / scale}%`
    result = measureLabelFit(page)
  }
  return { ...result, scale }
}
/* eslint-enable no-undef */

/** A script that runs a function above in a page and returns its result. */
function scriptFor(fn, args) {
  const helpers = fn === fitLabelToPage ? `${measureLabelFit.toString()}\n` : ''
  return `(() => { ${helpers}return (${fn.toString()})(${(args || []).map((arg) => JSON.stringify(arg)).join(',')}) })()`
}

const MIN_SCALE = 0.72

module.exports = { measureLabelFit, fitLabelToPage, scriptFor, MIN_SCALE }
