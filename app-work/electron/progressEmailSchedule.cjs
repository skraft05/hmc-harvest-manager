/**
 * OS schedule so Progress Sheet emails can send even when the UI is closed.
 * Mac: LaunchAgent · Windows: Task Scheduler
 */
const { app } = require('electron')
const { execFile } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { promisify } = require('util')
const execFilePromise = promisify(execFile)

const STATE_FILE = 'progress-email-state.json'
const PLIST_LABEL = 'com.kraft.hmc.progress-email'
const WIN_TASK = 'HMC_ProgressEmail'

function statePath() {
  return path.join(app.getPath('userData'), STATE_FILE)
}

function writeState(state) {
  const p = statePath()
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify(state, null, 2), 'utf8')
  return p
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), 'utf8'))
  } catch {
    return null
  }
}

function parseHhmm(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim())
  if (!m) return { hour: 17, minute: 0 }
  return { hour: Number(m[1]), minute: Number(m[2]) }
}

function appExecutable() {
  return process.execPath
}

function workerArgs() {
  // Open the packaged app in worker mode (no window).
  return ['--progress-email-worker']
}

function launchAgentPath() {
  return path.join(
    os.homedir(),
    'Library',
    'LaunchAgents',
    `${PLIST_LABEL}.plist`,
  )
}

async function installMacSchedule(hhmm) {
  const { hour, minute } = parseHhmm(hhmm)
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${appExecutable()}</string>
    <string>--progress-email-worker</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${hour}</integer>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${path.join(app.getPath('userData'), 'progress-email-worker.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(app.getPath('userData'), 'progress-email-worker.err.log')}</string>
</dict>
</plist>
`
  const dest = launchAgentPath()
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  try {
    await execFilePromise('launchctl', ['unload', dest])
  } catch {
    /* not loaded */
  }
  fs.writeFileSync(dest, plist, 'utf8')
  await execFilePromise('launchctl', ['load', dest])
  return { ok: true, message: `Scheduled daily Progress emails at ${hhmm} (even if app is closed).` }
}

async function removeMacSchedule() {
  const dest = launchAgentPath()
  try {
    await execFilePromise('launchctl', ['unload', dest])
  } catch {
    /* ignore */
  }
  try {
    fs.unlinkSync(dest)
  } catch {
    /* ignore */
  }
  return { ok: true, message: 'Removed closed-app Progress email schedule.' }
}

async function installWinSchedule(hhmm) {
  const { hour, minute } = parseHhmm(hhmm)
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  const exe = appExecutable()
  // /TR with quoted exe + arg
  const tr = `"${exe}" --progress-email-worker`
  try {
    await execFilePromise('schtasks', ['/Delete', '/TN', WIN_TASK, '/F'])
  } catch {
    /* none */
  }
  await execFilePromise('schtasks', [
    '/Create',
    '/TN',
    WIN_TASK,
    '/SC',
    'DAILY',
    '/ST',
    time,
    '/TR',
    tr,
    '/F',
  ])
  return {
    ok: true,
    message: `Scheduled daily Progress emails at ${hhmm} (Windows Task Scheduler).`,
  }
}

async function removeWinSchedule() {
  try {
    await execFilePromise('schtasks', ['/Delete', '/TN', WIN_TASK, '/F'])
  } catch {
    /* ignore */
  }
  return { ok: true, message: 'Removed closed-app Progress email schedule.' }
}

async function setProgressEmailSchedule(mode, hhmm) {
  if (mode === 'always') {
    if (process.platform === 'darwin') return installMacSchedule(hhmm)
    if (process.platform === 'win32') return installWinSchedule(hhmm)
    return {
      ok: false,
      message: 'Closed-app email schedule is only available on Mac and Windows.',
    }
  }
  if (process.platform === 'darwin') return removeMacSchedule()
  if (process.platform === 'win32') return removeWinSchedule()
  return { ok: true, message: 'Schedule cleared.' }
}

module.exports = {
  writeState,
  readState,
  statePath,
  setProgressEmailSchedule,
  workerArgs,
  appExecutable,
}
