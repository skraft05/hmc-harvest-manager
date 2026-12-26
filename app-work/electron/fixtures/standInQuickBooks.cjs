/**
 * A stand-in for the QuickBooks Online API, for tests and local runs. It never
 * contacts Intuit. Every name and amount in it is made up.
 *
 * It keeps what it is sent, answers the queries the app makes, works out what is
 * still open on a bill or invoice, and returns the first answer again when a
 * `requestid` is repeated, as Intuit documents.
 *
 * `faults` is a list of `{ on, how }`, each used once, on the next POST to `on`:
 * - `lost`   the transaction is saved, and the reply never arrives
 * - `down`   the request never arrives
 * - `error`  answered with HTTP 500 and nothing saved
 * - `refuse` answered with HTTP 400 and nothing saved
 */
'use strict'

const ENTITIES = { vendor: 'Vendor', customer: 'Customer', purchase: 'Purchase', bill: 'Bill', billpayment: 'BillPayment', invoice: 'Invoice', payment: 'Payment' }
const cents = (value) => Math.round(Number(value) * 100) / 100

function createStandIn({ companies = {}, honorsRequestId = true, now = () => new Date() } = {}) {
  const books = new Map()
  const faults = []
  const requests = []
  let nextId = 100

  function book(realmId) {
    if (!books.has(realmId)) {
      const given = companies[realmId] || {}
      const all = { Vendor: [], Customer: [], Account: [], Item: [], Purchase: [], Bill: [], BillPayment: [], Invoice: [], Payment: [] }
      for (const [entity, rows] of Object.entries(given)) if (Array.isArray(rows)) all[entity] = rows.map((row) => ({ ...row }))
      books.set(realmId, { name: given.name || `Company ${realmId}`, all, answered: new Map() })
    }
    return books.get(realmId)
  }

  const appliedTo = (rows, id, type) => cents(rows.flatMap((row) => row.Line || [])
    .filter((line) => (line.LinkedTxn || []).some((link) => link.TxnType === type && link.TxnId === id))
    .reduce((sum, line) => sum + Number(line.Amount), 0))

  function rowsOf(realmId, entity) {
    const { all } = book(realmId)
    if (entity === 'Bill') return all.Bill.map((row) => ({ ...row, Balance: cents(row.TotalAmt - appliedTo(all.BillPayment, row.Id, 'Bill')) }))
    if (entity === 'Invoice') return all.Invoice.map((row) => ({ ...row, Balance: cents(row.TotalAmt - appliedTo(all.Payment, row.Id, 'Invoice')) }))
    return all[entity] || []
  }

  function query(realmId, sql) {
    const [, entity] = /\bFROM\s+(\w+)/i.exec(sql) || []
    let rows = rowsOf(realmId, entity)
    const ids = /\bId\s+IN\s*\(([^)]*)\)/i.exec(sql)
    if (ids) {
      const wanted = new Set(ids[1].split(',').map((id) => id.trim().replace(/^'|'$/g, '')))
      rows = rows.filter((row) => wanted.has(row.Id))
    }
    const since = /MetaData\.LastUpdatedTime\s*>=\s*'([^']+)'/i.exec(sql)
    if (since) rows = rows.filter((row) => Date.parse(row.MetaData.LastUpdatedTime) >= Date.parse(since[1]))
    const start = Number((/STARTPOSITION\s+(\d+)/i.exec(sql) || [])[1] || 1) - 1
    const max = Number((/MAXRESULTS\s+(\d+)/i.exec(sql) || [])[1] || 100)
    const page = rows.slice(start, start + max)
    return { QueryResponse: page.length ? { [entity]: page } : {} }
  }

  function create(realmId, entity, body) {
    nextId += 1
    const at = now().toISOString()
    const row = { ...body, Id: String(nextId), MetaData: { CreateTime: at, LastUpdatedTime: at } }
    if (row.TotalAmt == null && Array.isArray(row.Line)) row.TotalAmt = cents(row.Line.reduce((sum, line) => sum + Number(line.Amount), 0))
    book(realmId).all[entity].push(row)
    return row
  }

  /** One API call. Returns `{ status, data }`, or null when the caller gets no reply. */
  function handle(method, rawUrl, body) {
    const url = new URL(rawUrl)
    const [, realmId, endpoint] = /\/v3\/company\/([^/]+)\/([^/?]+)/.exec(url.pathname) || []
    if (!realmId) return { status: 404, data: {} }
    requests.push({ method, realmId, endpoint, url: rawUrl, body })
    if (endpoint === 'companyinfo') return { status: 200, data: { CompanyInfo: { CompanyName: book(realmId).name } } }
    if (endpoint === 'query') return { status: 200, data: query(realmId, url.searchParams.get('query') || '') }
    const entity = ENTITIES[endpoint]
    if (method !== 'POST' || !entity) return { status: 404, data: {} }

    const at = faults.findIndex((fault) => fault.on === endpoint)
    const fault = at >= 0 ? faults.splice(at, 1)[0].how : ''
    if (fault === 'down') return null
    if (fault === 'error') return { status: 500, data: { Fault: { Error: [{ Message: 'Temporary error' }] } } }
    if (fault === 'refuse') return { status: 400, data: { Fault: { Error: [{ Message: 'Invalid reference' }] } } }

    const { answered } = book(realmId)
    const requestId = url.searchParams.get('requestid')
    if (honorsRequestId && requestId && answered.has(requestId)) return { status: 200, data: answered.get(requestId) }
    const data = { [entity]: create(realmId, entity, body) }
    if (requestId) answered.set(requestId, data)
    return fault === 'lost' ? null : { status: 200, data }
  }

  async function fetchImpl(url, init = {}) {
    const reply = handle(init.method || 'GET', String(url), init.body ? JSON.parse(init.body) : null)
    if (!reply) throw new TypeError('fetch failed')
    return { ok: reply.status < 400, status: reply.status, text: async () => JSON.stringify(reply.data) }
  }

  return {
    faults,
    requests,
    handle,
    fetchImpl,
    /** What the company's books hold for one kind of transaction. */
    rows: (realmId, entity) => rowsOf(realmId, entity),
    posts: (endpoint) => requests.filter((request) => request.method === 'POST' && (!endpoint || request.endpoint === endpoint)),
    remove(realmId, entity, id) {
      const { all } = book(realmId)
      all[entity] = all[entity].filter((row) => row.Id !== id)
    },
    add: create,
  }
}

module.exports = { createStandIn }
