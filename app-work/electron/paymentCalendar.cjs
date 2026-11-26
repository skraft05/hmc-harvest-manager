/**
 * Payment-reminder calendar invites (.ics).
 * One all-day event per contract tranche, dated 10 days before payoutDueDate.
 * No dollar amounts in titles or descriptions.
 */

'use strict'

const crypto = require('crypto')

const DAYS_BEFORE_DUE = 10

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function parseEmailList(value) {
  if (Array.isArray(value)) {
    return value
      .flatMap((v) => parseEmailList(v))
      .filter(Boolean)
  }
  const raw = String(value || '')
  if (!raw.trim()) return []
  const seen = new Set()
  const out = []
  for (const part of raw.split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase()
    if (!email.includes('@')) continue
    if (seen.has(email)) continue
    seen.add(email)
    out.push(email)
  }
  return out
}

/**
 * Recipients: payment office emails if set, else company email.
 * @param {{ email?: string, paymentOfficeEmails?: string | string[] } | null | undefined} company
 * @returns {string[]}
 */
function resolveRecipientEmails(company) {
  const office = parseEmailList(company?.paymentOfficeEmails)
  if (office.length) return office
  return parseEmailList(company?.email)
}

/**
 * @param {string} payoutDueDate YYYY-MM-DD
 * @returns {string | null} event date YYYY-MM-DD (due − 10 days)
 */
function eventDateFromDue(payoutDueDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(payoutDueDate || '').trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const dt = new Date(y, mo - 1, d)
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== mo - 1 ||
    dt.getDate() !== d
  ) {
    return null
  }
  dt.setDate(dt.getDate() - DAYS_BEFORE_DUE)
  const ey = dt.getFullYear()
  const em = String(dt.getMonth() + 1).padStart(2, '0')
  const ed = String(dt.getDate()).padStart(2, '0')
  return `${ey}-${em}-${ed}`
}

/**
 * Stable UID so re-sends update the same calendar event when possible.
 */
function inviteUid({ growerId, contractId, trancheId, payoutDueDate }) {
  const key = [
    String(growerId || ''),
    String(contractId || ''),
    String(trancheId || ''),
    String(payoutDueDate || ''),
  ].join('|')
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 20)
  return `hmc-pay-${hash}@hmc-harvest-manager.local`
}

function icsEscape(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\n')
}

function foldIcsLine(line) {
  const s = String(line)
  if (s.length <= 75) return s
  const parts = []
  let rest = s
  parts.push(rest.slice(0, 75))
  rest = rest.slice(75)
  while (rest.length) {
    parts.push(' ' + rest.slice(0, 74))
    rest = rest.slice(74)
  }
  return parts.join('\r\n')
}

function toIcsDate(yyyyMmDd) {
  return String(yyyyMmDd).replace(/-/g, '')
}

function utcStamp(d = new Date()) {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const ss = String(d.getUTCSeconds()).padStart(2, '0')
  return `${y}${m}${day}T${hh}${mm}${ss}Z`
}

function nextDayYmd(yyyyMmDd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd)
  if (!m) return yyyyMmDd
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  dt.setDate(dt.getDate() + 1)
  const y = dt.getFullYear()
  const mo = String(dt.getMonth() + 1).padStart(2, '0')
  const d = String(dt.getDate()).padStart(2, '0')
  return `${y}-${mo}-${d}`
}

function safeFilenamePart(s) {
  return String(s || '')
    .replace(/[^\w.\-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 48) || 'item'
}

/**
 * Build one RFC5545 VEVENT / VCALENDAR (no money figures).
 * @param {object} invite
 * @param {{ organizerEmail?: string, attendeeEmails?: string[] }} opts
 */
function buildIcs(invite, opts = {}) {
  const eventDate = invite.eventDate
  const endDate = nextDayYmd(eventDate)
  const uid = invite.uid
  const title = invite.title
  const description = invite.description
  const organizer = String(opts.organizerEmail || '').trim()
  const attendees = Array.isArray(opts.attendeeEmails)
    ? opts.attendeeEmails
    : []

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HMC Harvest Manager//Payment Reminders//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${utcStamp()}`,
    `DTSTART;VALUE=DATE:${toIcsDate(eventDate)}`,
    `DTEND;VALUE=DATE:${toIcsDate(endDate)}`,
    `SUMMARY:${icsEscape(title)}`,
    `DESCRIPTION:${icsEscape(description)}`,
  ]

  if (organizer && organizer.includes('@')) {
    lines.push(`ORGANIZER:mailto:${organizer}`)
  }
  for (const email of attendees) {
    if (!email || !email.includes('@')) continue
    lines.push(
      `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${email}`,
    )
  }

  lines.push('TRANSP:TRANSPARENT', 'STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR')

  return lines.map(foldIcsLine).join('\r\n') + '\r\n'
}

