/**
 * Removes the plain-text Grower Portal PINs that older builds left behind.
 *
 * - Saved app data (localStorage): preload.cjs empties portalPinVault before
 *   the app loads it and reports the count on 'hmc:legacy-pins-removed'.
 * - Season archives on disk: cleanArchives() at start-up.
 *
 * Both are no-ops once the PINs are gone. Nothing else is changed.
 */
'use strict'

const seasonArchive = require('./seasonArchive.cjs')

const TAG = '[legacy-pins]'

function cleanArchives(userDataDir, log = console.log) {
  const result = seasonArchive.removeLegacyPins(userDataDir)
  log(`${TAG} season archives: removed ${result.removed} PIN(s) from ${result.archives.length} of ${result.checked} archive(s)`)
  for (const { id, reason } of result.skipped) log(`${TAG} left archive ${id} as is: ${reason}`)
  return result
}

function register({ ipcMain, getWindow, log = console.log }) {
  ipcMain.on('hmc:legacy-pins-removed', (event, report) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return
    const removed = Math.max(0, Math.floor(Number(report && report.removed) || 0))
    const skipped = report && typeof report.skipped === 'string' ? report.skipped.slice(0, 200) : ''
    log(skipped ? `${TAG} saved app data left as is: ${skipped}` : `${TAG} saved app data: removed ${removed} PIN(s)`)
  })
}

module.exports = { cleanArchives, register }
