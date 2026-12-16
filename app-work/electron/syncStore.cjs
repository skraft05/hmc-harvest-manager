/**
 * Local-first embedded SQLite store for multi-station company sync.
 *
 * Uses Node 22 / Electron 37 built-in `node:sqlite` (DatabaseSync) in WAL mode
 * at `<userData>/company.db`. Stores normalized entity envelopes, sync cursor
 * metadata, and an append-only outbox of pending local mutations.
 */
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')

const DB_FILENAME = 'company.db'

const SCHEMA_SQL = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS entities (
    collection TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    sync_seq INTEGER NOT NULL DEFAULT 0,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by_seat_id TEXT,
    deleted_at TEXT,
    PRIMARY KEY (collection, entity_id)
  );

  CREATE INDEX IF NOT EXISTS entities_collection_idx
    ON entities (collection);

  CREATE INDEX IF NOT EXISTS entities_sync_seq_idx
    ON entities (sync_seq);

  CREATE TABLE IF NOT EXISTS outbox_ops (
    op_id TEXT PRIMARY KEY,
    collection TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    base_version INTEGER,
    conflict_policy TEXT NOT NULL DEFAULT 'lww',
    created_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );

  CREATE INDEX IF NOT EXISTS outbox_ops_created_idx
    ON outbox_ops (created_at);

  CREATE INDEX IF NOT EXISTS outbox_ops_entity_idx
    ON outbox_ops (collection, entity_id);
