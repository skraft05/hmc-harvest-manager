'use strict'

const M = require('./cassMath.cjs')

const DEFAULT_AP_ACCOUNT = 'Accounts Payable'
const DEFAULT_AR_ACCOUNT = 'Accounts Receivable'

const ACCOUNT_FIELDS = [
  { key: 'grower', label: 'Grower payout expense', hint: 'Expense account for grower crop payouts' },
  { key: 'landowner', label: 'Landowner split expense', hint: 'Expense account for separate landowner checks or bills' },
  { key: 'hauler', label: 'Hauling expense', hint: 'Expense account for trucking / hauling companies' },
  { key: 'chopper', label: 'Chopping expense', hint: 'Expense account for chopping companies' },
  { key: 'mobilization', label: 'Mobilization expense', hint: 'Only needed when a chopper or hauler has mobilization pay' },
  { key: 'fuelDeduct', label: 'Fuel deduct / offset', hint: 'Only needed when a chopper or hauler has a fuel deduction' },
  { key: 'mileageDeduct', label: 'Mileage deduct / offset', hint: 'Only needed when a grower has a mileage deduction' },
]

const UNSCHEDULED = 'unscheduled'

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function money(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function slugPart(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function payeeKey(role, idOrName) {
  const cleanRole = cleanText(role).toLowerCase() || 'payee'
  const raw = cleanText(idOrName)
  if (!raw) return ''
  return `${cleanRole}:${raw}`
}

function landownerPayeeKey(name) {
  const slug = slugPart(name)
  return slug ? `landowner:${slug}` : ''
}

function defaultQbIifState() {
  return {
    bankAccount: '',
    apAccount: DEFAULT_AP_ACCOUNT,
    arAccount: DEFAULT_AR_ACCOUNT,
    resellProductAccount: '',
    resellFreightAccount: '',
    resellProductItem: '',
    resellFreightItem: '',
    accounts: {
      grower: '',
      landowner: '',
      hauler: '',
      chopper: '',
      mobilization: '',
      fuelDeduct: '',
      mileageDeduct: '',
    },
    vendors: {},
    customers: {},
  }
}

function normalizeQbIifState(raw) {
  const base = defaultQbIifState()
  if (!raw || typeof raw !== 'object') return base
  const accounts = { ...base.accounts }
  if (raw.accounts && typeof raw.accounts === 'object') {
    for (const key of Object.keys(base.accounts)) {
      accounts[key] = typeof raw.accounts[key] === 'string' ? raw.accounts[key] : ''
    }
  }
  const vendors = {}
  if (raw.vendors && typeof raw.vendors === 'object') {
    for (const [k, v] of Object.entries(raw.vendors)) {
      if (typeof k === 'string' && k && typeof v === 'string') {
        vendors[k] = v
      }
    }
  }
  const customers = {}
  if (raw.customers && typeof raw.customers === 'object') {
    for (const [k, v] of Object.entries(raw.customers)) {
      if (typeof k === 'string' && k && typeof v === 'string') {
        customers[k] = v
      }
    }
  }
  return {
    bankAccount: typeof raw.bankAccount === 'string' ? raw.bankAccount : '',
    apAccount: typeof raw.apAccount === 'string' && raw.apAccount.trim() ? raw.apAccount : DEFAULT_AP_ACCOUNT,
    arAccount: typeof raw.arAccount === 'string' && raw.arAccount.trim() ? raw.arAccount : DEFAULT_AR_ACCOUNT,
    resellProductAccount: typeof raw.resellProductAccount === 'string' ? raw.resellProductAccount : '',
    resellFreightAccount: typeof raw.resellFreightAccount === 'string' ? raw.resellFreightAccount : '',
    resellProductItem: typeof raw.resellProductItem === 'string' ? raw.resellProductItem : '',
    resellFreightItem: typeof raw.resellFreightItem === 'string' ? raw.resellFreightItem : '',
    accounts,
    vendors,
    customers,
  }
}

/**
 * Formats YYYY-MM-DD (or Date / ISO string) into QuickBooks IIF MM/DD/YYYY.
 */
function formatIifDate(value) {
  if (!value) return ''
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return ''
    const mm = String(value.getMonth() + 1).padStart(2, '0')
    const dd = String(value.getDate()).padStart(2, '0')
    return `${mm}/${dd}/${value.getFullYear()}`
  }
  const raw = String(value).trim()
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (isoMatch) {
    return `${isoMatch[2]}/${isoMatch[3]}/${isoMatch[1]}`
  }
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (usMatch) {
    return `${usMatch[1].padStart(2, '0')}/${usMatch[2].padStart(2, '0')}/${usMatch[3]}`
  }
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return ''
  return formatIifDate(parsed)
}

function formatIifAmount(value) {
  const n = money(value)
  return (Math.abs(n) < 0.005 ? 0 : n).toFixed(2)
}

function addressText(value) {
  if (!value) return ''
  if (typeof value === 'string') return cleanText(value)
  if (typeof value === 'object') return cleanText(value.address || value.formatted || '')
  return ''
}

function extractPartyContact(party, fallbackName = '') {
  const p = party && typeof party === 'object' ? party : {}
  return {
    name: cleanText(p.name || fallbackName),
    contactName: cleanText(p.contactName || ''),
    phone: cleanText(p.phone || ''),
    email: cleanText(p.email || ''),
    address: addressText(p.billingAddress) || addressText(p.address),
  }
}

function customerKey(customerId, customerName) {
  const cid = cleanText(customerId)
  if (cid) return `customer:${cid}`
  const slug = slugPart(customerName)
  return slug ? `customer:${slug}` : ''
}

/**
 * One payee's loads, from the payout calendar's shares: what each load pays on
 * each due date. `amountField` is `grower` or `landowner`.
 */
function payeeLoadsFrom(shares, amountField, idOf) {
  const byLoad = new Map()
  for (const share of shares) {
    const amount = num(share[amountField])
    if (!(amount > 0)) continue
    const facts = share.load
    const id = idOf(share)
    if (!byLoad.has(id)) {
      byLoad.set(id, {
        baseLoadId: id,
        // Payments recorded before loads were keyed by their saved id are under the ticket number.
        ticketKey: cleanText(facts.ticketNumber),
        ticketNumber: cleanText(facts.ticketNumber) || id,
        date: facts.date,
        tons: facts.tons,
        moisturePct: facts.moisturePct,
        rate: facts.rate,
        ...(facts.assessment ? { assessment: facts.assessment } : {}),
        contractId: share.contractId,
        // The mileage deduction taken out of each dollar on the check.
        deductRate: facts.onCheck > 0 ? facts.deduct / facts.onCheck : 0,
        dues: [],
      })
    }
    const { dues } = byLoad.get(id)
    const due = dues.find((item) => item.key === share.key)
    if (due) due.amount = money(due.amount + amount)
    else dues.push({ key: share.key, amount })
  }
  for (const load of byLoad.values()) load.dues.sort((x, y) => dueOrder(x.key, y.key))
  return [...byLoad.values()]
}

/** Dates in order, with money that has no date last. */
function dueOrder(a, b) {
  if (a === b) return 0
  if (a === UNSCHEDULED) return 1
  if (b === UNSCHEDULED) return -1
  return a < b ? -1 : 1
}

/**
 * One payee's checks. Tranche mode is one check per due date, each listing only
 * the loads paid on that date. Full mode is one check for everything.
 */
function payeeEntries({ settlementKey, payeeLoads, trancheMode, withDeduct, describe, ...common }) {
  const keys = [...new Set(payeeLoads.flatMap((load) => load.dues.map((due) => due.key)))].sort(dueOrder)
  const split = trancheMode === 'tranche' && keys.length > 1
  return (split ? keys : ['']).map((key) => {
    const loads = payeeLoads
      .map(({ dues, ticketKey, deductRate, ...load }) => {
        const net = money(dues.filter((due) => !key || due.key === key).reduce((sum, due) => sum + due.amount, 0))
        return {
          loadId: key ? `${load.baseLoadId}:${key}` : load.baseLoadId,
          ...load,
          net,
          mileageDeduct: withDeduct ? money(net * deductRate) : 0,
          dueDate: key,
        }
      })
      .filter((load) => load.net > 0)
    const net = money(loads.reduce((sum, load) => sum + load.net, 0))
    const deduct = money(loads.reduce((sum, load) => sum + load.mileageDeduct, 0))
    const text = describe(key)
    const onlyDate = trancheMode === 'tranche' && keys.length === 1 ? keys[0] : key
    return {
      ...common,
      id: key ? `${settlementKey}:${key}` : settlementKey,
      settlementKey,
      dueDate: onlyDate === UNSCHEDULED ? '' : onlyDate,
      net,
      memo: text.memo,
      lines: deduct > 0
        ? [
            { accountKey: 'grower', amount: money(net + deduct), memo: `${common.commodityName} grower gross payout` },
            { accountKey: 'mileageDeduct', amount: money(-deduct), memo: `${common.commodityName} mileage deduction` },
          ]
        : [{ accountKey: common.role, amount: net, memo: text.line }],
      loads,
      payeeLoads,
    }
  })
}

function calendarFor(input) {
  return M.payoutCalendar({
    commodity: input.commodity || 'corn_silage',
    growers: input.growers || [],
    contracts: input.contracts || [],
    loads: input.loads || [],
    lines: input.lines || [],
    settings: input.settings || {},
    calculateLoad: input.calculateLoad,
  })
}

/** What to know before paying: loads held off the check, which are never exported or sent, and payout shares that do not add up to 100%. */
function collectPayNotes(input = {}) {
  return calendarFor(input).rows.flatMap((row) =>
    M.calendarNotes(row, input.commodity || 'corn_silage').map((note) => ({ payeeName: row.growerName, note })))
}

/**
 * Collects settlement payout entries (growers, landowner splits, haulers, choppers)
 * from one commodity's data using the same math as the printable settlement sheets
 * and payout calendar (`cassMath.cjs` + `hmcRules.cjs`).
 *
 * `input.trancheMode`:
 * - `'tranche'` (default): keeps existing multi-tranche due-date splits
 * - `'full'`: collapses multi-tranche due dates into one 100% pay-now entry per grower/landowner
 *
 * Each entry has `partyId`, and `missingPayee` when that grower or company is not
 * on file. A payment with a missing payee must never be sent.
 */
function collectCommodityEntries(input = {}) {
  return collectEntries(input).map((entry) => {
    const [, role, partyId] = entry.id.split(':')
    const onFile = { grower: input.growers, landowner: input.growers, hauler: input.truckingCompanies, chopper: input.choppers }[role]
    if ((Array.isArray(onFile) ? onFile : []).some((item) => item && item.id === partyId)) return { ...entry, partyId, missingPayee: null }
    const party = role === 'landowner' ? 'grower' : role
    const loads = entry.commodity === 'hmc' ? input.loads : input.lines
    const field = { grower: 'growerId', hauler: 'truckingCompanyId', chopper: 'chopperId' }[party]
    const tickets = (loads || []).filter((load) => load && load[field] === partyId).map((load) => cleanText(load.ticketNumber || load.id)).filter(Boolean)
    return { ...entry, partyId, missingPayee: { role: party, tickets } }
  })
}

/** The first day a hauler or chopper worked this season. A payment made well before it was for another season. */
function firstDateOf(lines, field, partyId) {
  return lines.filter((line) => line && line[field] === partyId && line.date).map((line) => line.date).sort()[0] || ''
}

/** Why each payment with no matching grower or company was stopped, naming its loads. */
function missingPayeeErrors(entries) {
  return (entries || [])
    .filter((entry) => entry && entry.missingPayee && num(entry.net) > 0)
    .map((entry) => {
      const { role, tickets } = entry.missingPayee
      const what = `${entry.commodityName} ${entry.role} payment of $${money(entry.net).toFixed(2)}${entry.dueDate ? ` due ${entry.dueDate}` : ''}`
      const loads = tickets.length ? ` Tickets: ${tickets.join(', ')}.` : ''
      return `Not sent: the ${what} has no matching ${role} on file.${loads} Set the ${role} on these loads or add it back, then send again.`
    })
}

function collectEntries(input = {}) {
  const commodity = input.commodity || 'corn_silage'
  const commodityName = M.commodityLabel(commodity)
  const trancheMode = input.trancheMode === 'full' ? 'full' : 'tranche'
  const include = {
    grower: input.include?.grower !== false,
    landowner: input.include?.landowner !== false,
    hauler: input.include?.hauler !== false,
    chopper: input.include?.chopper !== false,
  }
  const growers = Array.isArray(input.growers) ? input.growers : []
  const choppers = Array.isArray(input.choppers) ? input.choppers : []
  const truckingCompanies = Array.isArray(input.truckingCompanies) ? input.truckingCompanies : []
  const lines = Array.isArray(input.lines) ? input.lines : []
  const entries = []

  if (include.grower || include.landowner) {
    const hmc = commodity === 'hmc'
    for (const row of calendarFor({ ...input, commodity }).rows) {
      const grower = growers.find((item) => item.id === row.growerId) || { id: row.growerId, name: row.growerName }
      const growerName = grower.name || row.growerName || 'Grower'
      const common = { commodity, commodityName, trancheMode }
      // One dry corn load can fill two contracts, each with its own landowner.
      const contractsOf = new Map()
      for (const { load, contractId } of row.shares) contractsOf.set(load.loadId, (contractsOf.get(load.loadId) || new Set()).add(contractId))
      const loadIdOf = ({ load }) => cleanText(load.loadId) || `no-ticket-${load.keyDate ?? load.date}-${load.tons}`
      if (include.grower && row.total > 0) {
        const afterSplit = !hmc && row.landowners.some((owner) => owner.total > 0)
        entries.push(...payeeEntries({
          ...common,
          settlementKey: `${commodity}:grower:${row.growerId}`,
          role: 'grower',
          payeeKey: payeeKey('grower', row.growerId || row.growerName),
          payeeName: growerName,
          contact: extractPartyContact(grower, growerName),
          payeeLoads: payeeLoadsFrom(row.shares, 'grower', loadIdOf),
          withDeduct: !afterSplit,
          describe: (key) => {
            const notes = [afterSplit ? 'after landowner split' : '', key].filter(Boolean).join(', ')
            return {
              memo: `${commodityName} grower settlement${notes ? ` (${notes})` : ''}`,
              line: `${commodityName} grower ${afterSplit ? 'share' : 'payout'}`,
            }
          },
        }))
      }
      if (!include.landowner) continue
      for (const owner of row.landowners) {
        if (!(owner.total > 0)) continue
        entries.push(...payeeEntries({
          ...common,
          settlementKey: `${commodity}:landowner:${row.growerId}:${owner.contractId || owner.name}`,
          role: 'landowner',
          payeeKey: landownerPayeeKey(owner.name),
          payeeName: owner.name || 'Landowner',
          contact: extractPartyContact(owner, owner.name || 'Landowner'),
          payeeLoads: payeeLoadsFrom(
            row.shares.filter((share) => share.contractId === owner.contractId),
            'landowner',
            (share) => (contractsOf.get(share.load.loadId).size > 1 ? `${loadIdOf(share)}:${share.contractId}` : loadIdOf(share)),
          ),
          withDeduct: false,
          describe: (key) => ({
            memo: `${commodityName} landowner split (${owner.percent}% for ${growerName}${key ? `, ${key}` : ''})`,
            line: `${commodityName} landowner share (${owner.percent}%)`,
          }),
        }))
      }
    }
    if (hmc) return entries
  }

  const dry = M.isDryCorn(commodity)
  const haulDm = M.F.contractRule(commodity)?.haulTargetDmPct
  // The memo says it too, so a payment read back from QuickBooks is known to be on these tons (quickbooksRecovery.cjs).
  const workMoisture = haulDm ? { payMoisturePct: 100 - haulDm } : {}
  const atMoisture = haulDm ? ` at ${100 - haulDm}% moisture` : ''

  if (include.hauler && !dry) {
    const haulerIds = M.settlementParties('trucking', lines).filter(Boolean)
    for (const haulerId of haulerIds) {
      const company = truckingCompanies.find((item) => item.id === haulerId) || { id: haulerId, name: 'Hauler' }
      const settlement = M.settlementFor('trucking', haulerId, lines, { company, commodity })
      const net = money(settlement.net)
      if (!(net > 0)) continue

      const splLines = []
      const gross = money(settlement.gross)
      const mob = money(settlement.mobilization)
      const deduct = money(settlement.deductions)
      if (gross > 0) splLines.push({ accountKey: 'hauler', amount: gross, memo: `${commodityName} hauling` })
      if (mob > 0) splLines.push({ accountKey: 'mobilization', amount: mob, memo: `${commodityName} mobilization` })
      if (deduct > 0) splLines.push({ accountKey: 'fuelDeduct', amount: money(-deduct), memo: `${commodityName} fuel deduction` })
      if (!splLines.length) splLines.push({ accountKey: 'hauler', amount: net, memo: `${commodityName} hauling` })

      entries.push({
        id: `${commodity}:hauler:${haulerId}`,
        role: 'hauler',
        commodity,
        commodityName,
        payeeKey: payeeKey('hauler', haulerId),
        payeeName: company.name || 'Hauler',
        contact: extractPartyContact(company, 'Hauler'),
        dueDate: '',
        firstDate: firstDateOf(lines, 'truckingCompanyId', haulerId),
        net,
        ...workMoisture,
        memo: `${commodityName} hauling settlement${atMoisture}`,
        lines: splLines,
      })
    }
  }

  if (include.chopper && !dry) {
    const chopperIds = M.settlementParties('chopper', lines).filter(Boolean)
    for (const chopperId of chopperIds) {
      const company = choppers.find((item) => item.id === chopperId) || { id: chopperId, name: 'Chopper' }
      const settlement = M.settlementFor('chopper', chopperId, lines, { company, commodity })
      const net = money(settlement.net)
      if (!(net > 0)) continue

      const splLines = []
      const gross = money(settlement.gross)
      const mob = money(settlement.mobilization)
      const deduct = money(settlement.deductions)
      if (gross > 0) splLines.push({ accountKey: 'chopper', amount: gross, memo: `${commodityName} chopping` })
      if (mob > 0) splLines.push({ accountKey: 'mobilization', amount: mob, memo: `${commodityName} mobilization` })
      if (deduct > 0) splLines.push({ accountKey: 'fuelDeduct', amount: money(-deduct), memo: `${commodityName} fuel deduction` })
      if (!splLines.length) splLines.push({ accountKey: 'chopper', amount: net, memo: `${commodityName} chopping` })

      entries.push({
        id: `${commodity}:chopper:${chopperId}`,
        role: 'chopper',
        commodity,
        commodityName,
        payeeKey: payeeKey('chopper', chopperId),
        payeeName: company.name || 'Chopper',
        contact: extractPartyContact(company, 'Chopper'),
        dueDate: '',
        firstDate: firstDateOf(lines, 'chopperId', chopperId),
        net,
        ...workMoisture,
        memo: `${commodityName} chopping settlement${atMoisture}`,
        lines: splLines,
      })
    }
  }

  return entries
}

/**
 * Validates that every required QuickBooks account and vendor mapping is filled
 * before generating the `.IIF` file.
 */
function validateQbIifExport({ entries = [], config = {}, entryType = 'check' }) {
  const cfg = normalizeQbIifState(config)
  const mode = entryType === 'bill' ? 'bill' : 'check'
  const missingAccounts = []
  const missingVendors = []
  const seenAccountKeys = new Set()
  const seenVendorKeys = new Set()

  if (mode === 'check') {
    if (!cleanText(cfg.bankAccount)) {
      missingAccounts.push({ key: 'bankAccount', label: 'Bank account for checks' })
    }
  } else if (!cleanText(cfg.apAccount)) {
    missingAccounts.push({ key: 'apAccount', label: 'Accounts Payable account for bills' })
  }

  const accountLabelByKey = Object.fromEntries(ACCOUNT_FIELDS.map((item) => [item.key, item.label]))

  for (const entry of entries) {
    if (!entry || !(num(entry.net) > 0)) continue
    const vendorName = cleanText(cfg.vendors[entry.payeeKey])
    if (!vendorName && !entry.missingPayee && !seenVendorKeys.has(entry.payeeKey)) {
      seenVendorKeys.add(entry.payeeKey)
      missingVendors.push({
        payeeKey: entry.payeeKey,
        payeeName: entry.payeeName,
        role: entry.role,
      })
    }
    for (const line of entry.lines || []) {
      const acctKey = line.accountKey
      if (!acctKey || seenAccountKeys.has(acctKey)) continue
      if (!cleanText(cfg.accounts[acctKey])) {
        seenAccountKeys.add(acctKey)
        missingAccounts.push({
          key: acctKey,
          label: accountLabelByKey[acctKey] || acctKey,
        })
      }
    }
  }

  const errors = missingPayeeErrors(entries)
  for (const acct of missingAccounts) {
    errors.push(`Missing QuickBooks account name: ${acct.label}`)
  }
  for (const vend of missingVendors) {
    errors.push(`Missing QuickBooks vendor name for ${vend.role}: ${vend.payeeName}`)
  }

  return {
    ok: errors.length === 0,
    errors,
    missingAccounts,
    missingVendors,
  }
}

/**
 * Generates a QuickBooks Desktop `.IIF` string (CRLF, tab-delimited) from
 * validated settlement entries.
 *
 * - Direct checks: `TRNSTYPE=CHECK`, `ACCNT=<bankAccount>`, `TOPRINT=Y`, blank `DOCNUM`
 * - Bills: `TRNSTYPE=BILL`, `ACCNT=<apAccount>`, `TOPRINT=N`, optional `DUEDATE`
 * - Every transaction balances to $0.00 (`TRNS` negative net + `SPL` lines sum to +net).
 * - `NAME` is populated ONLY on `TRNS` lines and left blank on `SPL` lines so
 *   QuickBooks does not misinterpret split lines as customer/job assignments.
 */
function generateIif({ entries = [], config = {}, entryType = 'check', txnDate = '' }) {
  const cfg = normalizeQbIifState(config)
  const mode = entryType === 'bill' ? 'bill' : 'check'
  const validation = validateQbIifExport({ entries, config: cfg, entryType: mode })
  if (!validation.ok) {
    return {
      ok: false,
      iif: '',
      count: 0,
      total: 0,
      ...validation,
    }
  }

  const trnsType = mode === 'bill' ? 'BILL' : 'CHECK'
  const trnsAccount = cleanText(mode === 'bill' ? cfg.apAccount : cfg.bankAccount)
  const toPrint = mode === 'check' ? 'Y' : 'N'
  const dateStr = formatIifDate(txnDate || new Date())

  const rows = [
    ['!TRNS', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'CLASS', 'AMOUNT', 'DOCNUM', 'MEMO', 'CLEAR', 'TOPRINT', 'DUEDATE'].join('\t'),
    ['!SPL', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'CLASS', 'AMOUNT', 'DOCNUM', 'MEMO', 'CLEAR'].join('\t'),
    '!ENDTRNS',
  ]

  let count = 0
  let total = 0

  for (const entry of entries) {
    const net = money(entry.net)
    if (!(net > 0)) continue

    const vendorName = cleanText(cfg.vendors[entry.payeeKey])
    const dueStr = mode === 'bill' && entry.dueDate ? formatIifDate(entry.dueDate) : ''
    const docNum = mode === 'bill' ? cleanText(entry.docNum || '') : ''
    const trnsMemo = cleanText(entry.memo || `${entry.commodityName || ''} ${entry.role || ''} settlement`)

    // Reconcile SPL lines to match +net exactly to the cent
    const splEntries = (entry.lines || []).map((line) => ({
      account: cleanText(cfg.accounts[line.accountKey]),
      amount: money(line.amount),
      memo: cleanText(line.memo || trnsMemo),
    }))
    if (!splEntries.length) continue
    const splSum = money(splEntries.reduce((sum, item) => sum + item.amount, 0))
    const diff = money(net - splSum)
    if (Math.abs(diff) >= 0.01) {
      splEntries[0].amount = money(splEntries[0].amount + diff)
    }

    rows.push(
      [
        'TRNS',
        trnsType,
        dateStr,
        trnsAccount,
        vendorName,
        '',
        formatIifAmount(-net),
        docNum,
        trnsMemo,
        'N',
        toPrint,
        dueStr,
      ].join('\t'),
    )

    for (const spl of splEntries) {
      if (Math.abs(spl.amount) < 0.005) continue
      rows.push(
        [
          'SPL',
          trnsType,
          dateStr,
          spl.account,
          '',
          '',
          formatIifAmount(spl.amount),
          '',
          spl.memo,
          'N',
        ].join('\t'),
      )
    }

    rows.push('ENDTRNS')
    count += 1
    total = money(total + net)
  }

  return {
    ok: true,
    iif: `${rows.join('\r\n')}\r\n`,
    count,
    total,
    errors: [],
    missingAccounts: [],
    missingVendors: [],
  }
}

/**
 * Collects resell invoice billing entries from `cass.sales` with per-load
 * product and freight line breakdowns using `cassMath.invoiceFor`.
 */
function collectResellInvoiceEntries({ sales = [], resellCustomers = [], commodity = 'all' } = {}) {
  const customers = Array.isArray(resellCustomers) ? resellCustomers : []
  const entries = []

  for (const sale of Array.isArray(sales) ? sales : []) {
    if (!sale || sale.status === 'void') continue
    if (commodity && commodity !== 'all' && commodity !== 'cass' && sale.commodity !== commodity) continue
    const invoices = Array.isArray(sale.invoices) ? sale.invoices : []
    if (!invoices.length) continue

    const buyer = customers.find((c) => c && c.id === sale.customerId) || null
    const buyerName = cleanText(buyer?.name || sale.buyerName || 'Customer')
    const cKey = customerKey(sale.customerId, buyerName)
    const commodityName = M.commodityLabel(sale.commodity || 'corn_silage')
    const billingAddress = addressText(sale.billingAddress) || addressText(buyer?.billingAddress) || addressText(buyer?.address)
    const deliveryAddress = addressText(sale.deliveryAddress) || addressText(buyer?.deliveryAddress) || billingAddress
    const contact = {
      name: buyerName,
      contactName: cleanText(buyer?.contactName || ''),
      phone: cleanText(buyer?.phone || ''),
      email: cleanText(buyer?.email || ''),
      billingAddress,
      deliveryAddress,
      address: billingAddress || deliveryAddress,
    }

    for (const inv of invoices) {
      if (!inv || !inv.id) continue
      const built = M.invoiceFor(sale, inv.loadIds || [])
      const amount = money(inv.amount != null && num(inv.amount) > 0 ? inv.amount : built.amount)
      if (!(amount > 0)) continue

      const lines = []
      const pricePerTon = num(sale.pricePerTon)
      const freightRate = num(sale.freightRate)

      for (const row of built.rows || []) {
        const load = row.load || {}
        const bolPart = load.bolNumber ? `BOL ${cleanText(load.bolNumber)}` : ''
        const ticketPart = load.ticketNumber ? `Ticket ${cleanText(load.ticketNumber)}` : ''
        const datePart = load.date ? cleanText(load.date) : ''
        const refParts = [bolPart, ticketPart, datePart].filter(Boolean).join(' · ')
        const tonsStr = `${num(row.tons).toFixed(3)} tons`
        const rateStr = `$${pricePerTon.toFixed(2)}/ton`

        if (num(row.product) > 0) {
          lines.push({
            kind: 'product',
            loadId: cleanText(load.id || ''),
            bolNumber: cleanText(load.bolNumber || ''),
            ticketNumber: cleanText(load.ticketNumber || ''),
            date: cleanText(load.date || inv.date || ''),
            qty: num(row.tons),
            unitPrice: pricePerTon,
            amount: money(row.product),
            description: cleanText(`${commodityName}${refParts ? ` (${refParts})` : ''} — ${tonsStr} @ ${rateStr}`),
          })
        }

        if (num(row.freight) > 0) {
          const isPerTon = sale.freightMode === 'per_ton'
          const isPerMile = sale.freightMode === 'per_mile'
          const miles = num(load.miles ?? sale.miles)
          const fQty = isPerTon ? num(row.tons) : (isPerMile && miles > 0 ? miles : 1)
          const fUnitPrice = isPerTon ? freightRate : (isPerMile && miles > 0 ? freightRate : money(row.freight))
          const fDetail = isPerTon
            ? `${tonsStr} @ $${freightRate.toFixed(2)}/ton`
            : isPerMile && miles > 0
              ? `${miles} mi @ $${freightRate.toFixed(2)}/mi`
              : `flat $${money(row.freight).toFixed(2)}/load`
          lines.push({
            kind: 'freight',
            loadId: cleanText(load.id || ''),
            bolNumber: cleanText(load.bolNumber || ''),
            ticketNumber: cleanText(load.ticketNumber || ''),
            date: cleanText(load.date || inv.date || ''),
            qty: fQty,
            unitPrice: fUnitPrice,
            amount: money(row.freight),
            description: cleanText(`Freight — ${commodityName}${refParts ? ` (${refParts})` : ''} — ${fDetail}`),
          })
        }
      }

      if (!lines.length) {
        const tons = num(inv.tons || built.tons)
        lines.push({
          kind: 'product',
          loadId: '',
          bolNumber: '',
          ticketNumber: '',
          date: cleanText(inv.date || ''),
          qty: tons > 0 ? tons : 1,
          unitPrice: tons > 0 ? money(amount / tons) : amount,
          amount,
          description: cleanText(`${commodityName} — Invoice ${inv.number || ''}`),
        })
      }

      // Reconcile line sum to exact invoice amount to the cent
      const lineSum = money(lines.reduce((acc, l) => acc + money(l.amount), 0))
      const diff = money(amount - lineSum)
      if (Math.abs(diff) >= 0.01) {
        lines[0].amount = money(lines[0].amount + diff)
      }

      const freightTotal = money(lines.filter((l) => l.kind === 'freight').reduce((acc, l) => acc + money(l.amount), 0))
      const productTotal = money(amount - freightTotal)

      entries.push({
        id: cleanText(inv.id),
        ledgerId: `resell:${cleanText(inv.id)}`,
        saleId: cleanText(sale.id || ''),
        saleNumber: cleanText(sale.saleNumber || sale.quoteNumber || ''),
        invoiceNumber: cleanText(inv.number || ''),
        commodity: cleanText(sale.commodity || 'corn_silage'),
        commodityName,
        customerId: cleanText(sale.customerId || ''),
        customerKey: cKey,
        customerName: buyerName,
        contact,
        date: cleanText(inv.date || ''),
        dueDate: cleanText(inv.dueDate || ''),
        paidAt: cleanText(inv.paidAt || ''),
        tons: Math.round(num(built.tons || inv.tons) * 1000) / 1000,
        productTotal,
        freightTotal,
        amount,
        loadCount: Array.isArray(inv.loadIds) ? inv.loadIds.length : 0,
        memo: cleanText(`Resell ${commodityName} — Sale ${sale.saleNumber || sale.quoteNumber || ''} — Invoice ${inv.number || ''}`),
        lines,
      })
    }
  }

  return entries
}

function splitIifAddressLines(addressStr) {
  const raw = String(addressStr || '').trim()
  if (!raw) return ['', '', '']
  const parts = raw
    .split(/[\r\n]+/)
    .map((s) => cleanText(s))
    .filter(Boolean)
  if (parts.length >= 2) {
    return [parts[0] || '', parts[1] || '', parts.slice(2).join(', ')]
  }
  const commaParts = raw
    .split(',')
    .map((s) => cleanText(s))
    .filter(Boolean)
  if (commaParts.length >= 2) {
    return [commaParts[0] || '', commaParts.slice(1).join(', '), '']
  }
  return [cleanText(raw), '', '']
}

function validateResellIifExport({ entries = [], config = {} }) {
  const cfg = normalizeQbIifState(config)
  const missingAccounts = []

  if (!cleanText(cfg.arAccount)) {
    missingAccounts.push({ key: 'arAccount', label: 'Accounts Receivable account for invoices' })
  }

  const active = (Array.isArray(entries) ? entries : []).filter((e) => e && num(e.amount) > 0)
  const hasFreight = active.some((e) => (e.lines || []).some((l) => l.kind === 'freight' && num(l.amount) > 0))

  if (active.length > 0 && !cleanText(cfg.resellProductAccount)) {
    missingAccounts.push({ key: 'resellProductAccount', label: 'Resell product income account' })
  }
  if (hasFreight && !cleanText(cfg.resellFreightAccount)) {
    missingAccounts.push({ key: 'resellFreightAccount', label: 'Resell freight income account' })
  }

  const errors = missingAccounts.map((acct) => `Missing QuickBooks account name: ${acct.label}`)

  return {
    ok: errors.length === 0,
    errors,
    missingAccounts,
    missingVendors: [],
  }
}

/**
 * Generates a QuickBooks Desktop `.IIF` string (CRLF, tab-delimited) containing
 * `!CUST` customer list records and balanced `INVOICE` transactions with per-load
 * product + freight `SPL` lines.
 *
 * Sign convention for QuickBooks IIF `INVOICE`:
 * - `TRNS` (Accounts Receivable) is positive (`+total`)
 * - `SPL` (Income lines) are negative (`-lineAmount`)
 * - Every transaction balances to $0.00.
 */
function generateResellIif({ entries = [], config = {} }) {
  const cfg = normalizeQbIifState(config)
  const validation = validateResellIifExport({ entries, config: cfg })
  if (!validation.ok) {
    return {
      ok: false,
      iif: '',
      count: 0,
      total: 0,
      ...validation,
    }
  }

  const active = (Array.isArray(entries) ? entries : []).filter((e) => e && num(e.amount) > 0)
  const arAccount = cleanText(cfg.arAccount)
  const productAccount = cleanText(cfg.resellProductAccount)
  const freightAccount = cleanText(cfg.resellFreightAccount)
  const productItem = cleanText(cfg.resellProductItem)
  const freightItem = cleanText(cfg.resellFreightItem)

  const rows = []

  // Emit !CUST records for each unique buyer so QuickBooks Desktop creates/matches customers on import
  const seenCustomers = new Map()
  for (const entry of active) {
    const custName = cleanText(cfg.customers?.[entry.customerKey]) || cleanText(entry.customerName)
    if (!custName || seenCustomers.has(custName)) continue
    seenCustomers.set(custName, { name: custName, contact: entry.contact || {} })
  }

  if (seenCustomers.size > 0) {
    rows.push(
      ['!CUST', 'NAME', 'BADDR1', 'BADDR2', 'BADDR3', 'SADDR1', 'SADDR2', 'SADDR3', 'PHONE1', 'EMAIL', 'CONT1'].join('\t'),
    )
    for (const cust of seenCustomers.values()) {
      const bAddr = splitIifAddressLines(cust.contact.billingAddress || cust.contact.address)
      const sAddr = splitIifAddressLines(cust.contact.deliveryAddress || cust.contact.billingAddress || cust.contact.address)
      rows.push(
        [
          'CUST',
          cust.name,
          bAddr[0],
          bAddr[1],
          bAddr[2],
          sAddr[0],
          sAddr[1],
          sAddr[2],
          cleanText(cust.contact.phone || ''),
          cleanText(cust.contact.email || ''),
          cleanText(cust.contact.contactName || ''),
        ].join('\t'),
      )
    }
  }

  rows.push(
    ['!TRNS', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'CLASS', 'AMOUNT', 'DOCNUM', 'MEMO', 'CLEAR', 'TOPRINT', 'DUEDATE'].join('\t'),
    ['!SPL', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'CLASS', 'AMOUNT', 'DOCNUM', 'MEMO', 'CLEAR', 'QNTY', 'PRICE', 'INVITEM'].join('\t'),
    '!ENDTRNS',
  )

  let count = 0
  let total = 0

  for (const entry of active) {
    const amount = money(entry.amount)
    if (!(amount > 0)) continue

    const custName = cleanText(cfg.customers?.[entry.customerKey]) || cleanText(entry.customerName)
    const dateStr = formatIifDate(entry.date || new Date())
    const dueStr = entry.dueDate ? formatIifDate(entry.dueDate) : ''
    const docNum = cleanText(entry.invoiceNumber || '')
    const trnsMemo = cleanText(entry.memo || `Resell invoice ${docNum}`)

    const splEntries = (entry.lines || [])
      .filter((line) => Math.abs(money(line.amount)) >= 0.005)
      .map((line) => {
        const isFreight = line.kind === 'freight'
        return {
          account: isFreight ? freightAccount : productAccount,
          item: isFreight ? freightItem : productItem,
          amount: money(line.amount),
          qty: num(line.qty),
          unitPrice: num(line.unitPrice),
          memo: cleanText(line.description || trnsMemo),
        }
      })

    if (!splEntries.length) continue
    const splSum = money(splEntries.reduce((sum, item) => sum + item.amount, 0))
    const diff = money(amount - splSum)
    if (Math.abs(diff) >= 0.01) {
      splEntries[0].amount = money(splEntries[0].amount + diff)
    }

    rows.push(
      [
        'TRNS',
        'INVOICE',
        dateStr,
        arAccount,
        custName,
        '',
        formatIifAmount(amount),
        docNum,
        trnsMemo,
        'N',
        'N',
        dueStr,
      ].join('\t'),
    )

    for (const spl of splEntries) {
      if (Math.abs(spl.amount) < 0.005) continue
      const qntyStr = spl.qty > 0 ? (-spl.qty).toFixed(3).replace(/\.?0+$/, '') : ''
      const priceStr = spl.unitPrice > 0 ? spl.unitPrice.toFixed(2) : ''
      rows.push(
        [
          'SPL',
          'INVOICE',
          dateStr,
          spl.account,
          '',
          '',
          formatIifAmount(-spl.amount),
          '',
          spl.memo,
          'N',
          qntyStr,
          priceStr,
          spl.item,
        ].join('\t'),
      )
    }

    rows.push('ENDTRNS')
    count += 1
    total = money(total + amount)
  }

  return {
    ok: true,
    iif: `${rows.join('\r\n')}\r\n`,
    count,
    total,
    errors: [],
    missingAccounts: [],
    missingVendors: [],
  }
}

module.exports = {
  DEFAULT_AP_ACCOUNT,
  DEFAULT_AR_ACCOUNT,
  ACCOUNT_FIELDS,
  payeeKey,
  landownerPayeeKey,
  customerKey,
  defaultQbIifState,
  normalizeQbIifState,
  formatIifDate,
  formatIifAmount,
  collectCommodityEntries,
  collectPayNotes,
  missingPayeeErrors,
  partyContact: extractPartyContact,
  collectResellInvoiceEntries,
  validateQbIifExport,
  validateResellIifExport,
  generateIif,
  generateResellIif,
}
