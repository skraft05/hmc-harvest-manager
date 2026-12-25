/**
 * Season archives on disk, plus scrubbing of season files kept in app data.
 *
 * Archives live in <userData>/season-archives/<id>/{manifest.json,data.json}.
 * Pure Node (no Electron imports) so it can be tested against a temp folder.
 *
 * This module only ever touches the season-archives folder and the two season
 * files listed in SEASON_DISK_FILES. It never reads or writes
 * github-token.txt, update-feed-url.txt or any other app setting.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { stripSecrets, SECRET_KEYS } = require('../src/season/seasonCore.cjs')

const ARCHIVE_DIR = 'season-archives'
const FORMAT = 'hmc-season-archive'
// 2: one season per commodity, with its payment records. Older versions would restore only part of it.
const FORMAT_VERSION = 2
const ID_PATTERN = /^sa-[a-z0-9]{6,}-[a-z0-9]{4,}$/

/** Season files outside localStorage. Everything else in app data is app config. */
const SEASON_DISK_FILES = {
  portalFeed: 'grower-portal-feed.json',
  progressEmailState: 'progress-email-state.json',
}

function archivesRoot(userDataDir) {
  return path.join(userDataDir, ARCHIVE_DIR)
}

function newArchiveId() {
  const time = Date.now().toString(36)
  const rand = crypto.randomBytes(3).toString('hex')
  return `sa-${time}-${rand}`
}

function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id)
}

function archiveDir(userDataDir, id) {
  if (!isValidId(id)) throw new Error('Invalid archive id.')
  return path.join(archivesRoot(userDataDir), id)
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}

/**
 * Save an archive and read it back to prove it is complete before the caller
 * clears anything. Returns the stored manifest (with bytes + sha256).
 */
function createArchive(userDataDir, { manifest, data, id } = {}) {
  if (!manifest || typeof manifest !== 'object') throw new Error('Archive manifest is missing.')
  if (!data || typeof data !== 'object') throw new Error('Archive data is missing.')
  const archiveId = id && isValidId(id) ? id : newArchiveId()
  const dir = archiveDir(userDataDir, archiveId)
  if (fs.existsSync(dir)) throw new Error('An archive with this id already exists.')

  const dataText = JSON.stringify(stripSecrets(data))
  const stored = {
    ...manifest,
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    id: archiveId,
    createdAt: manifest.createdAt || new Date().toISOString(),
    bytes: Buffer.byteLength(dataText, 'utf8'),
    sha256: sha256(dataText),
  }

  fs.mkdirSync(dir, { recursive: true })
  try {
    writeAtomic(path.join(dir, 'data.json'), dataText)
    writeAtomic(path.join(dir, 'manifest.json'), JSON.stringify(stored, null, 2))
    const back = fs.readFileSync(path.join(dir, 'data.json'), 'utf8')
    if (sha256(back) !== stored.sha256) throw new Error('Archive verification failed (checksum mismatch).')
    JSON.parse(back)
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
  return stored
}

function readManifest(dir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    return manifest && manifest.format === FORMAT ? manifest : null
  } catch {
    return null
  }
}

