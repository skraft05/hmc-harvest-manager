'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRecordFiles } = require('./recordFiles.cjs')

const KEY = 'hmc-harvest-manager-v1'
const text = (note) => JSON.stringify({ version: 20, state: { growers: [{ id: 'g1', name: 'Test Grower é' }], contracts: [], loads: [], note } })

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmc-files-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return () => createRecordFiles({ userDataDir: dir })
}

test('saves take turns in two files, and the last one is read back', (t) => {
  const open = setup(t)
  const files = open()
  assert.equal(files.read(KEY).text, null)
  for (let n = 1; n < 6; n += 1) {
    files.write(KEY, text(n), n)
    assert.deepEqual([open().read(KEY).seq, open().read(KEY).text], [n, text(n)])
  }
  assert.ok(fs.existsSync(files.fileOf(KEY, 'a')) && fs.existsSync(files.fileOf(KEY, 'b')))
  files.write(KEY, text('late'), 3)
  assert.equal(open().read(KEY).text, text(5), 'an older save never goes over a newer one')
})

test('a save cut off at any point leaves the one before it', (t) => {
  const open = setup(t)
  const files = open()
  files.write(KEY, text('first'), 1)
  files.write(KEY, text('second'), 2)
  const newest = files.fileOf(KEY, 'b')
  const whole = fs.readFileSync(newest)
  for (const length of [0, 5, 30, whole.length - 1]) {
    fs.writeFileSync(newest, whole.subarray(0, length))
    const found = open().read(KEY)
    assert.deepEqual([found.text, found.damaged], [text('first'), false], `cut at ${length}`)
  }
  open().write(KEY, text('third'), 3)
  assert.equal(open().read(KEY).text, text('third'))
})

test('a file another program holds for a moment is tried again; one that stays held fails the save', (t) => {
  const files = setup(t)()
  const real = fs.openSync
  let refusals = 2
  t.mock.method(fs, 'openSync', (...args) => {
    if (args[1] === 'w' && refusals > 0) {
      refusals -= 1
      throw Object.assign(new Error('held'), { code: 'EBUSY' })
    }
    return real(...args)
  })
  files.write(KEY, text('kept'), 1)
  assert.equal(files.read(KEY).text, text('kept'))
  refusals = Infinity
  assert.throws(() => files.write(KEY, text('no'), 2), { code: 'EBUSY' })
  assert.equal(files.read(KEY).text, text('kept'))
})
