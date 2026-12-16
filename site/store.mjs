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
const TRIAL_SIGNUPS_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/005_trial_signups.sql', import.meta.url)), 'utf8')
const COMPANY_LICENSING_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/006_company_licensing.sql', import.meta.url)), 'utf8')
const LICENSE_DELIVERY_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/007_license_delivery.sql', import.meta.url)), 'utf8')
const COMPANY_SYNC_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/008_company_sync.sql', import.meta.url)), 'utf8')
const OWNER_READ_AUDIT_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/009_owner_read_audit.sql', import.meta.url)), 'utf8')
const SIGNUP_CONSENT_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/010_signup_consent.sql', import.meta.url)), 'utf8')
const COMPANY_CONSENT_SQL = fs.readFileSync(fileURLToPath(new URL('./migrations/011_company_consent.sql', import.meta.url)), 'utf8')
const KINDS = new Set(['questions', 'features', 'reviews'])
const LOCKS = { questions: 7272742, features: 7272743, reviews: 7272744 }
const LIMIT_LOCK = 7272745
const MAX_COMPANY_SEATS = 4
const BILLING_STATUSES = new Set(['trialing', 'active', 'past_due', 'canceled'])
const ACTIVE_BILLING = new Set(['trialing', 'active'])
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
export const SELECT_COMPANY_FOR_UPDATE_SQL = 'select * from companies where license_key_hash = $1 for update'
export const SELECT_ACTIVE_SEAT_FOR_MACHINE_SQL = "select * from company_seats where company_id = $1 and machine_fingerprint_hash = $2 and status = 'active' limit 1"
export const COUNT_ACTIVE_SEATS_SQL = "select count(*)::int as n from company_seats where company_id = $1 and status = 'active'"
export const INSERT_COMPANY_SEAT_SQL = `insert into company_seats
  (id, company_id, machine_fingerprint_hash, machine_code, station_label, status, seat_token_hash, activated_at, last_seen_at, lease_expires_at)
  values ($1, $2, $3, $4, $5, 'active', $6, $7, $7, $8)
  returning *`
export const REACTIVATE_COMPANY_SEAT_SQL = `update company_seats
  set seat_token_hash = $2,
      machine_code = $3,
      station_label = case when $4 <> '' then $4 else station_label end,
      last_seen_at = $5,
      lease_expires_at = $6
  where id = $1
  returning *`
export const ENSURE_COMPANY_SYNC_STATE_SQL = 'insert into company_sync_state (company_id, last_seq, workspace_version, updated_at) values ($1, 0, 0, $2) on conflict (company_id) do nothing'
export const SELECT_COMPANY_SYNC_STATE_FOR_UPDATE_SQL = 'select company_id, last_seq, workspace_version, updated_at from company_sync_state where company_id = $1 for update'
export const SELECT_SYNC_OP_SQL = 'select op_id, sync_seq, collection, entity_id from sync_ops where company_id = $1 and op_id = $2'
export const SELECT_SYNC_ENTITY_SQL = 'select company_id, collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at from sync_entities where company_id = $1 and collection = $2 and entity_id = $3'
export const UPSERT_SYNC_ENTITY_SQL = `insert into sync_entities
  (company_id, collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at)
  values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
  on conflict (company_id, collection, entity_id)
  do update set
    version = excluded.version,
    sync_seq = excluded.sync_seq,
    payload = excluded.payload,
    updated_at = excluded.updated_at,
    updated_by_seat_id = excluded.updated_by_seat_id,
    deleted_at = excluded.deleted_at
  returning company_id, collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at`
export const INSERT_SYNC_OP_SQL = 'insert into sync_ops (company_id, op_id, seat_id, collection, entity_id, sync_seq, applied_at) values ($1, $2, $3, $4, $5, $6, $7)'
export const UPDATE_COMPANY_SYNC_STATE_SQL = 'update company_sync_state set last_seq = $2, workspace_version = $3, updated_at = $4 where company_id = $1'
export const PULL_SYNC_ENTITIES_SQL = 'select company_id, collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at from sync_entities where company_id = $1 and sync_seq > $2 order by sync_seq asc limit $3'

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

