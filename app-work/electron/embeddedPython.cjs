/**
 * Resolve / update the portable CPython used by the GAC bridge.
 * Preference: userData update > app Resources bundle > system Python.
 */
const { app } = require('electron')
const { execFile } = require('child_process')
const fs = require('fs')
const https = require('https')
const http = require('http')
const os = require('os')
const path = require('path')
const { promisify } = require('util')
const { createWriteStream } = require('fs')
const { pipeline } = require('stream')
const streamPipeline = promisify(pipeline)
const execFilePromise = promisify(execFile)

const LATEST_META_URL =
  'https://raw.githubusercontent.com/astral-sh/python-build-standalone/latest-release/latest-release.json'

function targetKey() {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64'
  }
  if (process.platform === 'win32') {
    return 'win32-x64'
  }
  return `${process.platform}-${process.arch}`
}

function pythonBinaryIn(root) {
  if (!root) return null
  if (process.platform === 'win32') {
    const p = path.join(root, 'python.exe')
    return fs.existsSync(p) ? p : null
  }
  const p = path.join(root, 'bin', 'python3')
  return fs.existsSync(p) ? p : null
}

function candidateRoots() {
  const key = targetKey()
  return [
    path.join(app.getPath('userData'), 'hmc-python'),
    path.join(process.resourcesPath || '', 'hmc-python'),
    path.join(__dirname, '..', 'vendor', 'python', key),
  ]
}

