/**
 * Questions, feature requests, and reviews.
 * Uses Postgres when the host sets the database. Otherwise saves site/data/submissions.json.
 * That file is the local fallback. It stays empty in the repo and out of the host upload.
 * Postgres stores a tag so a later note can replace that visitor's own oldest row.
 * The tag is not the address, and it is not written into the JSON file.
 * Never prints the connection string.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'migrations', '001_submissions.sql'), 'utf8')
const VISITOR_SQL = fs.readFileSync(path.join(ROOT, 'migrations', '002_visitor.sql'), 'utf8')
const KINDS = new Set(['questions', 'features', 'reviews'])
const LOCKS = { questions: 7272742, features: 7272743, reviews: 7272744 }

export const LIST_REVIEWS_SQL = 'select id, name, text, created_at from submissions where kind = $1 order by created_at desc limit $2'
export const INSERT_SQL = 'insert into submissions (id, kind, name, text, created_at, visitor) values ($1, $2, $3, $4, $5, $6)'
export const COUNT_KIND_SQL = 'select count(*)::int as n from submissions where kind = $1'
export const COUNT_OWN_SQL = 'select count(*)::int as n from submissions where kind = $1 and visitor = $2'
export const DELETE_OWN_SQL = 'delete from submissions where id in (select id from submissions where kind = $1 and visitor = $2 order by created_at asc, id asc limit $3)'

let pool
let schemaReady

export function openStore(options = {}) {
  const storage = options.storage || (process.env.DATABASE_URL?.trim() ? 'postgres' : 'file')
  if (storage === 'postgres') return createPostgresStore()
  return createFileStore(options.dataPath)
}

export function decideKeep(total, own, cap, personal) {
  const count = whole(total)
  const mine = whole(own)
  if (count >= cap && mine === 0) return { full: true, drop: 0 }
  if (mine >= personal) return { full: false, drop: mine - personal + 1 }
  if (count >= cap) return { full: false, drop: 1 }
  return { full: false, drop: 0 }
}

export function visitorTag(value) {
  const text = typeof value === 'string' ? value : ''
  return crypto.createHash('sha256').update('simple-harvest-note\0').update(text).digest('hex')
}

export async function addSubmission(client, kind, row, listMax) {
  if (!KINDS.has(kind)) throw new Error('bad kind')
  const cap = readCap(listMax)
  const personal = readPersonal(listMax)
  const tag = visitorTag(row && row.visitor)
  await client.query('begin')
  try {
    await client.query('select pg_advisory_xact_lock($1)', [LOCKS[kind]])
    const total = await countRows(client, COUNT_KIND_SQL, [kind])
    const own = await countRows(client, COUNT_OWN_SQL, [kind, tag])
    const decision = decideKeep(total, own, cap, personal)
    if (decision.full) {
      await client.query('rollback')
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
        const tag = visitorTag(row && row.visitor)
        const data = load()
        const list = data[kind]
        const mine = list.filter((item) => item.tag === tag)
        const decision = decideKeep(list.length, mine.length, cap, personal)
        if (decision.full) return { full: true }
        if (decision.drop > 0) {
          const dropIds = new Set(mine.slice(0, decision.drop).map((item) => item.id))
          data[kind] = list.filter((item) => !dropIds.has(item.id))
        }
        data[kind].push({
          id: row.id,
          name: row.name,
          text: row.text,
          at: row.at,
          tag,
        })
        writeData(dataPath, data)
        return { full: false }
      })
    },
  }
}

function createPostgresStore() {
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
  }
}

function getPool() {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) throw new Error('database is not configured')
  pool ??= new pg.Pool({ connectionString, max: 5 })
  return pool
}

function ensureSchema(db) {
  schemaReady ??= db.query(SCHEMA_SQL).then(() => db.query(VISITOR_SQL)).catch((error) => {
    schemaReady = undefined
    throw error
  })
  return schemaReady
}

function readData(dataPath) {
  if (!dataPath || !fs.existsSync(dataPath)) return emptyData()
  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad data')
  return {
    questions: asList(data.questions),
    features: asList(data.features),
    reviews: asList(data.reviews),
  }
}

function writeData(dataPath, data) {
  const stored = {
    questions: data.questions.map(publicRow),
    features: data.features.map(publicRow),
    reviews: data.reviews.map(publicRow),
  }
  fs.mkdirSync(path.dirname(dataPath), { recursive: true })
  const tmp = dataPath + '.' + String(process.pid) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(stored, null, 2) + '\n')
  fs.renameSync(tmp, dataPath)
}

function emptyData() {
  return { questions: [], features: [], reviews: [] }
}

function asList(value) {
  if (!Array.isArray(value)) throw new Error('bad list')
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
  if (!options || typeof options !== 'object' || !Object.prototype.hasOwnProperty.call(options, 'visitorMax')) return 2
  return normalizeCap(options.visitorMax)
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
