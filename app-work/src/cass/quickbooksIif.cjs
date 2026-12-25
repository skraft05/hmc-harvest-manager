'use strict'

const M = require('./cassMath.cjs')
const R = require('./hmcRules.cjs')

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

function reconcileLoadAmounts(items, targetTotal) {
  const list = items.filter((item) => item && num(item.net) > 0).map((item) => ({ ...item, net: money(item.net) }))
  if (!list.length) return list
  const target = money(targetTotal)
  const sum = money(list.reduce((acc, item) => acc + item.net, 0))
  const diff = money(target - sum)
  if (Math.abs(diff) >= 0.005 && Math.abs(diff) <= 0.1) {
    list[list.length - 1].net = money(list[list.length - 1].net + diff)
  }
  return list
}

function buildHmcPerLoadTranches({ grower, contracts: onFile, loads: saved, settings }) {
  const [contracts, loads] = R.hmcRulePaidView(onFile || [], saved || [])
  const bands = settings?.moistureBands
  const fees = settings?.fees || {}
  const activeContracts = (contracts || []).filter((c) => c && c.active !== false && c.growerId === grower.id && R.hmcRuleContractPriced(c))
  const contractById = new Map(activeContracts.map((c) => [c.id, c]))
  const growerLoads = (loads || []).filter((l) => l && l.growerId === grower.id)
  const rows = []

  for (const load of growerLoads) {
    const contract = contractById.get(load.contractId)
    if (!contract || R.hmcRuleRejected(load)) continue
    const moisture = R.hmcRuleEntryFraction(load.testedMoisture ?? load.moisturePct)
    const premiumMoisture = load.nightBefore ? Math.max(0, moisture - 0.02) : moisture
    const deliveredTons = num(load.deliveredTons)
    const corrected = deliveredTons * (1 - (moisture - 0.155))
    const bushels = corrected * 35.71
    const premium = bushels * M.hmcBandPayout(premiumMoisture, bands) - R.hmcRuleLoadDock(load, contract, moisture, bushels)
    const padDock = (load.padDockApplied ?? num(load.padDockFee) > 0) ? R.hmcRulePadDock(load, fees) : 0
    const pullOut = (load.pullOutApplied ?? num(load.pullOutFee) > 0) ? R.hmcRulePullOut(load, fees) : 0
    const owner = R.hmcRuleLandowner(contract, grower)
    const tranches = contract.tranches && contract.tranches.length
      ? contract.tranches
      : [{ percentOfTons: 1, payoutDueDate: '2026-12-10', label: 'Option 2' }]

    const baseLoadId = cleanText(load.id || load.ticketNumber || '')
    const ticketNumber = cleanText(load.ticketNumber || load.id || '')
    const date = cleanText(String(load.date || '').slice(0, 10))
    const ownerKey = cleanText(contract.id || owner.name || '')

    for (const tranche of tranches) {
      const share = num(tranche.percentOfTons)
      const price = R.hmcRuleTranchePrice(tranche)
      const tBushels = bushels * share
      const netAfter = price * tBushels + premium * share + tBushels * -0.01 - padDock * share - pullOut * share
      const dueDate = cleanText(String(tranche.payoutDueDate || '').slice(0, 10))
      const split = R.hmcRuleSplit(netAfter, owner)
      rows.push({
        baseLoadId,
        ticketNumber,
        date,
        tons: deliveredTons,
        contractId: contract.id || '',
        ownerKey,
        dueDate,
        growerNet: split.grower,
        landownerNet: owner.on ? split.landowner : 0,
      })
    }
  }
  return rows
}

function aggregateLoadItems(trancheRows, { amountField, dueDateFilter = '', targetTotal = 0 }) {
  const byLoad = new Map()
  for (const row of trancheRows) {
    if (dueDateFilter && row.dueDate !== dueDateFilter) continue
    const amt = num(row[amountField])
    if (!(amt > 0)) continue
    const key = row.baseLoadId || row.ticketNumber
    if (!key) continue
    const loadId = dueDateFilter ? `${key}:${dueDateFilter}` : key
    if (!byLoad.has(loadId)) {
      byLoad.set(loadId, {
        loadId,
        baseLoadId: key,
        ticketNumber: row.ticketNumber || key,
        date: row.date || '',
        tons: num(row.tons),
        net: 0,
        mileageDeduct: 0,
        dueDate: dueDateFilter || '',
        contractId: row.contractId || '',
      })
    }
    const item = byLoad.get(loadId)
    item.net = money(item.net + amt)
    if (row.mileageDeduct) {
      item.mileageDeduct = money(item.mileageDeduct + num(row.mileageDeduct))
    }
  }
  return reconcileLoadAmounts([...byLoad.values()], targetTotal)
}

