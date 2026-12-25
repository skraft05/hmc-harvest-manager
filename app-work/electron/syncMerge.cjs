/**
 * Three-way merge of one shared record.
 *
 * `base` is the copy both computers started from (undefined when there is
 * none), `mine` is this computer's, `theirs` is the one already shared. A field
 * only one side changed takes that change. A field both changed keeps the
 * shared value, and the other value is reported so a person can choose it.
 *
 * Pure functions.
 */
'use strict'

/** Numbers handed out in order. The higher one is right, so a number is never handed out twice. */
const COUNTERS = new Set(['nextQuoteNumber', 'nextSaleNumber', 'seq', 'labSeq', 'shipSeq', 'rev'])
/** Notes, stamps, fetched quotes and password hashes: the shared value stands and nobody is asked. */
const QUIET = /(?:At|Salt|Hash)$|^(?:fileNote|importHistory|adminRecovery|seededDemo|exampleTrucksApplied|version)$/
const QUIET_RECORDS = new Set(['cass:cme_market'])

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function canon(value) {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`
  return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canon(value[key])}`).join(',')}}`
}

const same = (a, b) => a === b || canon(a) === canon(b)

function isBlank(value) {
  if (value === undefined || value === null || value === '' || value === 0) return true
  if (Array.isArray(value)) return value.every(isBlank)
  if (isObject(value)) return Object.values(value).every(isBlank)
  return false
}

const idOf = (item) => (isObject(item) && item.id != null && item.id !== '' ? String(item.id) : '')

function byId(list) {
  if (!Array.isArray(list)) return null
  const map = new Map()
  for (const item of list) {
    const id = idOf(item)
    if (!id || map.has(id)) return null
    map.set(id, item)
  }
  return map
}

/**
 * A contract's pricing options are shares of its tons. The rows only mean something
 * together, so two versions of the list can't be added up into one.
 */
const shareOf = (item) => (isObject(item) ? Number(item.percentOfTons) : NaN)
const isShares = (list) => list.some((item) => Number.isFinite(shareOf(item)))
const shareTotal = (list) => Math.round(list.reduce((sum, item) => sum + (shareOf(item) || 0), 0) * 1e6)

/** Nothing in one row speaks against it being the other: every value is the same, or blank in one. */
const agree = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
  .every((key) => key === 'id' || same(a[key], b[key]) || isBlank(a[key]) || isBlank(b[key]))

/**
 * The app gives a contract without fields or pricing rows its first ones with a random
 * id, so one row can have another id on each computer. `mine` gets the shared id.
 */
function withSharedIds(mine, theirs, sameRows) {
  const mineIds = new Set(mine.map(idOf))
  const theirIds = new Set(theirs.map(idOf))
  const free = theirs.filter((item) => idOf(item) && !mineIds.has(idOf(item)))
  return mine.map((item) => {
    if (!idOf(item) || theirIds.has(idOf(item))) return item
    const at = free.findIndex((other) => agree(other, item))
    if (at < 0) return item
    const [{ id }] = free.splice(at, 1)
    sameRows.push([item.id, id])
    return { ...item, id }
  })
}

/**
 * @returns {{ value: any, conflicts: { path: string[], mine: any, theirs: any }[], sameRows: [string, string][] }}
 * `sameRows` are rows that had two ids: the one in `mine`, then the one that stays.
 * With `keepReal`, a blank in `theirs` never replaces something real in `mine`.
 */
function merge(base, mine, theirs, { recordId = '', keepReal = false } = {}) {
  const conflicts = []
  const sameRows = []
  const quietRecord = QUIET_RECORDS.has(recordId)

  function walk(b, m, t, path) {
    if (same(m, t)) return t === undefined ? m : t
    if (keepReal && isBlank(t) && !isBlank(m)) return m
    if (b !== undefined) {
      if (same(m, b)) return t
      if (same(t, b)) return m
    } else {
      if (isBlank(m)) return t === undefined ? m : t
      if (isBlank(t)) return m
    }
    if (m === undefined) return t
    if (t === undefined) return m

    if (isObject(m) && isObject(t)) return walkObject(isObject(b) ? b : b === undefined ? undefined : {}, m, t, path)
    if (Array.isArray(m) && Array.isArray(t)) {
      const shares = isShares(m) && isShares(t)
      const before = conflicts.length
      const merged = walkList(b, shares || path.at(-1) === 'fields' ? withSharedIds(m, t, sameRows) : m, t, path)
      const total = merged && shares ? shareTotal(merged) : null
      if (merged && (!shares || total === shareTotal(m) || total === shareTotal(t))) return merged
      conflicts.length = before
    }

    if (path.some((part) => COUNTERS.has(part)) && Number.isFinite(Number(m)) && Number.isFinite(Number(t))) return Math.max(Number(m), Number(t))
    if (!quietRecord && !path.some((part) => QUIET.test(part))) conflicts.push({ path, mine: m, theirs: t })
    return t
  }

  function walkObject(b, m, t, path) {
    const out = {}
    for (const key of new Set([...Object.keys(t), ...Object.keys(m)])) {
      const value = walk(b === undefined ? undefined : b[key], m[key], t[key], [...path, key])
      if (value !== undefined) out[key] = value
    }
    return out
  }

  function walkList(b, m, t, path) {
    const mineById = byId(m)
    const theirsById = byId(t)
    if (mineById && theirsById) {
      const baseById = byId(b) || new Map()
      const out = []
      for (const id of new Set([...theirsById.keys(), ...mineById.keys()])) {
        const was = baseById.get(id)
        const mineRow = mineById.get(id)
        const theirRow = theirsById.get(id)
        if (!mineRow || !theirRow) {
          const kept = mineRow || theirRow
          // Taken off on one side and not touched on the other: it stays off.
          if (was === undefined || !same(kept, was)) out.push(kept)
          continue
        }
        out.push(walk(was, mineRow, theirRow, [...path, `#${id}`]))
      }
      return out
    }
    // A list without ids that both sides only added to keeps every addition. Without a common
    // start there is no telling an addition from a change, such as a new price tier from an edited one.
    if (!Array.isArray(b)) return null
    const known = new Set(b.map(canon))
    const inMine = new Set(m.map(canon))
    const inTheirs = new Set(t.map(canon))
    if ([...known].some((item) => !inMine.has(item) || !inTheirs.has(item))) return null
    return [...t, ...m.filter((item) => !inTheirs.has(canon(item)))]
  }

  return { value: walk(base, mine, theirs, []), conflicts, sameRows }
}

/** Put `value` at `path` (as merge reports it) in a copy of `record`. A row that is gone is left out. */
function putAt(record, path, value) {
  if (!path.length) return value
  const [head, ...rest] = path
  if (head.startsWith('#') && Array.isArray(record)) {
    return record.map((item) => (idOf(item) === head.slice(1) ? putAt(item, rest, value) : item))
  }
  if (!isObject(record)) return record
  return { ...record, [head]: putAt(record[head] === undefined && rest.length ? {} : record[head], rest, value) }
}

module.exports = { canon, same, isBlank, merge, putAt }
