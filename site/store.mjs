/**
 * Questions, feature requests, and reviews.
 * Uses Postgres when the host sets the database. Otherwise saves site/data/submissions.json.
 * That file is the local fallback. It stays empty in the repo and out of the host upload.
 * Postgres stores a one-way tag so a later note can replace that visitor's own oldest row.
 * The tag is an HMAC of the address. The key is VISITOR_TAG_SECRET when the host sets
 * one that is not already known. A missing or known key never builds a tag, and the
 * Postgres store refuses to accept posts without one (the server checks this).
 * The raw address is not stored. Submission rows in the JSON file do not include the tag.
 * A note older than thirty days is abandoned and is removed. The list cap refuses
 * a visitor who has no row of their own, so the list cannot grow past it. A new
 * note never drops someone else's current note. A visitor replaces only their
 * own oldest row.
 * Each visitor has a fixed share of a list: five rows, one percent of the 500-row
 * cap. A visitor at their share replaces their own oldest row and never reclaims
 * or drops anyone else's. A list at its cap makes room for a new visitor's note
 * by letting go of its oldest row that is past seven days, one row per new note,
 * so a flood cannot hold the list shut for the full thirty days. A note newer
 * than seven days is never dropped for someone else, so a list of notes all newer
 * than seven days stays full and refuses a new visitor.
 * The post limit, the per-kind quota, the question-mail limit, and each visitor's
 * last question alert are stored too, when the tag can be saved, so a restart
 * does not clear them.
 * A saved update writes that visitor's rows. It does not rewrite every limit row.
 * A limit row past its window never refuses a visitor. In Postgres, old limit
 * rows are swept at most once every ten minutes per server, after the limit lock
 * is released, so a post never waits on the sweep. The sweep removes a row once
 * it is ten minutes past its own window: post-limit rows after the ten-minute
 * post window, quota rows after their hour, and alert rows after the alert gap.
 * A row still inside its window stays. Removing a limit row does not drop a
 * current note.
 * Never prints the connection string.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const SCHEMA_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/001_submissions.sql', import.meta.url)), 'utf8')
const VISITOR_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/002_visitor.sql', import.meta.url)), 'utf8')
const LIMITS_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/003_limits.sql', import.meta.url)), 'utf8')
const MAIL_VISITORS_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/004_mail_visitors.sql', import.meta.url)), 'utf8')
const KINDS = new Set(['questions', 'features', 'reviews'])
const LOCKS = { questions: 7272742, features: 7272743, reviews: 7272744 }
const LIMIT_LOCK = 7272745
const KNOWN_TAG_KEY = 'local-visitor-tag'
export const TAG_SECRET_MIN = 32
const TAG_KEY = /^[0-9a-f]{64}$/
const HIT_ROW_SQL = 'select start_ms, count from limit_hits where tag = $1'
const QUOTA_ROW_SQL = 'select questions, features, reviews, start_ms from limit_quotas where tag = $1'

export const NOTE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const QUOTA_WINDOW_MS = 60 * 60 * 1000
export const RATE_WINDOW_MS = 10 * 60 * 1000
export const MAIL_VISITOR_GAP_MS = 10 * 60 * 1000
export const FULL_NOTE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const SWEEP_EVERY_MS = 10 * 60 * 1000
// The sweep runs outside the limit lock, so it keeps every limit row until well
// past its window. A post still in flight never has a row it counts on removed.
export const SWEEP_MARGIN_MS = 10 * 60 * 1000
export const VISITOR_SHARE = 5
const DEFAULT_PERSONAL = VISITOR_SHARE
export const LIST_REVIEWS_SQL = 'select id, name, text, created_at from submissions where kind = $1 order by created_at desc limit $2'
export const INSERT_SQL = 'insert into submissions (id, kind, name, text, created_at, visitor) values ($1, $2, $3, $4, $5, $6)'
export const COUNT_KIND_SQL = 'select count(*)::int as n from submissions where kind = $1'
export const COUNT_OWN_SQL = 'select count(*)::int as n from submissions where kind = $1 and visitor = $2'
export const DELETE_OWN_SQL = 'delete from submissions where id in (select id from submissions where kind = $1 and visitor = $2 order by created_at asc, id asc limit $3)'
export const DELETE_STALE_OLDEST_SQL = 'delete from submissions where id in (select id from submissions where kind = $1 and created_at < $2 order by created_at asc, id asc limit $3)'
export const DELETE_EXPIRED_SQL = 'delete from submissions where kind = $1 and created_at < $2'
export const DELETE_STALE_HITS_SQL = 'delete from limit_hits where start_ms < $1'
export const DELETE_STALE_QUOTAS_SQL = 'delete from limit_quotas where start_ms < $1'
export const DELETE_STALE_MAIL_VISITORS_SQL = 'delete from limit_mail_visitors where sent_ms < $1'

let pool
const schemaReady = new WeakMap()

function databaseUrl() {
  return process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || ''
}

export function openStore(options = {}) {
  const storage = options.storage || (databaseUrl() ? 'postgres' : 'file')
  if (storage === 'postgres') return createPostgresStore(options.pool)
  return createFileStore(options.dataPath)
}

export function decideKeep(total, own, cap, personal) {
  const count = whole(total)
  const room = whole(cap)
  const mine = whole(own)
  const limit = whole(personal)
  if (limit > 0 && mine >= limit) return { full: false, drop: mine - limit + 1 }
  if (count >= room && mine < 1) return { full: true, drop: 0 }
  if (count >= room) return { full: false, drop: 1 }
  return { full: false, drop: 0 }
}

export function visitorKey(secret) {
  return resolveTagKey(secret)
}

export function visitorTag(value, secret) {
  const text = typeof value === 'string' ? value : ''
  const key = resolveTagKey(secret)
  if (!key) return ''
  return crypto.createHmac('sha256', key).update(text).digest('hex')
}

export function savedVisitorTag(value, secret) {
  const tag = visitorTag(value, secret)
  return isTag(tag) ? tag : ''
}

export async function addSubmission(client, kind, row, listMax) {
  if (!KINDS.has(kind)) throw new Error('bad kind')
  const cap = readCap(listMax)
  const personal = readPersonal(listMax)
  const tag = savedVisitorTag(row && row.visitor, secretFrom(listMax))
  const now = readNow(listMax)
  const maxAge = readMaxAge(listMax)
  const cutoff = new Date(now - maxAge)
  const fullCutoff = new Date(now - readFullAge(listMax, maxAge))
  await client.query('begin')
  try {
    await client.query('select pg_advisory_xact_lock($1)', [LOCKS[kind]])
    await client.query(DELETE_EXPIRED_SQL, [kind, cutoff])
    let total = await countRows(client, COUNT_KIND_SQL, [kind])
    const own = tag ? await countRows(client, COUNT_OWN_SQL, [kind, tag]) : 0
    if (total >= cap && !(own > 0 && own >= personal)) {
      await client.query(DELETE_STALE_OLDEST_SQL, [kind, fullCutoff, total - cap + 1])
      total = await countRows(client, COUNT_KIND_SQL, [kind])
    }
    const decision = decideKeep(total, own, cap, personal)
    if (decision.full || (decision.drop > 0 && (!tag || own < decision.drop))) {
      await client.query('commit')
      return { full: true }
    }
    if (decision.drop > 0) await client.query(DELETE_OWN_SQL, [kind, tag, decision.drop])
    await client.query(INSERT_SQL, [row.id, kind, row.name, row.text, row.at, tag])
    await client.query('commit')
    return { full: false }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  }
}

function createFileStore(dataPath) {
  let cache
  let tail = Promise.resolve()
  function lock(fn) {
    const run = tail.then(fn, fn)
    tail = run.then(() => {}, () => {})
    return run
  }
  function load() {
    if (!cache) cache = readData(dataPath)
    return cache
  }
  return {
    mode: 'file',
    listReviews(limit) {
      return lock(async () => {
        const data = readData(dataPath)
        return data.reviews.slice(-clampLimit(limit)).reverse().map(publicRow)
      })
    },
    add(kind, row, listMax) {
      return lock(async () => {
        if (!KINDS.has(kind)) throw new Error('bad kind')
        const cap = readCap(listMax)
        const personal = readPersonal(listMax)
        const tag = savedVisitorTag(row && row.visitor, secretFrom(listMax))
        const now = readNow(listMax)
        const maxAge = readMaxAge(listMax)
        const data = load()
        let list = data[kind].filter((item) => !olderThan(item.at, now - maxAge))
        const own = tag ? list.filter((item) => item.tag === tag).length : 0
        if (list.length >= cap && !(own > 0 && own >= personal)) {
          const fullCutoff = now - readFullAge(listMax, maxAge)
          const room = list.length - cap + 1
          const stale = list
            .filter((item) => olderThan(item.at, fullCutoff))
            .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
            .slice(0, room)
          const staleIds = new Set(stale.map((item) => item.id))
          list = list.filter((item) => !staleIds.has(item.id))
        }
        data[kind] = list
        const mine = tag ? list.filter((item) => item.tag === tag) : []
        const decision = decideKeep(list.length, mine.length, cap, personal)
        if (decision.full) {
          writeData(dataPath, data)
          return { full: true }
        }
        if (decision.drop > 0) {
          if (!tag || mine.length < decision.drop) {
            writeData(dataPath, data)
            return { full: true }
          }
          const dropIds = new Set(mine.slice(0, decision.drop).map((item) => item.id))
          data[kind] = list.filter((item) => !dropIds.has(item.id))
        }
        const note = {
          id: row.id,
          name: row.name,
          text: row.text,
          at: row.at,
        }
        if (tag) note.tag = tag
        data[kind].push(note)
        writeData(dataPath, data)
        return { full: false }
      })
    },
    hitRefused(tag, now, options) {
      if (!isTag(tag)) return false
      const row = recordToMap(load().hits, hitState).get(tag)
      return hitRowRefused(row, now, options && options.windowMs, options && options.maxHits)
    },
    quotaRefused(tag, kind, visitorMax, now, windowMs) {
      if (!isTag(tag)) return false
      const row = recordToMap(load().visitors, quotaState).get(tag)
      return quotaRowRefused(row, kind, visitorMax, now, windowMs)
    },
    withLimits(fn, tags, now, windows) {
      return lock(async () => {
        const data = load()
        const state = mapsFrom(data)
        const clock = limitClock(now)
        const spans = keptWindows(windows)
        for (const [tag, row] of state.hits) {
          if (row.start < clock - spans.hitWindowMs) state.hits.delete(tag)
        }
        for (const [tag, row] of state.visitors) {
          if (row.start < clock - spans.quotaWindowMs) state.visitors.delete(tag)
        }
        for (const [tag, sent] of state.mailVisitors) {
          if (sent < clock - spans.mailGapMs) state.mailVisitors.delete(tag)
        }
        const result = fn(state)
        data.hits = mapToRecord(state.hits, hitState)
        data.visitors = mapToRecord(state.visitors, quotaState)
        data.mail = mailState(state.mail)
        data.mailVisitors = sentToRecord(state.mailVisitors)
        writeData(dataPath, data)
        return result
      })
    },
  }
}

function createPostgresStore(injected) {
  const getPool = injected ? () => injected : sharedPool
  let sweptAt = null
  async function sweepWhenDue(db, now, windows) {
    const clock = limitClock(now)
    if (sweptAt != null && clock >= sweptAt && clock - sweptAt < SWEEP_EVERY_MS) return
    sweptAt = clock
    try {
      await sweepLimitRows(db, clock, windows)
    } catch {
      // A missed sweep only leaves expired rows, which never refuse anyone.
    }
  }
  return {
    mode: 'postgres',
    async listReviews(limit) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(LIST_REVIEWS_SQL, ['reviews', clampLimit(limit)])
      return result.rows.map(toReview)
    },
    async add(kind, row, listMax) {
      const db = getPool()
      await ensureSchema(db)
      const client = await db.connect()
      try {
        return await addSubmission(client, kind, row, listMax)
      } finally {
        client.release()
      }
    },
    async hitRefused(tag, now, options) {
      const db = getPool()
      await ensureSchema(db)
      const windowMs = options && options.windowMs
      const maxHits = options && options.maxHits
      return refusedHit(db, tag, now, windowMs, maxHits)
    },
    async quotaRefused(tag, kind, visitorMax, now, windowMs) {
      const db = getPool()
      await ensureSchema(db)
      return refusedQuota(db, tag, kind, visitorMax, now, windowMs)
    },
    async withLimits(fn, tags, now, windows) {
      const db = getPool()
      await ensureSchema(db)
      const client = await db.connect()
      let result
      try {
        await client.query('begin')
        await client.query('select pg_advisory_xact_lock($1)', [LIMIT_LOCK])
        result = await applyLimitUpdate(client, tags, fn)
        await client.query('commit')
      } catch (error) {
        await client.query('rollback').catch(() => {})
        throw error
      } finally {
        client.release()
      }
      await sweepWhenDue(db, now, windows)
      return result
    },
  }
}

function sharedPool() {
  const connectionString = databaseUrl()
  if (!connectionString) throw new Error('database is not configured')
  pool ??= new pg.Pool({ connectionString, max: 5 })
  return pool
}

export function sqlStatements(sql) {
  return String(sql)
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

export async function prepareSchema(db) {
  const files = [SCHEMA_SQL, VISITOR_SQL, LIMITS_SQL, MAIL_VISITORS_SQL]
  for (const sql of files) {
    const statements = sqlStatements(sql)
    for (const statement of statements) {
      await db.query(statement)
    }
  }
}

function ensureSchema(db) {
  // A transaction pooler rejects several commands in one query, so the insert never runs.
  let ready = schemaReady.get(db)
  if (!ready) {
    ready = prepareSchema(db).catch((error) => {
      schemaReady.delete(db)
      throw error
    })
    schemaReady.set(db, ready)
  }
  return ready
}

export async function applyLimitUpdate(client, tags, fn) {
  const state = await readLimitState(client, tags)
  const sentBefore = new Map(state.mailVisitors)
  const result = fn(state)
  await writeLimitState(client, state, tags, sentBefore)
  return result
}

// A window shorter than the default never shortens how long a row is kept, so
// one handler with a short test window cannot sweep rows another still needs.
function keptWindows(windows) {
  const given = windows && typeof windows === 'object' ? windows : {}
  const longer = (value, floor) => Math.max(whole(value), floor)
  return {
    hitWindowMs: longer(given.hitWindowMs, RATE_WINDOW_MS),
    quotaWindowMs: longer(given.quotaWindowMs, QUOTA_WINDOW_MS),
    mailGapMs: longer(given.mailGapMs, MAIL_VISITOR_GAP_MS),
  }
}

export async function sweepLimitRows(db, now, windows) {
  const clock = limitClock(now)
  const spans = keptWindows(windows)
  await db.query(DELETE_STALE_HITS_SQL, [clock - spans.hitWindowMs - SWEEP_MARGIN_MS])
  await db.query(DELETE_STALE_QUOTAS_SQL, [clock - spans.quotaWindowMs - SWEEP_MARGIN_MS])
  await db.query(DELETE_STALE_MAIL_VISITORS_SQL, [clock - spans.mailGapMs - SWEEP_MARGIN_MS])
}

function limitClock(now) {
  if (now == null) return Date.now()
  const value = Number(now)
  if (!Number.isFinite(value)) return Date.now()
  return value
}

async function readLimitState(client, tags) {
  const keys = validTags(tags)
  const hits = new Map()
  const visitors = new Map()
  const mailVisitors = new Map()
  if (keys.length) {
    const hitRows = await client.query(
      'select tag, start_ms, count from limit_hits where tag = any($1::text[])',
      [keys],
    )
    for (const row of hitRows.rows) {
      if (!isTag(row.tag)) continue
      hits.set(row.tag, hitState({ start: row.start_ms, count: row.count }))
    }
    const quotaRows = await client.query(
      'select tag, questions, features, reviews, start_ms from limit_quotas where tag = any($1::text[])',
      [keys],
    )
    for (const row of quotaRows.rows) {
      if (!isTag(row.tag)) continue
      visitors.set(row.tag, quotaState({
        questions: row.questions,
        features: row.features,
        reviews: row.reviews,
        start: row.start_ms,
      }))
    }
    const sentRows = await client.query(
      'select tag, sent_ms from limit_mail_visitors where tag = any($1::text[])',
      [keys],
    )
    for (const row of sentRows.rows) {
      if (!isTag(row.tag)) continue
      mailVisitors.set(row.tag, whole(row.sent_ms))
    }
  }
  const mailRows = await client.query('select start_ms, count from limit_mail where id = 1')
  const mailRow = mailRows.rows[0]
  const mail = mailRow
    ? mailState({ start: mailRow.start_ms, count: mailRow.count })
    : mailState(null)
  return { hits, visitors, mail, mailVisitors }
}

async function writeLimitState(client, state, tags, sentBefore = new Map()) {
  const sentNow = state.mailVisitors instanceof Map ? state.mailVisitors : new Map()
  for (const tag of validTags(tags)) {
    if (state.hits.has(tag)) {
      const hit = hitState(state.hits.get(tag))
      await client.query(
        'insert into limit_hits (tag, start_ms, count) values ($1, $2, $3) on conflict (tag) do update set start_ms = excluded.start_ms, count = excluded.count',
        [tag, hit.start, hit.count],
      )
    } else {
      await client.query('delete from limit_hits where tag = $1', [tag])
    }
    if (state.visitors.has(tag)) {
      const quota = quotaState(state.visitors.get(tag))
      await client.query(
        'insert into limit_quotas (tag, questions, features, reviews, start_ms) values ($1, $2, $3, $4, $5) on conflict (tag) do update set questions = excluded.questions, features = excluded.features, reviews = excluded.reviews, start_ms = excluded.start_ms',
        [tag, quota.questions, quota.features, quota.reviews, quota.start],
      )
    } else {
      await client.query('delete from limit_quotas where tag = $1', [tag])
    }
    // Only a question that takes or gives back an alert writes this row.
    const sent = sentNow.has(tag) ? whole(sentNow.get(tag)) : null
    const was = sentBefore.has(tag) ? sentBefore.get(tag) : null
    if (sent === was) continue
    if (sent == null) {
      await client.query('delete from limit_mail_visitors where tag = $1', [tag])
    } else {
      await client.query(
        'insert into limit_mail_visitors (tag, sent_ms) values ($1, $2) on conflict (tag) do update set sent_ms = excluded.sent_ms',
        [tag, sent],
      )
    }
  }
  const mail = mailState(state.mail)
  await client.query(
    'insert into limit_mail (id, start_ms, count) values (1, $1, $2) on conflict (id) do update set start_ms = excluded.start_ms, count = excluded.count',
    [mail.start, mail.count],
  )
}

function validTags(tags) {
  const list = Array.isArray(tags) ? tags : tags == null ? [] : [tags]
  const out = []
  for (const tag of list) {
    if (!isTag(tag) || out.includes(tag)) continue
    out.push(tag)
  }
  return out
}

function readData(dataPath) {
  if (!dataPath || !fs.existsSync(dataPath)) return emptyData()
  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad data')
  return {
    questions: asList(data.questions),
    features: asList(data.features),
    reviews: asList(data.reviews),
    hits: asRecord(data.hits),
    visitors: asRecord(data.visitors),
    mail: mailState(data.mail),
    mailVisitors: asRecord(data.mailVisitors),
  }
}

function writeData(dataPath, data) {
  const limits = storedLimits(data)
  const stored = {
    questions: data.questions.map(publicRow),
    features: data.features.map(publicRow),
    reviews: data.reviews.map(publicRow),
    hits: limits.hits,
    visitors: limits.visitors,
    mail: limits.mail,
    mailVisitors: limits.mailVisitors,
  }
  fs.mkdirSync(path.dirname(dataPath), { recursive: true })
  const tmp = dataPath + '.' + String(process.pid) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(stored, null, 2) + '\n')
  fs.renameSync(tmp, dataPath)
}

function emptyData() {
  return {
    questions: [],
    features: [],
    reviews: [],
    hits: {},
    visitors: {},
    mail: mailState(null),
    mailVisitors: {},
  }
}

function asList(value) {
  if (!Array.isArray(value)) throw new Error('bad list')
  return value
}

function asRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value
}

function publicRow(row) {
  return {
    id: row.id,
    name: row.name,
    text: row.text,
    at: row.at,
  }
}

function readCap(listMax) {
  const value = listMax && typeof listMax === 'object' ? listMax.listMax : listMax
  return normalizeCap(value)
}

function readPersonal(options) {
  if (!options || typeof options !== 'object' || !Object.prototype.hasOwnProperty.call(options, 'visitorMax')) return DEFAULT_PERSONAL
  return normalizeCap(options.visitorMax)
}

function readMaxAge(options) {
  if (!options || typeof options !== 'object' || !Object.prototype.hasOwnProperty.call(options, 'noteMaxAgeMs')) {
    return NOTE_MAX_AGE_MS
  }
  const value = Math.floor(Number(options.noteMaxAgeMs))
  if (!Number.isFinite(value) || value < 1) return NOTE_MAX_AGE_MS
  return value
}

function readFullAge(options, maxAge) {
  if (!options || typeof options !== 'object' || !Object.prototype.hasOwnProperty.call(options, 'fullNoteMaxAgeMs')) {
    return Math.min(FULL_NOTE_MAX_AGE_MS, maxAge)
  }
  const value = Math.floor(Number(options.fullNoteMaxAgeMs))
  if (!Number.isFinite(value) || value < 1) return Math.min(FULL_NOTE_MAX_AGE_MS, maxAge)
  return Math.min(value, maxAge)
}

function readNow(options) {
  if (!options || typeof options !== 'object' || !Object.prototype.hasOwnProperty.call(options, 'now')) {
    return Date.now()
  }
  const value = Number(options.now)
  if (!Number.isFinite(value)) return Date.now()
  return value
}

async function countRows(client, sql, params) {
  const result = await client.query(sql, params)
  const value = result && result.rows && result.rows[0] ? result.rows[0].n : 0
  return whole(value)
}

function whole(value) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n) || n < 0) return 0
  return n
}

function toReview(row) {
  return {
    id: row.id,
    name: row.name,
    text: row.text,
    at: asIso(row.created_at),
  }
}

function asIso(value) {
  if (value instanceof Date) return value.toISOString()
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString()
}

function normalizeCap(listMax) {
  const cap = Math.floor(Number(listMax))
  if (!Number.isFinite(cap) || cap < 1) return 1
  return cap
}

function clampLimit(limit) {
  const number = Number(limit)
  if (!Number.isFinite(number) || number < 1) return 1
  if (number > 100) return 100
  return Math.floor(number)
}

function readTagSecret() {
  const set = process.env.VISITOR_TAG_SECRET
  if (typeof set !== 'string') return ''
  return set
}

function resolveTagKey(secret) {
  const picked = secret === undefined ? readTagSecret() : secret
  if (typeof picked !== 'string') return ''
  const key = picked.trim()
  if (!key || key === KNOWN_TAG_KEY || key.length < TAG_SECRET_MIN) return ''
  return key
}

function secretFrom(options) {
  if (!options || typeof options !== 'object') return undefined
  if (!Object.prototype.hasOwnProperty.call(options, 'tagSecret')) return undefined
  return options.tagSecret
}

export function hitRowRefused(row, now, windowMs, maxHits) {
  if (!row || typeof row !== 'object') return false
  const start = whole(row.start_ms != null ? row.start_ms : row.start)
  const count = whole(row.count)
  const max = whole(maxHits)
  if (max < 1) return false
  if (Number(now) - start >= whole(windowMs)) return false
  return count >= max
}

export function quotaRowRefused(row, kind, visitorMax, now, windowMs) {
  if (!row || typeof row !== 'object') return false
  if (!KINDS.has(kind)) return false
  const max = whole(visitorMax)
  if (max < 1) return false
  if (now != null && quotaExpired(row.start_ms != null ? row.start_ms : row.start, now, windowMs)) return false
  return whole(row[kind]) >= max
}

export async function refusedHit(client, tag, now, windowMs, maxHits) {
  if (!isTag(tag)) return false
  const result = await client.query(HIT_ROW_SQL, [tag])
  const row = result && result.rows ? result.rows[0] : undefined
  return hitRowRefused(row, now, windowMs, maxHits)
}

export function quotaExpired(start, now, windowMs) {
  const span = windowMs == null ? QUOTA_WINDOW_MS : whole(windowMs)
  return Number(now) - whole(start) >= span
}

export async function refusedQuota(client, tag, kind, visitorMax, now, windowMs) {
  if (!isTag(tag)) return false
  const result = await client.query(QUOTA_ROW_SQL, [tag])
  const row = result && result.rows ? result.rows[0] : undefined
  return quotaRowRefused(row, kind, visitorMax, now, windowMs)
}

function isTag(value) {
  return typeof value === 'string' && TAG_KEY.test(value)
}

function olderThan(at, cutoffMs) {
  const time = Date.parse(at)
  if (!Number.isFinite(time)) return false
  return time < cutoffMs
}

function hitState(value) {
  const row = value && typeof value === 'object' ? value : {}
  return { start: whole(row.start), count: whole(row.count) }
}

function quotaState(value) {
  const row = value && typeof value === 'object' ? value : {}
  return {
    questions: whole(row.questions),
    features: whole(row.features),
    reviews: whole(row.reviews),
    start: whole(row.start),
  }
}

function mailState(value) {
  const row = value && typeof value === 'object' ? value : {}
  const start = row.start == null ? null : whole(row.start)
  return { start, count: whole(row.count) }
}

function mapsFrom(data) {
  return {
    hits: recordToMap(data.hits, hitState),
    visitors: recordToMap(data.visitors, quotaState),
    mail: mailState(data.mail),
    mailVisitors: recordToSent(data.mailVisitors),
  }
}

function recordToSent(record) {
  const map = new Map()
  if (record instanceof Map) {
    for (const [key, value] of record) {
      if (isTag(key)) map.set(key, whole(value))
    }
    return map
  }
  const source = asRecord(record)
  for (const key of Object.keys(source)) {
    if (!isTag(key)) continue
    const value = Number(source[key])
    if (!Number.isFinite(value)) continue
    map.set(key, whole(value))
  }
  return map
}

function sentToRecord(map) {
  const out = {}
  for (const [key, value] of recordToSent(map)) out[key] = value
  return out
}

function recordToMap(record, shape) {
  const map = new Map()
  const source = asRecord(record)
  for (const key of Object.keys(source)) {
    if (!isTag(key)) continue
    const value = source[key]
    if (!value || typeof value !== 'object') continue
    map.set(key, shape(value))
  }
  return map
}

function mapToRecord(map, shape) {
  const out = {}
  if (!map || typeof map.entries !== 'function') return out
  for (const [key, value] of map) {
    if (!isTag(key) || !value || typeof value !== 'object') continue
    out[key] = shape(value)
  }
  return out
}

function storedLimits(data) {
  return {
    hits: data.hits instanceof Map ? mapToRecord(data.hits, hitState) : mapToRecord(recordToMap(data.hits, hitState), hitState),
    visitors: data.visitors instanceof Map ? mapToRecord(data.visitors, quotaState) : mapToRecord(recordToMap(data.visitors, quotaState), quotaState),
    mail: mailState(data.mail),
    mailVisitors: sentToRecord(data.mailVisitors),
  }
}
