/**
 * Simple Harvest marketing site server.
 *
 * Run from the repo root with: node site/server.mjs
 *
 * Storage: questions, feature requests, and reviews go to Postgres when the
 * host provides DATABASE_URL, and to site/data/submissions.json otherwise. The
 * site does not show them back to visitors.
 *
 * Routes: the browser posts to /api/question, /api/feature, and /api/review.
 * A post from another site is refused. The host may call this API with its own
 * Host header, so a post from the public site name is accepted. A request body
 * is limited to 8000 bytes (64000 for /api/report) and a larger one is
 * refused before the rest is read.
 *
 * Visitors: a visitor is identified by a signed cookie (sh_visitor): 128 random
 * bits plus an HMAC of them keyed by VISITOR_TAG_SECRET. Request headers such as
 * x-forwarded-for are not used to pick a visitor. A post without a valid cookie
 * is a new visitor, and the reply sets a cookie once the post passes the
 * limits. Without a usable key the visitor is the socket address. A host that
 * supplies a trusted address can pass it in with the addressOf option.
 *
 * Limits per visitor: five posts in ten minutes, and five of each kind in one
 * hour. Each visitor also holds at most five rows per list (VISITOR_SHARE), and
 * a later note replaces that visitor's own oldest one.
 *
 * Limits for new visitors: a request without a valid cookie counts against a
 * per-source ceiling of five new visitors per minute, ten per hour, and thirty
 * per day, plus global caps across all sources of forty new visitors per hour
 * and one hundred fifty per day. The source is the socket address. A host's web functions have
 * no socket address, so there the source is the forwarded address the host adds
 * (x-vercel-forwarded-for, then the last entry of x-forwarded-for, then
 * x-real-ip; an IPv6 sender is one source per /64). Each source has its own
 * row, so one source cannot use up another source's per-source allowance. A
 * request with no usable address shares one row. A source taken from a
 * forwarding header also counts against a twenty-per-minute backstop, counted
 * only after the source passed its own row. A visitor with a valid signed
 * cookie skips all new-visitor ceilings.
 *
 * Lists: each list holds at most 500 rows, and notes older than thirty days are
 * left out. When a list is full, a new visitor's note replaces the oldest note
 * that is older than seven days. If no note is that old, the new visitor is
 * refused. A note newer than seven days is never dropped for someone else.
 *
 * Visitor tag: the saved tag is a one-way HMAC keyed by VISITOR_TAG_SECRET and
 * the raw address is not stored. A key that is unset, empty, shorter than 32
 * characters, or the known placeholder is not used. With Postgres storage a
 * post is refused (503) until a usable key is set. The local JSON store needs no
 * key. The post limit, kind quota, and question-mail limit are saved with the
 * tag so a restart does not clear them. Old limit rows are swept at most once
 * every ten minutes.
 *
 * Question mail: a saved question is mailed to the address in the
 * QUESTION_ALERT_ADDRESS secret when it is set to a valid address and the mail
 * settings are present. With no address the alert is skipped, the question is
 * still saved, and the log says the alert address is not set. A
 * few emails go out per ten minutes and one visitor gets at most one in that
 * time. A question past either limit is still saved. The visitor waits for the
 * send up to a short limit. If no email went out, the reply says so and the
 * reason is logged without any setting value.
 *
 * Reports: POST /api/report takes a report from the desktop app and emails it
 * to the address in the REPORT_TO_ADDRESS secret, so the app never sees that
 * address. The request needs the X-Simple-Harvest-Client header (a public
 * constant) and an X-Simple-Harvest-Token that matches REPORT_ADDRESS_TOKEN,
 * and must not come from another site. With the token unset or shorter than 32
 * characters every report is refused. The preflight is refused with no CORS
 * headers. The token is built into the desktop app, so anyone who extracts it
 * can send reports. The limits are two per source and six site-wide per hour,
 * and a report can only be emailed to the owner.
 * GET /api/report-address is kept for older app builds and always answers
 * null.
 */
import http from 'node:http'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openStore, VISITOR_SHARE, savedVisitorTag, visitorKey, quotaExpired, NOTE_MAX_AGE_MS, QUOTA_WINDOW_MS, RATE_WINDOW_MS } from './store.mjs'
import { sendQuestionMail, sendReportMail, sendTrialMail, sendLicenseCredentialsMail } from './mail.mjs'
import { buildOwnerOverview, buildCompanyDetail } from './ownerOverview.mjs'
import {
  DAY_MS as LICENSE_DAY_MS,
  DEFAULT_LICENSE_CODE_SECRET,
  MAX_EXTRA_STATIONS,
  buildLeasePayload,
  clampLeaseDays,
  clampSeats,
  derivePublicKeyPem,
  generateLicenseKey,
  generateOwnerToken,
  generateSeatToken,
  hashSecret,
  isValidFingerprintHash,
  isValidMachineCode,
  normalizeLicenseKey,
  signLease,
  verifyDesktopLicenseProof,
  verifyDownloadLease,
} from './license.mjs'
export { verifyDesktopLicenseProof, verifyDownloadLease }

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const ALLOWED = new Set(['.html', '.css', '.js', '.jpg', '.jpeg', '.png', '.svg', '.ico', '.webp', '.mp4', '.vtt', '.xml'])
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
}
const STREAMED = new Set(['.mp4'])
const KINDS = {
  '/question.html': 'questions',
  '/feature.html': 'features',
  '/review.html': 'reviews',
  '/api/question': 'questions',
  '/api/feature': 'features',
  '/api/review': 'reviews',
}
const SAVED = {
  '/question.html': 'Saved. Your question is not shown on this site.',
  '/feature.html': 'Saved. Your request is not shown on this site.',
  '/review.html': 'Saved. Your review is saved for us to read.',
}
const SAVED_NO_MAIL = 'Saved, but the email alert did not go out. Your question is kept, and we may be slower to see it.'
const ERRORS = {
  empty: 'Write a message before sending.',
  name: 'Keep the name under 80 characters.',
  text: 'Keep the message under 2000 characters.',
  large: 'That message is too large.',
  rate: 'Please wait a little while before sending another one.',
  quota: 'You have sent enough of these for now.',
  full: 'That list is full right now.',
  save: 'Could not save that. Try again.',
  bad: 'Could not read that message.',
  origin: 'Could not save that. Try again.',
  timeout: 'That took too long. Try again.',
  unavailable: 'Saving is not available right now. Try again later.',
  reportDenied: 'This request is not allowed.',
  reportMethod: 'Send a report with POST.',
  reportUnavailable: 'Reports are not available right now. Try again later.',
  reportText: 'Keep the report under 40000 characters.',
}
const NAME_MAX = 80
const TEXT_MAX = 2000
const BODY_MAX = 8000
const LIST_MAX = 500
const VISITOR_MAX = VISITOR_SHARE
const SOCKET_SCALE = 10
const DEFAULT_CEILING_MAX = 5
const DEFAULT_CEILING_HOUR_MAX = 10
const DEFAULT_CEILING_DAY_MAX = 30
const DEFAULT_CEILING_WEEK_MAX = 40
const DEFAULT_GLOBAL_NEW_VISITOR_HOUR_MAX = 40
const DEFAULT_GLOBAL_NEW_VISITOR_DAY_MAX = 150
const DEFAULT_GLOBAL_NEW_VISITOR_WEEK_MAX = 80
const DEFAULT_HINTED_MAX = 20
const DEFAULT_CEILING_WINDOW_MS = 60 * 1000
const DEFAULT_CEILING_HOUR_WINDOW_MS = 60 * 60 * 1000
const DEFAULT_CEILING_DAY_WINDOW_MS = 24 * 60 * 60 * 1000
const DEFAULT_CEILING_WEEK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_GLOBAL_NEW_VISITOR_DAY_WINDOW_MS = 24 * 60 * 60 * 1000
const DEFAULT_VISITOR_CAP = 1000
const DEFAULT_HITS = 5
const DEFAULT_WINDOW_MS = RATE_WINDOW_MS
const DEFAULT_HIT_CAP = 1000
const DEFAULT_MAIL_MAX = 5
const DEFAULT_ADDRESS_HITS = 5
const DEFAULT_REPORT_MAX = 2
const DEFAULT_REPORT_CEILING = 6
const DEFAULT_REPORT_WINDOW_MS = 60 * 60 * 1000
const DEFAULT_TRIAL_CHECKOUT_MAX = 10
const DEFAULT_TRIAL_CHECKOUT_HINTED_MAX = 10
const DEFAULT_TRIAL_CHECKOUT_CEILING = 15
const DEFAULT_TRIAL_CHECKOUT_WINDOW_MS = 60 * 60 * 1000
const DEFAULT_TRIAL_STATUS_MAX = 20
const DEFAULT_TRIAL_STATUS_HINTED_MAX = 30
const DEFAULT_TRIAL_STATUS_CEILING = 60
const DEFAULT_TRIAL_STATUS_WINDOW_MS = 10 * 60 * 1000
const DEFAULT_VERSION_MAX = 30
const DEFAULT_VERSION_HINTED_MAX = 40
const DEFAULT_VERSION_CEILING = 120
const DEFAULT_VERSION_WINDOW_MS = 10 * 60 * 1000
const DEFAULT_DOWNLOAD_MAX = 20
const DEFAULT_DOWNLOAD_HINTED_MAX = 30
const DEFAULT_DOWNLOAD_CEILING = 60
const DEFAULT_DOWNLOAD_WINDOW_MS = 10 * 60 * 1000
export const REPORT_PATH = '/api/report'
export const REPORT_BODY_MAX = 64000
export const TRIAL_CHECKOUT_PATH = '/api/trial/checkout'
export const SIGNUP_CONSENT_VERSION = '2026-12-16-draft'
export const TRIAL_STATUS_PATH = '/api/trial/status'
export const TRIAL_REPORT_PATH = '/api/trial/report'
export const STRIPE_WEBHOOK_PATH = '/api/stripe/webhook'
export const DOWNLOAD_PATH = '/api/download'
export const VERSION_PATH = '/api/version'
export const LICENSE_ACTIVATE_PATH = '/api/license/activate'
export const LICENSE_REFRESH_PATH = '/api/license/refresh'
export const LICENSE_ACCEPT_CONSENT_PATH = '/api/license/accept-consent'
export const LICENSE_DEACTIVATE_PATH = '/api/license/deactivate'
export const LICENSE_OWNER_RESET_PATH = '/api/license/owner-reset'
export const SYNC_PUSH_PATH = '/api/sync/push'
export const SYNC_PULL_PATH = '/api/sync/pull'
export const SYNC_STATUS_PATH = '/api/sync/status'
export const OWNER_OVERVIEW_PATH = '/api/owner/overview'
export const OWNER_COMPANY_PATH = '/api/owner/company'
export const OWNER_AUDIT_PATH = '/api/owner/audit'
export const OWNER_TOKEN_MIN = 32
const DEFAULT_OWNER_READ_MAX = 60
const DEFAULT_OWNER_READ_HINTED_MAX = 120
const DEFAULT_OWNER_READ_CEILING = 300
const DEFAULT_OWNER_READ_WINDOW_MS = 60 * 1000
export const SYNC_BODY_MAX = 512 * 1024
export const SYNC_MAX_OPS_PER_PUSH = 200
export const SYNC_COLLECTIONS = new Set([
  'growers',
  'hmc_contracts',
  'hmc_loads',
  'gac_readings',
  'cass_contracts',
  'cass_loads',
  'cass_held_loads',
  'cass_lab_samples',
  'cass_inhouse_readings',
  'fields',
  'pile_scales',
  'trucking_companies',
  'truck_units',
  'drivers',
  'choppers',
  'packers',
  'track_samples',
  'track_shipments',
  'resell_customers',
  'resell_deliveries',
  'cass_sales',
  'season_archives',
  'company_settings',
])
const DEFAULT_SYNC_PUSH_MAX = 120
const DEFAULT_SYNC_PUSH_HINTED_MAX = 240
const DEFAULT_SYNC_PUSH_CEILING = 600
const DEFAULT_SYNC_PULL_MAX = 180
const DEFAULT_SYNC_PULL_HINTED_MAX = 360
const DEFAULT_SYNC_PULL_CEILING = 900
const DEFAULT_SYNC_STATUS_MAX = 60
const DEFAULT_SYNC_STATUS_HINTED_MAX = 120
const DEFAULT_SYNC_STATUS_CEILING = 300
const DEFAULT_SYNC_WINDOW_MS = 60 * 1000
export const LICENSE_LEASE_HEADER = 'x-simple-harvest-lease'
export const LICENSE_MACHINE_HEADER = 'x-simple-harvest-machine'
export const LICENSE_CODE_HEADER = 'x-simple-harvest-license'
const RELEASE_VERSION_SHAPE = /^v?(\d+\.\d+\.\d+)(?:[-+].*)?$/i
const RELEASE_NOTES_MAX = 2000
export const WEBHOOK_BODY_MAX = 256000
const DEFAULT_LICENSE_ACTIVATE_MAX = 10
const DEFAULT_LICENSE_ACTIVATE_HINTED_MAX = 20
const DEFAULT_LICENSE_ACTIVATE_CEILING = 60
const DEFAULT_LICENSE_REFRESH_MAX = 30
const DEFAULT_LICENSE_REFRESH_HINTED_MAX = 60
const DEFAULT_LICENSE_REFRESH_CEILING = 200
const DEFAULT_LICENSE_DEACTIVATE_MAX = 10
const DEFAULT_LICENSE_DEACTIVATE_HINTED_MAX = 20
const DEFAULT_LICENSE_DEACTIVATE_CEILING = 60
const DEFAULT_LICENSE_WINDOW_MS = 10 * 60 * 1000
const DEFAULT_OWNER_RESET_MAX = 5
const DEFAULT_OWNER_RESET_HINTED_MAX = 10
const DEFAULT_OWNER_RESET_CEILING = 20
const DEFAULT_OWNER_RESET_WINDOW_MS = 60 * 60 * 1000
const STRIPE_API_BASE = 'https://api.stripe.com/v1'
const STRIPE_WEBHOOK_TOLERANCE_S = 300
const TRIAL_SUCCESS_URL = 'https://simpleharvestmanager.com/trial.html?session_id={CHECKOUT_SESSION_ID}'
const TRIAL_CANCEL_URL = 'https://simpleharvestmanager.com/trial.html?canceled=1'
const GITHUB_RELEASES_LATEST_URL = 'https://api.github.com/repos/skraft05/hmc-harvest-manager/releases/latest'
const GITHUB_RELEASE_DOWNLOAD_PREFIX = 'https://github.com/skraft05/hmc-harvest-manager/releases/download/'
const GITHUB_RELEASE_FALLBACK = {
  mac: 'https://github.com/skraft05/hmc-harvest-manager/releases/latest',
  windows: 'https://github.com/skraft05/hmc-harvest-manager/releases/latest',
}
const GITHUB_RELEASE_CACHE_MS = 5 * 60 * 1000
const TRIAL_PLATFORMS = new Set(['mac', 'windows'])
const TRIAL_PLANS = new Set(['onetime', 'monthly'])
const TRIAL_SESSION_ID_SHAPE = /^[A-Za-z0-9_]{8,200}$/
const DOWNLOAD_TOKEN_SHAPE = /^[0-9a-f]{32,128}$/
export const REPORT_TEXT_MAX = 40000
export const REPORT_SUBJECT_MAX = 100
const REPORT_VERSION_MAX = 40
export const REPORT_ADDRESS_HEADER = 'x-simple-harvest-client'
export const REPORT_ADDRESS_CLIENT = 'hmc-desktop'
export const REPORT_ADDRESS_TOKEN_HEADER = 'x-simple-harvest-token'
export const REPORT_TOKEN_MIN = 32
export const VISITOR_COOKIE = 'sh_visitor'
const VISITOR_COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60
const DEFAULT_BODY_TIMEOUT_MS = 10000
const DEFAULT_MAIL_WAIT_MS = 10000

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
}

