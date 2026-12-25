/**
 * Export and import company data without the demo or the purchase.
 *
 * The file holds the saved stores, season archives, and a few company files.
 * It never includes demo-license.json, the GitHub token, or the update feed.
 * Importing on a computer that is not already unlocked locks that computer
 * until a purchase code is made for its own machine id.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const seasonArchive = require('./seasonArchive.cjs')
const demoLicense = require('./demoLicense.cjs')

const FORMAT = 'simple-harvest-company-data'
const FORMAT_VERSION = 1

const STORE_KEYS = [
  'hmc-harvest-manager-v1',
  'hmc-cass-v1',
  'hmc-harvest-day-v2',
  'hmc-selfcheck-backup-v1',
]

const FILE_NAMES = [
  'progress-email-state.json',
  'grower-portal-feed.json',
  'cme-quote-settings.json',
  'cme-quotes-cache.json',
]

const SKIPPED_FILES = ['demo-license.json', 'github-token.txt', 'update-feed-url.txt', 'qbo-tokens.enc', 'qbo-credentials.enc']

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return isPlainObject(parsed) || Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function collectDisk(userDataDir) {
  const files = {}
  for (const name of FILE_NAMES) {
    const value = readJsonFile(path.join(userDataDir, name))
    if (value != null) files[name] = value
  }
  const archives = []
  for (const manifest of seasonArchive.listArchives(userDataDir)) {
    try {
      const stored = seasonArchive.readArchive(userDataDir, manifest.id)
      archives.push({ id: stored.manifest.id, manifest: stored.manifest, data: stored.data })
    } catch {
      /* damaged archives stay where they are and are not exported */
    }
  }
  return { files, archives }
}

function pickStores(stores) {
  const out = {}
  if (!isPlainObject(stores)) return out
  for (const key of STORE_KEYS) {
    if (!(key in stores)) continue
    const value = stores[key]
    if (typeof value === 'string' || isPlainObject(value) || Array.isArray(value)) out[key] = value
  }
  return out
}

function buildExport({ stores, disk } = {}) {
  const collected = disk || { files: {}, archives: [] }
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    stores: pickStores(stores),
    files: pickStoresFiles(collected.files),
    archives: (collected.archives || [])
      .filter((archive) => archive && seasonArchive.isValidId(archive.id) && isPlainObject(archive.data))
      .map((archive) => ({
        id: archive.id,
        manifest: isPlainObject(archive.manifest) ? archive.manifest : {},
        data: archive.data,
      })),
  }
}

function pickStoresFiles(files) {
  const out = {}
  if (!isPlainObject(files)) return out
  for (const name of FILE_NAMES) {
    if (isPlainObject(files[name]) || Array.isArray(files[name])) out[name] = files[name]
  }
  return out
}

function assertExport(payload) {
  if (!isPlainObject(payload) || payload.format !== FORMAT || payload.formatVersion !== FORMAT_VERSION) {
    throw new Error('That file is not a Simple Harvest company export.')
  }
  for (const name of SKIPPED_FILES) {
    if (name in payload || (payload.files && name in payload.files)) {
      throw new Error('That file is not a Simple Harvest company export.')
    }
  }
  return payload
}

function applyDisk(userDataDir, payload) {
  const files = pickStoresFiles(payload.files)
  for (const [name, value] of Object.entries(files)) {
    const dest = path.join(userDataDir, name)
    const tmp = `${dest}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`)
    fs.renameSync(tmp, dest)
  }
  const archives = Array.isArray(payload.archives) ? payload.archives : []
  for (const archive of archives) {
    if (!archive || !seasonArchive.isValidId(archive.id) || !isPlainObject(archive.data)) {
      throw new Error('The company export has a damaged season archive.')
    }
    const dir = path.join(seasonArchive.archivesRoot(userDataDir), archive.id)
    fs.rmSync(dir, { recursive: true, force: true })
    seasonArchive.createArchive(userDataDir, {
      id: archive.id,
      manifest: isPlainObject(archive.manifest) ? archive.manifest : {},
      data: archive.data,
    })
  }
  return { files: Object.keys(files), archives: archives.map((archive) => archive.id) }
}

function applyImport(userDataDir, payload, options = {}) {
  const checked = assertExport(payload)
  fs.mkdirSync(userDataDir, { recursive: true })
  const disk = applyDisk(userDataDir, checked)
  const status = demoLicense.markDataMove(userDataDir, options)
  return { stores: pickStores(checked.stores), disk, status }
}

function register({ ipcMain, dialog, userDataDir, beforeImport = () => {}, afterImport = () => {} }) {
  ipcMain.handle('hmc:company-export', async (_event, stores) => {
    const dir = userDataDir()
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export company data',
      defaultPath: 'simple-harvest-company-data.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (canceled || !filePath) return { ok: false, cancelled: true, message: 'Export cancelled.' }
    const payload = buildExport({ stores, disk: collectDisk(dir) })
    fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`)
    return { ok: true, filePath }
  })

  ipcMain.handle('hmc:company-import', async () => {
    const dir = userDataDir()
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Import company data',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (canceled || !filePaths || !filePaths[0]) return { ok: false, cancelled: true, message: 'Import cancelled.' }
    let payload
    try {
      payload = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'))
    } catch {
      return { ok: false, message: 'That file is not a Simple Harvest company export.' }
    }
    try {
      assertExport(payload)
      beforeImport()
      const applied = applyImport(dir, payload)
      afterImport()
      return { ok: true, stores: applied.stores, status: applied.status }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Could not import company data.' }
    }
  })
}

module.exports = {
  FORMAT,
  FORMAT_VERSION,
  STORE_KEYS,
  FILE_NAMES,
  SKIPPED_FILES,
  collectDisk,
  buildExport,
  applyImport,
  register,
}