function buildCassPerLoadRows({ commodity, grower, contracts, lines }) {
  const dry = M.isDryCorn(commodity)
  const activeContracts = (contracts || []).filter((c) => c && c.commodity === commodity && c.active !== false)
  const contractById = new Map(activeContracts.map((c) => [c.id, c]))
  const growerItems = []
  const ownerItemsByKey = new Map()

  for (const line of lines || []) {
    const lineNet = money(line.growerOnCheck)
    if (!(lineNet > 0)) continue
    const baseLoadId = cleanText(line.ticketNumber || '')
    if (!baseLoadId) continue
    const ticketNumber = baseLoadId
    const date = cleanText(String(line.arrivedAt || line.arrivedWall || line.sampleDate || '').slice(0, 10))
    const tons = line.payTons != null ? num(line.payTons) : num(line.wetTons)
    const lineDeduct = money(line.mileageDeduct)

    const portions = dry && Array.isArray(line.portions) && line.portions.length > 1
      ? line.portions
      : [{ contractId: line.contractId || '', share: 1, amount: lineNet }]

    let growerShareTotal = 0
    let hasLandownerSplit = false

    for (const part of portions) {
      const partAmount = money(part.amount ?? lineNet)
      if (!(partAmount > 0)) continue
      const contract = contractById.get(part.contractId) || null
      const owner = R.hmcRuleLandowner(contract, grower)
      const split = R.hmcRuleSplit(partAmount, owner)
      growerShareTotal = money(growerShareTotal + split.grower)
      if (owner.on && split.landowner > 0) {
        hasLandownerSplit = true
        const ownerKey = cleanText(contract?.id || owner.name || '')
        if (!ownerItemsByKey.has(ownerKey)) ownerItemsByKey.set(ownerKey, [])
        ownerItemsByKey.get(ownerKey).push({
          loadId: portions.length > 1 && contract?.id ? `${baseLoadId}:${contract.id}` : baseLoadId,
          baseLoadId,
          ticketNumber,
          date,
          tons: portions.length > 1 ? num(tons) * num(part.share || 1) : tons,
          net: split.landowner,
          mileageDeduct: 0,
          dueDate: '',
          contractId: contract?.id || '',
          payouts: dry && Array.isArray(line.payouts)
            ? line.payouts.filter((p) => p.contractId === contract?.id).map((p) => ({
                date: cleanText(String(p.date || '').slice(0, 10)),
                amount: R.hmcRuleSplit(p.amount, owner).landowner,
              }))
            : null,
        })
      }
    }

    if (growerShareTotal > 0) {
      const growerPayouts = []
      if (dry && Array.isArray(line.payouts) && line.payouts.length) {
        for (const p of line.payouts) {
          const c = contractById.get(p.contractId) || null
          const o = R.hmcRuleLandowner(c, grower)
          const sp = R.hmcRuleSplit(p.amount, o)
          if (sp.grower > 0) {
            growerPayouts.push({ date: cleanText(String(p.date || '').slice(0, 10)), amount: sp.grower })
          }
        }
      }
      growerItems.push({
        loadId: baseLoadId,
        baseLoadId,
        ticketNumber,
        date,
        tons,
        net: growerShareTotal,
        mileageDeduct: hasLandownerSplit ? 0 : lineDeduct,
        dueDate: '',
        contractId: line.contractId || '',
        payouts: growerPayouts.length ? growerPayouts : null,
      })
    }
  }

  return { growerItems, ownerItemsByKey }
}

function buildCassLoadsForDueDate(items, dueDateKey, ratio, targetTotal) {
  const out = []
  for (const item of items) {
    let amt = 0
    if (Array.isArray(item.payouts) && item.payouts.length) {
      amt = money(item.payouts.filter((p) => p.date === dueDateKey).reduce((s, p) => s + num(p.amount), 0))
    } else {
      amt = money(num(item.net) * num(ratio))
    }
    if (!(amt > 0)) continue
    out.push({
      ...item,
      loadId: `${item.baseLoadId}:${dueDateKey}`,
      net: amt,
      mileageDeduct: money(num(item.mileageDeduct) * num(ratio)),
      dueDate: dueDateKey,
      payouts: undefined,
    })
  }
  return reconcileLoadAmounts(out, targetTotal)
}