export function createHandler(options = {}) {
  const root = options.root || ROOT
  const dataPath = options.dataPath || path.join(root, 'data', 'submissions.json')
  const store = options.store || openStore({ storage: options.storage, dataPath })
  const hits = options.hits || new Map()
  const maxHits = options.maxHits ?? DEFAULT_HITS
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
  const hitCap = options.hitCap ?? DEFAULT_HIT_CAP
  const bodyTimeoutMs = options.bodyTimeoutMs ?? options.requestTimeoutMs ?? DEFAULT_BODY_TIMEOUT_MS
  const listMax = options.listMax ?? LIST_MAX
  const visitorMax = options.visitorMax ?? VISITOR_MAX
  const quotaWindowMs = options.quotaWindowMs ?? QUOTA_WINDOW_MS
  const visitorCap = options.visitorCap ?? DEFAULT_VISITOR_CAP
  const visitors = options.visitors || new Map()
  const readQuestionAddress = options.questionAddress || (() => process.env.QUESTION_ALERT_ADDRESS)
  const mail = options.mail || (async (message) => {
    const to = validReportAddress(readQuestionAddress())
    if (!to) return { sent: false, reason: 'address' }
    return sendQuestionMail(message, { to })
  })
  const mailMax = options.mailMax ?? DEFAULT_MAIL_MAX
  const mailWindowMs = options.mailWindowMs ?? windowMs
  const mailWaitMs = options.mailWaitMs ?? DEFAULT_MAIL_WAIT_MS
  const mailSends = options.mailSends || { start: null, count: 0 }
  const mailVisitors = options.mailVisitors || new Map()
  const mailVisitorGapMs = options.mailVisitorGapMs ?? mailWindowMs
  const noteMaxAgeMs = options.noteMaxAgeMs ?? NOTE_MAX_AGE_MS
  const fullNoteMaxAgeMs = options.fullNoteMaxAgeMs
  const ceilingHits = options.ceilingHits || new Map()
  const ceilingHourHits = options.ceilingHourHits || new Map()
  const ceilingDayHits = options.ceilingDayHits || new Map()
  const globalHourHits = options.globalHourHits || new Map()
  const globalDayHits = options.globalDayHits || new Map()
  const hintedHits = options.hintedHits || new Map()
  const hintedMax = options.hintedMax ?? DEFAULT_HINTED_MAX
  const ceilingMax = options.ceilingMax ?? DEFAULT_CEILING_MAX
  const ceilingWindowMs = options.ceilingWindowMs ?? DEFAULT_CEILING_WINDOW_MS
  const ceilingHourMax = options.ceilingHourMax ?? Math.max(DEFAULT_CEILING_HOUR_MAX, ceilingMax)
  const ceilingHourWindowMs = options.ceilingHourWindowMs ?? DEFAULT_CEILING_HOUR_WINDOW_MS
  const ceilingDayMax = options.ceilingDayMax ?? Math.max(DEFAULT_CEILING_DAY_MAX, ceilingHourMax)
  const ceilingDayWindowMs = options.ceilingDayWindowMs ?? DEFAULT_CEILING_DAY_WINDOW_MS
  const ceilingWeekHits = options.ceilingWeekHits || new Map()
  const ceilingWeekMax = options.ceilingWeekMax ?? Math.max(DEFAULT_CEILING_WEEK_MAX, ceilingDayMax)
  const ceilingWeekWindowMs = options.ceilingWeekWindowMs ?? DEFAULT_CEILING_WEEK_WINDOW_MS
  const globalHourMax = options.globalHourMax ?? Math.max(DEFAULT_GLOBAL_NEW_VISITOR_HOUR_MAX, ceilingHourMax, hintedMax)
  const globalDayMax = options.globalDayMax ?? Math.max(DEFAULT_GLOBAL_NEW_VISITOR_DAY_MAX, globalHourMax, ceilingDayMax)
  const globalDayWindowMs = options.globalDayWindowMs ?? DEFAULT_GLOBAL_NEW_VISITOR_DAY_WINDOW_MS
  const globalWeekHits = options.globalWeekHits || new Map()
  const globalWeekMax = options.globalWeekMax ?? DEFAULT_GLOBAL_NEW_VISITOR_WEEK_MAX
  const tagSecret = options.tagSecret
  const addressHits = options.addressHits || new Map()
  const addressMax = options.addressMax ?? DEFAULT_ADDRESS_HITS
  const readReportAddress = options.reportAddress || (() => process.env.REPORT_TO_ADDRESS)
  const readReportToken = options.reportToken || (() => process.env.REPORT_ADDRESS_TOKEN)
  const reportHits = options.reportHits || new Map()
  const reportMax = options.reportMax ?? DEFAULT_REPORT_MAX
  const reportCeiling = options.reportCeiling ?? DEFAULT_REPORT_CEILING
  const reportWindowMs = options.reportWindowMs ?? DEFAULT_REPORT_WINDOW_MS
  const trialCheckoutHits = options.trialCheckoutHits || new Map()
  const trialCheckoutMax = options.trialCheckoutMax ?? DEFAULT_TRIAL_CHECKOUT_MAX
  const trialCheckoutHintedMax = options.trialCheckoutHintedMax ?? DEFAULT_TRIAL_CHECKOUT_HINTED_MAX
  const trialCheckoutCeiling = options.trialCheckoutCeiling ?? DEFAULT_TRIAL_CHECKOUT_CEILING
  const trialCheckoutWindowMs = options.trialCheckoutWindowMs ?? DEFAULT_TRIAL_CHECKOUT_WINDOW_MS
  const trialStatusHits = options.trialStatusHits || new Map()
  const trialStatusMax = options.trialStatusMax ?? DEFAULT_TRIAL_STATUS_MAX
  const trialStatusHintedMax = options.trialStatusHintedMax ?? DEFAULT_TRIAL_STATUS_HINTED_MAX
  const trialStatusCeiling = options.trialStatusCeiling ?? DEFAULT_TRIAL_STATUS_CEILING
  const trialStatusWindowMs = options.trialStatusWindowMs ?? DEFAULT_TRIAL_STATUS_WINDOW_MS
  const versionHits = options.versionHits || new Map()
  const versionMax = options.versionMax ?? DEFAULT_VERSION_MAX
  const versionHintedMax = options.versionHintedMax ?? DEFAULT_VERSION_HINTED_MAX
  const versionCeiling = options.versionCeiling ?? DEFAULT_VERSION_CEILING
  const versionWindowMs = options.versionWindowMs ?? DEFAULT_VERSION_WINDOW_MS
  const downloadHits = options.downloadHits || new Map()
  const downloadMax = options.downloadMax ?? DEFAULT_DOWNLOAD_MAX
  const downloadHintedMax = options.downloadHintedMax ?? DEFAULT_DOWNLOAD_HINTED_MAX
  const downloadCeiling = options.downloadCeiling ?? DEFAULT_DOWNLOAD_CEILING
  const downloadWindowMs = options.downloadWindowMs ?? DEFAULT_DOWNLOAD_WINDOW_MS
  const readLicenseCodeSecret = options.licenseCodeSecret || (() => process.env.LICENSE_CODE_SECRET || DEFAULT_LICENSE_CODE_SECRET)
  const readGithubToken = options.githubToken || (() => process.env.GITHUB_TOKEN)
  const sendReport = options.sendReport || ((message, to) => sendReportMail(message, { to }))
  const sendTrialAlert = options.sendTrialMail || ((signup, to, stage) => sendTrialMail(signup, { to, stage }))
  const sendLicenseCredentials = options.sendLicenseCredentials || ((details, to) => sendLicenseCredentialsMail(details, { to }))
  const fetchFn = options.fetch || globalThis.fetch
  const readStripeSecretKey = options.stripeSecretKey || (() => process.env.STRIPE_SECRET_KEY)
  const readStripeWebhookSecret = options.stripeWebhookSecret || (() => process.env.STRIPE_WEBHOOK_SECRET)
  const readStripePriceOnetime = options.stripePriceOnetime || (() => process.env.STRIPE_PRICE_ONETIME)
  const readStripePriceMonthly = options.stripePriceMonthly || (() => process.env.STRIPE_PRICE_MONTHLY)
  const readStripePriceRenewal = options.stripePriceRenewal || (() => process.env.STRIPE_PRICE_RENEWAL)
  const readStripePriceExtraStation = options.stripePriceExtraStation || (() => process.env.STRIPE_PRICE_EXTRA_STATION)
  const readLicenseSigningPrivateKey = options.licenseSigningPrivateKey || (() => process.env.LICENSE_SIGNING_PRIVATE_KEY)
  const readLicenseSigningPublicKey = options.licenseSigningPublicKey || (() => process.env.LICENSE_SIGNING_PUBLIC_KEY)
  const licenseLeaseDays = clampLeaseDays(options.licenseLeaseDays)
  const licenseActivateHits = options.licenseActivateHits || new Map()
  const licenseActivateMax = options.licenseActivateMax ?? DEFAULT_LICENSE_ACTIVATE_MAX
  const licenseActivateHintedMax = options.licenseActivateHintedMax ?? DEFAULT_LICENSE_ACTIVATE_HINTED_MAX
  const licenseActivateCeiling = options.licenseActivateCeiling ?? DEFAULT_LICENSE_ACTIVATE_CEILING
  const licenseRefreshHits = options.licenseRefreshHits || new Map()
  const licenseRefreshMax = options.licenseRefreshMax ?? DEFAULT_LICENSE_REFRESH_MAX
  const licenseRefreshHintedMax = options.licenseRefreshHintedMax ?? DEFAULT_LICENSE_REFRESH_HINTED_MAX
  const licenseRefreshCeiling = options.licenseRefreshCeiling ?? DEFAULT_LICENSE_REFRESH_CEILING
  const licenseDeactivateHits = options.licenseDeactivateHits || new Map()
  const licenseDeactivateMax = options.licenseDeactivateMax ?? DEFAULT_LICENSE_DEACTIVATE_MAX
  const licenseDeactivateHintedMax = options.licenseDeactivateHintedMax ?? DEFAULT_LICENSE_DEACTIVATE_HINTED_MAX
  const licenseDeactivateCeiling = options.licenseDeactivateCeiling ?? DEFAULT_LICENSE_DEACTIVATE_CEILING
  const licenseWindowMs = options.licenseWindowMs ?? DEFAULT_LICENSE_WINDOW_MS
  const ownerResetHits = options.ownerResetHits || new Map()
  const ownerResetMax = options.ownerResetMax ?? DEFAULT_OWNER_RESET_MAX
  const ownerResetHintedMax = options.ownerResetHintedMax ?? DEFAULT_OWNER_RESET_HINTED_MAX
  const ownerResetCeiling = options.ownerResetCeiling ?? DEFAULT_OWNER_RESET_CEILING
  const ownerResetWindowMs = options.ownerResetWindowMs ?? DEFAULT_OWNER_RESET_WINDOW_MS
  const syncPushHits = options.syncPushHits || new Map()
  const syncPushMax = options.syncPushMax ?? DEFAULT_SYNC_PUSH_MAX
  const syncPushHintedMax = options.syncPushHintedMax ?? DEFAULT_SYNC_PUSH_HINTED_MAX
  const syncPushCeiling = options.syncPushCeiling ?? DEFAULT_SYNC_PUSH_CEILING
  const syncPullHits = options.syncPullHits || new Map()
  const syncPullMax = options.syncPullMax ?? DEFAULT_SYNC_PULL_MAX
  const syncPullHintedMax = options.syncPullHintedMax ?? DEFAULT_SYNC_PULL_HINTED_MAX
  const syncPullCeiling = options.syncPullCeiling ?? DEFAULT_SYNC_PULL_CEILING
  const syncStatusHits = options.syncStatusHits || new Map()
  const syncStatusMax = options.syncStatusMax ?? DEFAULT_SYNC_STATUS_MAX
  const syncStatusHintedMax = options.syncStatusHintedMax ?? DEFAULT_SYNC_STATUS_HINTED_MAX
  const syncStatusCeiling = options.syncStatusCeiling ?? DEFAULT_SYNC_STATUS_CEILING
  const syncWindowMs = options.syncWindowMs ?? DEFAULT_SYNC_WINDOW_MS
  const readAdminReportToken = options.adminReportToken || (() => process.env.ADMIN_REPORT_TOKEN)
  const readOwnerOverviewToken = options.ownerOverviewToken || (() => process.env.OWNER_OVERVIEW_TOKEN)
  const readOwnerOverviewActor = options.ownerOverviewActor || (() => process.env.OWNER_OVERVIEW_ACTOR || 'owner')
  const ownerReadHits = options.ownerReadHits || new Map()
  const ownerReadMax = options.ownerReadMax ?? DEFAULT_OWNER_READ_MAX
  const ownerReadHintedMax = options.ownerReadHintedMax ?? DEFAULT_OWNER_READ_HINTED_MAX
  const ownerReadCeiling = options.ownerReadCeiling ?? DEFAULT_OWNER_READ_CEILING
  const ownerReadWindowMs = options.ownerReadWindowMs ?? DEFAULT_OWNER_READ_WINDOW_MS
  const releaseCache = options.releaseCache || { fetchedAt: 0, assets: null }
  const releaseCacheMs = options.releaseCacheMs ?? GITHUB_RELEASE_CACHE_MS
  const webhookToleranceS = options.webhookToleranceS ?? STRIPE_WEBHOOK_TOLERANCE_S
  const addressOf = typeof options.addressOf === 'function' ? options.addressOf : null
  const requireTagKey = options.requireTagKey ?? store.mode === 'postgres'
  const persistLimits = options.persistLimits !== false
    && !options.hits
    && !options.visitors
    && !options.mailSends
    && !options.mailVisitors
    && typeof store.withLimits === 'function'
  const ctx = {
    root, store, hits, visitors, mail, mailSends, mailVisitors,
    maxHits, windowMs, hitCap, visitorMax, quotaWindowMs, visitorCap,
    mailMax, mailWindowMs, mailVisitorGapMs, mailWaitMs, bodyTimeoutMs, listMax, noteMaxAgeMs, fullNoteMaxAgeMs, persistLimits, tagSecret,
    ceilingHits, ceilingMax, ceilingWindowMs, ceilingHourHits, ceilingHourMax, ceilingHourWindowMs,
    ceilingDayHits, ceilingDayMax, ceilingDayWindowMs,
    ceilingWeekHits, ceilingWeekMax, ceilingWeekWindowMs,
    globalHourHits, globalHourMax, globalDayHits, globalDayMax, globalDayWindowMs,
    globalWeekHits, globalWeekMax, hintedHits, hintedMax,
    reportHits, reportMax, reportCeiling, reportWindowMs, sendReport, sendTrialAlert, sendLicenseCredentials,
    trialCheckoutHits, trialCheckoutMax, trialCheckoutHintedMax, trialCheckoutCeiling, trialCheckoutWindowMs,
    trialStatusHits, trialStatusMax, trialStatusHintedMax, trialStatusCeiling, trialStatusWindowMs,
    versionHits, versionMax, versionHintedMax, versionCeiling, versionWindowMs,
    downloadHits, downloadMax, downloadHintedMax, downloadCeiling, downloadWindowMs,
    readLicenseCodeSecret, readGithubToken,
    addressHits, addressMax, readReportAddress, readQuestionAddress, readReportToken, addressOf, requireTagKey,
    fetchFn, readStripeSecretKey, readStripeWebhookSecret, readStripePriceOnetime, readStripePriceMonthly, readStripePriceRenewal,
    readStripePriceExtraStation, readLicenseSigningPrivateKey, readLicenseSigningPublicKey, licenseLeaseDays,
    licenseActivateHits, licenseActivateMax, licenseActivateHintedMax, licenseActivateCeiling,
    licenseRefreshHits, licenseRefreshMax, licenseRefreshHintedMax, licenseRefreshCeiling,
    licenseDeactivateHits, licenseDeactivateMax, licenseDeactivateHintedMax, licenseDeactivateCeiling,
    licenseWindowMs, ownerResetHits, ownerResetMax, ownerResetHintedMax, ownerResetCeiling, ownerResetWindowMs,
    syncPushHits, syncPushMax, syncPushHintedMax, syncPushCeiling,
    syncPullHits, syncPullMax, syncPullHintedMax, syncPullCeiling,
    syncStatusHits, syncStatusMax, syncStatusHintedMax, syncStatusCeiling, syncWindowMs,
    readAdminReportToken, readOwnerOverviewToken, readOwnerOverviewActor,
    ownerReadHits, ownerReadMax, ownerReadHintedMax, ownerReadCeiling, ownerReadWindowMs,
    releaseCache, releaseCacheMs, webhookToleranceS,
  }
  return (req, res) => {
    handle(req, res, ctx).catch(() => {
      if (res.headersSent || res.writableEnded) return
      sendText(res, 500, ERRORS.save)
    })
  }
}

let liveHandler

export default function handler(req, res) {
  if (!liveHandler) liveHandler = createHandler()
  return liveHandler(req, res)
}

export function apiHandler(pathname) {
  return (req, res) => {
    const carried = absoluteHost(req && req.url)
    const parsed = req && req.url ? parseUrl(req.url) : null
    const search = parsed ? parsed.search : ''
    if (req) req.url = pathname + search
    if (carried && req.headers && headerToken(headerMap(req).host) === '') {
      try {
        req.headers.host = carried
      } catch {
        // A frozen header map still has the public-site check.
      }
    }
    if (!liveHandler) liveHandler = createHandler()
    return liveHandler(req, res)
  }
}

export function bindRoute(pathname) {
  const node = apiHandler(pathname)
  return function route(request, res) {
    if (res && typeof res.writeHead === 'function') return node(request, res)
    return acceptWeb(request, pathname)
  }
}

export async function acceptWeb(request, pathname, handler) {
  let target
  try {
    target = new URL(request.url)
  } catch {
    return new Response(JSON.stringify({ error: ERRORS.bad }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }
  const headers = {}
  request.headers.forEach((value, key) => {
    headers[key] = value
  })
  if (!headers.host) headers.host = target.host
  const bodyLimit = pathname === REPORT_PATH
    ? REPORT_BODY_MAX
    : pathname === STRIPE_WEBHOOK_PATH
      ? WEBHOOK_BODY_MAX
      : pathname === SYNC_PUSH_PATH
        ? SYNC_BODY_MAX
        : BODY_MAX
  const body = await webBody(request, bodyLimit)
  let bytes = Buffer.alloc(0)
  if (body.tooLarge) headers['content-length'] = String(bodyLimit + 1)
  else if (!body.bad) {
    bytes = body.bytes
    headers['content-length'] = String(bytes.length)
  }
  const listeners = { data: [], end: [], error: [] }
  const req = {
    method: request.method,
    url: pathname + target.search,
    headers,
    socket: {},
    resume() {},
    destroy() {},
    on(event, cb) {
      (listeners[event] || (listeners[event] = [])).push(cb)
      return req
    },
  }
  const sink = { status: 200, headers: {}, body: '' }
  const pending = {}
  const res = {
    headersSent: false,
    writableEnded: false,
    setHeader(name, value) {
      pending[name] = value
    },
    writeHead(status, extra) {
      sink.status = status
      sink.headers = { ...pending, ...(extra || {}) }
      res.headersSent = true
    },
    end(payload) {
      if (typeof payload === 'string') sink.body = payload
      else if (payload == null) sink.body = ''
      else sink.body = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload)
      res.writableEnded = true
    },
    destroy() {},
  }
  const run = handler || liveHandler || (liveHandler = createHandler())
  await new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }
    const end = res.end
    res.end = (payload, cb) => {
      end(payload, cb)
      finish()
    }
    run(req, res)
    if (settled) return
    if (body.bad) {
      for (const cb of listeners.error) cb()
    } else if (bytes.length) {
      for (const cb of listeners.data) cb(bytes)
    }
    if (!body.tooLarge) {
      for (const cb of listeners.end) cb()
    }
  })
  return new Response(sink.body, { status: sink.status, headers: sink.headers })
}

export function createServer(options = {}) {
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_BODY_TIMEOUT_MS
  const server = http.createServer(createHandler(options))
  server.requestTimeout = requestTimeoutMs
  server.headersTimeout = requestTimeoutMs
  return server
}