/** Newest first. Unreadable folders are skipped, never deleted. */
function listArchives(userDataDir) {
  const root = archivesRoot(userDataDir)
  let names = []
  try {
    names = fs.readdirSync(root)
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    if (!isValidId(name)) continue
    const manifest = readManifest(path.join(root, name))
    if (manifest) out.push(manifest)
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

function readArchive(userDataDir, id) {
  const dir = archiveDir(userDataDir, id)
  const manifest = readManifest(dir)
  if (!manifest) throw new Error('Archive not found.')
  const dataText = fs.readFileSync(path.join(dir, 'data.json'), 'utf8')
  if (manifest.sha256 && sha256(dataText) !== manifest.sha256) {
    throw new Error('This archive failed its checksum and may be damaged.')
  }
  return { manifest, data: JSON.parse(dataText) }
}

function deleteArchive(userDataDir, id) {
  const dir = archiveDir(userDataDir, id)
  if (!fs.existsSync(dir)) throw new Error('Archive not found.')
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}

/** One self-contained file the user can keep anywhere. */
function exportArchiveText(userDataDir, id) {
  const { manifest, data } = readArchive(userDataDir, id)
  return JSON.stringify({ format: FORMAT, formatVersion: FORMAT_VERSION, manifest, data }, null, 2)
}

function parseExportedFile(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('That file is not a season archive (not valid JSON).')
  }
  if (!parsed || parsed.format !== FORMAT || !parsed.manifest || !parsed.data) {
    throw new Error('That file is not an HMC season archive.')
  }
  if (Number(parsed.formatVersion) > FORMAT_VERSION) {
    throw new Error('That archive was made by a newer version of the app. Update the app first.')
  }
  return parsed
}

/** Import an exported file as a new archive (never overwrites an existing one). */
function importArchiveText(userDataDir, text) {
  const { manifest, data } = parseExportedFile(text)
  const { id: _old, bytes: _b, sha256: _s, ...rest } = manifest
  return createArchive(userDataDir, {
    manifest: { ...rest, importedAt: new Date().toISOString(), importedFromId: manifest.id || null },
    data,
  })
}

function hasSecrets(data) {
  return ['hmc', 'audit'].some((part) => data && data[part] && SECRET_KEYS.some((k) => k in data[part]))
}

/**
 * Archives made by earlier versions copied the plain-text Grower Portal PIN vault.
 * Rewrite any such archive without it (checksum updated). Returns the ids fixed.
 */
function scrubArchiveSecrets(userDataDir) {
  const fixed = []
  const root = archivesRoot(userDataDir)
  let names = []
  try {
    names = fs.readdirSync(root)
  } catch {
    return fixed
  }
  for (const name of names) {
    if (!isValidId(name)) continue
    const dir = path.join(root, name)
    const manifest = readManifest(dir)
    if (!manifest) continue
    let data
    try {
      data = JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'))
    } catch {
      continue
    }
    if (!hasSecrets(data)) continue
    const dataText = JSON.stringify(stripSecrets(data))
    writeAtomic(path.join(dir, 'data.json'), dataText)
    const next = { ...manifest, bytes: Buffer.byteLength(dataText, 'utf8'), sha256: sha256(dataText), secretsRemovedAt: new Date().toISOString() }
    writeAtomic(path.join(dir, 'manifest.json'), JSON.stringify(next, null, 2))
    fixed.push(name)
  }
  return fixed
}

/**
 * Older builds copied the plain-text Grower Portal PIN vault into archives.
 * Remove only that vault (checksum updated); every other field, portalKeyVault
 * included, stays as it is. Archives that can't be read or fail their checksum
 * are left alone and listed in skipped.
 */
function removeLegacyPins(userDataDir) {
  const result = { checked: 0, removed: 0, archives: [], skipped: [] }
  let names = []
  try {
    names = fs.readdirSync(archivesRoot(userDataDir))
  } catch {
    return result
  }
  for (const name of names.sort()) {
    if (!isValidId(name)) continue
    result.checked += 1
    const dir = path.join(archivesRoot(userDataDir), name)
    const manifest = readManifest(dir)
    if (!manifest) {
      result.skipped.push({ id: name, reason: 'manifest.json is missing or not valid JSON' })
      continue
    }
    let dataText
    let data
    try {
      dataText = fs.readFileSync(path.join(dir, 'data.json'), 'utf8')
      data = JSON.parse(dataText)
    } catch {
      result.skipped.push({ id: name, reason: 'data.json is missing or not valid JSON' })
      continue
    }
    const parts = ['hmc', 'audit'].filter((part) => {
      const vault = data && data[part] && data[part].portalPinVault
      return vault && typeof vault === 'object' && !Array.isArray(vault) && Object.keys(vault).length > 0
    })
    if (!parts.length) continue
    if (manifest.sha256 && sha256(dataText) !== manifest.sha256) {
      result.skipped.push({ id: name, reason: 'checksum does not match (archive may be damaged)' })
      continue
    }
    let removed = 0
    for (const part of parts) {
      removed += Object.keys(data[part].portalPinVault).length
      delete data[part].portalPinVault
    }
    const nextText = JSON.stringify(data)
    writeAtomic(path.join(dir, 'data.json'), nextText)
    const next = { ...manifest, bytes: Buffer.byteLength(nextText, 'utf8'), sha256: sha256(nextText), legacyPinsRemovedAt: new Date().toISOString() }
    writeAtomic(path.join(dir, 'manifest.json'), JSON.stringify(next, null, 2))
    result.removed += removed
    result.archives.push({ id: name, removed })
  }
  return result
}

function removeIfExists(file) {
  try {
    fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}

/**
 * Remove grower data copied into app-data files by HMC Harvest.
 * The progress-email file also carries the send schedule, which is a setting,
 * so only its grower packages and sent log are emptied.
 */
function scrubHarvestDiskData(userDataDir) {
  const result = { portalFeedRemoved: false, progressEmailScrubbed: false }
  result.portalFeedRemoved = removeIfExists(path.join(userDataDir, SEASON_DISK_FILES.portalFeed))

  const statePath = path.join(userDataDir, SEASON_DISK_FILES.progressEmailState)
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    if (state && typeof state === 'object') {
      const next = { ...state, packages: [], lastSent: {}, syncedAt: new Date().toISOString() }
      writeAtomic(statePath, JSON.stringify(next, null, 2))
      result.progressEmailScrubbed = true
    }
  } catch {
    /* no state file yet */
  }
  return result
}

module.exports = {
  ARCHIVE_DIR,
  FORMAT,
  FORMAT_VERSION,
  SEASON_DISK_FILES,
  archivesRoot,
  newArchiveId,
  isValidId,
  createArchive,
  listArchives,
  readArchive,
  deleteArchive,
  exportArchiveText,
  parseExportedFile,
  importArchiveText,
  scrubArchiveSecrets,
  removeLegacyPins,
  scrubHarvestDiskData,
}