/**
 * @param {{
 *   growers?: Array<{ id: string, name?: string, active?: boolean }>,
 *   contracts?: Array<{ id: string, growerId: string, name?: string, active?: boolean, tranches?: Array<{ id?: string, label?: string, option?: string, payoutDueDate?: string }> }>,
 *   companyProfile?: object,
 *   growerId?: string | null,
 * }} payload
 */
function buildPaymentInvites(payload = {}) {
  const growers = Array.isArray(payload.growers) ? payload.growers : []
  const contracts = Array.isArray(payload.contracts) ? payload.contracts : []
  const company = payload.companyProfile || {}
  const filterId = payload.growerId ? String(payload.growerId) : null

  const growerById = new Map(growers.map((g) => [g.id, g]))
  const recipients = resolveRecipientEmails(company)
  const organizer =
    recipients[0] || parseEmailList(company.email)[0] || ''

  /** @type {Array<object>} */
  const invites = []
  const growerIds = new Set()

  for (const contract of contracts) {
    if (!contract) continue
    if (filterId && String(contract.growerId) !== filterId) continue
    if (contract.active === false && !filterId) continue
    const grower = growerById.get(contract.growerId)
    if (!grower) continue
    if (grower.active === false && !filterId) continue

    const tranches = Array.isArray(contract.tranches) ? contract.tranches : []
    for (const tranche of tranches) {
      const due = String(tranche?.payoutDueDate || '').trim()
      const eventDate = eventDateFromDue(due)
      if (!eventDate) continue

      const optionLabel =
        String(tranche.label || tranche.option || 'Option').trim() || 'Option'
      const growerName = String(grower.name || 'Grower').trim() || 'Grower'
      const contractName =
        String(contract.name || 'Contract').trim() || 'Contract'
      const trancheId = String(tranche.id || `${optionLabel}-${due}`)
      const uid = inviteUid({
        growerId: grower.id,
        contractId: contract.id,
        trancheId,
        payoutDueDate: due,
      })
      const title = `Payment due soon — ${growerName} / ${optionLabel}`
      const description = [
        `Grower: ${growerName}`,
        `Contract: ${contractName}`,
        `Option: ${optionLabel}`,
        `Payout due date: ${due}`,
        `Reminder date: ${eventDate} (10 days before due)`,
        'Reminder only — no amounts.',
      ].join('\n')

      const filename = [
        'payment',
        safeFilenamePart(growerName),
        safeFilenamePart(optionLabel),
        due,
      ].join('_') + '.ics'

      const invite = {
        uid,
        title,
        description,
        eventDate,
        payoutDueDate: due,
        growerId: grower.id,
        growerName,
        contractId: contract.id,
        contractName,
        trancheId,
        optionLabel,
        filename,
      }
      invite.ics = buildIcs(invite, {
        organizerEmail: organizer,
        attendeeEmails: recipients,
      })
      invites.push(invite)
      growerIds.add(grower.id)
    }
  }

  invites.sort((a, b) => {
    const d = String(a.eventDate).localeCompare(String(b.eventDate))
    if (d) return d
    return String(a.growerName).localeCompare(String(b.growerName))
  })

  return {
    invites,
    recipients,
    organizer,
    inviteCount: invites.length,
    growerCount: growerIds.size,
    summary:
      invites.length === 0
        ? 'No payment invites (set payout due dates on Growers → contracts).'
        : `${invites.length} invite${invites.length === 1 ? '' : 's'} for ${growerIds.size} grower${growerIds.size === 1 ? '' : 's'}${
            recipients.length
              ? ` → ${recipients.join(', ')}`
              : ' → (no company / payment office email set)'
          }`,
  }
}

module.exports = {
  DAYS_BEFORE_DUE,
  parseEmailList,
  resolveRecipientEmails,
  eventDateFromDue,
  inviteUid,
  buildIcs,
  buildPaymentInvites,
}