async function handle(req, res, ctx) {
  const url = parseUrl(req.url)
  if (!url) return sendText(res, 400, ERRORS.bad)
  if (isGrokHost(req) && !(req.method === 'POST' && url.pathname === REPORT_PATH)) {
    if (typeof req.resume === 'function') req.resume()
    const target = `https://${PUBLIC_HOST}${url.pathname}${url.search}`
    res.writeHead(301, {
      ...SECURITY,
      Location: target,
      'Content-Type': 'text/plain; charset=utf-8',
    })
    return res.end(req.method === 'HEAD' ? undefined : `Moved permanently to ${target}\n`)
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && isOwnerTokenRequest(req, ctx)) {
    if (typeof req.resume === 'function') req.resume()
    return reportReply(res, 403, { error: 'Owner overview credentials are read-only and cannot modify data.' })
  }
  if (req.method === 'GET' && url.pathname === '/api/reviews') {
    return sendJson(res, 200, { reviews: [] })
  }
  if (url.pathname === '/api/report-address') {
    if (req.method === 'GET') return reportAddress(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportAddressPreflight(res)
  }
  if (url.pathname === REPORT_PATH) {
    if (req.method === 'POST') return postReport(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    res.writeHead(405, { ...REPORT_ADDRESS_HEADERS, Allow: 'POST' })
    return res.end(JSON.stringify({ error: ERRORS.reportMethod }))
  }
  if (url.pathname === TRIAL_CHECKOUT_PATH) {
    if (req.method === 'POST') return postTrialCheckout(req, res, ctx)
    return sendJson(res, 405, { error: 'Use POST for trial checkout.' })
  }
  if (url.pathname === STRIPE_WEBHOOK_PATH) {
    if (req.method === 'POST') return postStripeWebhook(req, res, ctx)
    return sendJson(res, 405, { error: 'Use POST for Stripe webhooks.' })
  }
  if (url.pathname === TRIAL_STATUS_PATH) {
    if (req.method === 'GET') return getTrialStatus(req, res, ctx, url)
    return sendJson(res, 405, { error: 'Use GET for trial status.' })
  }
  if (url.pathname === DOWNLOAD_PATH) {
    if (req.method === 'GET') return getDownload(req, res, ctx, url)
    return sendJson(res, 405, { error: 'Use GET for downloads.' })
  }
  if (url.pathname === VERSION_PATH) {
    if (req.method === 'GET') return getVersion(req, res, ctx)
    return sendJson(res, 405, { error: 'Use GET for version checks.' })
  }
  if (url.pathname === TRIAL_REPORT_PATH) {
    if (req.method === 'GET') return getTrialReport(req, res, ctx, url)
    return sendJson(res, 405, { error: 'Use GET for trial reports.' })
  }
  if (url.pathname === LICENSE_ACTIVATE_PATH) {
    if (req.method === 'POST') return postLicenseActivate(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use POST to activate a license.' }, { Allow: 'POST' })
  }
  if (url.pathname === LICENSE_REFRESH_PATH) {
    if (req.method === 'POST') return postLicenseRefresh(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use POST to refresh a license lease.' }, { Allow: 'POST' })
  }
  if (url.pathname === LICENSE_ACCEPT_CONSENT_PATH) {
    if (req.method === 'POST') return postLicenseAcceptConsent(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use POST to accept privacy notice and terms.' }, { Allow: 'POST' })
  }
  if (url.pathname === LICENSE_DEACTIVATE_PATH) {
    if (req.method === 'POST') return postLicenseDeactivate(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use POST to deactivate a license seat.' }, { Allow: 'POST' })
  }
  if (url.pathname === LICENSE_OWNER_RESET_PATH) {
    if (req.method === 'POST') return postLicenseOwnerReset(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use POST for owner seat reset.' }, { Allow: 'POST' })
  }
  if (url.pathname === SYNC_PUSH_PATH) {
    if (req.method === 'POST') return postSyncPush(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use POST to push sync operations.' }, { Allow: 'POST' })
  }
  if (url.pathname === SYNC_PULL_PATH) {
    if (req.method === 'GET') return getSyncPull(req, res, ctx, url)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use GET to pull sync entities.' }, { Allow: 'GET' })
  }
  if (url.pathname === SYNC_STATUS_PATH) {
    if (req.method === 'GET') return getSyncStatus(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Use GET for sync status.' }, { Allow: 'GET' })
  }
  if (url.pathname === OWNER_OVERVIEW_PATH) {
    if (req.method === 'GET') return getOwnerOverview(req, res, ctx)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Owner overview is read-only. Use GET.' }, { Allow: 'GET' })
  }
  if (url.pathname === OWNER_COMPANY_PATH) {
    if (req.method === 'GET') return getOwnerCompany(req, res, ctx, url)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Owner company view is read-only. Use GET.' }, { Allow: 'GET' })
  }
  if (url.pathname === OWNER_AUDIT_PATH) {
    if (req.method === 'GET') return getOwnerAudit(req, res, ctx, url)
    if (req.method === 'OPTIONS') return refuseReportPreflight(res)
    return reportReply(res, 405, { error: 'Owner audit log is read-only. Use GET.' }, { Allow: 'GET' })
  }
  if (req.method === 'POST' && KINDS[url.pathname]) {
    return postSubmission(req, res, ctx, url.pathname)
  }
  if (req.method === 'GET') return sendFile(req, res, ctx, url)
  sendText(res, 405, 'Method not allowed.')
}

const REPORT_ADDRESS_MAX = 254
const REPORT_ADDRESS_SHAPE = /^[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/

export function validReportAddress(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > REPORT_ADDRESS_MAX) return null
  return REPORT_ADDRESS_SHAPE.test(text) ? text : null
}

// Read-only. It names exactly one setting and never writes the value to a log.
// The desktop app asks from its main process, so no CORS header is ever sent.
// A browser page on another site must preflight the custom header, and that
// preflight gets no Access-Control-Allow-* header, so the GET is never sent.
const REPORT_ADDRESS_HEADERS = {
  ...SECURITY,
  'Content-Type': 'application/json; charset=utf-8',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

function sameSecret(given, expected) {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function reportTokenOk(req, ctx) {
  let expected
  try {
    expected = ctx.readReportToken()
  } catch {
    return false
  }
  if (typeof expected !== 'string') return false
  expected = expected.trim()
  if (expected.length < REPORT_TOKEN_MIN) return false
  const given = headerToken(((req.headers) || {})[REPORT_ADDRESS_TOKEN_HEADER])
  if (typeof given !== 'string' || !given) return false
  return sameSecret(given, expected)
}

function fromDesktopApp(req, ctx) {
  const headers = req.headers || {}
  if (headerToken(headers[REPORT_ADDRESS_HEADER]) !== REPORT_ADDRESS_CLIENT) return false
  if (foreignOrigin(req)) return false
  const fetchSite = headerToken(headers['sec-fetch-site'])
  if (fetchSite && fetchSite.toLowerCase() !== 'none') return false
  return reportTokenOk(req, ctx)
}

function refuseReportAddressPreflight(res) {
  res.writeHead(403, { ...REPORT_ADDRESS_HEADERS, Allow: 'GET' })
  res.end(JSON.stringify({ address: null }))
}

function reportAddress(req, res) {
  res.writeHead(200, REPORT_ADDRESS_HEADERS)
  res.end(JSON.stringify({ address: null }))
}

function refuseReportPreflight(res) {
  res.writeHead(403, { ...REPORT_ADDRESS_HEADERS, Allow: 'POST' })
  res.end(JSON.stringify({ error: ERRORS.reportDenied }))
}

function reportReply(res, status, body, extra) {
  res.writeHead(status, { ...REPORT_ADDRESS_HEADERS, ...(extra || {}) })
  res.end(JSON.stringify(body))
}

function reportRefused(ctx, req, now) {
  const visitor = (ctx.addressOf || socketVisitor)(req)
  const window = { windowMs: ctx.reportWindowMs, hitCap: ctx.hitCap }
  if (visitor !== NO_ADDRESS && rememberHit(ctx.reportHits, `report:${visitor}`, now, { ...window, maxHits: ctx.reportMax })) return true
  return rememberHit(ctx.reportHits, 'report:ceiling', now, { ...window, maxHits: ctx.reportCeiling })
}

function reportField(value, max) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > max) return null
  return value.replace(/[\r\n\0]/g, ' ').trim()
}

async function postReport(req, res, ctx) {
  if (foreignOrigin(req) || !fromDesktopApp(req, ctx)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.reportDenied })
  }
  if (reportRefused(ctx, req, Date.now())) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(ctx.reportWindowMs / 1000)) })
  }
  let raw
  try {
    raw = await readBody(req, REPORT_BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) return reportReply(res, 413, { error: ERRORS.large })
    if (error.status === 408) return closeAfter(res, req, 408, ERRORS.timeout)
    return reportReply(res, 400, { error: ERRORS.bad })
  }
  let fields
  try {
    fields = JSON.parse(raw)
  } catch {
    return reportReply(res, 400, { error: ERRORS.bad })
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return reportReply(res, 400, { error: ERRORS.bad })
  const subject = reportField(fields.subject, REPORT_SUBJECT_MAX)
  const version = reportField(fields.version, REPORT_VERSION_MAX)
  if (subject === null || version === null || typeof fields.text !== 'string') return reportReply(res, 400, { error: ERRORS.bad })
  if (fields.text.length > REPORT_TEXT_MAX) return reportReply(res, 400, { error: ERRORS.reportText })
  const text = fields.text.trim()
  if (!text) return reportReply(res, 400, { error: ERRORS.empty })
  let to = null
  try {
    to = validReportAddress(ctx.readReportAddress())
  } catch {
    to = null
  }
  if (!to) {
    console.error('report mail not sent: REPORT_TO_ADDRESS is not set to a valid address')
    return reportReply(res, 503, { error: ERRORS.reportUnavailable })
  }
  let result
  try {
    result = await waitFor(ctx.mailWaitMs, ctx.sendReport({ subject, version, text }, to))
  } catch (error) {
    console.error(`report mail failed: ${mailReason(error)}`)
    return reportReply(res, 503, { error: ERRORS.reportUnavailable })
  }
  if (result && result.sent === false) {
    console.error('report mail not sent: the mail settings are missing or not usable')
    return reportReply(res, 503, { error: ERRORS.reportUnavailable })
  }
  return reportReply(res, 200, { ok: true })
}

function readSetting(fn) {
  try {
    const value = fn()
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return ''
  }
}

function validateTrialFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return { error: 'Could not read the trial signup form.' }
  }
  const fullName = clean(fields.fullName ?? fields.full_name ?? '', 120)
  const companyName = clean(fields.companyName ?? fields.company_name ?? '', 160)
  const address = clean(fields.address ?? '', 300)
  const emailRaw = clean(fields.email ?? '', 254)
  const phone = clean(fields.phone ?? '', 40)
  const platform = typeof fields.platform === 'string' ? fields.platform.trim().toLowerCase() : ''
  const plan = typeof fields.plan === 'string' ? fields.plan.trim().toLowerCase() : ''

  if (fullName.error === 'type' || !fullName.value) return { error: 'Enter your full name.' }
  if (fullName.error === 'long') return { error: 'Keep your full name under 120 characters.' }
  if (companyName.error === 'type' || !companyName.value) return { error: 'Enter your company name.' }
  if (companyName.error === 'long') return { error: 'Keep your company name under 160 characters.' }
  if (address.error === 'type' || !address.value) return { error: 'Enter your street address.' }
  if (address.error === 'long') return { error: 'Keep your address under 300 characters.' }
  if (emailRaw.error || !validReportAddress(emailRaw.value)) return { error: 'Enter a valid email address.' }
  if (phone.error === 'type' || !phone.value) return { error: 'Enter your phone number.' }
  if (phone.error === 'long') return { error: 'Keep your phone number under 40 characters.' }
  if (phone.value.replace(/\D/g, '').length < 7) return { error: 'Enter a valid phone number.' }
  if (!TRIAL_PLATFORMS.has(platform)) return { error: 'Choose Mac or Windows.' }
  if (!TRIAL_PLANS.has(plan)) return { error: 'Choose a plan for after the 30-day trial.' }

  let extraStations = 0
  const rawExtra = fields.extraStations ?? fields.extra_stations
  if (rawExtra !== undefined && rawExtra !== null && rawExtra !== '') {
    const parsedExtra = Number(rawExtra)
    if (!Number.isInteger(parsedExtra) || parsedExtra < 0 || parsedExtra > MAX_EXTRA_STATIONS) {
      return { error: `Choose between 0 and ${MAX_EXTRA_STATIONS} extra computer stations.` }
    }
    extraStations = parsedExtra
  }

  const rawSkip = fields.skipTrial ?? fields.skip_trial
  const skipTrial = rawSkip === true
    || (typeof rawSkip === 'string' && /^(?:1|true|on|yes)$/i.test(rawSkip.trim()))

  const rawConsent = fields.consentAccepted ?? fields.consent_accepted
  const consentAccepted = rawConsent === true
    || (typeof rawConsent === 'string' && /^(?:1|true|on|yes)$/i.test(rawConsent.trim()))
  if (!consentAccepted) {
    return { error: 'You must agree to the Privacy Notice and Terms before starting checkout.' }
  }

  return {
    value: {
      fullName: fullName.value,
      companyName: companyName.value,
      address: address.value,
      email: validReportAddress(emailRaw.value),
      phone: phone.value,
      platform,
      plan,
      extraStations,
      skipTrial,
      consentVersion: SIGNUP_CONSENT_VERSION,
    },
  }
}

// Stripe Checkout's subscription_data[trial_period_days]=30 only works in
// mode=subscription and requires recurring Prices:
// - STRIPE_PRICE_MONTHLY: recurring $500 Price, interval=month (interval_count=1).
// - STRIPE_PRICE_ONETIME: recurring $4,000 Price, interval=year (interval_count=1).
// - STRIPE_PRICE_RENEWAL: recurring $1,000 Price, interval=year (interval_count=1).
// On checkout completion (webhook or status verification), ensureTrialSchedule
// idempotently attaches a Stripe Subscription Schedule (end_behavior=release):
// - monthly: 30-day trial -> Phase 1: 12 monthly payments of STRIPE_PRICE_MONTHLY
//   -> Phase 2: STRIPE_PRICE_RENEWAL ($1,000/yr) renewing annually thereafter.
// - onetime: 30-day trial -> Phase 1: 1 annual charge of STRIPE_PRICE_ONETIME ($4,000)
//   at trial end -> Phase 2: STRIPE_PRICE_RENEWAL ($1,000/yr) 12 months later,
//   renewing annually thereafter.
// payment_method_collection=always collects the card up front with $0 due today.
function trialCheckoutRefused(ctx, req, now) {
  const window = { windowMs: ctx.trialCheckoutWindowMs, hitCap: ctx.hitCap }
  const src = ctx.addressOf ? { id: ctx.addressOf(req), hinted: false } : ceilingSource(req)
  if (rememberHit(ctx.trialCheckoutHits, `trial:${src.id}`, now, { ...window, maxHits: ctx.trialCheckoutMax })) return true
  if (src.hinted && rememberHit(ctx.trialCheckoutHits, 'trial:hinted', now, { ...window, maxHits: ctx.trialCheckoutHintedMax })) return true
  return rememberHit(ctx.trialCheckoutHits, 'trial:ceiling', now, { ...window, maxHits: ctx.trialCheckoutCeiling })
}

async function postTrialCheckout(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return sendJson(res, 403, { error: ERRORS.origin })
  }
  if (trialCheckoutRefused(ctx, req, Date.now())) {
    req.resume()
    res.writeHead(429, {
      ...SECURITY,
      'Content-Type': 'application/json; charset=utf-8',
      'Retry-After': String(Math.ceil(ctx.trialCheckoutWindowMs / 1000)),
    })
    return res.end(JSON.stringify({ error: ERRORS.rate }))
  }
  let raw
  try {
    raw = await readBody(req, BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) return sendJson(res, 413, { error: ERRORS.large })
    if (error.status === 408) return closeAfter(res, req, 408, ERRORS.timeout)
    return sendJson(res, 400, { error: ERRORS.bad })
  }
  let fields
  try {
    fields = parseFields(raw, req.headers['content-type'] || '')
  } catch {
    return sendJson(res, 400, { error: ERRORS.bad })
  }
  const checked = validateTrialFields(fields)
  if (checked.error) return sendJson(res, 400, { error: checked.error })

  const stripeKey = readSetting(ctx.readStripeSecretKey)
  const priceId = checked.value.plan === 'onetime'
    ? readSetting(ctx.readStripePriceOnetime)
    : readSetting(ctx.readStripePriceMonthly)
  if (!stripeKey || !priceId) {
    console.error('trial checkout unavailable: Stripe settings are missing')
    return sendJson(res, 503, { error: 'Trial checkout is not available right now. Try again later.' })
  }

  const trialId = crypto.randomBytes(12).toString('hex')
  const nowIso = new Date().toISOString()
  let pendingSignup
  try {
    pendingSignup = await ctx.store.createTrialSignup({
      id: trialId,
      ...checked.value,
      consentAcceptedAt: nowIso,
      createdAt: nowIso,
    })
  } catch {
    return sendJson(res, 500, { error: ERRORS.save })
  }

  await notifyTrialLead(ctx, pendingSignup || { id: trialId, ...checked.value })

  const params = new URLSearchParams()
  params.set('mode', 'subscription')
  params.set('payment_method_collection', 'always')
  params.set('line_items[0][price]', priceId)
  params.set('line_items[0][quantity]', '1')
  if (!checked.value.skipTrial) {
    params.set('subscription_data[trial_period_days]', '30')
  }
  params.set('subscription_data[metadata][trial_id]', trialId)
  params.set('subscription_data[metadata][plan]', checked.value.plan)
  params.set('subscription_data[metadata][platform]', checked.value.platform)
  params.set('metadata[trial_id]', trialId)
  params.set('metadata[plan]', checked.value.plan)
  params.set('metadata[platform]', checked.value.platform)
  if (checked.value.skipTrial) {
    params.set('metadata[skip_trial]', '1')
    params.set('subscription_data[metadata][skip_trial]', '1')
  }
  if (checked.value.extraStations > 0) {
    params.set('metadata[extra_stations]', String(checked.value.extraStations))
    params.set('subscription_data[metadata][extra_stations]', String(checked.value.extraStations))
  }
  params.set('customer_email', checked.value.email)
  params.set('success_url', TRIAL_SUCCESS_URL)
  params.set('cancel_url', TRIAL_CANCEL_URL)

  let stripeRes
  let session
  try {
    stripeRes = await ctx.fetchFn(`${STRIPE_API_BASE}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': `trial-checkout-${trialId}`,
      },
      body: params.toString(),
    })
    session = await stripeRes.json().catch(() => null)
  } catch {
    console.error('trial checkout failed: Stripe request error')
    return sendJson(res, 502, { error: 'Could not start trial checkout. Try again.' })
  }
  if (!stripeRes.ok || !session || typeof session.id !== 'string' || typeof session.url !== 'string') {
    console.error(`trial checkout failed: Stripe returned status ${stripeRes ? stripeRes.status : 'unknown'}`)
    return sendJson(res, 502, { error: 'Could not start trial checkout. Try again.' })
  }

  try {
    await ctx.store.attachTrialSession(trialId, session.id)
  } catch {
    return sendJson(res, 500, { error: ERRORS.save })
  }

  return sendJson(res, 200, {
    url: session.url,
    session_id: session.id,
    trial_id: trialId,
  })
}

export function verifyStripeSignature(rawBody, signatureHeader, secret, options = {}) {
  if (typeof rawBody !== 'string' || typeof signatureHeader !== 'string' || typeof secret !== 'string' || !secret) {
    return false
  }
  const parts = signatureHeader.split(/\s*,\s*/).filter(Boolean)
  let timestamp = null
  const signatures = []
  for (const part of parts) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const val = part.slice(eq + 1).trim()
    if (key === 't' && /^\d+$/.test(val)) timestamp = Number(val)
    else if (key === 'v1' && /^[0-9a-fA-F]{64}$/.test(val)) signatures.push(val.toLowerCase())
  }
  if (timestamp === null || signatures.length === 0) return false
  const nowS = options.nowS ?? Math.floor(Date.now() / 1000)
  const toleranceS = options.toleranceS ?? STRIPE_WEBHOOK_TOLERANCE_S
  if (Math.abs(nowS - timestamp) > toleranceS) return false
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
  return signatures.some((sig) => sameSecret(sig, expected))
}

async function sendTrialOwnerEmail(ctx, signup, stage) {
  const to = validReportAddress(readSetting(ctx.readReportAddress))
    || validReportAddress(readSetting(ctx.readQuestionAddress))
  if (!to) {
    console.error(`trial ${stage} mail not sent: REPORT_TO_ADDRESS / QUESTION_ALERT_ADDRESS is not set to a valid address`)
    return false
  }
  try {
    const result = await waitFor(ctx.mailWaitMs, ctx.sendTrialAlert({ ...signup, stage }, to, stage))
    if (result && result.sent === false) {
      console.error(`trial ${stage} mail not sent: the mail settings are missing or not usable`)
      return false
    }
    return true
  } catch (error) {
    console.error(`trial ${stage} mail failed: ${mailReason(error)}`)
    return false
  }
}

async function notifyTrialLead(ctx, signup) {
  if (!signup || !signup.id) return false
  return sendTrialOwnerEmail(ctx, signup, 'lead')
}

async function notifyTrialOwner(ctx, signup) {
  if (!signup || !signup.id) return false
  let claimed = false
  try {
    claimed = await ctx.store.markTrialOwnerNotified(signup.id, new Date().toISOString())
  } catch {
    return false
  }
  if (!claimed) return false
  return sendTrialOwnerEmail(ctx, signup, 'completed')
}

async function ensureTrialSchedule(ctx, signup) {
  if (!signup || !signup.id || !signup.stripe_subscription_id || signup.stripe_schedule_id) {
    return signup
  }
  const stripeKey = readSetting(ctx.readStripeSecretKey)
  const renewalPrice = readSetting(ctx.readStripePriceRenewal)
  const initialPrice = signup.plan === 'monthly'
    ? readSetting(ctx.readStripePriceMonthly)
    : readSetting(ctx.readStripePriceOnetime)
  if (!stripeKey || !renewalPrice || !initialPrice) {
    console.error('trial schedule skipped: Stripe schedule price settings are missing')
    return signup
  }

  const subId = signup.stripe_subscription_id
  let schedule
  try {
    const createParams = new URLSearchParams()
    createParams.set('from_subscription', subId)
    const createRes = await ctx.fetchFn(`${STRIPE_API_BASE}/subscription_schedules`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': `trial-schedule-create-${subId}`,
      },
      body: createParams.toString(),
    })
    schedule = await createRes.json().catch(() => null)
    if (!createRes.ok || !schedule || typeof schedule.id !== 'string') {
      console.error(`trial schedule create failed: Stripe returned status ${createRes ? createRes.status : 'unknown'}`)
      return signup
    }
  } catch {
    console.error('trial schedule create failed: Stripe request error')
    return signup
  }

  const phase0 = Array.isArray(schedule.phases) && schedule.phases[0] ? schedule.phases[0] : {}
  const updateParams = new URLSearchParams()
  updateParams.set('end_behavior', 'release')
  if (phase0.start_date != null) updateParams.set('phases[0][start_date]', String(phase0.start_date))
  if (!signup.skip_trial && phase0.trial_end != null) updateParams.set('phases[0][trial_end]', String(phase0.trial_end))
  updateParams.set('phases[0][items][0][price]', initialPrice)
  updateParams.set('phases[0][items][0][quantity]', '1')
  updateParams.set('phases[0][iterations]', signup.plan === 'monthly' ? '12' : '1')
  updateParams.set('phases[1][items][0][price]', renewalPrice)
  updateParams.set('phases[1][items][0][quantity]', '1')
  updateParams.set('phases[1][iterations]', '1')

  try {
    const updateRes = await ctx.fetchFn(`${STRIPE_API_BASE}/subscription_schedules/${encodeURIComponent(schedule.id)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': `trial-schedule-update-${subId}`,
      },
      body: updateParams.toString(),
    })
    if (!updateRes.ok) {
      console.error(`trial schedule update failed: Stripe returned status ${updateRes.status}`)
      return signup
    }
  } catch {
    console.error('trial schedule update failed: Stripe request error')
    return signup
  }

  try {
    const updated = await ctx.store.attachTrialSchedule(signup.id, schedule.id)
    return updated || signup
  } catch {
    return signup
  }
}

