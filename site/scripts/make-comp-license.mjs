/**
 * Create a no-charge (comp) active company license in Postgres and print the
 * license key once. Requires DATABASE_URL; never prints DATABASE_URL and never
 * writes the key to any file.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." node scripts/make-comp-license.mjs --name "Stratton" --email you@example.com --seats 3
 *
 * Options:
 *   --name <string>   Company name (required, 1-120 characters)
 *   --email <string>  Owner email (required)
 *   --seats <number>  Max computer seats (optional, default 1, max 4)
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import {
  MAX_COMPANY_SEATS,
  generateLicenseKey,
  hashSecret,
  normalizeLicenseKey,
} from '../license.mjs'
import { postgresClientConfig } from '../store.mjs'

const MAX_NAME_LENGTH = 120
const MAX_EMAIL_LENGTH = 254
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function parseCompLicenseArgs(argv) {
  if (!Array.isArray(argv)) {
    throw new Error('Arguments must be an array.')
  }

  let name
  let email
  let seatsRaw

  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i])
    let flag = token
    let value

    const eqIndex = token.indexOf('=')
    if (token.startsWith('--') && eqIndex !== -1) {
      flag = token.slice(0, eqIndex)
      value = token.slice(eqIndex + 1)
    } else if (token.startsWith('--')) {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${flag}.`)
      }
      value = String(argv[i + 1])
      i += 1
    } else {
      throw new Error(`Unexpected argument: ${token}`)
    }

    if (flag === '--name') {
      name = value
    } else if (flag === '--email') {
      email = value
    } else if (flag === '--seats') {
      seatsRaw = value
    } else {
      throw new Error(`Unknown option: ${flag}`)
    }
  }

  const trimmedName = typeof name === 'string' ? name.trim() : ''
  if (!trimmedName) {
    throw new Error('Company name is required (--name).')
  }
  if (trimmedName.length > MAX_NAME_LENGTH) {
    throw new Error(`Company name must be at most ${MAX_NAME_LENGTH} characters.`)
  }

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!normalizedEmail || normalizedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_SHAPE.test(normalizedEmail)) {
    throw new Error('A valid owner email is required (--email).')
  }

  let seats = 1
  if (seatsRaw !== undefined) {
    const trimmedSeats = String(seatsRaw).trim()
    if (!/^\d+$/.test(trimmedSeats)) {
      throw new Error(`Seats must be a whole number between 1 and ${MAX_COMPANY_SEATS} (--seats).`)
    }
    seats = Number(trimmedSeats)
    if (!Number.isInteger(seats) || seats < 1 || seats > MAX_COMPANY_SEATS) {
      throw new Error(`Seats must be between 1 and ${MAX_COMPANY_SEATS} (--seats).`)
    }
  }

  return { name: trimmedName, email: normalizedEmail, seats }
}

export function buildCompCompanyRecord({ name, email, seats, now = new Date().toISOString() }) {
  const licenseKey = generateLicenseKey()
  const licenseKeyHash = hashSecret(normalizeLicenseKey(licenseKey))
  return {
    licenseKey,
    record: {
      id: `co_${crypto.randomBytes(12).toString('hex')}`,
      name,
      ownerEmail: email,
      licenseKeyHash,
      maxSeats: seats,
      billingStatus: 'active',
      createdAt: now,
    },
  }
}

export async function createCompLicense({
  argv,
  env = process.env,
  createClient = (connectionString) => new pg.Client(postgresClientConfig(connectionString)),
}) {
  const connectionString = typeof env?.DATABASE_URL === 'string' ? env.DATABASE_URL.trim() : ''
  if (!connectionString) {
    throw new Error('DATABASE_URL is required.')
  }

  const parsed = parseCompLicenseArgs(argv)
  const { licenseKey, record } = buildCompCompanyRecord(parsed)
  const client = createClient(connectionString)

  try {
    await client.connect()
    const result = await client.query(
      `insert into companies
        (id, name, owner_email, license_key_hash, owner_token_hash, stripe_customer_id, base_subscription_id, addon_subscription_id, max_seats, billing_status, current_period_end, created_at, updated_at)
       values ($1, $2, $3, $4, null, null, null, null, $5, $6, null, $7, $7)
       returning id, name, owner_email, max_seats, billing_status, created_at`,
      [
        record.id,
        record.name,
        record.ownerEmail,
        record.licenseKeyHash,
        record.maxSeats,
        record.billingStatus,
        record.createdAt,
      ],
    )
    return {
      company: result.rows[0],
      licenseKey,
    }
  } finally {
    await client.end().catch(() => {})
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false
  return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
}

if (isDirectRun()) {
  try {
    const { company, licenseKey } = await createCompLicense({ argv: process.argv.slice(2) })
    console.log(`Company ID:     ${company.id}`)
    console.log(`Company Name:   ${company.name}`)
    console.log(`Owner Email:    ${company.owner_email}`)
    console.log(`Max Seats:      ${company.max_seats}`)
    console.log(`Billing Status: ${company.billing_status}`)
    console.log('')
    console.log(`License Key:    ${licenseKey}`)
    console.log('')
    console.log('WARNING: Save this license key now. Only its hash is stored in the database, so it cannot be recovered later.')
  } catch (error) {
    const code = error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)
      ? ` (${error.code})`
      : ''
    const message = code
      ? `make-comp-license: database error${code}`
      : `make-comp-license: ${error instanceof Error ? error.message : 'failed'}`
    console.error(message)
    process.exit(1)
  }
}