function readInfo(root) {
  try {
    const p = path.join(root, 'hmc-python-info.json')
    if (!fs.existsSync(p)) return null
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

function resolveEmbeddedPython() {
  for (const root of candidateRoots()) {
    const bin = pythonBinaryIn(root)
    if (bin) {
      return {
        cmd: bin,
        prefix: [],
        root,
        source: root.includes('userData')
          ? 'updated'
          : root.includes('resources')
            ? 'bundled'
            : 'vendor',
        info: readInfo(root),
      }
    }
  }
  return null
}

async function resolveSystemPython() {
  const tries =
    process.platform === 'win32'
      ? [
          { cmd: 'py', prefix: ['-3'] },
          { cmd: 'python', prefix: [] },
          { cmd: 'python3', prefix: [] },
        ]
      : [
          { cmd: 'python3', prefix: [] },
          { cmd: 'python', prefix: [] },
        ]
  for (const t of tries) {
    try {
      await execFilePromise(t.cmd, [...t.prefix, '-c', 'import sys'])
      return { ...t, source: 'system', root: null, info: null }
    } catch {
      /* next */
    }
  }
  return null
}

async function resolvePython() {
  const embedded = resolveEmbeddedPython()
  if (embedded) return embedded
  return resolveSystemPython()
}

async function ensurePyserial(py) {
  if (!py) return { ok: false, py: null }
  try {
    await execFilePromise(py.cmd, [...py.prefix, '-c', 'import serial'])
    return { ok: true, py }
  } catch {
    try {
      await execFilePromise(py.cmd, [
        ...py.prefix,
        '-m',
        'pip',
        'install',
        'pyserial',
        '-q',
      ])
      await execFilePromise(py.cmd, [...py.prefix, '-c', 'import serial'])
      return { ok: true, py }
    } catch {
      return { ok: false, py }
    }
  }
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http
    lib
      .get(url, { headers: { 'User-Agent': 'HMC-Harvest-Manager' } }, (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          fetchJson(res.headers.location).then(resolve, reject)
          return
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`))
          res.resume()
          return
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (e) {
            reject(e)
          }
        })
      })
      .on('error', reject)
  })
}

async function downloadTo(url, dest) {
  const lib = url.startsWith('https') ? https : http
  await new Promise((resolve, reject) => {
    const get = (u, n = 0) => {
      if (n > 8) {
        reject(new Error('Too many redirects'))
        return
      }
      lib
        .get(u, { headers: { 'User-Agent': 'HMC-Harvest-Manager' } }, (res) => {
          if (
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            res.resume()
            get(res.headers.location, n + 1)
            return
          }
          if (res.statusCode !== 200) {
            reject(new Error(`Download HTTP ${res.statusCode}`))
            res.resume()
            return
          }
          const file = createWriteStream(dest)
          streamPipeline(res, file).then(resolve, reject)
        })
        .on('error', reject)
    }
    get(url)
  })
}

function tripleForTarget(key) {
  if (key === 'darwin-arm64') return 'aarch64-apple-darwin'
  if (key === 'darwin-x64') return 'x86_64-apple-darwin'
  if (key === 'win32-x64') return 'x86_64-pc-windows-msvc'
  return null
}

async function getPythonStatus() {
  const py = await resolvePython()
  let version = ''
  if (py) {
    try {
      const { stdout } = await execFilePromise(py.cmd, [
        ...py.prefix,
        '-c',
        'import sys; print(sys.version.split()[0])',
      ])
      version = String(stdout || '').trim()
    } catch {
      version = ''
    }
  }
  let latestTag = ''
  try {
    const meta = await fetchJson(LATEST_META_URL)
    latestTag = meta.tag || ''
  } catch {
    /* offline */
  }
  const info = py?.info || null
  const updateAvailable = Boolean(
    latestTag && info?.tag && latestTag !== info.tag,
  )
  return {
    ok: Boolean(py),
    source: py?.source || 'none',
    version,
    root: py?.root || '',
    tag: info?.tag || '',
    latestTag,
    updateAvailable,
    message: py
      ? `Python ${version || '?'} (${py.source})`
      : 'No Python runtime found',
  }
}

/**
 * Download latest portable CPython into userData/hmc-python.
 */
async function updateEmbeddedPython(onProgress) {
  const key = targetKey()
  const triple = tripleForTarget(key)
  if (!triple) {
    return {
      ok: false,
      message: `Embedded Python updates are not supported on ${key}`,
    }
  }
  const meta = await fetchJson(LATEST_META_URL)
  // Prefer 3.12 stripped builds (matches pack script)
  const pythonVersion = '3.12.15'
  const asset = `cpython-${pythonVersion}+${meta.tag}-${triple}-install_only_stripped.tar.gz`
  const url = `${meta.asset_url_prefix}/${asset}`
  const tmpDir = path.join(os.tmpdir(), `hmc-python-${Date.now()}`)
  fs.mkdirSync(tmpDir, { recursive: true })
  const archive = path.join(tmpDir, asset)
  onProgress?.(`Downloading Python ${pythonVersion} (${meta.tag})…`)
  await downloadTo(url, archive)
  onProgress?.('Extracting…')
  const extractDir = path.join(tmpDir, 'extract')
  fs.mkdirSync(extractDir, { recursive: true })
  await execFilePromise('tar', ['-xzf', archive, '-C', extractDir])
  const unpacked = path.join(extractDir, 'python')
  if (!fs.existsSync(unpacked)) {
    return { ok: false, message: 'Downloaded archive missing python/ folder' }
  }
  const dest = path.join(app.getPath('userData'), 'hmc-python')
  fs.rmSync(dest, { recursive: true, force: true })
  fs.cpSync(unpacked, dest, { recursive: true })
  const bin = pythonBinaryIn(dest)
  if (!bin) {
    return { ok: false, message: 'Python binary missing after extract' }
  }
  onProgress?.('Installing pyserial…')
  await execFilePromise(bin, ['-m', 'pip', 'install', 'pyserial', '-q'], {
    env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' },
  })
  fs.writeFileSync(
    path.join(dest, 'hmc-python-info.json'),
    JSON.stringify(
      {
        target: key,
        tag: meta.tag,
        pythonVersion,
        asset,
        readyAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  )
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  return {
    ok: true,
    message: `Updated embedded Python to ${pythonVersion} (${meta.tag})`,
    ...(await getPythonStatus()),
  }
}

module.exports = {
  resolvePython,
  ensurePyserial,
  getPythonStatus,
  updateEmbeddedPython,
  targetKey,
}