async function ensureExtraStationSubscription(ctx, company, extraStations, idempotencyKey) {
  const qty = Math.floor(Number(extraStations))
  if (!company || !company.stripe_customer_id || !Number.isInteger(qty) || qty < 0 || qty > MAX_EXTRA_STATIONS) {
    return company
  }
  const stripeKey = readSetting(ctx.readStripeSecretKey)
  const extraPriceId = readSetting(ctx.readStripePriceExtraStation)
  if (!stripeKey || !extraPriceId) {
    if (qty > 0) console.error('extra station subscription skipped: Stripe settings are missing')
    return company
  }
  const idemBase = idempotencyKey || `extra-station-${company.id}-${qty}`
  if (qty === 0) {
    if (!company.addon_subscription_id) return company
    try {
      const delRes = await ctx.fetchFn(
        `${STRIPE_API_BASE}/subscriptions/${encodeURIComponent(company.addon_subscription_id)}`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${stripeKey}`,
            'Idempotency-Key': `${idemBase}-cancel`,
          },
        },
      )
      if (!delRes.ok) {
        console.error(`extra station cancel failed: Stripe returned status ${delRes.status}`)
        return company
      }
      return (await ctx.store.updateCompanyBilling({
        id: company.id,
        addonSubscriptionId: null,
        maxSeats: 1,
      })) || company
    } catch {
      console.error('extra station cancel failed: Stripe request error')
      return company
    }
  }

  if (company.addon_subscription_id) {
    return company
  }

  const subParams = new URLSearchParams()
  subParams.set('customer', company.stripe_customer_id)
  subParams.set('items[0][price]', extraPriceId)
  subParams.set('items[0][quantity]', String(qty))
  subParams.set('metadata[kind]', 'extra_station_addon')
  subParams.set('metadata[company_id]', company.id)

  let sub
  try {
    const createRes = await ctx.fetchFn(`${STRIPE_API_BASE}/subscriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': idemBase,
      },
      body: subParams.toString(),
    })
    sub = await createRes.json().catch(() => null)
    if (!createRes.ok || !sub || typeof sub.id !== 'string') {
      console.error(`extra station subscription create failed: Stripe returned status ${createRes ? createRes.status : 'unknown'}`)
      return company
    }
  } catch {
    console.error('extra station subscription create failed: Stripe request error')
    return company
  }

  try {
    return (await ctx.store.updateCompanyBilling({
      id: company.id,
      addonSubscriptionId: sub.id,
      maxSeats: clampSeats(1 + qty),
    })) || company
  } catch {
    return company
  }
}

async function notifyBuyerLicenseCredentials(ctx, company, signup, credentials) {
  if (!company || !company.id || !signup || !credentials || !credentials.licenseKey || !credentials.ownerToken) {
    return false
  }
  const to = validReportAddress(signup.email)
  if (!to) return false
  let claimed = false
  try {
    claimed = typeof ctx.store.markCompanyCredentialsEmailed === 'function'
      ? await ctx.store.markCompanyCredentialsEmailed(company.id, new Date().toISOString())
      : true
  } catch {
    return false
  }
  if (!claimed) return false
  try {
    const result = await waitFor(
      ctx.mailWaitMs,
      ctx.sendLicenseCredentials({
        fullName: signup.full_name,
        companyName: signup.company_name,
        plan: signup.plan,
        skipTrial: Boolean(signup.skip_trial),
        maxSeats: company.max_seats,
        licenseKey: credentials.licenseKey,
        ownerToken: credentials.ownerToken,
      }, to),
    )
    if (result && result.sent === false) {
      console.error('buyer license credentials mail not sent: the mail settings are missing or not usable')
      return false
    }
    return true
  } catch (error) {
    console.error(`buyer license credentials mail failed: ${mailReason(error)}`)
    return false
  }
}

async function ensureCompanyForTrial(ctx, verified, session) {
  if (!verified || !verified.stripe_customer_id) return null
  if (typeof ctx.store.getCompanyByStripeCustomerId !== 'function') return null
  let company = await ctx.store.getCompanyByStripeCustomerId(verified.stripe_customer_id)
  let createdCredentials = null
  const initialBilling = verified.skip_trial ? 'active' : 'trialing'
  if (!company) {
    const licenseKey = generateLicenseKey()
    const ownerToken = generateOwnerToken()
    company = await ctx.store.createCompany({
      id: `co_${crypto.randomBytes(12).toString('hex')}`,
      name: verified.company_name,
      ownerEmail: verified.email,
      licenseKeyHash: hashSecret(normalizeLicenseKey(licenseKey)),
      ownerTokenHash: hashSecret(ownerToken),
      stripeCustomerId: verified.stripe_customer_id,
      baseSubscriptionId: verified.stripe_subscription_id || null,
      maxSeats: 1,
      billingStatus: initialBilling,
      consentVersion: verified.consent_version || null,
      consentAcceptedAt: verified.consent_accepted_at || null,
      createdAt: new Date().toISOString(),
    })
    if (company) createdCredentials = { licenseKey, ownerToken }
  } else if (verified.stripe_subscription_id && !company.base_subscription_id) {
    company = await ctx.store.updateCompanyBilling({
      id: company.id,
      baseSubscriptionId: verified.stripe_subscription_id,
    }) || company
  }
  const rawExtra = session && session.metadata ? Number(session.metadata.extra_stations) : 0
  if (company && Number.isInteger(rawExtra) && rawExtra >= 1 && rawExtra <= MAX_EXTRA_STATIONS) {
    company = await ensureExtraStationSubscription(
      ctx,
      company,
      rawExtra,
      `extra-station-sub-${company.stripe_customer_id}-${verified.id}`,
    )
  }
  if (company && createdCredentials) {
    await notifyBuyerLicenseCredentials(ctx, company, verified, createdCredentials)
  }
  return company
}

function mapStripeBillingStatus(stripeStatus) {
  if (stripeStatus === 'trialing') return 'trialing'
  if (stripeStatus === 'active') return 'active'
  if (stripeStatus === 'past_due' || stripeStatus === 'unpaid' || stripeStatus === 'incomplete') return 'past_due'
  if (stripeStatus === 'canceled' || stripeStatus === 'incomplete_expired') return 'canceled'
  return null
}

function unixToIso(seconds) {
  const n = Number(seconds)
  if (!Number.isFinite(n) || n <= 0) return null
  return new Date(n * 1000).toISOString()
}

function extraStationQuantityFromItems(items, extraPriceId) {
  if (!Array.isArray(items)) return null
  for (const item of items) {
    const priceId = item && item.price && typeof item.price === 'object'
      ? item.price.id
      : (typeof item?.price === 'string' ? item.price : null)
    if (extraPriceId && priceId === extraPriceId) {
      const qty = Math.floor(Number(item.quantity))
      return Number.isFinite(qty) && qty >= 0 ? Math.min(MAX_EXTRA_STATIONS, qty) : 0
    }
  }
  return null
}

async function syncCompanyFromSubscriptionEvent(ctx, eventType, subscription) {
  if (!subscription || typeof subscription !== 'object') return null
  if (typeof ctx.store.getCompanyByStripeCustomerId !== 'function') return null
  const customerId = typeof subscription.customer === 'string'
    ? subscription.customer
    : (subscription.customer && typeof subscription.customer.id === 'string' ? subscription.customer.id : null)
  const subId = typeof subscription.id === 'string' ? subscription.id : null
  let company = subId ? await ctx.store.getCompanyBySubscriptionId(subId) : null
  if (!company && customerId) company = await ctx.store.getCompanyByStripeCustomerId(customerId)
  if (!company) return null

  const extraPriceId = readSetting(ctx.readStripePriceExtraStation)
  const items = subscription.items && Array.isArray(subscription.items.data) ? subscription.items.data : []
  const extraQty = extraStationQuantityFromItems(items, extraPriceId)
  const isAddon = (subId && company.addon_subscription_id === subId)
    || (subscription.metadata && subscription.metadata.kind === 'extra_station_addon')
    || extraQty !== null

  if (isAddon) {
    const deleted = eventType === 'customer.subscription.deleted'
      || subscription.status === 'canceled'
      || subscription.status === 'incomplete_expired'
      || subscription.status === 'unpaid'
    if (deleted) {
      return ctx.store.updateCompanyBilling({
        id: company.id,
        addonSubscriptionId: null,
        maxSeats: 1,
      })
    }
    if (subscription.status === 'active' || subscription.status === 'trialing') {
      let qty = extraQty
      if (qty === null && items[0] && items[0].quantity != null) {
        const fallbackQty = Math.floor(Number(items[0].quantity))
        qty = Number.isFinite(fallbackQty) && fallbackQty >= 0 ? Math.min(MAX_EXTRA_STATIONS, fallbackQty) : 0
      }
      return ctx.store.updateCompanyBilling({
        id: company.id,
        addonSubscriptionId: subId || company.addon_subscription_id,
        maxSeats: clampSeats(1 + (qty || 0)),
      })
    }
    return company
  }

  const mapped = eventType === 'customer.subscription.deleted'
    ? 'canceled'
    : mapStripeBillingStatus(subscription.status)
  const patch = { id: company.id }
  if (subId && !company.base_subscription_id) patch.baseSubscriptionId = subId
  if (mapped) patch.billingStatus = mapped
  const periodEnd = unixToIso(subscription.current_period_end)
  if (periodEnd) patch.currentPeriodEnd = periodEnd
  return ctx.store.updateCompanyBilling(patch)
}

async function syncCompanyFromInvoiceEvent(ctx, eventType, invoice) {
  if (!invoice || typeof invoice !== 'object') return null
  if (typeof ctx.store.getCompanyByStripeCustomerId !== 'function') return null
  const customerId = typeof invoice.customer === 'string'
    ? invoice.customer
    : (invoice.customer && typeof invoice.customer.id === 'string' ? invoice.customer.id : null)
  const subId = typeof invoice.subscription === 'string'
    ? invoice.subscription
    : (invoice.subscription && typeof invoice.subscription.id === 'string' ? invoice.subscription.id : null)
  let company = subId ? await ctx.store.getCompanyBySubscriptionId(subId) : null
  if (!company && customerId) company = await ctx.store.getCompanyByStripeCustomerId(customerId)
  if (!company) return null

  if (eventType === 'invoice.payment_failed') {
    if (subId && company.addon_subscription_id && subId === company.addon_subscription_id) {
      return company
    }
    return ctx.store.updateCompanyBilling({
      id: company.id,
      billingStatus: 'past_due',
    })
  }

  const extraPriceId = readSetting(ctx.readStripePriceExtraStation)
  const lines = invoice.lines && Array.isArray(invoice.lines.data) ? invoice.lines.data : []
  const extraQty = extraStationQuantityFromItems(lines, extraPriceId)
  const isAddon = (subId && company.addon_subscription_id === subId) || extraQty !== null

  const patch = { id: company.id }
  if (isAddon) {
    let qty = extraQty
    if (qty === null && lines[0] && lines[0].quantity != null) {
      const fallbackQty = Math.floor(Number(lines[0].quantity))
      qty = Number.isFinite(fallbackQty) && fallbackQty >= 0 ? Math.min(MAX_EXTRA_STATIONS, fallbackQty) : 0
    }
    if (subId) patch.addonSubscriptionId = subId
    patch.maxSeats = clampSeats(1 + (qty || 0))
  } else {
    if (subId && !company.base_subscription_id) patch.baseSubscriptionId = subId
    const isZeroTrialStart = invoice.amount_paid === 0 && invoice.billing_reason === 'subscription_create'
    patch.billingStatus = isZeroTrialStart ? (company.billing_status || 'trialing') : 'active'
  }
  let maxEnd = 0
  for (const line of lines) {
    const end = Number(line && line.period && line.period.end)
    if (Number.isFinite(end) && end > maxEnd) maxEnd = end
  }
  if (maxEnd > 0) patch.currentPeriodEnd = unixToIso(maxEnd)
  return ctx.store.updateCompanyBilling(patch)
}

async function completeTrialFromSession(ctx, session) {
  if (!session || typeof session !== 'object') return null
  const paid = session.payment_status === 'paid' || session.payment_status === 'no_payment_required'
  if (session.status !== 'complete' || !paid) return null
  const trialId = session.metadata && typeof session.metadata.trial_id === 'string' ? session.metadata.trial_id : null
  const sessionId = typeof session.id === 'string' ? session.id : null
  if (!trialId && !sessionId) return null
  let verified = await ctx.store.verifyTrialSignup({
    id: trialId,
    stripeSessionId: sessionId,
    stripeCustomerId: typeof session.customer === 'string' ? session.customer : null,
    stripeSubscriptionId: typeof session.subscription === 'string' ? session.subscription : null,
    downloadToken: crypto.randomBytes(32).toString('hex'),
    verifiedAt: new Date().toISOString(),
  })
  if (!verified) return null
  verified = await ensureTrialSchedule(ctx, verified)
  await ensureCompanyForTrial(ctx, verified, session)
  await notifyTrialOwner(ctx, verified)
  return verified
}

