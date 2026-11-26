/**
 * Electron wiring for season archives: IPC handlers and the Season menu.
 * The file work itself lives in seasonArchive.cjs.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const seasonArchive = require('./seasonArchive.cjs')

function safeFileName(text) {
  return (
    String(text || 'season')
      .replace(/[^a-z0-9._ -]+/gi, '')
      .trim()
      .replace(/[\s-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'season'
  )
}

function exportFileName(label, stamp) {
  const baseName = safeFileName(label)
  return baseName.endsWith(`-${stamp}`) ? `HMC-${baseName}.hmcseason.json` : `HMC-${baseName}-${stamp}.hmcseason.json`
}

function failure(error) {
  return { ok: false, message: error instanceof Error ? error.message : String(error) }
}

function register({ app, ipcMain, dialog, getWindow }) {
  const userData = () => app.getPath('userData')

  ipcMain.handle('hmc:season-archive-create', (_e, payload) => {
    try {
      const manifest = seasonArchive.createArchive(userData(), payload || {})
      return { ok: true, manifest }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:season-archive-list', () => {
    try {
      return { ok: true, archives: seasonArchive.listArchives(userData()) }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:season-archive-read', (_e, id) => {
    try {
      return { ok: true, ...seasonArchive.readArchive(userData(), id) }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:season-archive-delete', (_e, id) => {
    try {
      seasonArchive.deleteArchive(userData(), id)
      return { ok: true }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:season-archive-export', async (_e, id) => {
    try {
      const text = seasonArchive.exportArchiveText(userData(), id)
      const { manifest } = seasonArchive.readArchive(userData(), id)
      const stamp = String(manifest.createdAt || '').slice(0, 10) || new Date().toISOString().slice(0, 10)
      const win = getWindow()
      const options = {
        title: 'Save a copy of this season archive',
        defaultPath: path.join(app.getPath('documents'), exportFileName(manifest.label, stamp)),
        filters: [{ name: 'HMC season archive', extensions: ['json'] }],
      }
      const { canceled, filePath } = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (canceled || !filePath) return { ok: false, canceled: true }
      fs.writeFileSync(filePath, text, 'utf8')
      return { ok: true, path: filePath }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:season-archive-import', async () => {
    try {
      const win = getWindow()
      const options = {
        title: 'Import a season archive file',
        properties: ['openFile'],
        filters: [{ name: 'HMC season archive', extensions: ['json'] }],
        defaultPath: app.getPath('documents'),
      }
      const { canceled, filePaths } = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true }
      const manifest = seasonArchive.importArchiveText(userData(), fs.readFileSync(filePaths[0], 'utf8'))
      return { ok: true, manifest }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:season-clear-disk', () => {
    try {
      return { ok: true, ...seasonArchive.scrubHarvestDiskData(userData()) }
    } catch (error) {
      return failure(error)
    }
  })
}

function seasonMenu(getWindow) {
  const open = (payload) => () => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('hmc:season-open', payload)
  }
  return {
    label: 'Season',
    submenu: [
      { label: 'Start new season: all modules…', click: open({ tab: 'new', module: 'all' }) },
      { label: 'Start new season: CASS…', click: open({ tab: 'new', module: 'cass' }) },
      { label: 'Start new season: HMC Harvest…', click: open({ tab: 'new', module: 'hmc' }) },
      { label: 'Start new season: Load Audit…', click: open({ tab: 'new', module: 'audit' }) },
      { type: 'separator' },
      { label: 'Past season archives…', click: open({ tab: 'archives' }) },
    ],
  }
}

module.exports = { register, seasonMenu, safeFileName, exportFileName }
