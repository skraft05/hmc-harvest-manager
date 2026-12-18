'use strict'

const M = require('./cassMath.cjs')

const DEFAULT_AP_ACCOUNT = 'Accounts Payable'

const ACCOUNT_FIELDS = [
  { key: 'grower', label: 'Grower payout expense', hint: 'Expense account for grower crop payouts' },
  { key: 'landowner', label: 'Landowner split expense', hint: 'Expense account for separate landowner checks or bills' },
  { key: 'hauler', label: 'Hauling expense', hint: 'Expense account for trucking / hauling companies' },
  { key: 'chopper', label: 'Chopping expense', hint: 'Expense account for chopping companies' },
  { key: 'mobilization', label: 'Mobilization expense', hint: 'Only needed when a chopper or hauler has mobilization pay' },
  { key: 'fuelDeduct', label: 'Fuel deduct / offset', hint: 'Only needed when a chopper or hauler has a fuel deduction' },
  { key: 'mileageDeduct', label: 'Mileage deduct / offset', hint: 'Only needed when a grower has a mileage deduction' },
]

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
  return {
    bankAccount: typeof raw.bankAccount === 'string' ? raw.bankAccount : '',
    apAccount: typeof raw.apAccount === 'string' && raw.apAccount.trim() ? raw.apAccount : DEFAULT_AP_ACCOUNT,
    accounts,
    vendors,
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

/**
 * Collects settlement payout entries (growers, landowner splits, haulers, choppers)
 * from one commodity's data using the same math as the printable settlement sheets
 * and payout calendar (`cassMath.cjs` + `hmcRules.cjs`).
 */
function collectCommodityEntries(input = {}) {
  const commodity = input.commodity || 'corn_silage'
  const commodityName = M.commodityLabel(commodity)
  const include = {
    grower: input.include?.grower !== false,
    landowner: input.include?.landowner !== false,
    hauler: input.include?.hauler !== false,
    chopper: input.include?.chopper !== false,
  }
  const growers = Array.isArray(input.growers) ? input.growers : []
  const choppers = Array.isArray(input.choppers) ? input.choppers : []
  const truckingCompanies = Array.isArray(input.truckingCompanies) ? input.truckingCompanies : []
  const contracts = Array.isArray(input.contracts) ? input.contracts : []
  const lines = Array.isArray(input.lines) ? input.lines : []
  const entries = []

  if (commodity === 'hmc') {
    const loads = Array.isArray(input.loads) ? input.loads : []
    const settings = input.settings || {}
    const calendar = M.payoutCalendar({
      commodity: 'hmc',
      growers,
      contracts,
      loads,
      settings,
    })
    for (const row of calendar.rows || []) {
      const grower = growers.find((item) => item.id === row.growerId) || { id: row.growerId, name: row.growerName }
      const scheduledDates = (calendar.dates || []).filter((d) => d.key !== 'unscheduled')
      if (include.grower && row.total > 0) {
        const dueDates = scheduledDates.filter((d) => num(row.cells?.[d.key]) > 0)
        if (dueDates.length > 1) {
          for (const d of dueDates) {
            const amt = money(row.cells[d.key])
            if (!(amt > 0)) continue
            entries.push({
              id: `hmc:grower:${row.growerId}:${d.key}`,
              role: 'grower',
              commodity,
              commodityName,
              payeeKey: payeeKey('grower', row.growerId || row.growerName),
              payeeName: grower.name || row.growerName || 'Grower',
              dueDate: d.key,
              net: amt,
              memo: `${commodityName} grower settlement (${d.key})`,
              lines: [{ accountKey: 'grower', amount: amt, memo: `${commodityName} grower payout` }],
            })
          }
        } else {
          const singleDue = dueDates.length === 1 ? dueDates[0].key : ''
          entries.push({
            id: `hmc:grower:${row.growerId}`,
            role: 'grower',
            commodity,
            commodityName,
            payeeKey: payeeKey('grower', row.growerId || row.growerName),
            payeeName: grower.name || row.growerName || 'Grower',
            dueDate: singleDue,
            net: money(row.total),
            memo: `${commodityName} grower settlement`,
            lines: [{ accountKey: 'grower', amount: money(row.total), memo: `${commodityName} grower payout` }],
          })
        }
      }
      if (include.landowner && Array.isArray(row.landowners) && row.landowners.length) {
        for (const owner of row.landowners) {
          if (!(owner.total > 0)) continue
          const ownerDueDates = scheduledDates.filter((d) => num(owner.cells?.[d.key]) > 0)
          if (ownerDueDates.length > 1) {
            for (const d of ownerDueDates) {
              const amt = money(owner.cells[d.key])
              if (!(amt > 0)) continue
              entries.push({
                id: `hmc:landowner:${row.growerId}:${owner.contractId || owner.name}:${d.key}`,
                role: 'landowner',
                commodity,
                commodityName,
                payeeKey: landownerPayeeKey(owner.name),
                payeeName: owner.name || 'Landowner',
                dueDate: d.key,
                net: amt,
                memo: `${commodityName} landowner split (${owner.percent}% for ${grower.name || row.growerName}, ${d.key})`,
                lines: [{ accountKey: 'landowner', amount: amt, memo: `${commodityName} landowner share (${owner.percent}%)` }],
              })
            }
          } else {
            const singleDue = ownerDueDates.length === 1 ? ownerDueDates[0].key : ''
            entries.push({
              id: `hmc:landowner:${row.growerId}:${owner.contractId || owner.name}`,
              role: 'landowner',
              commodity,
              commodityName,
              payeeKey: landownerPayeeKey(owner.name),
              payeeName: owner.name || 'Landowner',
              dueDate: singleDue,
              net: money(owner.total),
              memo: `${commodityName} landowner split (${owner.percent}% for ${grower.name || row.growerName})`,
              lines: [{ accountKey: 'landowner', amount: money(owner.total), memo: `${commodityName} landowner share (${owner.percent}%)` }],
            })
          }
        }
      }
    }
    return entries
  }

  // CASS commodities (corn_silage, sorghum_silage, small_grains_silage, alfalfa_silage, dry_corn)
  const activeContracts = contracts.filter((c) => c && c.commodity === commodity && c.active !== false)

  if (include.grower || include.landowner) {
    const growerIds = M.settlementParties('grower', lines).filter(Boolean)
    const calendar = M.payoutCalendar({
      commodity,
      growers,
      contracts: activeContracts,
      lines,
    })
    const calByGrower = new Map((calendar.rows || []).map((row) => [row.growerId, row]))

    for (const growerId of growerIds) {
      const grower = growers.find((item) => item.id === growerId) || { id: growerId, name: 'Grower' }
      const settlement = M.settlementFor('grower', growerId, lines, { commodity })
      const net = money(settlement.net)
      if (!(net > 0)) continue

      const calRow = calByGrower.get(growerId)
      const landowners = Array.isArray(calRow?.landowners) ? calRow.landowners.filter((o) => num(o.total) > 0) : []
      const scheduledDates = (calendar.dates || []).filter((d) => d.key !== 'unscheduled')

      if (landowners.length > 0) {
        const landownerSum = money(landowners.reduce((sum, o) => sum + num(o.total), 0))
        const growerNet = money(net - landownerSum)
        const growerDueDates = scheduledDates.filter((d) => num(calRow?.cells?.[d.key]) > 0)
        const growerDue = growerDueDates.length === 1 ? growerDueDates[0].key : ''

        if (include.grower && growerNet > 0) {
          entries.push({
            id: `${commodity}:grower:${growerId}`,
            role: 'grower',
            commodity,
            commodityName,
            payeeKey: payeeKey('grower', growerId),
            payeeName: grower.name || 'Grower',
            dueDate: growerDue,
            net: growerNet,
            memo: `${commodityName} grower settlement (after landowner split)`,
            lines: [{ accountKey: 'grower', amount: growerNet, memo: `${commodityName} grower share` }],
          })
        }

        if (include.landowner) {
          for (const owner of landowners) {
            const ownerNet = money(owner.total)
            if (!(ownerNet > 0)) continue
            const ownerDueDates = scheduledDates.filter((d) => num(owner.cells?.[d.key]) > 0)
            const ownerDue = ownerDueDates.length === 1 ? ownerDueDates[0].key : ''
            entries.push({
              id: `${commodity}:landowner:${growerId}:${owner.contractId || owner.name}`,
              role: 'landowner',
              commodity,
              commodityName,
              payeeKey: landownerPayeeKey(owner.name),
              payeeName: owner.name || 'Landowner',
              dueDate: ownerDue,
              net: ownerNet,
              memo: `${commodityName} landowner split (${owner.percent}% for ${grower.name || 'Grower'})`,
              lines: [{ accountKey: 'landowner', amount: ownerNet, memo: `${commodityName} landowner share (${owner.percent}%)` }],
            })
          }
        }
      } else if (include.grower) {
        // No landowner split: check if grower has mileage deductions so we can show gross + deduction split lines
        const growerDueDates = scheduledDates.filter((d) => num(calRow?.cells?.[d.key]) > 0)
        const growerDue = growerDueDates.length === 1 ? growerDueDates[0].key : ''
        const deduct = money(settlement.deductions)
        const splLines = []
        if (deduct > 0) {
          const grossOnCheck = money(net + deduct)
          splLines.push({ accountKey: 'grower', amount: grossOnCheck, memo: `${commodityName} grower gross payout` })
          splLines.push({ accountKey: 'mileageDeduct', amount: money(-deduct), memo: `${commodityName} mileage deduction` })
        } else {
          splLines.push({ accountKey: 'grower', amount: net, memo: `${commodityName} grower payout` })
        }
        entries.push({
          id: `${commodity}:grower:${growerId}`,
          role: 'grower',
          commodity,
          commodityName,
          payeeKey: payeeKey('grower', growerId),
          payeeName: grower.name || 'Grower',
          dueDate: growerDue,
          net,
          memo: `${commodityName} grower settlement`,
          lines: splLines,
        })
      }
    }
  }

  const dry = M.isDryCorn(commodity)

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
        dueDate: '',
        net,
        memo: `${commodityName} hauling settlement`,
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
        dueDate: '',
        net,
        memo: `${commodityName} chopping settlement`,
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
    if (!vendorName && !seenVendorKeys.has(entry.payeeKey)) {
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

  const errors = []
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

module.exports = {
  DEFAULT_AP_ACCOUNT,
  ACCOUNT_FIELDS,
  payeeKey,
  landownerPayeeKey,
  defaultQbIifState,
  normalizeQbIifState,
  formatIifDate,
  formatIifAmount,
  collectCommodityEntries,
  validateQbIifExport,
  generateIif,
}