`

function parseJson(text, fallback = {}) {
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

function rowToEntity(row) {
  if (!row) return null
  return {
    collection: row.collection,
    entityId: row.entity_id,
    version: Math.max(1, Number(row.version) || 1),
    syncSeq: Math.max(0, Number(row.sync_seq) || 0),
    payload: parseJson(row.payload, {}),
    updatedAt: row.updated_at || '',
    updatedBySeatId: row.updated_by_seat_id || null,
    deletedAt: row.deleted_at || null,
  }
}

function rowToOutboxOp(row) {
  if (!row) return null
  return {
    opId: row.op_id,
    collection: row.collection,
    entityId: row.entity_id,
    payload: parseJson(row.payload, {}),
    deleted: Boolean(row.deleted),
    baseVersion: row.base_version == null ? null : Number(row.base_version),
    conflictPolicy: row.conflict_policy === 'reject' ? 'reject' : 'lww',
    createdAt: row.created_at || '',
    attempts: Number(row.attempts) || 0,
    lastError: row.last_error || null,
  }
}

function openSyncStore(userDataDir, options = {}) {
  if (!userDataDir || typeof userDataDir !== 'string') {
    throw new Error('userDataDir is required to open sync store.')
  }
  fs.mkdirSync(userDataDir, { recursive: true })
  const dbPath = options.dbPath || path.join(userDataDir, DB_FILENAME)
  const db = new DatabaseSync(dbPath)
  db.exec(SCHEMA_SQL)

  const stmtGetMeta = db.prepare('SELECT value FROM sync_meta WHERE key = ?')
  const stmtSetMeta = db.prepare(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  )
  const stmtDeleteMeta = db.prepare('DELETE FROM sync_meta WHERE key = ?')

  const stmtGetEntity = db.prepare(
    'SELECT collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at FROM entities WHERE collection = ? AND entity_id = ?',
  )
  const stmtUpsertEntity = db.prepare(`
    INSERT INTO entities (collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(collection, entity_id) DO UPDATE SET
      version = excluded.version,
      sync_seq = excluded.sync_seq,
      payload = excluded.payload,
      updated_at = excluded.updated_at,
      updated_by_seat_id = excluded.updated_by_seat_id,
      deleted_at = excluded.deleted_at
  `)
  const stmtListByCollection = db.prepare(
    'SELECT collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at FROM entities WHERE collection = ? AND deleted_at IS NULL ORDER BY entity_id ASC',
  )
  const stmtListAllActive = db.prepare(
    'SELECT collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at FROM entities WHERE deleted_at IS NULL ORDER BY collection ASC, entity_id ASC',
  )
  const stmtListAll = db.prepare(
    'SELECT collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at FROM entities ORDER BY collection ASC, entity_id ASC',
  )
  const stmtCountEntities = db.prepare('SELECT COUNT(*) AS n FROM entities WHERE deleted_at IS NULL')

  const stmtInsertOutbox = db.prepare(`
    INSERT INTO outbox_ops (op_id, collection, entity_id, payload, deleted, base_version, conflict_policy, created_at, attempts, last_error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
  `)
  const stmtListOutbox = db.prepare(
    'SELECT op_id, collection, entity_id, payload, deleted, base_version, conflict_policy, created_at, attempts, last_error FROM outbox_ops ORDER BY created_at ASC, rowid ASC LIMIT ?',
  )
  const stmtHasPendingForEntity = db.prepare(
    'SELECT 1 AS ok FROM outbox_ops WHERE collection = ? AND entity_id = ? LIMIT 1',
  )
  const stmtDeleteOutbox = db.prepare('DELETE FROM outbox_ops WHERE op_id = ?')
  const stmtRecordOutboxError = db.prepare(
    'UPDATE outbox_ops SET attempts = attempts + 1, last_error = ? WHERE op_id = ?',
  )
  const stmtCountOutbox = db.prepare('SELECT COUNT(*) AS n FROM outbox_ops')

  function inTx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // ignore rollback error
      }
      throw error
    }
  }

  function getMeta(key) {
    const row = stmtGetMeta.get(String(key))
    return row ? row.value : null
  }

  function setMeta(key, value) {
    stmtSetMeta.run(String(key), String(value))
  }

  function deleteMeta(key) {
    stmtDeleteMeta.run(String(key))
  }

  function putEntity({
    collection,
    entityId,
    payload = {},
    deleted = false,
    conflictPolicy = 'lww',
    now = new Date().toISOString(),
    seatId = null,
    queueOutbox = true,
  }) {
    const col = String(collection || '').trim()
    const id = String(entityId || '').trim()
    if (!col || !id) throw new Error('collection and entityId are required.')
    const jsonPayload = JSON.stringify(payload && typeof payload === 'object' ? payload : {})
    const policy = conflictPolicy === 'reject' ? 'reject' : 'lww'

    return inTx(() => {
      const existing = stmtGetEntity.get(col, id)
      const baseVersion = existing ? Number(existing.version) || 1 : null
      const nextVersion = existing ? (Number(existing.version) || 1) + 1 : 1
      const syncSeq = existing ? Number(existing.sync_seq) || 0 : 0
      const deletedAt = deleted ? now : null

      stmtUpsertEntity.run(col, id, nextVersion, syncSeq, jsonPayload, now, seatId, deletedAt)

      let opId = null
      if (queueOutbox) {
        opId = crypto.randomUUID()
        stmtInsertOutbox.run(opId, col, id, jsonPayload, deleted ? 1 : 0, baseVersion, policy, now)
      }
      return {
        opId,
        collection: col,
        entityId: id,
        version: nextVersion,
        deletedAt,
      }
    })
  }

  function putEntitiesBatch(items, { now = new Date().toISOString(), seatId = null, queueOutbox = true } = {}) {
    if (!Array.isArray(items) || items.length === 0) return []
    return inTx(() => {
      const results = []
      for (const item of items) {
        const col = String(item.collection || '').trim()
        const id = String(item.entityId || '').trim()
        if (!col || !id) continue
        const jsonPayload = JSON.stringify(item.payload && typeof item.payload === 'object' ? item.payload : {})
        const deleted = Boolean(item.deleted)
        const policy = item.conflictPolicy === 'reject' ? 'reject' : 'lww'
        const existing = stmtGetEntity.get(col, id)
        const baseVersion = existing ? Number(existing.version) || 1 : null
        const nextVersion = existing ? (Number(existing.version) || 1) + 1 : 1
        const syncSeq = existing ? Number(existing.sync_seq) || 0 : 0
        const deletedAt = deleted ? now : null

        stmtUpsertEntity.run(col, id, nextVersion, syncSeq, jsonPayload, now, seatId, deletedAt)

        let opId = null
        if (queueOutbox) {
          opId = crypto.randomUUID()
          stmtInsertOutbox.run(opId, col, id, jsonPayload, deleted ? 1 : 0, baseVersion, policy, now)
        }
        results.push({ opId, collection: col, entityId: id, version: nextVersion, deletedAt })
      }
      return results
    })
  }

  function applyRemoteEntities(entities, {
    nextSeq,
    lastSeq,
    workspaceVersion,
    forceOverwrite = false,
    now = new Date().toISOString(),
  } = {}) {
    return inTx(() => {
      let appliedCount = 0
      let skippedPendingCount = 0
      const changedCollections = new Set()

      for (const ent of Array.isArray(entities) ? entities : []) {
        if (!ent || !ent.collection || !ent.entityId) continue
        if (!forceOverwrite && stmtHasPendingForEntity.get(ent.collection, ent.entityId)) {
          skippedPendingCount += 1
          continue
        }
        const jsonPayload = JSON.stringify(ent.payload && typeof ent.payload === 'object' ? ent.payload : {})
        stmtUpsertEntity.run(
          ent.collection,
          ent.entityId,
          Math.max(1, Number(ent.version) || 1),
          Math.max(0, Number(ent.syncSeq) || 0),
          jsonPayload,
          ent.updatedAt || now,
          ent.updatedBySeatId || null,
          ent.deletedAt || null,
        )
        appliedCount += 1
        changedCollections.add(ent.collection)
      }

      if (nextSeq != null && Number.isFinite(Number(nextSeq))) {
        const prev = Number(getMeta('last_pulled_seq') || 0)
        const next = Math.max(forceOverwrite ? 0 : prev, Math.floor(Number(nextSeq)))
        setMeta('last_pulled_seq', String(next))
      }
      if (lastSeq != null && Number.isFinite(Number(lastSeq))) {
        setMeta('server_last_seq', String(Math.max(0, Math.floor(Number(lastSeq)))))
      }
      if (workspaceVersion != null && Number.isFinite(Number(workspaceVersion))) {
        setMeta('workspace_version', String(Math.max(0, Math.floor(Number(workspaceVersion)))))
      }
      setMeta('last_pull_at', now)

      return {
        appliedCount,
        skippedPendingCount,
        changedCollections: [...changedCollections],
      }
    })
  }

  function ackOutboxOps(results, { now = new Date().toISOString() } = {}) {
    if (!Array.isArray(results) || results.length === 0) return
    inTx(() => {
      for (const item of results) {
        if (!item || !item.opId) continue
        if (item.status === 'applied' || item.status === 'duplicate') {
          stmtDeleteOutbox.run(item.opId)
          if (item.status === 'applied' && item.collection && item.entityId) {
            const existing = stmtGetEntity.get(item.collection, item.entityId)
            if (existing && !stmtHasPendingForEntity.get(item.collection, item.entityId)) {
              stmtUpsertEntity.run(
                existing.collection,
                existing.entity_id,
                Math.max(1, Number(item.version) || Number(existing.version) || 1),
                Math.max(0, Number(item.syncSeq) || Number(existing.sync_seq) || 0),
                existing.payload,
                now,
                existing.updated_by_seat_id,
                item.deletedAt !== undefined ? item.deletedAt : existing.deleted_at,
              )
            }
          }
        }
      }
    })
  }

  function listOutbox(limit = 100) {
    const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)))
    return stmtListOutbox.all(cap).map(rowToOutboxOp)
  }

  function recordOutboxError(opIds, message) {
    if (!Array.isArray(opIds) || opIds.length === 0) return
    const text = String(message || 'Sync error').slice(0, 500)
    inTx(() => {
      for (const opId of opIds) {
        stmtRecordOutboxError.run(text, String(opId))
      }
    })
  }

  function getEntity(collection, entityId) {
    return rowToEntity(stmtGetEntity.get(String(collection), String(entityId)))
  }

  function listEntities(collection) {
    return stmtListByCollection.all(String(collection)).map(rowToEntity)
  }

  function getAllEntities({ includeDeleted = false } = {}) {
    const rows = includeDeleted ? stmtListAll.all() : stmtListAllActive.all()
    return rows.map(rowToEntity)
  }

  function clearAllEntitiesAndOutbox() {
    inTx(() => {
      db.exec('DELETE FROM entities')
      db.exec('DELETE FROM outbox_ops')
      setMeta('last_pulled_seq', '0')
    })
  }

  function getStats() {
    const entityCount = Number(stmtCountEntities.get()?.n) || 0
    const pendingOutboxCount = Number(stmtCountOutbox.get()?.n) || 0
    return {
      dbPath,
      entityCount,
      pendingOutboxCount,
      lastPulledSeq: Math.max(0, Number(getMeta('last_pulled_seq') || 0)),
      serverLastSeq: Math.max(0, Number(getMeta('server_last_seq') || 0)),
      workspaceVersion: Math.max(0, Number(getMeta('workspace_version') || 0)),
      companyId: getMeta('company_id') || null,
      stationCode: getMeta('station_code') || null,
      lastSyncAt: getMeta('last_sync_at') || null,
      lastError: getMeta('last_error') || null,
    }
  }

  function close() {
    db.close()
  }

  return {
    dbPath,
    getMeta,
    setMeta,
    deleteMeta,
    putEntity,
    putEntitiesBatch,
    applyRemoteEntities,
    ackOutboxOps,
    listOutbox,
    recordOutboxError,
    getEntity,
    listEntities,
    getAllEntities,
    clearAllEntitiesAndOutbox,
    getStats,
    close,
  }
}

module.exports = {
  DB_FILENAME,
  openSyncStore,
}