async function postStripeWebhook(req, res, ctx) {
  const secret = readSetting(ctx.readStripeWebhookSecret)
  if (!secret) {
    req.resume()
    console.error('stripe webhook unavailable: STRIPE_WEBHOOK_SECRET is not set')
    return sendJson(res, 503, { error: 'Webhook is not configured.' })
  }
  let raw
  try {
    raw = await readBody(req, WEBHOOK_BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) return sendJson(res, 413, { error: ERRORS.large })
    if (error.status === 408) return closeAfter(res, req, 408, ERRORS.timeout)
    return sendJson(res, 400, { error: ERRORS.bad })
  }
  const rawSig = (req.headers || {})['stripe-signature']
  const sigHeader = typeof rawSig === 'string' ? rawSig.trim() : ''
  if (!sigHeader || !verifyStripeSignature(raw, sigHeader, secret, { toleranceS: ctx.webhookToleranceS })) {
    return sendJson(res, 400, { error: 'Invalid Stripe signature.' })
  }
  let event
  try {
    event = JSON.parse(raw)
  } catch {
    return sendJson(res, 400, { error: ERRORS.bad })
  }
  if (event && (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded')) {
    const session = event.data && event.data.object
    try {
      await completeTrialFromSession(ctx, session)
    } catch {
      return sendJson(res, 500, { error: ERRORS.save })
    }
  } else if (
    event
    && (event.type === 'customer.subscription.created'
      || event.type === 'customer.subscription.updated'
      || event.type === 'customer.subscription.deleted')
  ) {
    const subscription = event.data && event.data.object
    try {
      await syncCompanyFromSubscriptionEvent(ctx, event.type, subscription)
    } catch {
      return sendJson(res, 500, { error: ERRORS.save })
    }
  } else if (event && (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed')) {
    const invoice = event.data && event.data.object
    try {
      await syncCompanyFromInvoiceEvent(ctx, event.type, invoice)
    } catch {
      return sendJson(res, 500, { error: ERRORS.save })
    }
  }
  return sendJson(res, 200, { received: true })
}

function trialStatusRefused(ctx, req, now) {
  const window = { windowMs: ctx.trialStatusWindowMs, hitCap: ctx.hitCap }
  const src = ctx.addressOf ? { id: ctx.addressOf(req), hinted: false } : ceilingSource(req)
  if (rememberHit(ctx.trialStatusHits, `status:${src.id}`, now, { ...window, maxHits: ctx.trialStatusMax })) return true
  if (src.hinted && rememberHit(ctx.trialStatusHits, 'status:hinted', now, { ...window, maxHits: ctx.trialStatusHintedMax })) return true
  return rememberHit(ctx.trialStatusHits, 'status:ceiling', now, { ...window, maxHits: ctx.trialStatusCeiling })
}

async function getTrialStatus(req, res, ctx, url) {
  if (trialStatusRefused(ctx, req, Date.now())) {
    res.writeHead(429, {
      ...SECURITY,
      'Content-Type': 'application/json; charset=utf-8',
      'Retry-After': String(Math.ceil(ctx.trialStatusWindowMs / 1000)),
    })
    return res.end(JSON.stringify({ error: ERRORS.rate }))
  }
  const sessionId = (url.searchParams.get('session_id') || '').trim()
  if (!TRIAL_SESSION_ID_SHAPE.test(sessionId)) {
    return sendJson(res, 400, { error: 'A valid session_id is required.' })
  }
  let trial
  try {
    trial = await ctx.store.getTrialBySessionId(sessionId)
  } catch {
    return sendJson(res, 500, { error: ERRORS.save })
  }
  if (!trial) return sendJson(res, 404, { error: 'Trial signup not found.' })

  if (trial.status !== 'verified' || !trial.download_token) {
    const stripeKey = readSetting(ctx.readStripeSecretKey)
    if (stripeKey) {
      try {
        const stripeRes = await ctx.fetchFn(`${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${stripeKey}` },
        })
        if (stripeRes.ok) {
          const session = await stripeRes.json().catch(() => null)
          const updated = await completeTrialFromSession(ctx, session)
          if (updated) trial = updated
        }
      } catch {
        // Keep current status; the client or webhook can verify again.
      }
    }
  }

  if (trial.status === 'verified' && trial.download_token) {
    if (trial.stripe_subscription_id && !trial.stripe_schedule_id) {
      trial = await ensureTrialSchedule(ctx, trial)
    }
    return sendJson(res, 200, {
      verified: true,
      download_token: trial.download_token,
      platform: trial.platform,
      plan: trial.plan,
      skip_trial: Boolean(trial.skip_trial),
      full_name: trial.full_name,
      company_name: trial.company_name,
    })
  }
  return sendJson(res, 200, {
    verified: false,
    status: trial.status,
  })
}

function parseReleaseVersion(tagName) {
  const match = String(tagName || '').trim().match(RELEASE_VERSION_SHAPE)
  return match ? match[1] : ''
}

async function resolveLatestRelease(ctx) {
  const now = Date.now()
  if (ctx.releaseCache.fetchedAt && now - ctx.releaseCache.fetchedAt < ctx.releaseCacheMs && (ctx.releaseCache.version || ctx.releaseCache.assets)) {
    return ctx.releaseCache
  }
  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'simple-harvest-site',
    }
    const ghToken = readSetting(ctx.readGithubToken)
    if (ghToken) headers.Authorization = `Bearer ${ghToken}`
    const ghRes = await ctx.fetchFn(GITHUB_RELEASES_LATEST_URL, { headers })
    if (ghRes.ok) {
      const release = await ghRes.json().catch(() => null)
      const list = Array.isArray(release && release.assets) ? release.assets : []
      const assets = {}
      for (const asset of list) {
        if (!asset || typeof asset.name !== 'string' || typeof asset.browser_download_url !== 'string') continue
        if (!asset.browser_download_url.startsWith(GITHUB_RELEASE_DOWNLOAD_PREFIX)) continue
        if (asset.name.endsWith('-mac.zip')) assets.mac = asset.browser_download_url
        if (asset.name.endsWith('-windows.zip')) assets.windows = asset.browser_download_url
      }
      const version = parseReleaseVersion(release && release.tag_name)
      const notes = typeof (release && release.body) === 'string'
        ? release.body.trim().slice(0, RELEASE_NOTES_MAX)
        : ''
      const publishedAt = typeof (release && release.published_at) === 'string' ? release.published_at : ''
      const releaseUrl = typeof (release && release.html_url) === 'string' ? release.html_url : ''
      if (version || assets.mac || assets.windows) {
        ctx.releaseCache.fetchedAt = now
        if (version) ctx.releaseCache.version = version
        ctx.releaseCache.notes = notes
        ctx.releaseCache.publishedAt = publishedAt
        ctx.releaseCache.releaseUrl = releaseUrl
        if (assets.mac || assets.windows) ctx.releaseCache.assets = assets
        return ctx.releaseCache
      }
    }
  } catch {
    // Fall back to the last known cached release.
  }
  return ctx.releaseCache
}

async function resolveLatestDownloadUrl(ctx, platform) {
  const release = await resolveLatestRelease(ctx)
  if (release && release.assets && release.assets[platform]) {
    return release.assets[platform]
  }
  return GITHUB_RELEASE_FALLBACK[platform]
}

function versionRefused(ctx, req, now) {
  const window = { windowMs: ctx.versionWindowMs, hitCap: ctx.hitCap }
  const src = ctx.addressOf ? { id: ctx.addressOf(req), hinted: false } : ceilingSource(req)
  if (rememberHit(ctx.versionHits, `version:${src.id}`, now, { ...window, maxHits: ctx.versionMax })) return true
  if (src.hinted && rememberHit(ctx.versionHits, 'version:hinted', now, { ...window, maxHits: ctx.versionHintedMax })) return true
  return rememberHit(ctx.versionHits, 'version:ceiling', now, { ...window, maxHits: ctx.versionCeiling })
}

function downloadRefused(ctx, req, now) {
  const window = { windowMs: ctx.downloadWindowMs, hitCap: ctx.hitCap }
  const src = ctx.addressOf ? { id: ctx.addressOf(req), hinted: false } : ceilingSource(req)
  if (rememberHit(ctx.downloadHits, `download:${src.id}`, now, { ...window, maxHits: ctx.downloadMax })) return true
  if (src.hinted && rememberHit(ctx.downloadHits, 'download:hinted', now, { ...window, maxHits: ctx.downloadHintedMax })) return true
  return rememberHit(ctx.downloadHits, 'download:ceiling', now, { ...window, maxHits: ctx.downloadCeiling })
}

async function getVersion(req, res, ctx) {
  if (versionRefused(ctx, req, Date.now())) {
    res.writeHead(429, {
      ...SECURITY,
      'Content-Type': 'application/json; charset=utf-8',
      'Retry-After': String(Math.ceil(ctx.versionWindowMs / 1000)),
    })
    return res.end(JSON.stringify({ error: ERRORS.rate }))
  }
  const release = await resolveLatestRelease(ctx)
  if (!release || !release.version) {
    return sendJson(res, 503, { error: 'Release information is temporarily unavailable.' })
  }
  return sendJson(res, 200, {
    version: release.version,
    notes: release.notes || '',
    publishedAt: release.publishedAt || '',
    url: `https://${PUBLIC_HOST}${DOWNLOAD_PATH}?platform=mac`,
    urls: {
      darwin: `https://${PUBLIC_HOST}${DOWNLOAD_PATH}?platform=mac`,
      win32: `https://${PUBLIC_HOST}${DOWNLOAD_PATH}?platform=windows`,
    },
    trialUrl: `https://${PUBLIC_HOST}/trial.html`,
    feed: 'simple-harvest-site',
  })
}

async function getDownload(req, res, ctx, url) {
  if (downloadRefused(ctx, req, Date.now())) {
    res.writeHead(429, {
      ...SECURITY,
      'Content-Type': 'application/json; charset=utf-8',
      'Retry-After': String(Math.ceil(ctx.downloadWindowMs / 1000)),
    })
    return res.end(JSON.stringify({ error: ERRORS.rate }))
  }
  const platform = (url.searchParams.get('platform') || '').trim().toLowerCase()
  const token = (url.searchParams.get('token') || '').trim()
  if (!TRIAL_PLATFORMS.has(platform)) {
    return sendJson(res, 400, { error: 'Choose mac or windows.' })
  }

  let authorized = false
  if (token) {
    if (!DOWNLOAD_TOKEN_SHAPE.test(token)) {
      return sendJson(res, 403, { error: 'A valid trial download token is required.' })
    }
    let trial
    try {
      trial = await ctx.store.recordTrialDownload(token, new Date().toISOString())
    } catch {
      return sendJson(res, 500, { error: ERRORS.save })
    }
    if (!trial) {
      return sendJson(res, 403, { error: 'A valid trial download token is required.' })
    }
    authorized = true
  } else {
    const headers = req.headers || {}
    const client = headerToken(headers[REPORT_ADDRESS_HEADER])
    const machineCode = headerToken(headers[LICENSE_MACHINE_HEADER])
    const leaseToken = headerToken(headers[LICENSE_LEASE_HEADER])
    const licenseCode = headerToken(headers[LICENSE_CODE_HEADER])
    if (client === REPORT_ADDRESS_CLIENT) {
      if (leaseToken) {
        const publicKey = readSetting(ctx.readLicenseSigningPublicKey)
          || derivePublicKeyPem(readSetting(ctx.readLicenseSigningPrivateKey))
        if (publicKey && verifyDownloadLease(leaseToken, publicKey, { machineCode, nowMs: Date.now() }).valid) {
          authorized = true
        }
      } else if (verifyDesktopLicenseProof(machineCode, licenseCode, readSetting(ctx.readLicenseCodeSecret))) {
        authorized = true
      }
    }
  }

  if (!authorized) {
    return sendJson(res, 403, { error: 'A valid trial download token or active Simple Harvest license is required.' })
  }
  const target = await resolveLatestDownloadUrl(ctx, platform)
  res.writeHead(302, {
    ...SECURITY,
    Location: target,
    'Content-Type': 'text/plain; charset=utf-8',
  })
  res.end(`Redirecting to ${target}\n`)
}

function csvCell(value) {
  const raw = value == null ? '' : String(value)
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

function signupsToCsv(signups) {
  const header = [
    'full_name',
    'company_name',
    'address',
    'email',
    'phone',
    'plan',
    'platform',
    'status',
    'created_at',
    'verified_at',
    'download_count',
    'last_downloaded_at',
  ]
  const lines = [header.join(',')]
  for (const row of signups) {
    lines.push([
      row.full_name,
      row.company_name,
      row.address,
      row.email,
      row.phone,
      row.plan,
      row.platform,
      row.status,
      row.created_at,
      row.verified_at || '',
      row.download_count ?? 0,
      row.last_downloaded_at || '',
    ].map(csvCell).join(','))
  }
  return `${lines.join('\r\n')}\r\n`
}

async function getTrialReport(req, res, ctx, url) {
  const expected = readSetting(ctx.readAdminReportToken)
  if (!expected || expected.length < REPORT_TOKEN_MIN) {
    console.error('trial report unavailable: admin report setting is not configured')
    return sendJson(res, 503, { error: 'Trial report is not available right now.' })
  }
  const auth = headerToken((req.headers || {}).authorization)
  const match = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth) : null
  const given = match ? match[1].trim() : ''
  if (!given || !sameSecret(given, expected)) {
    res.writeHead(401, {
      ...SECURITY,
      'Content-Type': 'application/json; charset=utf-8',
      'WWW-Authenticate': 'Bearer',
    })
    return res.end(JSON.stringify({ error: 'Unauthorized.' }))
  }
  let rows
  try {
    rows = await ctx.store.listTrialSignups()
  } catch {
    return sendJson(res, 500, { error: ERRORS.save })
  }
  const signups = rows.map((row) => ({
    id: row.id,
    full_name: row.full_name,
    company_name: row.company_name,
    address: row.address,
    email: row.email,
    phone: row.phone,
    plan: row.plan,
    platform: row.platform,
    status: row.status,
    created_at: row.created_at,
    verified_at: row.verified_at,
    download_count: row.download_count,
    last_downloaded_at: row.last_downloaded_at,
  }))
  const format = (url.searchParams.get('format') || '').trim().toLowerCase()
  if (format === 'csv') {
    res.writeHead(200, {
      ...SECURITY,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="trial-signups.csv"',
    })
    return res.end(signupsToCsv(signups))
  }
  return sendJson(res, 200, { signups })
}

function bearerToken(req) {
  const auth = headerToken((req.headers || {}).authorization)
  const match = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth) : null
  return match ? match[1].trim() : ''
}

function licenseRateRefused(ctx, req, now, kind) {
  const configs = {
    activate: {
      hits: ctx.licenseActivateHits,
      max: ctx.licenseActivateMax,
      hinted: ctx.licenseActivateHintedMax,
      ceiling: ctx.licenseActivateCeiling,
      windowMs: ctx.licenseWindowMs,
    },
    refresh: {
      hits: ctx.licenseRefreshHits,
      max: ctx.licenseRefreshMax,
      hinted: ctx.licenseRefreshHintedMax,
      ceiling: ctx.licenseRefreshCeiling,
      windowMs: ctx.licenseWindowMs,
    },
    deactivate: {
      hits: ctx.licenseDeactivateHits,
      max: ctx.licenseDeactivateMax,
      hinted: ctx.licenseDeactivateHintedMax,
      ceiling: ctx.licenseDeactivateCeiling,
      windowMs: ctx.licenseWindowMs,
    },
    ownerReset: {
      hits: ctx.ownerResetHits,
      max: ctx.ownerResetMax,
      hinted: ctx.ownerResetHintedMax,
      ceiling: ctx.ownerResetCeiling,
      windowMs: ctx.ownerResetWindowMs,
    },
  }
  const cfg = configs[kind]
  const window = { windowMs: cfg.windowMs, hitCap: ctx.hitCap }
  const src = ctx.addressOf ? { id: ctx.addressOf(req), hinted: false } : ceilingSource(req)
  if (rememberHit(cfg.hits, `${kind}:${src.id}`, now, { ...window, maxHits: cfg.max })) return cfg.windowMs
  if (src.hinted && rememberHit(cfg.hits, `${kind}:hinted`, now, { ...window, maxHits: cfg.hinted })) return cfg.windowMs
  if (rememberHit(cfg.hits, `${kind}:ceiling`, now, { ...window, maxHits: cfg.ceiling })) return cfg.windowMs
  return 0
}

async function readLicenseJson(req, res, ctx) {
  let raw
  try {
    raw = await readBody(req, BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) {
      reportReply(res, 413, { error: ERRORS.large })
      return null
    }
    if (error.status === 408) {
      closeAfter(res, req, 408, ERRORS.timeout)
      return null
    }
    reportReply(res, 400, { error: ERRORS.bad })
    return null
  }
  let body
  try {
    body = JSON.parse(raw)
  } catch {
    reportReply(res, 400, { error: ERRORS.bad })
    return null
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    reportReply(res, 400, { error: ERRORS.bad })
    return null
  }
  return body
}

export function companyConsentStatus(company) {
  const acceptedVersion = company && typeof company.consent_version === 'string' && company.consent_version.trim()
    ? company.consent_version.trim()
    : null
  const acceptedAt = company && company.consent_accepted_at ? company.consent_accepted_at : null
  const accepted = Boolean(acceptedVersion && acceptedVersion === SIGNUP_CONSENT_VERSION && acceptedAt)
  return {
    consentRequired: !accepted,
    consentVersion: SIGNUP_CONSENT_VERSION,
    consentAcceptedVersion: acceptedVersion,
    consentAcceptedAt: acceptedAt,
  }
}

function issueSignedLease(ctx, company, seat, nowIso, leaseExpiresAt) {
  const privateKey = readSetting(ctx.readLicenseSigningPrivateKey)
  if (!privateKey) return null
  const payload = buildLeasePayload({
    company,
    seat,
    issuedAt: nowIso,
    leaseExpiresAt,
  })
  return signLease(payload, privateKey)
}

