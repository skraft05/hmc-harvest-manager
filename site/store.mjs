/**
 * Questions, feature requests, and reviews.
 * Uses Postgres when the host sets the database. Otherwise saves site/data/submissions.json.
 * Never prints the connection string.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'migrations', '001_submissions.sql'), 'utf8')
const KINDS = new Set(['questions', 'features', 'reviews'])
const LOCKS = { questions: 7272742, features: 7272743, reviews: 7272744 }

export const LIST_REVIEWS_SQL = 'select id, name, text, created_at from submissions where kind = $1 order by created_at desc limit $2'
export const COUNT_KIND_SQL = 'select count(*)::int as n from submissions where kind = $1'
export const INSERT_SQL = 'insert into submissions (id, kind, name, text, created_at) values ($1, $2, $3, $4, $5)'

let pool
let schemaReady

export function openStore(options = {}) {
  const storage = options.storage || (process.env.DATABASE_URL?.trim() ? 'postgres' : 'file')
  if (storage === 'postgres') return createPostgresStore()
  return createFileStore(options.dataPath)
}

export async function addSubmission(client, kind, row, listMax) {
  if (!KINDS.has(kind)) throw new Error('bad kind')
  await client.query('begin')
  try {
    await client.query('select pg_advisory_xact_lock($1)', [LOCKS[kind]])
    const count = await client.query(COUNT_KIND_SQL, [kind])
    if (Number(count.rows[0].n) >= listMax) {
      await client.query('rollback')
      return { full: true }
    }
    await client.query(INSERT_SQL, [row.id, kind, row.name, row.text, row.at])
    await client.query('commit')
    return { full: false }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  }
}

function createFileStore(dataPath) {
  return {
    mode: 'file',
    async listReviews(limit) {
      const data = readData(dataPath)
      return data.reviews.slice(-clampLimit(limit)).reverse().map(publicRow)
    },
    async add(kind, row, listMax) {
      if (!KINDS.has(kind)) throw new Error('bad kind')
      const data = readData(dataPath)
      if (data[kind].length >= listMax) return { full: true }
      data[kind].push(publicRow(row))
      writeData(dataPath, data)
      return { full: false }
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
  schemaReady ??= db.query(SCHEMA_SQL).catch((error) => {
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
  fs.mkdirSync(path.dirname(dataPath), { recursive: true })
  const tmp = dataPath + '.' + String(process.pid) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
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

function clampLimit(limit) {
  const number = Number(limit)
  if (!Number.isFinite(number) || number < 1) return 1
  if (number > 100) return 100
  return Math.floor(number)
}