function stripInternalLoadFields(items) {
  return items.map(({ payouts: _payouts, ...rest }) => rest)
}

/**
 * Collects settlement payout entries (growers, landowner splits, haulers, choppers)
 * from one commodity's data using the same math as the printable settlement sheets
 * and payout calendar (`cassMath.cjs` + `hmcRules.cjs`).
 *
 * `input.trancheMode`:
 * - `'tranche'` (default): keeps existing multi-tranche due-date splits
 * - `'full'`: collapses multi-tranche due dates into one 100% pay-now entry per grower/landowner
 */
function collectCommodityEntries(input = {}) {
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
      const growerContact = extractPartyContact(grower, row.growerName || 'Grower')
      const scheduledDates = (calendar.dates || []).filter((d) => d.key !== 'unscheduled')
      const perLoadTranches = buildHmcPerLoadTranches({ grower, contracts, loads, settings })

      if (include.grower && row.total > 0) {
        const dueDates = scheduledDates.filter((d) => num(row.cells?.[d.key]) > 0)
        if (trancheMode === 'tranche' && dueDates.length > 1) {
          for (const d of dueDates) {
            const amt = money(row.cells[d.key])
            if (!(amt > 0)) continue
            const entryLoads = aggregateLoadItems(perLoadTranches, {
              amountField: 'growerNet',
              dueDateFilter: d.key,
              targetTotal: amt,
            })
            entries.push({
              id: `hmc:grower:${row.growerId}:${d.key}`,
              role: 'grower',
              commodity,
              commodityName,
              payeeKey: payeeKey('grower', row.growerId || row.growerName),
              payeeName: grower.name || row.growerName || 'Grower',
              contact: growerContact,
              dueDate: d.key,
              net: amt,
              memo: `${commodityName} grower settlement (${d.key})`,
              lines: [{ accountKey: 'grower', amount: amt, memo: `${commodityName} grower payout` }],
              loads: entryLoads,
            })
          }
        } else {
          const singleDue = trancheMode === 'full' ? '' : (dueDates.length === 1 ? dueDates[0].key : '')
          const totalNet = money(row.total)
          const entryLoads = aggregateLoadItems(perLoadTranches, {
            amountField: 'growerNet',
            dueDateFilter: '',
            targetTotal: totalNet,
          })
          entries.push({
            id: `hmc:grower:${row.growerId}`,
            role: 'grower',
            commodity,
            commodityName,
            payeeKey: payeeKey('grower', row.growerId || row.growerName),
            payeeName: grower.name || row.growerName || 'Grower',
            contact: growerContact,
            dueDate: singleDue,
            net: totalNet,
            memo: `${commodityName} grower settlement`,
            lines: [{ accountKey: 'grower', amount: totalNet, memo: `${commodityName} grower payout` }],
            loads: entryLoads,
          })
        }
      }
      if (include.landowner && Array.isArray(row.landowners) && row.landowners.length) {
        for (const owner of row.landowners) {
          if (!(owner.total > 0)) continue
          const ownerContact = extractPartyContact(owner, owner.name || 'Landowner')
          const ownerDueDates = scheduledDates.filter((d) => num(owner.cells?.[d.key]) > 0)
          const ownerKey = cleanText(owner.contractId || owner.name || '')
          const ownerTranches = perLoadTranches.filter((t) => t.ownerKey === ownerKey && t.landownerNet > 0)
          if (trancheMode === 'tranche' && ownerDueDates.length > 1) {
            for (const d of ownerDueDates) {
              const amt = money(owner.cells[d.key])
              if (!(amt > 0)) continue
              const entryLoads = aggregateLoadItems(ownerTranches, {
                amountField: 'landownerNet',
                dueDateFilter: d.key,
                targetTotal: amt,
              })
              entries.push({
                id: `hmc:landowner:${row.growerId}:${owner.contractId || owner.name}:${d.key}`,
                role: 'landowner',
                commodity,
                commodityName,
                payeeKey: landownerPayeeKey(owner.name),
                payeeName: owner.name || 'Landowner',
                contact: ownerContact,
                dueDate: d.key,
                net: amt,
                memo: `${commodityName} landowner split (${owner.percent}% for ${grower.name || row.growerName}, ${d.key})`,
                lines: [{ accountKey: 'landowner', amount: amt, memo: `${commodityName} landowner share (${owner.percent}%)` }],
                loads: entryLoads,
              })
            }
          } else {
            const singleDue = trancheMode === 'full' ? '' : (ownerDueDates.length === 1 ? ownerDueDates[0].key : '')
            const ownerNet = money(owner.total)
            const entryLoads = aggregateLoadItems(ownerTranches, {
              amountField: 'landownerNet',
              dueDateFilter: '',
              targetTotal: ownerNet,
            })
            entries.push({
              id: `hmc:landowner:${row.growerId}:${owner.contractId || owner.name}`,
              role: 'landowner',
              commodity,
              commodityName,
              payeeKey: landownerPayeeKey(owner.name),
              payeeName: owner.name || 'Landowner',
              contact: ownerContact,
              dueDate: singleDue,
              net: ownerNet,
              memo: `${commodityName} landowner split (${owner.percent}% for ${grower.name || row.growerName})`,
              lines: [{ accountKey: 'landowner', amount: ownerNet, memo: `${commodityName} landowner share (${owner.percent}%)` }],
              loads: entryLoads,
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
      const growerContact = extractPartyContact(grower, 'Grower')
      const settlement = M.settlementFor('grower', growerId, lines, { commodity })
      const net = money(settlement.net)
      if (!(net > 0)) continue

      const calRow = calByGrower.get(growerId)
      const landowners = Array.isArray(calRow?.landowners) ? calRow.landowners.filter((o) => num(o.total) > 0) : []
      const scheduledDates = (calendar.dates || []).filter((d) => d.key !== 'unscheduled')
      const { growerItems, ownerItemsByKey } = buildCassPerLoadRows({
        commodity,
        grower,
        contracts: activeContracts,
        lines: settlement.lines,
      })

      if (landowners.length > 0) {
        const landownerSum = money(landowners.reduce((sum, o) => sum + num(o.total), 0))
        const growerNet = money(net - landownerSum)
        const growerDueDates = scheduledDates.filter((d) => num(calRow?.cells?.[d.key]) > 0)

        if (include.grower && growerNet > 0) {
          if (trancheMode === 'tranche' && growerDueDates.length > 1) {
            for (const d of growerDueDates) {
              const amt = money(calRow.cells[d.key])
              if (!(amt > 0)) continue
              const ratio = growerNet > 0 ? amt / growerNet : 0
              const entryLoads = buildCassLoadsForDueDate(growerItems, d.key, ratio, amt)
              entries.push({
                id: `${commodity}:grower:${growerId}:${d.key}`,
                role: 'grower',
                commodity,
                commodityName,
                payeeKey: payeeKey('grower', growerId),
                payeeName: grower.name || 'Grower',
                contact: growerContact,
                dueDate: d.key,
                net: amt,
                memo: `${commodityName} grower settlement (after landowner split, ${d.key})`,
                lines: [{ accountKey: 'grower', amount: amt, memo: `${commodityName} grower share` }],
                loads: entryLoads,
              })
            }
          } else {
            const growerDue = trancheMode === 'full' ? '' : (growerDueDates.length === 1 ? growerDueDates[0].key : '')
            const entryLoads = reconcileLoadAmounts(stripInternalLoadFields(growerItems), growerNet)
            entries.push({
              id: `${commodity}:grower:${growerId}`,
              role: 'grower',
              commodity,
              commodityName,
              payeeKey: payeeKey('grower', growerId),
              payeeName: grower.name || 'Grower',
              contact: growerContact,
              dueDate: growerDue,
              net: growerNet,
              memo: `${commodityName} grower settlement (after landowner split)`,
              lines: [{ accountKey: 'grower', amount: growerNet, memo: `${commodityName} grower share` }],
              loads: entryLoads,
            })
          }
        }

        if (include.landowner) {
          for (const owner of landowners) {
            const ownerNet = money(owner.total)
            if (!(ownerNet > 0)) continue
            const ownerDueDates = scheduledDates.filter((d) => num(owner.cells?.[d.key]) > 0)
            const ownerKey = cleanText(owner.contractId || owner.name || '')
            const ownerRawItems = ownerItemsByKey.get(ownerKey) || []

            if (trancheMode === 'tranche' && ownerDueDates.length > 1) {
              for (const d of ownerDueDates) {
                const amt = money(owner.cells[d.key])
                if (!(amt > 0)) continue
                const ratio = ownerNet > 0 ? amt / ownerNet : 0
                const entryLoads = buildCassLoadsForDueDate(ownerRawItems, d.key, ratio, amt)
                entries.push({
                  id: `${commodity}:landowner:${growerId}:${owner.contractId || owner.name}:${d.key}`,
                  role: 'landowner',
                  commodity,
                  commodityName,
                  payeeKey: landownerPayeeKey(owner.name),
                  payeeName: owner.name || 'Landowner',
                  contact: extractPartyContact(owner, owner.name || 'Landowner'),
                  dueDate: d.key,
                  net: amt,
                  memo: `${commodityName} landowner split (${owner.percent}% for ${grower.name || 'Grower'}, ${d.key})`,
                  lines: [{ accountKey: 'landowner', amount: amt, memo: `${commodityName} landowner share (${owner.percent}%)` }],
                  loads: entryLoads,
                })
              }
            } else {
              const ownerDue = trancheMode === 'full' ? '' : (ownerDueDates.length === 1 ? ownerDueDates[0].key : '')
              const entryLoads = reconcileLoadAmounts(stripInternalLoadFields(ownerRawItems), ownerNet)
              entries.push({
                id: `${commodity}:landowner:${growerId}:${owner.contractId || owner.name}`,
                role: 'landowner',
                commodity,
                commodityName,
                payeeKey: landownerPayeeKey(owner.name),
                payeeName: owner.name || 'Landowner',
                contact: extractPartyContact(owner, owner.name || 'Landowner'),
                dueDate: ownerDue,
                net: ownerNet,
                memo: `${commodityName} landowner split (${owner.percent}% for ${grower.name || 'Grower'})`,
                lines: [{ accountKey: 'landowner', amount: ownerNet, memo: `${commodityName} landowner share (${owner.percent}%)` }],
                loads: entryLoads,
              })
            }
          }
        }
      } else if (include.grower) {
        // No landowner split: check if grower has mileage deductions so we can show gross + deduction split lines
        const growerDueDates = scheduledDates.filter((d) => num(calRow?.cells?.[d.key]) > 0)
        const deduct = money(settlement.deductions)

        if (trancheMode === 'tranche' && growerDueDates.length > 1) {
          for (const d of growerDueDates) {
            const amt = money(calRow.cells[d.key])
            if (!(amt > 0)) continue
            const ratio = net > 0 ? amt / net : 0
            const trancheDeduct = money(deduct * ratio)
            const splLines = []
            if (trancheDeduct > 0) {
              splLines.push({ accountKey: 'grower', amount: money(amt + trancheDeduct), memo: `${commodityName} grower gross payout` })
              splLines.push({ accountKey: 'mileageDeduct', amount: money(-trancheDeduct), memo: `${commodityName} mileage deduction` })
            } else {
              splLines.push({ accountKey: 'grower', amount: amt, memo: `${commodityName} grower payout` })
            }
            const entryLoads = buildCassLoadsForDueDate(growerItems, d.key, ratio, amt)
            entries.push({
              id: `${commodity}:grower:${growerId}:${d.key}`,
              role: 'grower',
              commodity,
              commodityName,
              payeeKey: payeeKey('grower', growerId),
              payeeName: grower.name || 'Grower',
              contact: growerContact,
              dueDate: d.key,
              net: amt,
              memo: `${commodityName} grower settlement (${d.key})`,
              lines: splLines,
              loads: entryLoads,
            })
          }
        } else {
          const growerDue = trancheMode === 'full' ? '' : (growerDueDates.length === 1 ? growerDueDates[0].key : '')
          const splLines = []
          if (deduct > 0) {
            const grossOnCheck = money(net + deduct)
            splLines.push({ accountKey: 'grower', amount: grossOnCheck, memo: `${commodityName} grower gross payout` })
            splLines.push({ accountKey: 'mileageDeduct', amount: money(-deduct), memo: `${commodityName} mileage deduction` })
          } else {
            splLines.push({ accountKey: 'grower', amount: net, memo: `${commodityName} grower payout` })
          }
          const entryLoads = reconcileLoadAmounts(stripInternalLoadFields(growerItems), net)
          entries.push({
            id: `${commodity}:grower:${growerId}`,
            role: 'grower',
            commodity,
            commodityName,
            payeeKey: payeeKey('grower', growerId),
            payeeName: grower.name || 'Grower',
            contact: growerContact,
            dueDate: growerDue,
            net,
            memo: `${commodityName} grower settlement`,
            lines: splLines,
            loads: entryLoads,
          })
        }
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
        contact: extractPartyContact(company, 'Hauler'),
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
        contact: extractPartyContact(company, 'Chopper'),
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
  collectResellInvoiceEntries,
  validateQbIifExport,
  validateResellIifExport,
  generateIif,
  generateResellIif,
}
