/**
 * This computer's working copy of the shared company records, in
 * `<userData>/company.db` (built-in `node:sqlite`, WAL).
 *
 * records   one row per record: what this computer has (`payload`), and what the
 *           server last had (`server_*`). `rev` goes up when another computer's
 *           change is taken in.
 * outbox    changes waiting to be sent. One that was already sent but not
 *           answered keeps its id, so sending it again never applies it twice.
 * shown     what the app window last had, per saved store. Only what differs
 *           from it is a change made here.
 * conflicts what a person still has to look at.
 */
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')

const DB_FILENAME = 'company.db'
const SCHEMA_VERSION = 2

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS records (
    collection TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL DEFAULT 0,
    server_version INTEGER NOT NULL DEFAULT 0,
    server_payload TEXT,
    PRIMARY KEY (collection, entity_id)
  );
  CREATE TABLE IF NOT EXISTS outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id TEXT NOT NULL UNIQUE,
    collection TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_error TEXT
  );
  CREATE INDEX IF NOT EXISTS outbox_record_idx ON outbox (collection, entity_id);
  CREATE TABLE IF NOT EXISTS shown (
    store_key TEXT NOT NULL,
    collection TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    rev INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (store_key, collection, entity_id)
  );
  CREATE TABLE IF NOT EXISTS conflicts (
    id TEXT PRIMARY KEY,
    collection TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`

function open(dbPath) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    if (db.prepare('PRAGMA user_version').get().user_version < SCHEMA_VERSION) {
      // Versions up to 1.20.92 queued blank settings and deletes that nobody made. Everything real is in
      // the app's own saved records and on the server, so this copy starts over with a download.
      db.exec(`DROP TABLE IF EXISTS entities; DROP TABLE IF EXISTS outbox_ops; ${SCHEMA_SQL}`)
      db.exec("DELETE FROM sync_meta WHERE key NOT IN ('sends_scheduled_emails', 'station_code')")
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    }
    db.prepare('SELECT COUNT(*) AS n FROM records').get()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function openSyncStore(userDataDir) {
  if (!userDataDir || typeof userDataDir !== 'string') {
    throw new Error('userDataDir is required to open sync store.')
  }
  fs.mkdirSync(userDataDir, { recursive: true })
  const dbPath = path.join(userDataDir, DB_FILENAME)
  let db
  try {
    db = open(dbPath)
  } catch (error) {
    if (!/malformed|not a database|corrupt/i.test(String(error && error.message))) throw error
    // The working copy is unreadable. Keep it, and download a new one.
    const aside = `${dbPath}.damaged-${Date.now()}`
    fs.renameSync(dbPath, aside)
    for (const suffix of ['-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true })
    db = open(dbPath)
  }

  const cache = new Map()
  const sql = (text) => {
    if (!cache.has(text)) cache.set(text, db.prepare(text))
    return cache.get(text)
  }

  let depth = 0
  function inTx(fn) {
    if (depth) return fn()
    db.exec('BEGIN IMMEDIATE')
    depth += 1
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    } finally {
      depth -= 1
    }
  }

  const getMeta = (key) => sql('SELECT value FROM sync_meta WHERE key = ?').get(key)?.value ?? null
  const setMeta = (key, value) => {
    sql('INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
  }
  const deleteMeta = (key) => { sql('DELETE FROM sync_meta WHERE key = ?').run(key) }

  const toRecord = (row) => row && {
    collection: row.collection,
    entityId: row.entity_id,
    payload: JSON.parse(row.payload),
    deleted: Boolean(row.deleted),
    rev: row.rev,
    serverVersion: row.server_version,
    serverPayload: row.server_payload == null ? undefined : JSON.parse(row.server_payload),
  }
  const getRecord = (collection, entityId) => toRecord(sql('SELECT * FROM records WHERE collection = ? AND entity_id = ?').get(collection, entityId)) || null
  const listRecords = () => sql('SELECT * FROM records WHERE deleted = 0').all().map(toRecord)

  function putRecord(record) {
    sql(`INSERT INTO records (collection, entity_id, payload, deleted, rev, server_version, server_payload) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(collection, entity_id) DO UPDATE SET payload = excluded.payload, deleted = excluded.deleted, rev = excluded.rev,
        server_version = excluded.server_version, server_payload = excluded.server_payload`)
      .run(
        record.collection, record.entityId, JSON.stringify(record.payload), record.deleted ? 1 : 0, record.rev || 0,
        record.serverVersion || 0, record.serverPayload === undefined ? null : JSON.stringify(record.serverPayload),
      )
  }

  const toOp = (row) => ({
    opId: row.op_id,
    collection: row.collection,
    entityId: row.entity_id,
    payload: JSON.parse(row.payload),
    deleted: Boolean(row.deleted),
    sent: Boolean(row.sent),
    bytes: row.payload.length,
  })
  const opsFor = (collection, entityId) => sql('SELECT * FROM outbox WHERE collection = ? AND entity_id = ? ORDER BY seq').all(collection, entityId).map(toOp)

  /** Queue a change. One still waiting and never sent is replaced by it. */
  function queue(collection, entityId, payload, deleted = false) {
    sql('DELETE FROM outbox WHERE collection = ? AND entity_id = ? AND sent = 0').run(collection, entityId)
    sql('INSERT INTO outbox (op_id, collection, entity_id, payload, deleted, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), collection, entityId, JSON.stringify(payload), deleted ? 1 : 0, new Date().toISOString())
  }

  /** The oldest waiting change of each record, oldest first. */
  function nextOps(limit) {
    return sql('SELECT * FROM outbox WHERE seq IN (SELECT MIN(seq) FROM outbox WHERE last_error IS NULL GROUP BY collection, entity_id) ORDER BY seq LIMIT ?').all(limit).map(toOp)
  }
  const markSent = (opIds) => inTx(() => { for (const id of opIds) sql('UPDATE outbox SET sent = 1 WHERE op_id = ?').run(id) })
  const dropOp = (opId) => { sql('DELETE FROM outbox WHERE op_id = ?').run(opId) }
  const dropOps = (collection, entityId) => { sql('DELETE FROM outbox WHERE collection = ? AND entity_id = ?').run(collection, entityId) }
  /** Set aside changes the server won't take, so they don't hold up the rest. The next edit of the record tries again. */
  const failOps = (opIds, message) => inTx(() => { for (const id of opIds) sql('UPDATE outbox SET last_error = ?, sent = 0 WHERE op_id = ?').run(String(message).slice(0, 500), id) })
  const failedOps = () => sql('SELECT * FROM outbox WHERE last_error IS NOT NULL ORDER BY seq').all().map((row) => ({ ...toOp(row), error: row.last_error }))

  function getShown(storeKey) {
    const map = new Map()
    for (const row of sql('SELECT * FROM shown WHERE store_key = ?').iterate(storeKey)) {
      map.set(`${row.collection}\0${row.entity_id}`, { collection: row.collection, entityId: row.entity_id, payload: JSON.parse(row.payload), rev: row.rev })
    }
    return map
  }
  function putShown(storeKey, item) {
    sql('INSERT INTO shown (store_key, collection, entity_id, payload, rev) VALUES (?, ?, ?, ?, ?) ON CONFLICT(store_key, collection, entity_id) DO UPDATE SET payload = excluded.payload, rev = excluded.rev')
      .run(storeKey, item.collection, item.entityId, JSON.stringify(item.payload), item.rev || 0)
  }
  const dropShown = (storeKey, collection, entityId) => { sql('DELETE FROM shown WHERE store_key = ? AND collection = ? AND entity_id = ?').run(storeKey, collection, entityId) }
  const clearShown = (storeKey) => { sql('DELETE FROM shown WHERE store_key = ?').run(storeKey) }

  function addConflict(collection, entityId, detail) {
    // The same question about the same field is asked once, with the newest values.
    const id = crypto.createHash('sha256').update(JSON.stringify([collection, entityId, detail.kind, detail.path || []])).digest('hex').slice(0, 24)
    sql('INSERT INTO conflicts (id, collection, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET detail = excluded.detail')
      .run(id, collection, entityId, JSON.stringify(detail), new Date().toISOString())
  }
  const toConflict = (row) => row && { id: row.id, collection: row.collection, entityId: row.entity_id, createdAt: row.created_at, ...JSON.parse(row.detail) }
  const listConflicts = () => sql('SELECT * FROM conflicts ORDER BY created_at, rowid').all().map(toConflict)
  const getConflict = (id) => toConflict(sql('SELECT * FROM conflicts WHERE id = ?').get(String(id))) || null
  const dropConflict = (id) => { sql('DELETE FROM conflicts WHERE id = ?').run(String(id)) }

  /** Forget everything about one company. */
  function reset() {
    inTx(() => {
      for (const table of ['records', 'outbox', 'shown', 'conflicts']) db.exec(`DELETE FROM ${table}`)
      db.exec("DELETE FROM sync_meta WHERE key NOT IN ('sends_scheduled_emails', 'station_code')")
    })
  }

  function getStats() {
    return {
      dbPath,
      entityCount: sql('SELECT COUNT(*) AS n FROM records WHERE deleted = 0').get().n,
      pendingOutboxCount: sql('SELECT COUNT(*) AS n FROM outbox').get().n,
      lastPulledSeq: Number(getMeta('last_pulled_seq') || 0),
      companyId: getMeta('company_id'),
      stationCode: getMeta('station_code'),
      lastSyncAt: getMeta('last_sync_at'),
      lastError: getMeta('last_error'),
    }
  }

  return {
    dbPath,
    inTx,
    getMeta,
    setMeta,
    deleteMeta,
    getRecord,
    putRecord,
    listRecords,
    opsFor,
    queue,
    nextOps,
    markSent,
    dropOp,
    dropOps,
    failOps,
    failedOps,
    getShown,
    putShown,
    dropShown,
    clearShown,
    addConflict,
    listConflicts,
    getConflict,
    dropConflict,
    reset,
    getStats,
    close: () => db.close(),
  }
}

module.exports = {
  DB_FILENAME,
  openSyncStore,
}