export async function activateCompanySeatTx(client, {
  licenseKeyHash,
  seatId,
  machineFingerprintHash,
  machineCode,
  stationLabel,
  seatTokenHash,
  now,
  leaseExpiresAt,
}) {
  const when = now || new Date().toISOString()
  const label = typeof stationLabel === 'string' ? stationLabel.trim() : ''
  await client.query('begin')
  try {
    const companyRes = await client.query(SELECT_COMPANY_FOR_UPDATE_SQL, [licenseKeyHash])
    const companyRow = companyRes.rows && companyRes.rows[0]
    if (!companyRow) {
      await client.query('commit')
      return { ok: false, reason: 'not_found' }
    }
    const company = toCompany(companyRow)
    if (!ACTIVE_BILLING.has(company.billing_status)) {
      await client.query('commit')
      return { ok: false, reason: 'billing_inactive', company }
    }
    const existingRes = await client.query(SELECT_ACTIVE_SEAT_FOR_MACHINE_SQL, [company.id, machineFingerprintHash])
    const existingRow = existingRes.rows && existingRes.rows[0]
    const activeCount = await countRows(client, COUNT_ACTIVE_SEATS_SQL, [company.id])
    if (existingRow) {
      const updatedRes = await client.query(REACTIVATE_COMPANY_SEAT_SQL, [
        existingRow.id,
        seatTokenHash,
        machineCode,
        label,
        when,
        leaseExpiresAt,
      ])
      await client.query('commit')
      return {
        ok: true,
        reactivated: true,
        company,
        seat: toCompanySeat(updatedRes.rows[0]),
        activeSeats: activeCount,
      }
    }
    if (activeCount >= company.max_seats) {
      await client.query('commit')
      return {
        ok: false,
        reason: 'seat_limit',
        company,
        activeSeats: activeCount,
        maxSeats: company.max_seats,
      }
    }
    const insertedRes = await client.query(INSERT_COMPANY_SEAT_SQL, [
      seatId,
      company.id,
      machineFingerprintHash,
      machineCode,
      label,
      seatTokenHash,
      when,
      leaseExpiresAt,
    ])
    await client.query('commit')
    return {
      ok: true,
      reactivated: false,
      company,
      seat: toCompanySeat(insertedRes.rows[0]),
      activeSeats: activeCount + 1,
    }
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
    createTrialSignup(row) {
      return lock(async () => {
        const data = load()
        const saved = {
          id: row.id,
          full_name: row.fullName,
          company_name: row.companyName,
          address: row.address,
          email: row.email,
          phone: row.phone,
          platform: row.platform,
          plan: row.plan,
          skip_trial: Boolean(row.skipTrial),
          consent_version: row.consentVersion || null,
          consent_accepted_at: row.consentAcceptedAt || null,
          status: 'pending',
          stripe_session_id: null,
          stripe_customer_id: null,
          stripe_subscription_id: null,
          stripe_schedule_id: null,
          download_token: null,
          owner_notified_at: null,
          verified_at: null,
          download_count: 0,
          last_downloaded_at: null,
          created_at: row.createdAt || new Date().toISOString(),
        }
        data.trialSignups.push(saved)
        writeData(dataPath, data)
        return toTrialSignup(saved)
      })
    },
    attachTrialSession(id, stripeSessionId) {
      return lock(async () => {
        const data = load()
        const row = data.trialSignups.find((item) => item.id === id)
        if (!row) return null
        row.stripe_session_id = stripeSessionId
        writeData(dataPath, data)
        return toTrialSignup(row)
      })
    },
    attachTrialSchedule(id, stripeScheduleId) {
      return lock(async () => {
        const data = load()
        const row = data.trialSignups.find((item) => item.id === id)
        if (!row) return null
        if (!row.stripe_schedule_id) row.stripe_schedule_id = stripeScheduleId
        writeData(dataPath, data)
        return toTrialSignup(row)
      })
    },
    getTrialBySessionId(stripeSessionId) {
      return lock(async () => {
        const data = load()
        const row = data.trialSignups.find((item) => item.stripe_session_id === stripeSessionId)
        return row ? toTrialSignup(row) : null
      })
    },
    getTrialById(id) {
      return lock(async () => {
        const data = load()
        const row = data.trialSignups.find((item) => item.id === id)
        return row ? toTrialSignup(row) : null
      })
    },
    verifyTrialSignup({ id, stripeSessionId, stripeCustomerId, stripeSubscriptionId, downloadToken, verifiedAt }) {
      return lock(async () => {
        const data = load()
        const row = data.trialSignups.find((item) => (id && item.id === id) || (stripeSessionId && item.stripe_session_id === stripeSessionId))
        if (!row) return null
        row.status = 'verified'
        if (stripeSessionId && !row.stripe_session_id) row.stripe_session_id = stripeSessionId
        if (stripeCustomerId) row.stripe_customer_id = stripeCustomerId
        if (stripeSubscriptionId) row.stripe_subscription_id = stripeSubscriptionId
        if (!row.download_token) row.download_token = downloadToken
        if (!row.verified_at) row.verified_at = verifiedAt || new Date().toISOString()
        writeData(dataPath, data)
        return toTrialSignup(row)
      })
    },
    markTrialOwnerNotified(id, notifiedAt) {
      return lock(async () => {
        const data = load()
        const row = data.trialSignups.find((item) => item.id === id)
        if (!row || row.owner_notified_at) return false
        row.owner_notified_at = notifiedAt || new Date().toISOString()
        writeData(dataPath, data)
        return true
      })
    },
    recordTrialDownload(downloadToken, downloadedAt) {
      return lock(async () => {
        const data = load()
        const row = data.trialSignups.find((item) => item.status === 'verified' && item.download_token === downloadToken)
        if (!row) return null
        row.download_count = whole(row.download_count) + 1
        row.last_downloaded_at = downloadedAt || new Date().toISOString()
        writeData(dataPath, data)
        return toTrialSignup(row)
      })
    },
    listTrialSignups() {
      return lock(async () => {
        const data = load()
        return [...data.trialSignups]
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
          .map(toTrialSignup)
      })
    },
    createCompany(row) {
      return lock(async () => {
        const data = load()
        const now = row.createdAt || new Date().toISOString()
        const saved = {
          id: row.id,
          name: row.name,
          owner_email: row.ownerEmail,
          license_key_hash: row.licenseKeyHash,
          owner_token_hash: row.ownerTokenHash || null,
          stripe_customer_id: row.stripeCustomerId || null,
          base_subscription_id: row.baseSubscriptionId || null,
          addon_subscription_id: row.addonSubscriptionId || null,
          max_seats: clampCompanySeats(row.maxSeats),
          billing_status: validBillingStatus(row.billingStatus, 'trialing'),
          current_period_end: row.currentPeriodEnd || null,
          credentials_emailed_at: null,
          consent_version: row.consentVersion || null,
          consent_accepted_at: row.consentAcceptedAt || null,
          created_at: now,
          updated_at: now,
        }
        data.companies.push(saved)
        writeData(dataPath, data)
        return toCompany(saved)
      })
    },
    recordCompanyConsent({ companyId, consentVersion, acceptedAt }) {
      return lock(async () => {
        const data = load()
        const row = data.companies.find((item) => item.id === companyId)
        if (!row) return null
        const when = acceptedAt || new Date().toISOString()
        row.consent_version = consentVersion
        row.consent_accepted_at = when
        row.updated_at = when
        writeData(dataPath, data)
        return toCompany(row)
      })
    },
    markCompanyCredentialsEmailed(id, emailedAt) {
      return lock(async () => {
        const data = load()
        const row = data.companies.find((item) => item.id === id)
        if (!row || row.credentials_emailed_at) return false
        row.credentials_emailed_at = emailedAt || new Date().toISOString()
        writeData(dataPath, data)
        return true
      })
    },
    getCompanyById(id) {
      return lock(async () => {
        const row = load().companies.find((item) => item.id === id)
        return row ? toCompany(row) : null
      })
    },
    getCompanyByLicenseKeyHash(licenseKeyHash) {
      return lock(async () => {
        const row = load().companies.find((item) => item.license_key_hash === licenseKeyHash)
        return row ? toCompany(row) : null
      })
    },
    getCompanyByOwnerTokenHash(ownerTokenHash) {
      return lock(async () => {
        const row = load().companies.find((item) => item.owner_token_hash && item.owner_token_hash === ownerTokenHash)
        return row ? toCompany(row) : null
      })
    },
    getCompanyByStripeCustomerId(stripeCustomerId) {
      return lock(async () => {
        const row = load().companies.find((item) => item.stripe_customer_id && item.stripe_customer_id === stripeCustomerId)
        return row ? toCompany(row) : null
      })
    },
    getCompanyBySubscriptionId(subscriptionId) {
      return lock(async () => {
        const row = load().companies.find(
          (item) => (item.base_subscription_id && item.base_subscription_id === subscriptionId)
            || (item.addon_subscription_id && item.addon_subscription_id === subscriptionId),
        )
        return row ? toCompany(row) : null
      })
    },
    updateCompanyBilling(patch) {
      return lock(async () => {
        const data = load()
        const row = data.companies.find(
          (item) => (patch.id && item.id === patch.id)
            || (patch.stripeCustomerId && item.stripe_customer_id === patch.stripeCustomerId),
        )
        if (!row) return null
        if (patch.stripeCustomerId !== undefined) row.stripe_customer_id = patch.stripeCustomerId || null
        if (patch.baseSubscriptionId !== undefined) row.base_subscription_id = patch.baseSubscriptionId || null
        if (patch.addonSubscriptionId !== undefined) row.addon_subscription_id = patch.addonSubscriptionId || null
        if (patch.maxSeats !== undefined) row.max_seats = clampCompanySeats(patch.maxSeats)
        if (patch.billingStatus !== undefined) row.billing_status = validBillingStatus(patch.billingStatus, row.billing_status)
        if (patch.currentPeriodEnd !== undefined) row.current_period_end = patch.currentPeriodEnd || null
        row.updated_at = patch.updatedAt || new Date().toISOString()
        writeData(dataPath, data)
        return toCompany(row)
      })
    },
    activateCompanySeat({
      licenseKeyHash,
      seatId,
      machineFingerprintHash,
      machineCode,
      stationLabel,
      seatTokenHash,
      now,
      leaseExpiresAt,
    }) {
      return lock(async () => {
        const data = load()
        const when = now || new Date().toISOString()
        const label = typeof stationLabel === 'string' ? stationLabel.trim() : ''
        const companyRow = data.companies.find((item) => item.license_key_hash === licenseKeyHash)
        if (!companyRow) return { ok: false, reason: 'not_found' }
        const company = toCompany(companyRow)
        if (!ACTIVE_BILLING.has(company.billing_status)) {
          return { ok: false, reason: 'billing_inactive', company }
        }
        const activeSeats = data.companySeats.filter((s) => s.company_id === company.id && s.status === 'active')
        const existing = activeSeats.find((s) => s.machine_fingerprint_hash === machineFingerprintHash)
        if (existing) {
          existing.seat_token_hash = seatTokenHash
          existing.machine_code = machineCode
          if (label) existing.station_label = label
          existing.last_seen_at = when
          existing.lease_expires_at = leaseExpiresAt
          writeData(dataPath, data)
          return {
            ok: true,
            reactivated: true,
            company,
            seat: toCompanySeat(existing),
            activeSeats: activeSeats.length,
          }
        }
        if (activeSeats.length >= company.max_seats) {
          return {
            ok: false,
            reason: 'seat_limit',
            company,
            activeSeats: activeSeats.length,
            maxSeats: company.max_seats,
          }
        }
        const saved = {
          id: seatId,
          company_id: company.id,
          machine_fingerprint_hash: machineFingerprintHash,
          machine_code: machineCode,
          station_label: label,
          status: 'active',
          seat_token_hash: seatTokenHash,
          activated_at: when,
          last_seen_at: when,
          lease_expires_at: leaseExpiresAt,
          revoked_at: null,
        }
        data.companySeats.push(saved)
        writeData(dataPath, data)
        return {
          ok: true,
          reactivated: false,
          company,
          seat: toCompanySeat(saved),
          activeSeats: activeSeats.length + 1,
        }
      })
    },
    refreshCompanySeat({ seatTokenHash, machineFingerprintHash, now, leaseExpiresAt }) {
      return lock(async () => {
        const data = load()
        const when = now || new Date().toISOString()
        const seat = data.companySeats.find((s) => s.seat_token_hash === seatTokenHash)
        if (!seat) return { ok: false, reason: 'not_found' }
        if (seat.status !== 'active') return { ok: false, reason: 'revoked', seat: toCompanySeat(seat) }
        if (seat.machine_fingerprint_hash !== machineFingerprintHash) {
          return { ok: false, reason: 'machine_mismatch' }
        }
        const companyRow = data.companies.find((c) => c.id === seat.company_id)
        if (!companyRow) return { ok: false, reason: 'not_found' }
        const company = toCompany(companyRow)
        if (!ACTIVE_BILLING.has(company.billing_status)) {
          return { ok: false, reason: 'billing_inactive', company, seat: toCompanySeat(seat) }
        }
        seat.last_seen_at = when
        seat.lease_expires_at = leaseExpiresAt
        writeData(dataPath, data)
        return { ok: true, company, seat: toCompanySeat(seat) }
      })
    },
    deactivateCompanySeat({ seatTokenHash, machineFingerprintHash, now }) {
      return lock(async () => {
        const data = load()
        const when = now || new Date().toISOString()
        const seat = data.companySeats.find((s) => s.seat_token_hash === seatTokenHash)
        if (!seat) return { ok: false, reason: 'not_found' }
        if (seat.machine_fingerprint_hash !== machineFingerprintHash) {
          return { ok: false, reason: 'machine_mismatch' }
        }
        if (seat.status === 'revoked') {
          return { ok: true, alreadyRevoked: true, seat: toCompanySeat(seat) }
        }
        seat.status = 'revoked'
        seat.revoked_at = when
        seat.last_seen_at = when
        writeData(dataPath, data)
        return { ok: true, alreadyRevoked: false, seat: toCompanySeat(seat) }
      })
    },
    listCompanySeats(companyId) {
      return lock(async () => {
        const data = load()
        return data.companySeats
          .filter((s) => s.company_id === companyId)
          .sort((a, b) => Date.parse(b.activated_at) - Date.parse(a.activated_at))
          .map(toCompanySeat)
      })
    },
    revokeCompanySeatByOwner({ companyId, seatId, machineCode, now }) {
      return lock(async () => {
        const data = load()
        const when = now || new Date().toISOString()
        const seat = data.companySeats.find(
          (s) => s.company_id === companyId
            && s.status === 'active'
            && ((seatId && s.id === seatId) || (machineCode && s.machine_code === machineCode)),
        )
        if (!seat) return { ok: false, reason: 'not_found' }
        seat.status = 'revoked'
        seat.revoked_at = when
        writeData(dataPath, data)
        return { ok: true, seat: toCompanySeat(seat) }
      })
    },
    authenticateSyncSeat({ seatTokenHash, now }) {
      return lock(async () => {
        const data = load()
        const when = now || new Date().toISOString()
        const seat = data.companySeats.find((s) => s.seat_token_hash === seatTokenHash)
        if (!seat) return { ok: false, reason: 'not_found' }
        if (seat.status !== 'active') return { ok: false, reason: 'revoked', seat: toCompanySeat(seat) }
        const companyRow = data.companies.find((c) => c.id === seat.company_id)
        if (!companyRow) return { ok: false, reason: 'not_found' }
        const company = toCompany(companyRow)
        if (!ACTIVE_BILLING.has(company.billing_status)) {
          return { ok: false, reason: 'billing_inactive', company, seat: toCompanySeat(seat) }
        }
        seat.last_seen_at = when
        writeData(dataPath, data)
        return { ok: true, company, seat: toCompanySeat(seat) }
      })
    },
    getCompanySyncStatus(companyId) {
      return lock(async () => {
        const data = load()
        const st = data.syncStates[companyId] || { last_seq: 0, workspace_version: 0 }
        const entityCount = data.syncEntities.filter((e) => e.company_id === companyId && !e.deleted_at).length
        const activeSeats = data.companySeats.filter((s) => s.company_id === companyId && s.status === 'active').length
        return {
          companyId,
          lastSeq: Math.max(0, Number(st.last_seq) || 0),
          workspaceVersion: Math.max(0, Number(st.workspace_version) || 0),
          entityCount,
          activeSeats,
        }
      })
    },
    pushCompanySyncOps({ companyId, seatId, ops, now }) {
      return lock(async () => {
        const data = load()
        const when = now || new Date().toISOString()
        const st = data.syncStates[companyId] || { last_seq: 0, workspace_version: 0, updated_at: when }
        let lastSeq = Math.max(0, Number(st.last_seq) || 0)
        let workspaceVersion = Math.max(0, Number(st.workspace_version) || 0)
        const results = []
        let appliedCount = 0
        let duplicateCount = 0
        let conflictCount = 0

        for (const op of ops) {
          const existingOp = data.syncOps.find((row) => row.company_id === companyId && row.op_id === op.opId)
          if (existingOp) {
            duplicateCount += 1
            results.push({
              opId: op.opId,
              status: 'duplicate',
              collection: op.collection,
              entityId: op.entityId,
              syncSeq: Number(existingOp.sync_seq) || 0,
            })
            continue
          }
          const idx = data.syncEntities.findIndex(
            (row) => row.company_id === companyId && row.collection === op.collection && row.entity_id === op.entityId,
          )
          const existing = idx >= 0 ? data.syncEntities[idx] : null
          const currentVersion = existing ? Number(existing.version) || 0 : 0
          if (
            op.conflictPolicy === 'reject'
            && op.baseVersion != null
            && existing
            && currentVersion !== op.baseVersion
          ) {
            conflictCount += 1
            results.push({
              opId: op.opId,
              status: 'conflict',
              collection: op.collection,
              entityId: op.entityId,
              serverVersion: currentVersion,
              serverSyncSeq: Number(existing.sync_seq) || 0,
              serverPayload: existing.payload,
              serverDeletedAt: existing.deleted_at || null,
            })
            continue
          }
          lastSeq += 1
          if (workspaceVersion < 1) workspaceVersion = 1
          const nextVersion = currentVersion + 1
          const saved = {
            company_id: companyId,
            collection: op.collection,
            entity_id: op.entityId,
            version: nextVersion,
            sync_seq: lastSeq,
            payload: op.payload,
            updated_at: when,
            updated_by_seat_id: seatId,
            deleted_at: op.deleted ? when : null,
          }
          if (idx >= 0) data.syncEntities[idx] = saved
          else data.syncEntities.push(saved)
          data.syncOps.push({
            company_id: companyId,
            op_id: op.opId,
            seat_id: seatId,
            collection: op.collection,
            entity_id: op.entityId,
            sync_seq: lastSeq,
            applied_at: when,
          })
          appliedCount += 1
          results.push({
            opId: op.opId,
            status: 'applied',
            collection: op.collection,
            entityId: op.entityId,
            version: nextVersion,
            syncSeq: lastSeq,
            deletedAt: saved.deleted_at,
          })
        }

        data.syncStates[companyId] = {
          last_seq: lastSeq,
          workspace_version: workspaceVersion,
          updated_at: when,
        }
        writeData(dataPath, data)
        return {
          results,
          appliedCount,
          duplicateCount,
          conflictCount,
          lastSeq,
          workspaceVersion,
        }
      })
    },
    pullCompanySyncEntities({ companyId, sinceSeq, limit }) {
      return lock(async () => {
        const data = load()
        const st = data.syncStates[companyId] || { last_seq: 0, workspace_version: 0 }
        const after = Math.max(0, Math.floor(Number(sinceSeq) || 0))
        const cap = clampSyncLimit(limit)
        const matching = data.syncEntities
          .filter((row) => row.company_id === companyId && Number(row.sync_seq) > after)
          .sort((a, b) => Number(a.sync_seq) - Number(b.sync_seq))
        const page = matching.slice(0, cap).map(toSyncEntity)
        const hasMore = matching.length > cap
        const nextSeq = page.length ? page[page.length - 1].syncSeq : after
        return {
          entities: page,
          nextSeq,
          hasMore,
          lastSeq: Math.max(0, Number(st.last_seq) || 0),
          workspaceVersion: Math.max(0, Number(st.workspace_version) || 0),
        }
      })
    },
    listAllCompanies() {
      return lock(async () => {
        const data = load()
        return data.companies
          .slice()
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
          .map(toCompany)
      })
    },
    listAllCompanySeats() {
      return lock(async () => {
        const data = load()
        return data.companySeats
          .slice()
          .sort((a, b) => Date.parse(b.activated_at) - Date.parse(a.activated_at))
          .map(toCompanySeat)
      })
    },
    listCompanySyncEntities(companyId) {
      return lock(async () => {
        const data = load()
        return data.syncEntities
          .filter((row) => row.company_id === companyId && !row.deleted_at)
          .map(toSyncEntity)
      })
    },
    listAllSyncEntities() {
      return lock(async () => {
        const data = load()
        return data.syncEntities
          .filter((row) => !row.deleted_at)
          .map((row) => ({ companyId: row.company_id, ...toSyncEntity(row) }))
      })
    },
    recordOwnerReadAudit({ id, actor, companyId, endpoint, now }) {
      return lock(async () => {
        const data = load()
        const saved = {
          id: id || crypto.randomBytes(12).toString('hex'),
          actor: String(actor || 'owner').slice(0, 120),
          company_id: String(companyId || '*').slice(0, 120),
          endpoint: String(endpoint || '/api/owner/overview').slice(0, 120),
          created_at: now || new Date().toISOString(),
        }
        data.ownerReadAudits.push(saved)
        if (data.ownerReadAudits.length > 5000) {
          data.ownerReadAudits = data.ownerReadAudits.slice(-5000)
        }
        writeData(dataPath, data)
        return toOwnerReadAudit(saved)
      })
    },
    listOwnerReadAudit(limit = 100) {
      return lock(async () => {
        const data = load()
        const cap = clampLimit(limit)
        return data.ownerReadAudits
          .slice()
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
          .slice(0, cap)
          .map(toOwnerReadAudit)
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
    async createTrialSignup(row) {
      const db = getPool()
      await ensureSchema(db)
      const createdAt = row.createdAt || new Date().toISOString()
      const result = await db.query(
        `insert into trial_signups
          (id, full_name, company_name, address, email, phone, platform, plan, skip_trial, consent_version, consent_accepted_at, status, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', $12)
         returning *`,
        [
          row.id,
          row.fullName,
          row.companyName,
          row.address,
          row.email,
          row.phone,
          row.platform,
          row.plan,
          Boolean(row.skipTrial),
          row.consentVersion || null,
          row.consentAcceptedAt || null,
          createdAt,
        ],
      )
      return result.rows[0] ? toTrialSignup(result.rows[0]) : null
    },
    async attachTrialSession(id, stripeSessionId) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(
        'update trial_signups set stripe_session_id = $2 where id = $1 returning *',
        [id, stripeSessionId],
      )
      return result.rows[0] ? toTrialSignup(result.rows[0]) : null
    },
    async attachTrialSchedule(id, stripeScheduleId) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(
        'update trial_signups set stripe_schedule_id = coalesce(stripe_schedule_id, $2) where id = $1 returning *',
        [id, stripeScheduleId],
      )
      return result.rows[0] ? toTrialSignup(result.rows[0]) : null
    },
    async getTrialBySessionId(stripeSessionId) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(
        'select * from trial_signups where stripe_session_id = $1',
        [stripeSessionId],
      )
      return result.rows[0] ? toTrialSignup(result.rows[0]) : null
    },
    async getTrialById(id) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(
        'select * from trial_signups where id = $1',
        [id],
      )
      return result.rows[0] ? toTrialSignup(result.rows[0]) : null
    },
    async verifyTrialSignup({ id, stripeSessionId, stripeCustomerId, stripeSubscriptionId, downloadToken, verifiedAt }) {
      const db = getPool()
      await ensureSchema(db)
      const when = verifiedAt || new Date().toISOString()
      const result = await db.query(
        `update trial_signups
         set status = 'verified',
             stripe_session_id = coalesce(stripe_session_id, $2),
             stripe_customer_id = coalesce($3, stripe_customer_id),
             stripe_subscription_id = coalesce($4, stripe_subscription_id),
             download_token = coalesce(download_token, $5),
             verified_at = coalesce(verified_at, $6)
         where ($1::text is not null and id = $1)
            or ($2::text is not null and stripe_session_id = $2)
         returning *`,
        [id || null, stripeSessionId || null, stripeCustomerId || null, stripeSubscriptionId || null, downloadToken, when],
      )
      return result.rows[0] ? toTrialSignup(result.rows[0]) : null
    },
    async markTrialOwnerNotified(id, notifiedAt) {
      const db = getPool()
      await ensureSchema(db)
      const when = notifiedAt || new Date().toISOString()
      const result = await db.query(
        'update trial_signups set owner_notified_at = $2 where id = $1 and owner_notified_at is null returning id',
        [id, when],
      )
      return result.rows.length > 0
    },
    async recordTrialDownload(downloadToken, downloadedAt) {
      const db = getPool()
      await ensureSchema(db)
      const when = downloadedAt || new Date().toISOString()
      const result = await db.query(
        `update trial_signups
         set download_count = download_count + 1,
             last_downloaded_at = $2
         where status = 'verified' and download_token = $1
         returning *`,
        [downloadToken, when],
      )
      return result.rows[0] ? toTrialSignup(result.rows[0]) : null
    },
    async listTrialSignups() {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(
        'select * from trial_signups order by created_at desc',
      )
      return result.rows.map(toTrialSignup)
    },
    async createCompany(row) {
      const db = getPool()
      await ensureSchema(db)
      const now = row.createdAt || new Date().toISOString()
      const result = await db.query(
        `insert into companies
          (id, name, owner_email, license_key_hash, owner_token_hash, stripe_customer_id, base_subscription_id, addon_subscription_id, max_seats, billing_status, current_period_end, consent_version, consent_accepted_at, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
         returning *`,
        [
          row.id,
          row.name,
          row.ownerEmail,
          row.licenseKeyHash,
          row.ownerTokenHash || null,
          row.stripeCustomerId || null,
          row.baseSubscriptionId || null,
          row.addonSubscriptionId || null,
          clampCompanySeats(row.maxSeats),
          validBillingStatus(row.billingStatus, 'trialing'),
          row.currentPeriodEnd || null,
          row.consentVersion || null,
          row.consentAcceptedAt || null,
          now,
        ],
      )
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async recordCompanyConsent({ companyId, consentVersion, acceptedAt }) {
      const db = getPool()
      await ensureSchema(db)
      const when = acceptedAt || new Date().toISOString()
      const result = await db.query(
        `update companies
         set consent_version = $2,
             consent_accepted_at = $3,
             updated_at = $3
         where id = $1
         returning *`,
        [companyId, consentVersion, when],
      )
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async markCompanyCredentialsEmailed(id, emailedAt) {
      const db = getPool()
      await ensureSchema(db)
      const when = emailedAt || new Date().toISOString()
      const result = await db.query(
        'update companies set credentials_emailed_at = $2 where id = $1 and credentials_emailed_at is null returning id',
        [id, when],
      )
      return result.rows.length > 0
    },
    async getCompanyById(id) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query('select * from companies where id = $1', [id])
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async getCompanyByLicenseKeyHash(licenseKeyHash) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query('select * from companies where license_key_hash = $1', [licenseKeyHash])
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async getCompanyByOwnerTokenHash(ownerTokenHash) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query('select * from companies where owner_token_hash = $1', [ownerTokenHash])
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async getCompanyByStripeCustomerId(stripeCustomerId) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query('select * from companies where stripe_customer_id = $1', [stripeCustomerId])
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async getCompanyBySubscriptionId(subscriptionId) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(
        'select * from companies where base_subscription_id = $1 or addon_subscription_id = $1 limit 1',
        [subscriptionId],
      )
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async updateCompanyBilling(patch) {
      const db = getPool()
      await ensureSchema(db)
      const hasCustomer = patch.stripeCustomerId !== undefined
      const hasBaseSub = patch.baseSubscriptionId !== undefined
      const hasAddonSub = patch.addonSubscriptionId !== undefined
      const hasMaxSeats = patch.maxSeats !== undefined
      const hasBilling = patch.billingStatus !== undefined
      const hasPeriodEnd = patch.currentPeriodEnd !== undefined
      const updatedAt = patch.updatedAt || new Date().toISOString()
      const params = [
        patch.id || null,
        patch.stripeCustomerId || null,
        hasCustomer,
        hasCustomer ? (patch.stripeCustomerId || null) : null,
        hasBaseSub,
        hasBaseSub ? (patch.baseSubscriptionId || null) : null,
        hasAddonSub,
        hasAddonSub ? (patch.addonSubscriptionId || null) : null,
        hasMaxSeats,
        hasMaxSeats ? clampCompanySeats(patch.maxSeats) : null,
        hasBilling,
        hasBilling ? validBillingStatus(patch.billingStatus, 'active') : null,
        hasPeriodEnd,
        hasPeriodEnd ? (patch.currentPeriodEnd || null) : null,
        updatedAt,
      ]
      if (!patch.id && !patch.stripeCustomerId) return null
      const result = await db.query(
        `update companies
         set stripe_customer_id = case when $3 then $4 else stripe_customer_id end,
             base_subscription_id = case when $5 then $6 else base_subscription_id end,
             addon_subscription_id = case when $7 then $8 else addon_subscription_id end,
             max_seats = case when $9 then $10 else max_seats end,
             billing_status = case when $11 then $12 else billing_status end,
             current_period_end = case when $13 then $14 else current_period_end end,
             updated_at = $15
         where ($1::text is not null and id = $1)
            or ($1::text is null and $2::text is not null and stripe_customer_id = $2)
         returning *`,
        params,
      )
      return result.rows[0] ? toCompany(result.rows[0]) : null
    },
    async activateCompanySeat(params) {
      const db = getPool()
      await ensureSchema(db)
      const client = await db.connect()
      try {
        return await activateCompanySeatTx(client, params)
      } finally {
        client.release()
      }
    },
    async refreshCompanySeat({ seatTokenHash, machineFingerprintHash, now, leaseExpiresAt }) {
      const db = getPool()
      await ensureSchema(db)
      const when = now || new Date().toISOString()
      const seatRes = await db.query('select * from company_seats where seat_token_hash = $1', [seatTokenHash])
      const seatRow = seatRes.rows[0]
      if (!seatRow) return { ok: false, reason: 'not_found' }
      if (seatRow.status !== 'active') return { ok: false, reason: 'revoked', seat: toCompanySeat(seatRow) }
      if (seatRow.machine_fingerprint_hash !== machineFingerprintHash) {
        return { ok: false, reason: 'machine_mismatch' }
      }
      const companyRes = await db.query('select * from companies where id = $1', [seatRow.company_id])
      const companyRow = companyRes.rows[0]
      if (!companyRow) return { ok: false, reason: 'not_found' }
      const company = toCompany(companyRow)
      if (!ACTIVE_BILLING.has(company.billing_status)) {
        return { ok: false, reason: 'billing_inactive', company, seat: toCompanySeat(seatRow) }
      }
      const updated = await db.query(
        'update company_seats set last_seen_at = $2, lease_expires_at = $3 where id = $1 returning *',
        [seatRow.id, when, leaseExpiresAt],
      )
      return { ok: true, company, seat: toCompanySeat(updated.rows[0]) }
    },
    async deactivateCompanySeat({ seatTokenHash, machineFingerprintHash, now }) {
      const db = getPool()
      await ensureSchema(db)
      const when = now || new Date().toISOString()
      const seatRes = await db.query('select * from company_seats where seat_token_hash = $1', [seatTokenHash])
      const seatRow = seatRes.rows[0]
      if (!seatRow) return { ok: false, reason: 'not_found' }
      if (seatRow.machine_fingerprint_hash !== machineFingerprintHash) {
        return { ok: false, reason: 'machine_mismatch' }
      }
      if (seatRow.status === 'revoked') {
        return { ok: true, alreadyRevoked: true, seat: toCompanySeat(seatRow) }
      }
      const updated = await db.query(
        "update company_seats set status = 'revoked', revoked_at = $2, last_seen_at = $2 where id = $1 returning *",
        [seatRow.id, when],
      )
      return { ok: true, alreadyRevoked: false, seat: toCompanySeat(updated.rows[0]) }
    },
    async listCompanySeats(companyId) {
      const db = getPool()
      await ensureSchema(db)
      const result = await db.query(
        'select * from company_seats where company_id = $1 order by activated_at desc',
        [companyId],
      )
      return result.rows.map(toCompanySeat)
    },
    async revokeCompanySeatByOwner({ companyId, seatId, machineCode, now }) {
      const db = getPool()
      await ensureSchema(db)
      const when = now || new Date().toISOString()
      const result = await db.query(
        `update company_seats
         set status = 'revoked', revoked_at = $4
         where company_id = $1
           and status = 'active'
           and (($2::text is not null and id = $2) or ($3::text is not null and machine_code = $3))
         returning *`,
        [companyId, seatId || null, machineCode || null, when],
      )
      if (!result.rows[0]) return { ok: false, reason: 'not_found' }
      return { ok: true, seat: toCompanySeat(result.rows[0]) }
    },
    async authenticateSyncSeat({ seatTokenHash, now }) {
      const db = getPool()
      await ensureSchema(db)
      const when = now || new Date().toISOString()
      const seatRes = await db.query('select * from company_seats where seat_token_hash = $1', [seatTokenHash])
      const seatRow = seatRes.rows[0]
      if (!seatRow) return { ok: false, reason: 'not_found' }
      if (seatRow.status !== 'active') return { ok: false, reason: 'revoked', seat: toCompanySeat(seatRow) }
      const companyRes = await db.query('select * from companies where id = $1', [seatRow.company_id])
      const companyRow = companyRes.rows[0]
      if (!companyRow) return { ok: false, reason: 'not_found' }
      const company = toCompany(companyRow)
      if (!ACTIVE_BILLING.has(company.billing_status)) {
        return { ok: false, reason: 'billing_inactive', company, seat: toCompanySeat(seatRow) }
      }
      const updated = await db.query(
        'update company_seats set last_seen_at = $2 where id = $1 returning *',
        [seatRow.id, when],
      )
      return { ok: true, company, seat: toCompanySeat(updated.rows[0]) }
    },
    async getCompanySyncStatus(companyId) {
      const db = getPool()
      await ensureSchema(db)
      const stRes = await db.query(
        'select last_seq, workspace_version from company_sync_state where company_id = $1',
        [companyId],
      )
      const cntRes = await db.query(
        'select count(*)::int as n from sync_entities where company_id = $1 and deleted_at is null',
        [companyId],
      )
      const seatsRes = await db.query(COUNT_ACTIVE_SEATS_SQL, [companyId])
      const st = stRes.rows[0] || { last_seq: 0, workspace_version: 0 }
      return {
        companyId,
        lastSeq: Math.max(0, Number(st.last_seq) || 0),
        workspaceVersion: Math.max(0, Number(st.workspace_version) || 0),
        entityCount: Number(cntRes.rows[0]?.n) || 0,
        activeSeats: Number(seatsRes.rows[0]?.n) || 0,
      }
    },
    async pushCompanySyncOps({ companyId, seatId, ops, now }) {
      const db = getPool()
      await ensureSchema(db)
      const client = await db.connect()
      try {
        return await pushCompanySyncOpsTx(client, { companyId, seatId, ops, now })
      } finally {
        client.release()
      }
    },
    async pullCompanySyncEntities({ companyId, sinceSeq, limit }) {
      const db = getPool()
      await ensureSchema(db)
      const after = Math.max(0, Math.floor(Number(sinceSeq) || 0))
      const cap = clampSyncLimit(limit)
      const stRes = await db.query(
        'select last_seq, workspace_version from company_sync_state where company_id = $1',
        [companyId],
      )
      const rowsRes = await db.query(PULL_SYNC_ENTITIES_SQL, [companyId, after, cap + 1])
      const hasMore = rowsRes.rows.length > cap
      const page = rowsRes.rows.slice(0, cap).map(toSyncEntity)
      const nextSeq = page.length ? page[page.length - 1].syncSeq : after
      const st = stRes.rows[0] || { last_seq: 0, workspace_version: 0 }
      return {
        entities: page,
        nextSeq,
        hasMore,
        lastSeq: Math.max(0, Number(st.last_seq) || 0),
        workspaceVersion: Math.max(0, Number(st.workspace_version) || 0),
      }
    },
    async listAllCompanies() {
      const db = getPool()
      await ensureSchema(db)
      const res = await db.query('select * from companies order by created_at desc')
      return res.rows.map(toCompany)
    },
    async listAllCompanySeats() {
      const db = getPool()
      await ensureSchema(db)
      const res = await db.query('select * from company_seats order by activated_at desc')
      return res.rows.map(toCompanySeat)
    },
    async listCompanySyncEntities(companyId) {
      const db = getPool()
      await ensureSchema(db)
      const res = await db.query(
        'select company_id, collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at from sync_entities where company_id = $1 and deleted_at is null order by sync_seq asc',
        [companyId],
      )
      return res.rows.map(toSyncEntity)
    },
    async listAllSyncEntities() {
      const db = getPool()
      await ensureSchema(db)
      const res = await db.query(
        'select company_id, collection, entity_id, version, sync_seq, payload, updated_at, updated_by_seat_id, deleted_at from sync_entities where deleted_at is null order by company_id asc, sync_seq asc',
      )
      return res.rows.map((row) => ({ companyId: row.company_id, ...toSyncEntity(row) }))
    },
    async recordOwnerReadAudit({ id, actor, companyId, endpoint, now }) {
      const db = getPool()
      await ensureSchema(db)
      const rowId = id || crypto.randomBytes(12).toString('hex')
      const when = now || new Date().toISOString()
      const res = await db.query(
        'insert into owner_read_audit_log (id, actor, company_id, endpoint, created_at) values ($1, $2, $3, $4, $5) returning id, actor, company_id, endpoint, created_at',
        [rowId, String(actor || 'owner').slice(0, 120), String(companyId || '*').slice(0, 120), String(endpoint || '/api/owner/overview').slice(0, 120), when],
      )
      return toOwnerReadAudit(res.rows[0])
    },
    async listOwnerReadAudit(limit = 100) {
      const db = getPool()
      await ensureSchema(db)
      const cap = clampLimit(limit)
      const res = await db.query(
        'select id, actor, company_id, endpoint, created_at from owner_read_audit_log order by created_at desc limit $1',
        [cap],
      )
      return res.rows.map(toOwnerReadAudit)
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
  const files = [SCHEMA_SQL, VISITOR_SQL, LIMITS_SQL, MAIL_VISITORS_SQL, TRIAL_SIGNUPS_SQL, COMPANY_LICENSING_SQL, LICENSE_DELIVERY_SQL, COMPANY_SYNC_SQL, OWNER_READ_AUDIT_SQL, SIGNUP_CONSENT_SQL, COMPANY_CONSENT_SQL]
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
    trialSignups: Array.isArray(data.trialSignups) ? data.trialSignups : [],
    companies: Array.isArray(data.companies) ? data.companies : [],
    companySeats: Array.isArray(data.companySeats) ? data.companySeats : [],
    syncStates: asRecord(data.syncStates),
    syncEntities: Array.isArray(data.syncEntities) ? data.syncEntities : [],
    syncOps: Array.isArray(data.syncOps) ? data.syncOps : [],
    ownerReadAudits: Array.isArray(data.ownerReadAudits) ? data.ownerReadAudits : [],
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
    trialSignups: Array.isArray(data.trialSignups) ? data.trialSignups : [],
    companies: Array.isArray(data.companies) ? data.companies : [],
    companySeats: Array.isArray(data.companySeats) ? data.companySeats : [],
    syncStates: asRecord(data.syncStates),
    syncEntities: Array.isArray(data.syncEntities) ? data.syncEntities : [],
    syncOps: Array.isArray(data.syncOps) ? data.syncOps : [],
    ownerReadAudits: Array.isArray(data.ownerReadAudits) ? data.ownerReadAudits : [],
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
    trialSignups: [],
    companies: [],
    companySeats: [],
    syncStates: {},
    syncEntities: [],
    syncOps: [],
    ownerReadAudits: [],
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

function toTrialSignup(row) {
  return {
    id: row.id,
    full_name: row.full_name,
    company_name: row.company_name,
    address: row.address,
    email: row.email,
    phone: row.phone,
    platform: row.platform,
    plan: row.plan,
    skip_trial: Boolean(row.skip_trial),
    consent_version: row.consent_version || null,
    consent_accepted_at: row.consent_accepted_at ? asIso(row.consent_accepted_at) : null,
    status: row.status,
    stripe_session_id: row.stripe_session_id || null,
    stripe_customer_id: row.stripe_customer_id || null,
    stripe_subscription_id: row.stripe_subscription_id || null,
    stripe_schedule_id: row.stripe_schedule_id || null,
    download_token: row.download_token || null,
    owner_notified_at: row.owner_notified_at ? asIso(row.owner_notified_at) : null,
    verified_at: row.verified_at ? asIso(row.verified_at) : null,
    download_count: whole(row.download_count),
    last_downloaded_at: row.last_downloaded_at ? asIso(row.last_downloaded_at) : null,
    created_at: asIso(row.created_at),
  }
}

function clampCompanySeats(value) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n) || n < 1) return 1
  if (n > MAX_COMPANY_SEATS) return MAX_COMPANY_SEATS
  return n
}

function validBillingStatus(value, fallback = 'trialing') {
  return typeof value === 'string' && BILLING_STATUSES.has(value) ? value : fallback
}

function toCompany(row) {
  return {
    id: row.id,
    name: row.name,
    owner_email: row.owner_email,
    license_key_hash: row.license_key_hash,
    owner_token_hash: row.owner_token_hash || null,
    stripe_customer_id: row.stripe_customer_id || null,
    base_subscription_id: row.base_subscription_id || null,
    addon_subscription_id: row.addon_subscription_id || null,
    max_seats: clampCompanySeats(row.max_seats),
    billing_status: validBillingStatus(row.billing_status, 'trialing'),
    current_period_end: row.current_period_end ? asIso(row.current_period_end) : null,
    credentials_emailed_at: row.credentials_emailed_at ? asIso(row.credentials_emailed_at) : null,
    consent_version: row.consent_version || null,
    consent_accepted_at: row.consent_accepted_at ? asIso(row.consent_accepted_at) : null,
    created_at: asIso(row.created_at),
    updated_at: row.updated_at ? asIso(row.updated_at) : asIso(row.created_at),
  }
}

function toCompanySeat(row) {
  return {
    id: row.id,
    company_id: row.company_id,
    machine_fingerprint_hash: row.machine_fingerprint_hash,
    machine_code: row.machine_code,
    station_label: row.station_label || '',
    status: row.status === 'revoked' ? 'revoked' : 'active',
    seat_token_hash: row.seat_token_hash,
    activated_at: asIso(row.activated_at),
    last_seen_at: asIso(row.last_seen_at),
    lease_expires_at: asIso(row.lease_expires_at),
    revoked_at: row.revoked_at ? asIso(row.revoked_at) : null,
  }
}

export async function pushCompanySyncOpsTx(client, { companyId, seatId, ops, now }) {
  const when = now || new Date().toISOString()
  await client.query('begin')
  try {
    await client.query(ENSURE_COMPANY_SYNC_STATE_SQL, [companyId, when])
    const stRes = await client.query(SELECT_COMPANY_SYNC_STATE_FOR_UPDATE_SQL, [companyId])
    const stRow = stRes.rows[0] || { last_seq: 0, workspace_version: 0 }
    let lastSeq = Math.max(0, Number(stRow.last_seq) || 0)
    let workspaceVersion = Math.max(0, Number(stRow.workspace_version) || 0)
    const results = []
    let appliedCount = 0
    let duplicateCount = 0
    let conflictCount = 0

    for (const op of ops) {
      const dupRes = await client.query(SELECT_SYNC_OP_SQL, [companyId, op.opId])
      if (dupRes.rows[0]) {
        duplicateCount += 1
        results.push({
          opId: op.opId,
          status: 'duplicate',
          collection: op.collection,
          entityId: op.entityId,
          syncSeq: Number(dupRes.rows[0].sync_seq) || 0,
        })
        continue
      }
      const existingRes = await client.query(SELECT_SYNC_ENTITY_SQL, [companyId, op.collection, op.entityId])
      const existing = existingRes.rows[0] || null
      const currentVersion = existing ? Number(existing.version) || 0 : 0
      if (
        op.conflictPolicy === 'reject'
        && op.baseVersion != null
        && existing
        && currentVersion !== op.baseVersion
      ) {
        conflictCount += 1
        results.push({
          opId: op.opId,
          status: 'conflict',
          collection: op.collection,
          entityId: op.entityId,
          serverVersion: currentVersion,
          serverSyncSeq: Number(existing.sync_seq) || 0,
          serverPayload: existing.payload,
          serverDeletedAt: existing.deleted_at ? asIso(existing.deleted_at) : null,
        })
        continue
      }
      lastSeq += 1
      if (workspaceVersion < 1) workspaceVersion = 1
      const nextVersion = currentVersion + 1
      const deletedAt = op.deleted ? when : null
      const upserted = await client.query(UPSERT_SYNC_ENTITY_SQL, [
        companyId,
        op.collection,
        op.entityId,
        nextVersion,
        lastSeq,
        JSON.stringify(op.payload),
        when,
        seatId,
        deletedAt,
      ])
      await client.query(INSERT_SYNC_OP_SQL, [
        companyId,
        op.opId,
        seatId,
        op.collection,
        op.entityId,
        lastSeq,
        when,
      ])
      appliedCount += 1
      results.push({
        opId: op.opId,
        status: 'applied',
        collection: op.collection,
        entityId: op.entityId,
        version: Number(upserted.rows[0].version) || nextVersion,
        syncSeq: Number(upserted.rows[0].sync_seq) || lastSeq,
        deletedAt: upserted.rows[0].deleted_at ? asIso(upserted.rows[0].deleted_at) : null,
      })
    }

    await client.query(UPDATE_COMPANY_SYNC_STATE_SQL, [companyId, lastSeq, workspaceVersion, when])
    await client.query('commit')
    return {
      results,
      appliedCount,
      duplicateCount,
      conflictCount,
      lastSeq,
      workspaceVersion,
    }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  }
}

function toSyncEntity(row) {
  return {
    collection: row.collection,
    entityId: row.entity_id,
    version: Math.max(1, Number(row.version) || 1),
    syncSeq: Math.max(0, Number(row.sync_seq) || 0),
    payload: row.payload,
    updatedAt: asIso(row.updated_at),
    updatedBySeatId: row.updated_by_seat_id || null,
    deletedAt: row.deleted_at ? asIso(row.deleted_at) : null,
  }
}

function clampSyncLimit(limit) {
  const n = Math.floor(Number(limit))
  if (!Number.isFinite(n) || n < 1) return 200
  if (n > 500) return 500
  return n
}

function toOwnerReadAudit(row) {
  return {
    id: row.id,
    actor: row.actor,
    companyId: row.company_id,
    endpoint: row.endpoint,
    createdAt: asIso(row.created_at),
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
