/**
 * The date and time boxes on the load forms. An empty box means "now", worked
 * out when the load is saved, so a form left open never saves an old time.
 * A typed date for another day has no "now": its time must be typed per load.
 */

'use strict'

const pad = (n) => String(n).padStart(2, '0')
const dayOf = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
const clockOf = (now = new Date()) => `${pad(now.getHours())}:${pad(now.getMinutes())}`

/** What the boxes show for what was typed ('' when nothing was). */
function shown(date, time, now = new Date()) {
  const day = date || dayOf(now)
  return { date: day, time: time || (day === dayOf(now) ? clockOf(now) : '') }
}

/** Why the load cannot be saved with this date and time, or ''. */
function problem(date, time, now = new Date()) {
  const at = shown(date, time, now)
  if (!at.time) return 'Enter the time this load arrived. The date is not today, so the time is not filled in.'
  const when = new Date(`${at.date}T${at.time}`)
  if (Number.isNaN(when.getTime()) || when.getFullYear() < 2000) return 'Check the date and time this load arrived.'
  if (when.getTime() > now.getTime() + 24 * 3600 * 1000) return 'The date this load arrived is in the future. Check it.'
  return ''
}

/** The date fields a High Moisture Corn load keeps. */
function stamp(date, time, now = new Date()) {
  const at = shown(date, time, now)
  const when = date || time ? new Date(`${at.date}T${at.time}`) : now
  return { date: at.date, timeArrived: at.time, createdAt: when.toISOString() }
}

/** What stays typed for the next load: a date for another day, so a stack of old tickets goes in under one date. */
const nextDate = (date, now = new Date()) => (date && date !== dayOf(now) ? date : '')

module.exports = { dayOf, clockOf, shown, problem, stamp, nextDate }
