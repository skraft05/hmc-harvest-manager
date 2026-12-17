/**
 * Apply site/migrations when the host provides a database.
 * Does nothing when that setting is absent. Never prints the connection string.
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const migrationsDir = path.join(root, 'migrations')

function fail(error) {
  const code = error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)
    ? ` (${error.code})`
    : ''
  console.error(`migrate: failed${code}`)
  process.exit(1)
}

const url = process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || ''
const files = (await readdir(migrationsDir).catch(() => []))
  .filter((file) => file.endsWith('.sql'))
  .sort()

if (url === '' || files.length === 0) {
  console.log('migrate: nothing to do')
  process.exit(0)
}

let pg
let postgresClientConfig
try {
  const loaded = await import('pg')
  pg = loaded.default && loaded.default.Client ? loaded.default : loaded
  ;({ postgresClientConfig } = await import('../store.mjs'))
} catch (error) {
  fail(error)
}

const connectionString = process.env.DATABASE_URL_UNPOOLED?.trim()
  || process.env.POSTGRES_URL_NON_POOLING?.trim()
  || url

const client = new pg.Client(postgresClientConfig(connectionString))

try {
  await client.connect()
  await client.query("set lock_timeout = '60s'")
  await client.query('select pg_advisory_lock($1)', [7272741])
  await client.query(
    'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
  )
  const done = new Set((await client.query('select name from schema_migrations')).rows.map((row) => row.name))
  for (const file of files.filter((name) => !done.has(name))) {
    await client.query('begin')
    try {
      await client.query(await readFile(path.join(migrationsDir, file), 'utf8'))
      await client.query('insert into schema_migrations (name) values ($1)', [file])
      await client.query('commit')
      console.log(`migrate: applied ${file}`)
    } catch (error) {
      await client.query('rollback').catch(() => {})
      fail(error)
    }
  }
} catch (error) {
  fail(error)
} finally {
  await client.end().catch(() => {})
}
