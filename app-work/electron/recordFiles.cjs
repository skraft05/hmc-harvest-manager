/**
 * The records themselves, on this computer's disk. "Saved" on screen means they
 * are here: the browser storage the window also writes to reaches the disk
 * seconds to a minute later, and says nothing when it can't.
 *
 * Each store has two files that take turns. A save goes over the older one and is
 * flushed before it counts, so a power cut or a full disk in the middle of it
 * leaves the save before it whole. That needs no rename, which Windows can refuse
 * while a virus scanner has the file open and may not have on disk after a power cut.
 *
 * A file is one line with the save's number and length, then the saved text.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { readStore } = require('./recordCounts.cjs')

const DIR = 'records'
const SLOTS = ['a', 'b']
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE'])
const BUSY_WAITS_MS = [20, 50, 100, 200]

/** Try again when another program, such as a virus scanner, has the file for a moment. */
function patiently(action) {
  for (const wait of BUSY_WAITS_MS) {
    try {
      return action()
    } catch (error) {
      if (!BUSY.has(error.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
    }
  }
  return action()
}

function parse(key, data) {
  const end = data.indexOf(10)
  if (end < 0) return null
  try {
    const { seq, bytes } = JSON.parse(data.subarray(0, end).toString('utf8'))
    const body = data.subarray(end + 1)
    if (!Number.isSafeInteger(seq) || body.length !== bytes) return null
    const text = body.toString('utf8')
    return readStore(key, text) ? { seq, text } : null
  } catch {
    return null
  }
}

function createRecordFiles({ userDataDir }) {
  const dir = () => path.join(typeof userDataDir === 'function' ? userDataDir() : userDataDir, DIR)
  const fileOf = (key, slot) => path.join(dir(), `${key}.${slot}.txt`)
  /** Per store: the file that holds the last save, and that save's number. */
  const current = new Map()

  /**
   * The last save of a store. `damaged` means there were saves and none of them can be read,
   * or a file could not be opened, so what was found may not be the last one.
   * `bad` is what the damaged files hold.
   * @returns {{ seq: number, text: string | null, damaged: boolean, bad: Buffer[] }}
   */
  function read(key) {
    let best = null
    const bad = []
    let blocked = false
    for (const slot of SLOTS) {
      let data
      try {
        data = patiently(() => fs.readFileSync(fileOf(key, slot)))
      } catch (error) {
        if (error.code !== 'ENOENT') blocked = true
        continue
      }
      const found = parse(key, data)
      if (found && (!best || found.seq > best.seq)) best = { ...found, slot }
      else if (!found && data.length) bad.push(data)
    }
    if (best) current.set(key, { slot: best.slot, seq: best.seq })
    else current.delete(key)
    return { seq: best?.seq || 0, text: best?.text ?? null, damaged: blocked || (!best && bad.length === SLOTS.length), bad: best ? [] : bad }
  }

  /** Put a save on the disk. Throws when it is not there; the save before it still is. */
  function write(key, text, seq = 0) {
    if (!current.has(key)) read(key)
    const last = current.get(key) || { slot: 'b', seq: 0 }
    const number = seq || last.seq + 1
    if (number <= last.seq) return last.seq
    const slot = last.slot === 'a' ? 'b' : 'a'
    const file = fileOf(key, slot)
    fs.mkdirSync(dir(), { recursive: true })
    const isNew = !fs.existsSync(file)
    const body = Buffer.from(text, 'utf8')
    const fd = patiently(() => fs.openSync(file, 'w', 0o600))
    try {
      fs.writeFileSync(fd, Buffer.concat([Buffer.from(`${JSON.stringify({ seq: number, bytes: body.length })}\n`), body]))
      fs.fsyncSync(fd)
    } catch (error) {
      try {
        fs.ftruncateSync(fd, 0)
      } catch {
        // The length in its first line already marks it as unfinished.
      }
      throw error
    } finally {
      fs.closeSync(fd)
    }
    if (isNew) flushDir(dir())
    current.set(key, { slot, seq: number })
    return number
  }

  /** Forget a store's saves, after a person chose to open without them. */
  function remove(key) {
    for (const slot of SLOTS) patiently(() => fs.rmSync(fileOf(key, slot), { force: true }))
    current.delete(key)
  }

  return { read, write, remove, fileOf }
}

/** A new file's name has to reach the disk too. Windows does that with the file and can't open a folder. */
function flushDir(dir) {
  if (process.platform === 'win32') return
  const fd = fs.openSync(dir, 'r')
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

module.exports = { DIR, createRecordFiles }