async function postLicenseActivate(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = licenseRateRefused(ctx, req, Date.now(), 'activate')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const body = await readLicenseJson(req, res, ctx)
  if (!body) return

  const privateKey = readSetting(ctx.readLicenseSigningPrivateKey)
  if (!privateKey) {
    console.error('license activate unavailable: LICENSE_SIGNING_PRIVATE_KEY is not set')
    return reportReply(res, 503, { error: 'License activation is not available right now.' })
  }

  const licenseKey = normalizeLicenseKey(body.licenseKey ?? body.license_key ?? '')
  const fingerprintHash = typeof (body.machineFingerprintHash ?? body.machine_fingerprint_hash) === 'string'
    ? String(body.machineFingerprintHash ?? body.machine_fingerprint_hash).trim().toLowerCase()
    : ''
  const machineCode = typeof (body.machineCode ?? body.machine_code) === 'string'
    ? String(body.machineCode ?? body.machine_code).trim().toUpperCase()
    : ''
  const stationLabel = reportField(body.stationLabel ?? body.station_label ?? '', 80)

  if (!licenseKey || licenseKey.length < 8 || licenseKey.length > 128) {
    return reportReply(res, 400, { error: 'Enter a valid company license key.' })
  }
  if (!isValidFingerprintHash(fingerprintHash)) {
    return reportReply(res, 400, { error: 'A valid computer fingerprint is required.' })
  }
  if (!isValidMachineCode(machineCode)) {
    return reportReply(res, 400, { error: 'A valid computer code is required.' })
  }
  if (stationLabel === null) {
    return reportReply(res, 400, { error: 'Keep the station label under 80 characters.' })
  }

  const nowMs = Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const leaseExpiresAt = new Date(nowMs + ctx.licenseLeaseDays * LICENSE_DAY_MS).toISOString()
  const seatId = `seat_${crypto.randomBytes(12).toString('hex')}`
  const seatToken = generateSeatToken()

  let outcome
  try {
    outcome = await ctx.store.activateCompanySeat({
      licenseKeyHash: hashSecret(licenseKey),
      seatId,
      machineFingerprintHash: fingerprintHash,
      machineCode,
      stationLabel,
      seatTokenHash: hashSecret(seatToken),
      now: nowIso,
      leaseExpiresAt,
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  if (!outcome.ok) {
    if (outcome.reason === 'not_found') {
      return reportReply(res, 403, { error: 'That license key was not recognized.' })
    }
    if (outcome.reason === 'billing_inactive') {
      return reportReply(res, 403, {
        error: 'This company subscription is not active.',
        billing_status: outcome.company ? outcome.company.billing_status : 'canceled',
      })
    }
    if (outcome.reason === 'seat_limit') {
      return reportReply(res, 409, {
        error: 'All company computer seats are already in use. Deactivate another computer or add a station.',
        active_seats: outcome.activeSeats,
        max_seats: outcome.maxSeats,
      })
    }
    return reportReply(res, 403, { error: 'Could not activate this computer.' })
  }

  let lease
  try {
    lease = issueSignedLease(ctx, outcome.company, outcome.seat, nowIso, leaseExpiresAt)
  } catch {
    console.error('license activate failed: invalid signing key')
    return reportReply(res, 503, { error: 'License activation is not available right now.' })
  }
  if (!lease) {
    return reportReply(res, 503, { error: 'License activation is not available right now.' })
  }

  return reportReply(res, 200, {
    ok: true,
    lease,
    seatToken,
    seatId: outcome.seat.id,
    companyId: outcome.company.id,
    companyName: outcome.company.name,
    maxSeats: outcome.company.max_seats,
    activeSeats: outcome.activeSeats,
    leaseExpiresAt,
    billingStatus: outcome.company.billing_status,
    ...companyConsentStatus(outcome.company),
  })
}

async function postLicenseRefresh(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = licenseRateRefused(ctx, req, Date.now(), 'refresh')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const body = await readLicenseJson(req, res, ctx)
  if (!body) return

  const privateKey = readSetting(ctx.readLicenseSigningPrivateKey)
  if (!privateKey) {
    console.error('license refresh unavailable: LICENSE_SIGNING_PRIVATE_KEY is not set')
    return reportReply(res, 503, { error: 'License refresh is not available right now.' })
  }

  const token = bearerToken(req)
  const fingerprintHash = typeof (body.machineFingerprintHash ?? body.machine_fingerprint_hash) === 'string'
    ? String(body.machineFingerprintHash ?? body.machine_fingerprint_hash).trim().toLowerCase()
    : ''
  if (!token || token.length < 16 || token.length > 256) {
    return reportReply(res, 401, { error: 'Seat credentials are required.' }, { 'WWW-Authenticate': 'Bearer' })
  }
  if (!isValidFingerprintHash(fingerprintHash)) {
    return reportReply(res, 400, { error: 'A valid computer fingerprint is required.' })
  }

  const nowMs = Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const leaseExpiresAt = new Date(nowMs + ctx.licenseLeaseDays * LICENSE_DAY_MS).toISOString()

  let outcome
  try {
    outcome = await ctx.store.refreshCompanySeat({
      seatTokenHash: hashSecret(token),
      machineFingerprintHash: fingerprintHash,
      now: nowIso,
      leaseExpiresAt,
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  if (!outcome.ok) {
    if (outcome.reason === 'revoked') {
      return reportReply(res, 403, { error: 'This computer seat has been deactivated.', revoked: true })
    }
    if (outcome.reason === 'billing_inactive') {
      return reportReply(res, 403, {
        error: 'This company subscription is not active.',
        billing_status: outcome.company ? outcome.company.billing_status : 'canceled',
      })
    }
    return reportReply(res, 403, { error: 'Invalid seat credentials.' })
  }

  let lease
  try {
    lease = issueSignedLease(ctx, outcome.company, outcome.seat, nowIso, leaseExpiresAt)
  } catch {
    console.error('license refresh failed: invalid signing key')
    return reportReply(res, 503, { error: 'License refresh is not available right now.' })
  }
  if (!lease) {
    return reportReply(res, 503, { error: 'License refresh is not available right now.' })
  }

  return reportReply(res, 200, {
    ok: true,
    lease,
    seatId: outcome.seat.id,
    companyId: outcome.company.id,
    companyName: outcome.company.name,
    maxSeats: outcome.company.max_seats,
    leaseExpiresAt,
    billingStatus: outcome.company.billing_status,
    ...companyConsentStatus(outcome.company),
  })
}

async function postLicenseAcceptConsent(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = licenseRateRefused(ctx, req, Date.now(), 'refresh')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const body = await readLicenseJson(req, res, ctx)
  if (!body) return

  const token = bearerToken(req)
  if (!token || token.length < 16 || token.length > 256) {
    return reportReply(res, 401, { error: 'Seat credentials are required.' }, { 'WWW-Authenticate': 'Bearer' })
  }

  const requestedVersion = typeof (body.consentVersion ?? body.consent_version) === 'string'
    ? String(body.consentVersion ?? body.consent_version).trim()
    : ''
  if (requestedVersion && requestedVersion !== SIGNUP_CONSENT_VERSION) {
    return reportReply(res, 400, {
      error: 'Please review and accept the current Privacy Notice & Terms version.',
      consentVersion: SIGNUP_CONSENT_VERSION,
    })
  }

  const rawFingerprint = body.machineFingerprintHash ?? body.machine_fingerprint_hash
  const hasFingerprint = rawFingerprint !== undefined && rawFingerprint !== null && String(rawFingerprint).trim() !== ''
  const fingerprintHash = hasFingerprint ? String(rawFingerprint).trim().toLowerCase() : ''
  if (hasFingerprint && !isValidFingerprintHash(fingerprintHash)) {
    return reportReply(res, 400, { error: 'A valid computer fingerprint is required.' })
  }

  const nowIso = new Date().toISOString()
  let auth
  try {
    auth = await ctx.store.authenticateSyncSeat({
      seatTokenHash: hashSecret(token),
      now: nowIso,
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  if (!auth || !auth.ok) {
    if (auth && auth.reason === 'revoked') {
      return reportReply(res, 403, { error: 'This computer seat has been deactivated.', revoked: true })
    }
    if (auth && auth.reason === 'billing_inactive') {
      return reportReply(res, 403, {
        error: 'This company subscription is not active.',
        billing_status: auth.company ? auth.company.billing_status : 'canceled',
      })
    }
    return reportReply(res, 403, { error: 'Invalid seat credentials.' })
  }

  if (hasFingerprint && !sameSecret(fingerprintHash, auth.seat.machine_fingerprint_hash)) {
    return reportReply(res, 403, { error: 'Invalid seat credentials.' })
  }

  let updated
  try {
    updated = await ctx.store.recordCompanyConsent({
      companyId: auth.company.id,
      consentVersion: SIGNUP_CONSENT_VERSION,
      acceptedAt: nowIso,
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  if (!updated) {
    return reportReply(res, 404, { error: 'Company not found.' })
  }

  return reportReply(res, 200, {
    ok: true,
    companyId: updated.id,
    seatId: auth.seat.id,
    ...companyConsentStatus(updated),
  })
}

async function postLicenseDeactivate(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = licenseRateRefused(ctx, req, Date.now(), 'deactivate')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const body = await readLicenseJson(req, res, ctx)
  if (!body) return

  const token = bearerToken(req)
  const fingerprintHash = typeof (body.machineFingerprintHash ?? body.machine_fingerprint_hash) === 'string'
    ? String(body.machineFingerprintHash ?? body.machine_fingerprint_hash).trim().toLowerCase()
    : ''
  if (!token || token.length < 16 || token.length > 256) {
    return reportReply(res, 401, { error: 'Seat credentials are required.' }, { 'WWW-Authenticate': 'Bearer' })
  }
  if (!isValidFingerprintHash(fingerprintHash)) {
    return reportReply(res, 400, { error: 'A valid computer fingerprint is required.' })
  }

  let outcome
  try {
    outcome = await ctx.store.deactivateCompanySeat({
      seatTokenHash: hashSecret(token),
      machineFingerprintHash: fingerprintHash,
      now: new Date().toISOString(),
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  if (!outcome.ok) {
    return reportReply(res, 403, { error: 'Invalid seat credentials.' })
  }

  return reportReply(res, 200, {
    ok: true,
    deactivated: true,
    seatId: outcome.seat.id,
  })
}

async function postLicenseOwnerReset(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = licenseRateRefused(ctx, req, Date.now(), 'ownerReset')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const token = bearerToken(req)
  if (!token || token.length < 16 || token.length > 256) {
    req.resume()
    return reportReply(res, 401, { error: 'Company owner credential is required.' }, { 'WWW-Authenticate': 'Bearer' })
  }

  const body = await readLicenseJson(req, res, ctx)
  if (!body) return

  let company
  try {
    company = await ctx.store.getCompanyByOwnerTokenHash(hashSecret(token))
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }
  if (!company) {
    return reportReply(res, 401, { error: 'Invalid company owner credential.' }, { 'WWW-Authenticate': 'Bearer' })
  }

  const seatId = typeof (body.seatId ?? body.seat_id) === 'string' ? String(body.seatId ?? body.seat_id).trim() : ''
  const machineCode = typeof (body.machineCode ?? body.machine_code) === 'string'
    ? String(body.machineCode ?? body.machine_code).trim().toUpperCase()
    : ''
  if (!seatId && !machineCode) {
    return reportReply(res, 400, { error: 'Provide seatId or machineCode to revoke.' })
  }
  if (machineCode && !isValidMachineCode(machineCode)) {
    return reportReply(res, 400, { error: 'A valid computer code is required.' })
  }

  let outcome
  let seats
  try {
    outcome = await ctx.store.revokeCompanySeatByOwner({
      companyId: company.id,
      seatId: seatId || null,
      machineCode: machineCode || null,
      now: new Date().toISOString(),
    })
    seats = await ctx.store.listCompanySeats(company.id)
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  if (!outcome.ok) {
    return reportReply(res, 404, { error: 'Active computer seat not found for this company.' })
  }

  const activeSeats = seats.filter((s) => s.status === 'active').length
  return reportReply(res, 200, {
    ok: true,
    revokedSeat: {
      id: outcome.seat.id,
      machineCode: outcome.seat.machine_code,
      stationLabel: outcome.seat.station_label,
      revokedAt: outcome.seat.revoked_at,
    },
    activeSeats,
    maxSeats: company.max_seats,
  })
}

const SYNC_ID_SHAPE = /^[A-Za-z0-9._:@-]{1,160}$/

function syncRateRefused(ctx, req, now, kind) {
  const configs = {
    push: {
      hits: ctx.syncPushHits,
      max: ctx.syncPushMax,
      hinted: ctx.syncPushHintedMax,
      ceiling: ctx.syncPushCeiling,
      windowMs: ctx.syncWindowMs,
    },
    pull: {
      hits: ctx.syncPullHits,
      max: ctx.syncPullMax,
      hinted: ctx.syncPullHintedMax,
      ceiling: ctx.syncPullCeiling,
      windowMs: ctx.syncWindowMs,
    },
    status: {
      hits: ctx.syncStatusHits,
      max: ctx.syncStatusMax,
      hinted: ctx.syncStatusHintedMax,
      ceiling: ctx.syncStatusCeiling,
      windowMs: ctx.syncWindowMs,
    },
  }
  const cfg = configs[kind]
  const window = { windowMs: cfg.windowMs, hitCap: ctx.hitCap }
  const src = ctx.addressOf ? { id: ctx.addressOf(req), hinted: false } : ceilingSource(req)
  if (rememberHit(cfg.hits, `sync:${kind}:${src.id}`, now, { ...window, maxHits: cfg.max })) return cfg.windowMs
  if (src.hinted && rememberHit(cfg.hits, `sync:${kind}:hinted`, now, { ...window, maxHits: cfg.hinted })) return cfg.windowMs
  if (rememberHit(cfg.hits, `sync:${kind}:ceiling`, now, { ...window, maxHits: cfg.ceiling })) return cfg.windowMs
  return 0
}

async function authenticateSyncRequest(req, res, ctx) {
  const token = bearerToken(req)
  if (!token || token.length < 16 || token.length > 256) {
    reportReply(res, 401, { error: 'Seat credentials are required.' }, { 'WWW-Authenticate': 'Bearer' })
    return null
  }
  let auth
  try {
    auth = await ctx.store.authenticateSyncSeat({
      seatTokenHash: hashSecret(token),
      now: new Date().toISOString(),
    })
  } catch {
    reportReply(res, 500, { error: ERRORS.save })
    return null
  }
  if (!auth.ok) {
    if (auth.reason === 'revoked') {
      reportReply(res, 403, { error: 'This computer seat has been deactivated.', revoked: true })
      return null
    }
    if (auth.reason === 'billing_inactive') {
      reportReply(res, 403, {
        error: 'This company subscription is not active.',
        billing_status: auth.company ? auth.company.billing_status : 'canceled',
      })
      return null
    }
    reportReply(res, 403, { error: 'Invalid seat credentials.' })
    return null
  }
  return auth
}

function parseSyncOp(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const opId = typeof raw.opId === 'string' ? raw.opId.trim() : ''
  const collection = typeof raw.collection === 'string' ? raw.collection.trim() : ''
  const entityId = typeof raw.entityId === 'string' ? raw.entityId.trim() : ''
  if (!SYNC_ID_SHAPE.test(opId)) return null
  if (!SYNC_COLLECTIONS.has(collection)) return null
  if (!SYNC_ID_SHAPE.test(entityId)) return null
  const deleted = Boolean(raw.deleted)
  let payload = raw.payload
  if (deleted && payload == null) payload = {}
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  let baseVersion = null
  if (raw.baseVersion != null && raw.baseVersion !== '') {
    const n = Math.floor(Number(raw.baseVersion))
    if (!Number.isFinite(n) || n < 0) return null
    baseVersion = n
  }
  const conflictPolicy = raw.conflictPolicy === 'reject' ? 'reject' : 'lww'
  return { opId, collection, entityId, payload, deleted, baseVersion, conflictPolicy }
}

async function postSyncPush(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = syncRateRefused(ctx, req, Date.now(), 'push')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const auth = await authenticateSyncRequest(req, res, ctx)
  if (!auth) {
    req.resume()
    return
  }

  let raw
  try {
    raw = await readBody(req, SYNC_BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) return reportReply(res, 413, { error: ERRORS.large })
    if (error.status === 408) return reportReply(res, 408, { error: ERRORS.slow })
    return reportReply(res, 400, { error: ERRORS.bad })
  }

  let body
  try {
    body = JSON.parse(raw)
  } catch {
    return reportReply(res, 400, { error: ERRORS.bad })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.ops)) {
    return reportReply(res, 400, { error: 'Expected an ops array.' })
  }
  if (body.ops.length > SYNC_MAX_OPS_PER_PUSH) {
    return reportReply(res, 400, { error: `Too many operations in one push (max ${SYNC_MAX_OPS_PER_PUSH}).` })
  }

  const parsedOps = []
  for (const item of body.ops) {
    const op = parseSyncOp(item)
    if (!op) {
      return reportReply(res, 400, { error: 'Invalid sync operation in batch.' })
    }
    parsedOps.push(op)
  }

  let outcome
  try {
    outcome = await ctx.store.pushCompanySyncOps({
      companyId: auth.company.id,
      seatId: auth.seat.id,
      ops: parsedOps,
      now: new Date().toISOString(),
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  return reportReply(res, 200, {
    ok: true,
    companyId: auth.company.id,
    seatId: auth.seat.id,
    ...outcome,
  })
}

async function getSyncPull(req, res, ctx, url) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = syncRateRefused(ctx, req, Date.now(), 'pull')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const auth = await authenticateSyncRequest(req, res, ctx)
  if (!auth) return

  const sinceRaw = url.searchParams.get('since_seq') ?? url.searchParams.get('sinceSeq') ?? '0'
  const sinceSeq = Math.floor(Number(sinceRaw))
  if (!Number.isFinite(sinceSeq) || sinceSeq < 0) {
    return reportReply(res, 400, { error: 'Invalid since_seq parameter.' })
  }
  const limitRaw = url.searchParams.get('limit')
  const limit = limitRaw == null ? 200 : Math.floor(Number(limitRaw))
  if (!Number.isFinite(limit) || limit < 1) {
    return reportReply(res, 400, { error: 'Invalid limit parameter.' })
  }

  let outcome
  try {
    outcome = await ctx.store.pullCompanySyncEntities({
      companyId: auth.company.id,
      sinceSeq,
      limit,
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  return reportReply(res, 200, {
    ok: true,
    companyId: auth.company.id,
    seatId: auth.seat.id,
    ...outcome,
  })
}

async function getSyncStatus(req, res, ctx) {
  if (foreignOrigin(req)) {
    req.resume()
    return reportReply(res, 403, { error: ERRORS.origin })
  }
  const refusedWindow = syncRateRefused(ctx, req, Date.now(), 'status')
  if (refusedWindow) {
    req.resume()
    return reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
  }
  const auth = await authenticateSyncRequest(req, res, ctx)
  if (!auth) return

  let status
  try {
    status = await ctx.store.getCompanySyncStatus(auth.company.id)
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  return reportReply(res, 200, {
    ok: true,
    seatId: auth.seat.id,
    stationLabel: auth.seat.station_label,
    maxSeats: auth.company.max_seats,
    billingStatus: auth.company.billing_status,
    ...companyConsentStatus(auth.company),
    ...status,
  })
}

function isOwnerTokenRequest(req, ctx) {
  const expected = readSetting(ctx.readOwnerOverviewToken)
  if (!expected || expected.length < OWNER_TOKEN_MIN) return false
  const given = bearerToken(req)
  if (!given) return false
  return sameSecret(given, expected)
}

function ownerReadRateRefused(ctx, req, now) {
  const window = { windowMs: ctx.ownerReadWindowMs, hitCap: ctx.hitCap }
  const src = ctx.addressOf ? { id: ctx.addressOf(req), hinted: false } : ceilingSource(req)
  if (rememberHit(ctx.ownerReadHits, `owner:${src.id}`, now, { ...window, maxHits: ctx.ownerReadMax })) return ctx.ownerReadWindowMs
  if (src.hinted && rememberHit(ctx.ownerReadHits, 'owner:hinted', now, { ...window, maxHits: ctx.ownerReadHintedMax })) return ctx.ownerReadWindowMs
  if (rememberHit(ctx.ownerReadHits, 'owner:ceiling', now, { ...window, maxHits: ctx.ownerReadCeiling })) return ctx.ownerReadWindowMs
  return 0
}

function ownerActorName(req, ctx, token) {
  const headerActor = headerToken((req.headers || {})['x-owner-actor'])
  const raw = (typeof headerActor === 'string' && headerActor.trim())
    ? headerActor.trim()
    : readSetting(ctx.readOwnerOverviewActor) || 'owner'
  const clean = raw.replace(/[^A-Za-z0-9._@ -]/g, '').trim().slice(0, 64) || 'owner'
  const keyTag = hashSecret(token).slice(0, 12)
  return `${clean} (${keyTag})`
}

function authenticateOwnerRequest(req, res, ctx) {
  if (foreignOrigin(req)) {
    reportReply(res, 403, { error: ERRORS.origin })
    return null
  }
  const refusedWindow = ownerReadRateRefused(ctx, req, Date.now())
  if (refusedWindow) {
    reportReply(res, 429, { error: ERRORS.rate }, { 'Retry-After': String(Math.ceil(refusedWindow / 1000)) })
    return null
  }
  const expected = readSetting(ctx.readOwnerOverviewToken)
  if (!expected || expected.length < OWNER_TOKEN_MIN) {
    console.error('owner overview unavailable: owner overview setting is not configured')
    reportReply(res, 503, { error: 'Owner overview is not available right now.' }, { 'X-Robots-Tag': 'noindex, nofollow' })
    return null
  }
  const given = bearerToken(req)
  if (!given || !sameSecret(given, expected)) {
    reportReply(
      res,
      401,
      { error: 'Unauthorized.' },
      { 'WWW-Authenticate': 'Bearer', 'X-Robots-Tag': 'noindex, nofollow' },
    )
    return null
  }
  return { actor: ownerActorName(req, ctx, given) }
}

async function getOwnerOverview(req, res, ctx) {
  const auth = authenticateOwnerRequest(req, res, ctx)
  if (!auth) return

  let companies
  let seats
  let entities
  let signups
  try {
    ;[companies, seats, entities, signups] = await Promise.all([
      ctx.store.listAllCompanies(),
      ctx.store.listAllCompanySeats(),
      ctx.store.listAllSyncEntities(),
      ctx.store.listTrialSignups(),
    ])
    await ctx.store.recordOwnerReadAudit({
      actor: auth.actor,
      companyId: '*',
      endpoint: OWNER_OVERVIEW_PATH,
      now: new Date().toISOString(),
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  const seatsByCompany = new Map()
  for (const s of seats) {
    const list = seatsByCompany.get(s.company_id) || []
    list.push(s)
    seatsByCompany.set(s.company_id, list)
  }
  const consentedCompanyIds = new Set(
    companies
      .filter((c) => !companyConsentStatus(c).consentRequired)
      .map((c) => c.id),
  )
  const entitiesByCompany = new Map()
  for (const e of entities) {
    if (!consentedCompanyIds.has(e.companyId)) continue
    const list = entitiesByCompany.get(e.companyId) || []
    list.push(e)
    entitiesByCompany.set(e.companyId, list)
  }

  const overview = buildOwnerOverview({
    companies,
    seatsByCompany,
    entitiesByCompany,
    signups,
    requiredConsentVersion: SIGNUP_CONSENT_VERSION,
  })
  return reportReply(res, 200, { ok: true, ...overview }, { 'X-Robots-Tag': 'noindex, nofollow' })
}

async function getOwnerCompany(req, res, ctx, url) {
  const auth = authenticateOwnerRequest(req, res, ctx)
  if (!auth) return

  const companyId = (url.searchParams.get('id') || '').trim()
  if (!companyId || !SYNC_ID_SHAPE.test(companyId)) {
    return reportReply(res, 400, { error: 'A valid company id is required.' }, { 'X-Robots-Tag': 'noindex, nofollow' })
  }

  let company
  let seats
  let entities
  let signups
  try {
    company = await ctx.store.getCompanyById(companyId)
    if (!company) {
      return reportReply(res, 404, { error: 'Company not found.' }, { 'X-Robots-Tag': 'noindex, nofollow' })
    }
    const consentStatus = companyConsentStatus(company)
    ;[seats, entities, signups] = await Promise.all([
      ctx.store.listCompanySeats(companyId),
      consentStatus.consentRequired ? Promise.resolve([]) : ctx.store.listCompanySyncEntities(companyId),
      ctx.store.listTrialSignups(),
    ])
    await ctx.store.recordOwnerReadAudit({
      actor: auth.actor,
      companyId: company.id,
      endpoint: OWNER_COMPANY_PATH,
      now: new Date().toISOString(),
    })
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  const detail = buildCompanyDetail({
    company,
    seats,
    entities,
    signups,
    requiredConsentVersion: SIGNUP_CONSENT_VERSION,
  })
  return reportReply(res, 200, { ok: true, readOnly: true, company: detail }, { 'X-Robots-Tag': 'noindex, nofollow' })
}

async function getOwnerAudit(req, res, ctx, url) {
  const auth = authenticateOwnerRequest(req, res, ctx)
  if (!auth) return

  const limitRaw = url.searchParams.get('limit')
  const limit = limitRaw == null ? 50 : Math.floor(Number(limitRaw))
  if (!Number.isFinite(limit) || limit < 1) {
    return reportReply(res, 400, { error: 'Invalid limit parameter.' }, { 'X-Robots-Tag': 'noindex, nofollow' })
  }

  let entries
  try {
    await ctx.store.recordOwnerReadAudit({
      actor: auth.actor,
      companyId: '*',
      endpoint: OWNER_AUDIT_PATH,
      now: new Date().toISOString(),
    })
    entries = await ctx.store.listOwnerReadAudit(limit)
  } catch {
    return reportReply(res, 500, { error: ERRORS.save })
  }

  return reportReply(res, 200, { ok: true, readOnly: true, entries }, { 'X-Robots-Tag': 'noindex, nofollow' })
}

async function postSubmission(req, res, ctx, pathname) {
  const wantsJson = wantsJsonResponse(req)
  if (foreignOrigin(req)) {
    req.resume()
    return fail(res, wantsJson, pathname, 403, 'origin')
  }
  let raw
  try {
    raw = await readBody(req, BODY_MAX, ctx.bodyTimeoutMs)
  } catch (error) {
    req.resume()
    if (error.status === 413) return fail(res, wantsJson, pathname, 413, 'large')
    if (error.status === 408) return closeAfter(res, req, 408, ERRORS.timeout)
    return fail(res, wantsJson, pathname, 400, 'bad')
  }
  let fields
  try {
    fields = parseFields(raw, req.headers['content-type'] || '')
  } catch {
    return fail(res, wantsJson, pathname, 400, 'bad')
  }
  if (typeof fields.website === 'string' && fields.website.trim()) {
    return ok(res, wantsJson, pathname)
  }
  const name = clean(fields.name ?? '', NAME_MAX)
  const text = clean(fields.text ?? '', TEXT_MAX)
  if (name.error === 'type' || text.error === 'type') return fail(res, wantsJson, pathname, 400, 'bad')
  if (name.error === 'long') return fail(res, wantsJson, pathname, 400, 'name')
  if (text.error === 'long') return fail(res, wantsJson, pathname, 400, 'text')
  if (!text.value) return fail(res, wantsJson, pathname, 400, 'empty')

  const who = visitorFor(req, ctx)
  const visitor = who.id
  const key = KINDS[pathname]
  const now = Date.now()
  const source = ceilingSource(req)
  const outer = source.peer === visitor || who.holder ? null : source
  const outerFirst = who.fresh && Boolean(outer)
  async function undoAll() {
    await undoAdmit(ctx, visitor, key, admission)
    if (outer) await undoAdmit(ctx, outer.id, key, {})
  }
  if (ctx.requireTagKey && !tagFor(ctx, visitor)) {
    console.error('post refused: VISITOR_TAG_SECRET is not set to a usable value')
    return fail(res, wantsJson, pathname, 503, 'unavailable')
  }
  // A known visitor's own limits run first, so a post they refuse never reaches
  // the shared ceiling. A new visitor has no limits of its own yet, so the
  // ceiling runs first and a refused post writes no row for it.
  if (outerFirst && ceilingRefused(ctx, outer, now)) return fail(res, wantsJson, pathname, 429, 'rate')
  const admission = await admit(ctx, visitor, key, now)
  if (admission.refused) return fail(res, wantsJson, pathname, 429, admission.refused)
  if (outer && !outerFirst && ceilingRefused(ctx, outer, now)) {
    await undoAdmit(ctx, visitor, key, admission)
    return fail(res, wantsJson, pathname, 429, 'rate')
  }
  if (who.cookie) res.setHeader('Set-Cookie', who.cookie)
  let saved
  try {
    saved = await ctx.store.add(key, {
      id: crypto.randomBytes(8).toString('hex'),
      name: name.value,
      text: text.value,
      at: new Date(now).toISOString(),
      visitor,
    }, {
      listMax: ctx.listMax,
      visitorMax: ctx.visitorMax,
      noteMaxAgeMs: ctx.noteMaxAgeMs,
      fullNoteMaxAgeMs: ctx.fullNoteMaxAgeMs,
      now,
      tagSecret: ctx.tagSecret,
    })
  } catch {
    await undoAll()
    return fail(res, wantsJson, pathname, 500, 'save')
  }
  if (saved && saved.full) {
    await undoAll()
    return fail(res, wantsJson, pathname, 409, 'full')
  }
  const mailed = key === 'questions'
    ? await mailQuestion(ctx, admission, { name: name.value, text: text.value })
    : true
  return ok(res, wantsJson, pathname, mailed)
}

async function mailQuestion(ctx, admission, message) {
  if (!admission.mail) {
    console.error(admission.mailHeld === 'visitor'
      ? 'question mail not sent: this visitor already had an alert in this window'
      : 'question mail not sent: the mail limit for this window is used up')
    return false
  }
  let result
  try {
    result = await waitFor(ctx.mailWaitMs, ctx.mail(message))
  } catch (error) {
    console.error(`question mail failed: ${mailReason(error)}`)
    return false
  }
  if (result && result.sent === false) {
    console.error(result.reason === 'address'
      ? 'question mail not sent: QUESTION_ALERT_ADDRESS is not set to a valid address'
      : 'question mail not sent: the mail settings are missing or not usable')
    return false
  }
  return true
}

function waitFor(ms, work) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mail timeout')), ms)
    Promise.resolve(work).then((value) => {
      clearTimeout(timer)
      resolve(value)
    }, (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function mailReason(error) {
  const message = error && typeof error.message === 'string' ? error.message : ''
  if (/^mail [a-z ]+$/.test(message)) return message
  const code = error && typeof error.code === 'string' ? error.code : ''
  if (/^[A-Z_]+$/.test(code)) return code
  return 'unexpected error'
}

async function sendFile(req, res, ctx, url) {
  const file = staticPath(ctx.root, url.pathname)
  if (!file) return sendText(res, 404, 'Not found.')
  const ext = path.extname(file).toLowerCase()
  if (STREAMED.has(ext)) return sendStream(req, res, file, TYPES[ext])
  let body
  try {
    body = fs.readFileSync(file)
  } catch {
    return sendText(res, 404, 'Not found.')
  }
  if (ext === '.html') {
    const html = fill(body.toString('utf8'), {
      reviews: [],
      saved: savedNote(url),
      error: ERRORS[url.searchParams.get('error')] || '',
    })
    return send(res, 200, TYPES[ext], html)
  }
  send(res, 200, TYPES[ext], body)
}

function sendStream(req, res, file, type) {
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return sendText(res, 404, 'Not found.')
  }
  const size = stat.size
  const base = {
    ...SECURITY,
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=86400',
  }
  const range = req.headers.range
  if (!range) {
    res.writeHead(200, { ...base, 'Content-Length': size })
    pipeFile(res, file)
    return
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match || (match[1] === '' && match[2] === '')) {
    res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` })
    res.end()
    return
  }
  let start
  let end
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isInteger(suffix) || suffix <= 0) {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` })
      res.end()
      return
    }
    start = Math.max(size - suffix, 0)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Number(match[2])
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) {
    res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` })
    res.end()
    return
  }
  end = Math.min(end, size - 1)
  res.writeHead(206, {
    ...base,
    'Content-Range': `bytes ${start}-${end}/${size}`,
    'Content-Length': end - start + 1,
  })
  pipeFile(res, file, start, end)
}

function pipeFile(res, file, start, end) {
  const stream = fs.createReadStream(file, start === undefined ? {} : { start, end })
  const fail = () => {
    stream.destroy()
    if (!res.headersSent) sendText(res, 404, 'Not found.')
    else res.destroy()
  }
  stream.on('error', fail)
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

function savedNote(url) {
  const flag = url.searchParams.get('saved')
  if (flag === '1') return SAVED[url.pathname] || ''
  if (flag === 'nomail' && url.pathname === '/question.html') return SAVED_NO_MAIL
  return ''
}

function fill(html, { reviews, saved, error }) {
  const cards = reviews.length ? renderReviews(reviews) : ''
  let out = html.replace('<!--REVIEWS-->', () => cards)
  if (cards) out = out.replace('<p class="empty">No reviews yet.</p>', () => '')
  const note = saved
    ? `<p class="note">${escapeHtml(saved)}</p>`
    : error
      ? `<p class="note error" role="alert">${escapeHtml(error)}</p>`
      : ''
  out = out.replace('<!--SAVED_NOTE-->', () => note)
  return out
}

function renderReviews(reviews) {
  return reviews.map((review) => {
    const date = formatDate(review.at)
    const by = review.name
      ? `${escapeHtml(review.name)}${date ? ` · ${escapeHtml(date)}` : ''}`
      : escapeHtml(date)
    const byline = by ? `<p class="by">${by}</p>` : ''
    return `<article class="review"><p class="review-text">${escapeHtml(review.text || '')}</p>${byline}</article>`
  }).join('')
}

const PUBLIC_HOST = 'simpleharvestmanager.com'
const PUBLIC_HOST_ALIASES = new Set(['simple-harvest.apps.grok.bot'])
const GROK_HOST_SUFFIX = '.apps.grok.bot'

function hostNameFromHeader(value) {
  const text = Array.isArray(value) ? value[0] : value
  if (typeof text !== 'string') return ''
  const comma = text.indexOf(',')
  const first = (comma === -1 ? text : text.slice(0, comma)).trim().toLowerCase()
  if (!first || first.startsWith('[')) return ''
  return first.replace(/:\d+$/, '')
}

function isGrokHost(req) {
  const headers = (req && req.headers) || {}
  const forwarded = hostNameFromHeader(headers['x-forwarded-host'])
  if (forwarded) return forwarded.endsWith(GROK_HOST_SUFFIX)
  const host = hostNameFromHeader(headers.host)
  return host.endsWith(GROK_HOST_SUFFIX)
}

function headerMap(req) {
  const headers = req && req.headers
  if (!headers) return {}
  if (typeof headers.get === 'function' && typeof headers.origin !== 'string' && !Array.isArray(headers.origin)) {
    return {
      origin: headers.get('origin'),
      host: headers.get('host'),
      'sec-fetch-site': headers.get('sec-fetch-site'),
    }
  }
  return headers
}

function headerToken(value) {
  if (Array.isArray(value)) {
    if (value.length === 0) return ''
    if (!value.every((item) => typeof item === 'string')) return null
    return oneToken(value[0].trim(), value)
  }
  if (typeof value === 'string') return oneToken(value.trim(), null)
  if (value == null) return ''
  return null
}

function oneToken(first, list) {
  if (list) {
    for (const item of list) {
      if (item.trim() !== first) return null
    }
    return repeatedToken(first)
  }
  return repeatedToken(first)
}

function repeatedToken(text) {
  const comma = text.indexOf(',')
  if (comma === -1) return text
  const token = text.slice(0, comma).trim()
  let rest = text.slice(comma + 1).trim()
  while (rest) {
    const next = rest.indexOf(',')
    const part = (next === -1 ? rest : rest.slice(0, next)).trim()
    if (part !== token) return null
    if (next === -1) return token
    rest = rest.slice(next + 1).trim()
  }
  return token
}

function absoluteHost(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return ''
  try {
    return new URL(value).host
  } catch {
    return ''
  }
}

function foreignOrigin(req) {
  const headers = headerMap(req)
  const site = headerToken(headers['sec-fetch-site'])
  if (site === null) return true
  const siteName = site.toLowerCase()
  if (siteName === 'cross-site' || siteName === 'same-site') return true
  const origin = headerToken(headers.origin)
  if (origin === null) return true
  if (!origin) return false
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch {
    return true
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return true
  if (siteName === 'same-origin') return false
  const host = headerToken(headers.host)
  if (host === null) return true
  if (host && sameEndpoint(originUrl, host)) return false
  // The platform's Host header is not the public site name. A browser on
  // this site cannot claim another origin, so this origin still belongs here.
  if (knownPublicSite(originUrl)) return false
  return true
}

function sameEndpoint(originUrl, host) {
  try {
    return new URL(`${originUrl.protocol}//${host}`).host === originUrl.host
  } catch {
    return false
  }
}

function knownPublicSite(originUrl) {
  return originUrl.protocol === 'https:'
    && (originUrl.hostname === PUBLIC_HOST || PUBLIC_HOST_ALIASES.has(originUrl.hostname))
    && (originUrl.port === '' || originUrl.port === '443')
}

function clean(value, max) {
  if (typeof value !== 'string') return { error: 'type' }
  const text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
  if ([...text].length > max) return { error: 'long' }
  return { value: text }
}

function parseFields(raw, contentType) {
  if (!raw) return {}
  if (contentType.includes('application/json')) {
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad json')
    return data
  }
  return Object.fromEntries(new URLSearchParams(raw))
}

function readBody(req, limit, timeoutMs) {
  const declared = Number(req.headers['content-length'] || 0)
  if (Number.isFinite(declared) && declared > limit) {
    return Promise.reject(Object.assign(new Error('too large'), { status: 413 }))
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      finish(Object.assign(new Error('timeout'), { status: 408 }))
    }, timeoutMs)
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        finish(Object.assign(new Error('too large'), { status: 413 }))
        return
      }
      if (!settled) chunks.push(chunk)
    })
    req.on('end', () => {
      finish(null, Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', () => {
      finish(Object.assign(new Error('bad'), { status: 400 }))
    })
  })
}

export function rememberHit(hits, ip, now, options) {
  const windowMs = options.windowMs
  const hitCap = options.hitCap
  for (const [key, value] of hits) {
    if (now - value.start >= windowMs) hits.delete(key)
  }
  let row = hits.get(ip)
  if (!row) {
    while (hits.size >= hitCap) {
      let oldestKey = null
      let oldestStart = Infinity
      for (const [key, value] of hits) {
        if (value.start < oldestStart) {
          oldestStart = value.start
          oldestKey = key
        }
      }
      if (oldestKey === null) break
      hits.delete(oldestKey)
    }
    hits.set(ip, { start: now, count: 1 })
    return false
  }
  row.count += 1
  return row.count > options.maxHits
}

const NO_ADDRESS = 'no-address'

function socketAddress(req) {
  return singleAddress(req.socket && req.socket.remoteAddress) || NO_ADDRESS
}

const FORWARD_HEADERS = ['x-vercel-forwarded-for', 'x-forwarded-for', 'x-real-ip']

// A host's web functions give no socket address. The forwarding headers are the
// only hint of where a request came from. A host that overwrites them makes
// them reliable. A host that passes them through lets a sender choose them, so
// a hinted source is also held to a shared backstop (see ceilingRefused).
function forwardedSource(req) {
  const headers = (req && req.headers) || {}
  for (const name of FORWARD_HEADERS) {
    const raw = headers[name]
    const text = Array.isArray(raw) ? raw.join(',') : raw
    if (typeof text !== 'string') continue
    const last = text.slice(text.lastIndexOf(',') + 1).trim()
    const bucket = bucketAddress(last)
    if (bucket) return bucket
  }
  return ''
}

// An IPv6 sender owns a whole /64, so the bucket is the /64 and not the address.
function bucketAddress(value) {
  const ip = singleAddress(value).split('%')[0]
  if (!ip) return ''
  if (net.isIPv4(ip)) return ip
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped && net.isIPv4(mapped[1])) return mapped[1]
  const [head, tail] = ip.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const fill = ip.includes('::') ? 8 - left.length - right.length : 0
  const groups = [...left, ...Array(Math.max(fill, 0)).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`
}

function ceilingSource(req) {
  const peer = socketAddress(req)
  if (peer !== NO_ADDRESS) return { id: `ceiling:${peer}`, peer, hinted: false }
  const hint = forwardedSource(req)
  if (hint) return { id: `ceiling:hint:${hint}`, peer, hinted: true }
  return { id: `ceiling:${peer}`, peer, hinted: false }
}

function socketVisitor(req) {
  // The per-visitor caps use this value. Only the connection address counts.
  // Every request header is chosen by the sender, so none of them picks the
  // visitor. With no usable socket address every such request shares one
  // bucket, so the limits still apply and a missing address is never a free pass.
  return socketAddress(req)
}

const COOKIE_ID = /^[0-9a-f]{32}$/
const COOKIE_SIG = /^[0-9a-f]{64}$/

function cookieSignature(id, key) {
  return crypto.createHmac('sha256', key).update(`visitor-cookie\0${id}`).digest('hex')
}

function readVisitorCookie(req, key) {
  const raw = req.headers && req.headers.cookie
  const text = Array.isArray(raw) ? raw.join('; ') : raw
  if (typeof text !== 'string' || text.length > 4096) return ''
  for (const part of text.split(';')) {
    const at = part.indexOf('=')
    if (at < 0 || part.slice(0, at).trim() !== VISITOR_COOKIE) continue
    const [id, sig, extra] = part.slice(at + 1).trim().split('.')
    if (extra !== undefined || !COOKIE_ID.test(id || '') || !COOKIE_SIG.test(sig || '')) return ''
    const expected = Buffer.from(cookieSignature(id, key))
    const given = Buffer.from(sig)
    return crypto.timingSafeEqual(expected, given) ? id : ''
  }
  return ''
}

function visitorFor(req, ctx) {
  if (ctx.addressOf) return { id: ctx.addressOf(req), fresh: false, holder: false, cookie: '' }
  const key = visitorKey(ctx.tagSecret)
  if (!key) return { id: socketVisitor(req), fresh: false, holder: false, cookie: '' }
  const known = readVisitorCookie(req, key)
  if (known) return { id: `visitor:${known}`, fresh: false, holder: true, cookie: '' }
  const id = crypto.randomBytes(16).toString('hex')
  const cookie = `${VISITOR_COOKIE}=${id}.${cookieSignature(id, key)}; Path=/; Max-Age=${VISITOR_COOKIE_MAX_AGE_S}; HttpOnly; Secure; SameSite=Lax`
  return { id: `visitor:${id}`, fresh: true, holder: false, cookie }
}

function singleAddress(value) {
  const text = Array.isArray(value) ? (value.length === 1 ? value[0] : '') : value
  if (typeof text !== 'string') return ''
  const address = text.trim()
  return net.isIP(address) ? address.toLowerCase() : ''
}

async function webBody(request, limit) {
  const declared = declaredLength(request.headers && request.headers.get('content-length'))
  if (declared > limit) {
    await dropWebBody(request)
    return { tooLarge: true }
  }
  if (!request.body) return { bytes: Buffer.alloc(0) }
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const step = await reader.read()
      if (step.done) break
      const value = step.value
      const piece = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      if (size + piece.length > limit) {
        await cancelReader(reader)
        return { tooLarge: true }
      }
      size += piece.length
      chunks.push(piece)
    }
  } catch {
    await cancelReader(reader)
    return { bad: true }
  }
  return { bytes: size === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, size) }
}

function declaredLength(value) {
  if (typeof value !== 'string' || !value.trim()) return 0
  const length = Number(value)
  if (!Number.isFinite(length) || length < 0) return 0
  return length
}

async function dropWebBody(request) {
  const body = request && request.body
  if (!body || typeof body.cancel !== 'function') return
  try {
    await body.cancel()
  } catch {
    // The body was already closed.
  }
}

async function cancelReader(reader) {
  try {
    await reader.cancel()
  } catch {
    // The body was already closed.
  }
}

export function takeVisitorSlot(visitors, id, kind, options) {
  const visitorMax = options.visitorMax
  const visitorCap = options.visitorCap
  const now = options.now ?? Date.now()
  let row = visitors.get(id)
  if (row && quotaExpired(row.start, now, options.quotaWindowMs)) {
    visitors.delete(id)
    row = undefined
  }
  if (!row) {
    while (visitors.size >= visitorCap) {
      let oldestKey = null
      let oldestStart = Infinity
      for (const [key, value] of visitors) {
        if (value.start < oldestStart) {
          oldestStart = value.start
          oldestKey = key
        }
      }
      if (oldestKey === null) break
      visitors.delete(oldestKey)
    }
    row = { questions: 0, features: 0, reviews: 0, start: now }
    visitors.set(id, row)
  }
  if (row[kind] >= visitorMax) return false
  row[kind] += 1
  return true
}

export function releaseVisitorSlot(visitors, id, kind) {
  const row = visitors.get(id)
  if (!row || row[kind] < 1) return
  row[kind] -= 1
}

export function takeMailSend(sends, now, max, windowMs) {
  if (sends.start == null || now - sends.start >= windowMs) {
    sends.start = now
    sends.count = 0
  }
  if (sends.count >= max) return false
  sends.count += 1
  return true
}

function releaseMailSend(sends) {
  if (!sends || sends.count < 1) return
  sends.count -= 1
}

// The visitor's own gap is checked first, so a visitor who already had an
// alert never takes one of the site-wide sends from someone else.
export function takeVisitorMail(sends, visitors, id, now, options) {
  const gapMs = options.gapMs
  for (const [key, at] of visitors) {
    if (now - at >= gapMs) visitors.delete(key)
  }
  const last = visitors.has(id) ? visitors.get(id) : null
  if (last != null) return { mail: false, mailHeld: 'visitor' }
  if (!takeMailSend(sends, now, options.mailMax, options.mailWindowMs)) return { mail: false, mailHeld: 'site' }
  const cap = options.visitorCap ?? Infinity
  while (visitors.size >= cap) {
    let oldestKey = null
    let oldestAt = Infinity
    for (const [key, at] of visitors) {
      if (at < oldestAt) {
        oldestAt = at
        oldestKey = key
      }
    }
    if (oldestKey === null) break
    visitors.delete(oldestKey)
  }
  visitors.set(id, now)
  return { mail: true, mailAt: now }
}

function releaseVisitorMail(visitors, id, admission) {
  if (!visitors || visitors.get(id) !== admission.mailAt) return
  visitors.delete(id)
}

function tagFor(ctx, visitor) {
  return savedVisitorTag(visitor, ctx.tagSecret)
}

// The ceiling is a short window of its own, so a flood blocks new visitors for
// at most one window after it stops. It keeps its own rows because rememberHit
// clears every row older than the window it is given.
// Each source gets its own ceiling row, so one source cannot use up the
// ceiling of another. A hinted source (no socket address, address taken from a
// forwarding header) also counts against one shared backstop, but only when it
// passed its own row, so one source adds at most its own ceiling to the backstop.
function ceilingRefused(ctx, source, now) {
  const own = { windowMs: ctx.ceilingWindowMs, maxHits: ctx.ceilingMax, hitCap: ctx.hitCap }
  if (rememberHit(ctx.ceilingHits, source.id, now, own)) return true
  const hourly = { windowMs: ctx.ceilingHourWindowMs, maxHits: ctx.ceilingHourMax, hitCap: ctx.hitCap }
  if (rememberHit(ctx.ceilingHourHits, source.id, now, hourly)) return true
  const daily = { windowMs: ctx.ceilingDayWindowMs, maxHits: ctx.ceilingDayMax, hitCap: ctx.hitCap }
  if (rememberHit(ctx.ceilingDayHits, source.id, now, daily)) return true
  const weekly = { windowMs: ctx.ceilingWeekWindowMs, maxHits: ctx.ceilingWeekMax, hitCap: ctx.hitCap }
  if (rememberHit(ctx.ceilingWeekHits, source.id, now, weekly)) return true
  if (rememberHit(ctx.globalHourHits, 'ceiling:global:hour', now, { windowMs: ctx.ceilingHourWindowMs, maxHits: ctx.globalHourMax, hitCap: ctx.hitCap })) return true
  if (rememberHit(ctx.globalDayHits, 'ceiling:global:day', now, { windowMs: ctx.globalDayWindowMs, maxHits: ctx.globalDayMax, hitCap: ctx.hitCap })) return true
  if (rememberHit(ctx.globalWeekHits, 'ceiling:global:week', now, { windowMs: ctx.ceilingWeekWindowMs, maxHits: ctx.globalWeekMax, hitCap: ctx.hitCap })) return true
  if (!source.hinted) return false
  return rememberHit(ctx.hintedHits, 'ceiling:hinted', now, { windowMs: ctx.ceilingWindowMs, maxHits: ctx.hintedMax, hitCap: ctx.hitCap })
}

function limited(ctx, ip, now, opts) {
  return rememberHit(ctx.hits, ip, now, opts)
}

async function admit(ctx, visitor, key, now, scale = 1) {
  const opts = { windowMs: ctx.windowMs, maxHits: ctx.maxHits * scale, hitCap: ctx.hitCap }
  const visitorMax = ctx.visitorMax * scale
  const slot = { visitorMax, visitorCap: ctx.visitorCap, quotaWindowMs: ctx.quotaWindowMs, now }
  const tag = tagFor(ctx, visitor)
  const question = key === 'questions' && scale === 1
  const mailOpts = { mailMax: ctx.mailMax, mailWindowMs: ctx.mailWindowMs, gapMs: ctx.mailVisitorGapMs, visitorCap: ctx.visitorCap }
  if (!ctx.persistLimits || !tag) {
    if (limited(ctx, visitor, now, opts)) return { refused: 'rate' }
    if (!takeVisitorSlot(ctx.visitors, visitor, key, slot)) return { refused: 'quota' }
    return question ? takeVisitorMail(ctx.mailSends, ctx.mailVisitors, visitor, now, mailOpts) : { mail: false }
  }
  if (typeof ctx.store.hitRefused === 'function' && await ctx.store.hitRefused(tag, now, opts)) {
    return { refused: 'rate' }
  }
  if (typeof ctx.store.quotaRefused === 'function' && await ctx.store.quotaRefused(tag, key, visitorMax, now, ctx.quotaWindowMs)) {
    return { refused: 'quota' }
  }
  return ctx.store.withLimits((state) => {
    if (rememberHit(state.hits, tag, now, opts)) return { refused: 'rate' }
    if (!takeVisitorSlot(state.visitors, tag, key, slot)) return { refused: 'quota' }
    return question ? takeVisitorMail(state.mail, mailVisitorMap(state), tag, now, mailOpts) : { mail: false }
  }, tag, now, limitWindows(ctx))
}

function mailVisitorMap(state) {
  if (!(state.mailVisitors instanceof Map)) state.mailVisitors = new Map()
  return state.mailVisitors
}

function limitWindows(ctx) {
  return { hitWindowMs: ctx.windowMs, quotaWindowMs: ctx.quotaWindowMs, mailGapMs: ctx.mailVisitorGapMs }
}

async function undoAdmit(ctx, visitor, key, admission) {
  const tag = tagFor(ctx, visitor)
  const mail = Boolean(admission && admission.mail)
  if (!ctx.persistLimits || !tag) {
    releaseVisitorSlot(ctx.visitors, visitor, key)
    if (mail) {
      releaseMailSend(ctx.mailSends)
      releaseVisitorMail(ctx.mailVisitors, visitor, admission)
    }
    return
  }
  await ctx.store.withLimits((state) => {
    releaseVisitorSlot(state.visitors, tag, key)
    if (mail) {
      releaseMailSend(state.mail)
      releaseVisitorMail(mailVisitorMap(state), tag, admission)
    }
  }, tag, Date.now(), limitWindows(ctx))
}

function staticPath(root, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  if (!rel || rel.endsWith('/')) return null
  if (rel === 'node_modules' || rel.startsWith('node_modules/')) return null
  if (rel === 'scripts' || rel.startsWith('scripts/')) return null
  if (rel === 'migrations' || rel.startsWith('migrations/')) return null
  if (rel === 'server.mjs' || rel === 'server.test.mjs' || rel === 'store.mjs' || rel === 'mail.mjs') return null
  if (rel === 'package.json' || rel === 'package-lock.json' || rel === 'facebook.txt') return null
  if (rel === 'cursor-app.json' || rel === 'vercel.json') return null
  const full = path.resolve(root, rel)
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep
  if (full !== root && !full.startsWith(rootPrefix)) return null
  const dataPrefix = path.resolve(root, 'data') + path.sep
  if (full.startsWith(dataPrefix)) return null
  const ext = path.extname(full).toLowerCase()
  if (!ALLOWED.has(ext) && !(ext === '.txt' && rel === 'robots.txt')) return null
  let real
  try {
    real = fs.realpathSync(full)
  } catch {
    return null
  }
  if (real !== root && !real.startsWith(rootPrefix)) return null
  if (real.startsWith(dataPrefix)) return null
  if (!fs.statSync(real).isFile()) return null
  return real
}

function wantsJsonResponse(req) {
  const type = req.headers['content-type'] || ''
  const accept = req.headers.accept || ''
  return type.includes('application/json') || accept.includes('application/json')
}

function ok(res, wantsJson, pathname, mailed = true) {
  if (wantsJson) return sendJson(res, 200, mailed ? { ok: true } : { ok: true, mailed: false })
  redirect(res, `${pathname.slice(1)}?saved=${mailed ? '1' : 'nomail'}`)
}

function fail(res, wantsJson, pathname, status, code) {
  if (wantsJson) return sendJson(res, status, { error: ERRORS[code] })
  redirect(res, `${pathname.slice(1)}?error=${code}`)
}

function parseUrl(value) {
  try {
    return new URL(value, 'http://127.0.0.1')
  } catch {
    return null
  }
}

function formatDate(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function sendJson(res, status, body) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body))
}

function sendText(res, status, body) {
  send(res, status, 'text/plain; charset=utf-8', body)
}

function closeAfter(res, req, status, body) {
  res.writeHead(status, { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(body, () => {
    req.destroy()
  })
}

function redirect(res, location) {
  res.writeHead(303, { ...SECURITY, Location: location, 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(`See ${location}\n`)
}

function send(res, status, type, body) {
  const headers = { ...SECURITY, 'Content-Type': type }
  // no-store keeps a page out of the back-forward cache, so Back cannot restore it.
  if (String(type).startsWith('text/html')) headers['Cache-Control'] = 'private, no-cache'
  res.writeHead(status, headers)
  res.end(body)
}

function ranAsScript() {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(path.resolve(entry)).href
}

if (ranAsScript()) {
  const port = Number(process.env.PORT || 4173)
  const host = process.env.HOST || '0.0.0.0'
  const server = createServer()
  server.listen(port, host, () => {
    console.log(`Simple Harvest site listening on port ${port}`)
  })
}
