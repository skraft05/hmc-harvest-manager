/**
 * One automatic label per sample.
 *
 * The Harvest Day tab prints a sample label automatically when a GAC reading is applied AND when
 * the load is saved, so a sample that was applied and then saved printed twice. Every automatic
 * print asks this ledger first. An explicit "Print sample label" press and a catalog reprint do
 * not ask: those are the user choosing to print again.
 *
 * A sample (source + Sample ID) is in one of these states:
 *   pending   a print (or, with the label preview, an open preview) is under way
 *   printed   the label was sent
 *   declined  the user cancelled the preview, so Save does not ask again
 * A failed print goes back to nothing, so the next automatic print can try again.
 * A sample the Simple Track catalog shows as printed in the last 12 hours counts as printed, so
 * Apply, close the app, reopen, Save does not print twice either.
 */

const RECENT_MS = 12 * 60 * 60 * 1000

function keyOf(source, sampleId) {
  return `${String(source || '').trim()}|${String(sampleId == null ? '' : sampleId).trim()}`
}

/** Was this sample's label printed from the catalog row recently? */
function printedRecently(track, source, sampleId, nowMs) {
  const rows = track && Array.isArray(track.samples) ? track.samples : []
  const row = rows.find((item) => item && item.source === source && String(item.sampleId) === String(sampleId).trim())
  if (!row || !(row.printCount > 0) || !row.printedAt) return false
  const at = Date.parse(row.printedAt)
  return Number.isFinite(at) && nowMs - at >= 0 && nowMs - at < RECENT_MS
}

function createLabelLedger() {
  const states = new Map()
  return {
    /** True when this automatic print may go ahead (and is now pending); false when the sample already has its label. */
    claim(source, sampleId, track, nowMs = Date.now()) {
      const key = keyOf(source, sampleId)
      if (!String(sampleId == null ? '' : sampleId).trim()) return true
      if (states.has(key)) return false
      if (printedRecently(track, source, sampleId, nowMs)) {
        states.set(key, 'printed')
        return false
      }
      states.set(key, 'pending')
      return true
    },
    done(source, sampleId) {
      states.set(keyOf(source, sampleId), 'printed')
    },
    decline(source, sampleId) {
      states.set(keyOf(source, sampleId), 'declined')
    },
    release(source, sampleId) {
      states.delete(keyOf(source, sampleId))
    },
    state(source, sampleId) {
      return states.get(keyOf(source, sampleId)) || ''
    },
  }
}

module.exports = { createLabelLedger, printedRecently, RECENT_MS }
