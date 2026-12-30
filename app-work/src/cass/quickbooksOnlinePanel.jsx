import { h, R } from './react.js'
import { D } from './deps.js'
import { ChopperHoldNote, holdsOf } from './chopperShares.jsx'
import { useCass, updateCass, programFor, M, QbIif, QbOnline, QbCompany, QbRecovery, Closed } from './store.js'
import { fmtMoney, today } from './ui.jsx'

const ALL = 'cass'

function buildInputsForCommodity(cass, commodity, extras) {
  if (commodity === 'hmc') {
    return [
      {
        commodity: 'hmc',
        growers: extras.growers,
        contracts: extras.hmcContracts,
        loads: extras.hmcLoads,
        settings: extras.dairySettings,
        calculateLoad: D.calculateLoad,
      },
    ]
  }
  const ids = commodity === ALL ? M.CASS_SCREEN_IDS : [commodity]
  return ids.map((id) => {
    const presented = M.presentHarvest({
      commodity: id,
      harvest: cass.harvests?.[id],
      program: programFor(cass, id),
      pricing: cass.pricing?.[id],
      contracts: cass.contracts,
      growers: extras.growers,
      fields: cass.fields,
      truckUnits: extras.truckUnits,
      truckingCompanies: extras.truckingCompanies,
      choppers: cass.choppers,
      pileScales: cass.pileScales,
      homeLocation: cass.homeLocation,
    })
    return {
      commodity: id,
      lines: presented.lines,
      contracts: cass.contracts || [],
      growers: extras.growers,
      choppers: cass.choppers || [],
      truckingCompanies: extras.truckingCompanies,
    }
  })
}

const ROLE_LABELS = {
  grower: 'Grower',
  landowner: 'Landowner split',
  hauler: 'Hauler',
  chopper: 'Chopper',
}

function formatTxnRef(tx) {
  if (!tx) return ''
  if (tx.entryType === 'bill' && tx.qboBillId) {
    return `Bill #${tx.qboBillId}${tx.qboBillPaymentId ? ` / Pay #${tx.qboBillPaymentId}` : ''}`
  }
  return `Check #${tx.qboTxnId}`
}

function formatPostedBadge(record, balance) {
  if (!record && !balance) return ''
  const txns = Array.isArray(record?.transactions) ? record.transactions : []
  const completedRefs = txns.filter((t) => !t.partial).map(formatTxnRef).filter(Boolean).join(', ')
  if (balance?.status === 'overposted') {
    const prior = completedRefs ? ` (${completedRefs})` : ''
    return `Overposted by ${fmtMoney(balance.overpostedBy)}${prior}. Adjust or void in QuickBooks Online.`
  }
  if (balance?.status === 'partial' && balance.pendingPartial?.qboBillId) {
    const prior = completedRefs ? ` — prior: ${completedRefs}` : ''
    return `Bill #${balance.pendingPartial.qboBillId} created, not paid${prior}`
  }
  if (balance?.status === 'delta' && balance.postedTotal > 0) {
    return `Posted ${fmtMoney(balance.postedTotal)}${completedRefs ? ` (${completedRefs})` : ''} — ${fmtMoney(balance.toPost)} remaining`
  }
  if (balance?.status === 'posted' && balance.postedTotal > 0) {
    return `Posted ${fmtMoney(balance.postedTotal)}${completedRefs ? ` (${completedRefs})` : ''}`
  }
  if (record?.partial && record.qboBillId) {
    return `Bill #${record.qboBillId} created, not paid`
  }
  if (completedRefs) {
    return `Posted (${completedRefs})`
  }
  return ''
}

function formatPostedInvoiceBadge(record, entry) {
  if (!record) return ''
  if (record.partial && record.qboInvoiceId) {
    return `Inv #${record.qboInvoiceId} created, not paid`
  }
  if (record.qboInvoiceId && record.qboPaymentId) {
    return `Posted (Inv #${record.qboInvoiceId} / Pay #${record.qboPaymentId})`
  }
  if (record.qboInvoiceId && entry?.paidAt) {
    return `Inv #${record.qboInvoiceId} posted (payment ready)`
  }
  if (record.qboInvoiceId) {
    return `Posted (Inv #${record.qboInvoiceId})`
  }
  return ''
}

function IndeterminateCheckbox({ indeterminate = false, checked = false, ...rest }) {
  const ref = R.useRef(null)
  R.useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = Boolean(indeterminate)
    }
  }, [indeterminate])
  return <input ref={ref} type="checkbox" checked={Boolean(checked)} {...rest} />
}

/** What a load was paid for next to what it is now, for the parts that changed. */
function paidForText(row) {
  const paid = [...row.payments].reverse().find((payment) => payment.tons != null)
  if (!paid) return ''
  const parts = [
    ['tons', 'tons', (value) => Number(value).toFixed(2)],
    ['moisturePct', 'moisture', (value) => `${Math.round((Number(value) <= 1 ? Number(value) * 100 : Number(value)) * 100) / 100}%`],
    ['rate', 'rate', (value) => `$${Number(value).toFixed(4).replace(/0{1,2}$/, '')}`],
  ]
  const changed = parts
    .filter(([key, , show]) => paid[key] != null && row.load[key] != null && show(paid[key]) !== show(row.load[key]))
    .map(([key, name, show]) => `${name} ${show(paid[key])} → ${show(row.load[key])}`)
  return changed.length ? ` (${changed.join(', ')})` : ''
}

function LoadStatus({ row, checkDate }) {
  if (row.pending) return <span data-qbo-load-waiting="1"><strong>Bill #{row.pending.qboBillId} created, not paid.</strong> Send to finish it.</span>
  if (row.waitsForBill) return <span className="muted">Waits until Bill #{row.waitsForBill} is paid</span>
  const refs = [...new Set(row.payments.map(formatTxnRef).filter(Boolean))].join(', ')
  const paid = `Paid ${fmtMoney(row.paid)}${refs ? ` (${refs})` : ''}`
  if (row.over > 0) {
    return (
      <span data-qbo-load-overpaid="1">
        {paid}. Now figures to {fmtMoney(row.figured)}{paidForText(row)}. <strong style={{ color: 'var(--danger, #b42318)' }}>Overpaid by {fmtMoney(row.over)}</strong>
      </span>
    )
  }
  if (row.increase) {
    return (
      <span data-qbo-load-increase="1">
        {paid}. Now figures to {fmtMoney(row.figured)}{paidForText(row)}. <strong>{fmtMoney(row.remaining)} more to pay</strong>
      </span>
    )
  }
  if (row.paid > 0) return <span>{paid}{row.remaining > 0 ? `, ${fmtMoney(row.remaining)} left` : ''}</span>
  if (row.credit > 0) return <span>{fmtMoney(row.credit)} already overpaid on this load comes off</span>
  const later = row.dues.map((due) => due.key || row.load.dueDate).filter((due) => /^\d{4}/.test(due || '') && due > checkDate)
  return <span className="muted">{later.length ? `Not paid. Due ${later.join(', ')}` : 'Not paid'}</span>
}

export function QuickBooksOnlinePanel({ commodity = 'all', style, defaultMode = 'settlements' }) {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const hmcLoads = D.useStore((st) => st.loads) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const dairySettings = D.useStore((st) => st.dairySettings)
  const resellCustomers = D.useStore((st) => st.resellCustomers) || []
  const resellSettings = D.useStore((st) => st.resellSettings) || {}
  const setResellSettings = D.useStore((st) => st.setResellSettings)
  const currentNextInvoiceSeq = QbOnline.normalizeInvoiceSequence(resellSettings.nextInvoiceNumber)

  const desktopQbo =
    typeof window !== 'undefined' &&
    window.hmcDesktop?.isDesktop &&
    typeof window.hmcDesktop.qboStatus === 'function'

  const [conn, setConn] = R.useState({
    configured: false,
    credentialSource: 'none',
    hasSavedCredentials: false,
    connected: false,
    realmId: '',
    companyName: '',
    environment: cass.quickbooksOnline?.environment || 'sandbox',
    redirectUris: {},
    storageMode: 'os-keychain',
  })
  const [syncMode, setSyncMode] = R.useState(defaultMode === 'resell' ? 'resell' : 'settlements')
  const isResell = syncMode === 'resell'
  const [clientIdInput, setClientIdInput] = R.useState('')
  const [clientSecretInput, setClientSecretInput] = R.useState('')
  const [vendors, setVendors] = R.useState([])
  const [accounts, setAccounts] = R.useState([])
  const [customers, setCustomers] = R.useState([])
  const [items, setItems] = R.useState([])
  const [listsLoaded, setListsLoaded] = R.useState(false)
  const [sentChecks, setSentChecks] = R.useState(0)
  const [entryType, setEntryType] = R.useState('check')
  const [trancheMode, setTrancheMode] = R.useState('tranche')
  const [txnDate, setTxnDate] = R.useState(today)
  const [include, setInclude] = R.useState({
    grower: true,
    landowner: true,
    hauler: true,
    chopper: true,
  })
  const [selectedIds, setSelectedIds] = R.useState({})
  const [loadSelection, setLoadSelection] = R.useState(() => QbOnline.createLoadSelectionState())
  const [expandedRows, setExpandedRows] = R.useState({})
  const [selectedInvoiceIds, setSelectedInvoiceIds] = R.useState({})
  const [showAccounts, setShowAccounts] = R.useState(false)
  const [busy, setBusy] = R.useState('')
  const [note, setNote] = R.useState('')
  const [error, setError] = R.useState('')
  const [copiedRedirect, setCopiedRedirect] = R.useState(false)
  const [nextInvoiceInput, setNextInvoiceInput] = R.useState(() => String(currentNextInvoiceSeq))
  const [qboInvoiceSeq, setQboInvoiceSeq] = R.useState(null)

  R.useEffect(() => {
    setNextInvoiceInput(String(currentNextInvoiceSeq))
  }, [currentNextInvoiceSeq])

  function applyNextInvoiceSequence(rawValue) {
    const parsed = QbOnline.normalizeInvoiceSequence(rawValue, currentNextInvoiceSeq)
    if (typeof setResellSettings === 'function') {
      setResellSettings({ nextInvoiceNumber: parsed })
    }
    setNextInvoiceInput(String(parsed))
    return parsed
  }

  const activeRealmId = conn.connected ? conn.realmId : ''
  // The choices of the connected company only. Another company's are never shown or sent.
  const { qboConfig, iifConfig, isOwner } = R.useMemo(
    () => QbCompany.forCompany(cass.quickbooksOnline, cass.quickbooksIif, activeRealmId, { accounts, items }),
    [cass.quickbooksOnline, cass.quickbooksIif, activeRealmId, accounts, items],
  )
  const activeEnvironment = conn.connected ? conn.environment : qboConfig.environment
  const activeRedirectUri = conn.redirectUris?.[activeEnvironment] || ''

  async function handleCopyRedirectUri() {
    if (!activeRedirectUri) return
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(activeRedirectUri)
      } else {
        const el = document.createElement('textarea')
        el.value = activeRedirectUri
        el.setAttribute('readonly', '')
        el.style.position = 'fixed'
        el.style.opacity = '0'
        document.body.appendChild(el)
        el.select()
        document.execCommand('copy')
        el.remove()
      }
      setCopiedRedirect(true)
      setTimeout(() => setCopiedRedirect(false), 2000)
    } catch {
      setError('Could not copy the Redirect URI. Select and copy it manually.')
    }
  }

  function updateQboConfig(mutate) {
    updateCass((draft) => {
      draft.quickbooksOnline = QbCompany.changeChoices(draft.quickbooksOnline, draft.quickbooksIif, activeRealmId, { accounts, items }, mutate)
    })
  }

  function recordResult(result) {
    if (!result?.posted?.length && !result?.cancelledBills?.length) return
    updateCass((draft) => {
      draft.quickbooksOnline = QbRecovery.applyResult(QbOnline.normalizeQbOnlineState(draft.quickbooksOnline), result)
    })
  }

  function clearLists() {
    setVendors([])
    setAccounts([])
    setCustomers([])
    setItems([])
    setListsLoaded(false)
    setQboInvoiceSeq(null)
  }

  async function refreshStatusAndLists(shouldFetchLists = true) {
    if (!desktopQbo) return
    try {
      const status = await window.hmcDesktop.qboStatus()
      if (status?.ok) {
        setConn(status)
        if (status.connected && shouldFetchLists) {
          setBusy('lists')
          const lists = await window.hmcDesktop.qboFetchLists()
          if (lists?.ok) {
            setVendors(Array.isArray(lists.vendors) ? lists.vendors : [])
            setAccounts(Array.isArray(lists.accounts) ? lists.accounts : [])
            setCustomers(Array.isArray(lists.customers) ? lists.customers : [])
            setItems(Array.isArray(lists.items) ? lists.items : [])
            setListsLoaded(true)
            setSentChecks((count) => count + 1)
            updateCass((draft) => {
              draft.quickbooksOnline = QbCompany.claimChoices(draft.quickbooksOnline, draft.quickbooksIif, lists.realmId || status.realmId, lists)
            })
            if (lists.invoiceSequence && typeof lists.invoiceSequence === 'object') {
              setQboInvoiceSeq(lists.invoiceSequence)
              const qboNext = QbOnline.normalizeInvoiceSequence(lists.invoiceSequence.nextInvoiceNumber, 0)
              const liveCurrent = QbOnline.normalizeInvoiceSequence(D.useStore.getState()?.resellSettings?.nextInvoiceNumber)
              if (lists.invoiceSequence.found && qboNext > liveCurrent && typeof setResellSettings === 'function') {
                setResellSettings({ nextInvoiceNumber: qboNext })
              }
            }
            if (lists.companyName) {
              setConn((prev) => ({ ...prev, companyName: lists.companyName }))
            }
          } else if (lists?.message) {
            setError(lists.message)
          }
        } else if (!status.connected) {
          clearLists()
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check QuickBooks Online status.')
    } finally {
      setBusy('')
    }
  }

  R.useEffect(() => {
    refreshStatusAndLists(true)
  }, [desktopQbo])

  R.useEffect(() => {
    setNote('')
    setError('')
  }, [commodity, entryType, syncMode])

  const inputs = R.useMemo(
    () =>
      isResell
        ? []
        : buildInputsForCommodity(cass, commodity === 'all' ? ALL : commodity, {
            growers,
            hmcContracts,
            hmcLoads,
            truckUnits,
            truckingCompanies,
            dairySettings,
          }),
    [isResell, cass, commodity, growers, hmcContracts, hmcLoads, truckUnits, truckingCompanies, dairySettings],
  )

  const payNotes = R.useMemo(() => inputs.flatMap((input) => QbIif.collectPayNotes(input)), [inputs])

  const entries = R.useMemo(() => {
    const all = []
    for (const input of inputs) {
      all.push(...QbIif.collectCommodityEntries({ ...input, include, trancheMode }))
    }
    if (inputs.length) {
      const hmc = { growers, truckingCompanies }
      all.push(...Closed.payableEntries({ cass, hmc, commodities: inputs.map((input) => input.commodity), include, connection: conn }))
    }
    return all
  }, [inputs, include, trancheMode, cass, growers, truckingCompanies, conn])

  const resellEntries = R.useMemo(
    () =>
      QbOnline.collectResellInvoiceEntries({
        sales: cass.sales || [],
        resellCustomers,
        commodity: commodity === ALL ? 'all' : commodity,
      }),
    [cass.sales, resellCustomers, commodity],
  )

  // Payments that QuickBooks has and this computer never heard back about, from a send that
  // was cut off or from another computer. Send looks again, so a failed check here can wait.
  R.useEffect(() => {
    if (!sentChecks || !activeRealmId || typeof window.hmcDesktop?.qboFindSent !== 'function') return
    window.hmcDesktop.qboFindSent({
      entries,
      resellEntries,
      realmId: activeRealmId,
      closed: QbRecovery.closedPaid(cass.closedSeasons, activeRealmId),
      qboConfig: cass.quickbooksOnline,
    }).then((result) => {
      if (result?.ok) recordResult(result)
    }).catch(() => {})
  }, [sentChecks])

  const vendorMatch = R.useMemo(
    () => QbOnline.matchVendorsByExactName(entries, vendors, iifConfig.vendors),
    [entries, vendors, iifConfig.vendors],
  )
  const inactiveVendorByKey = R.useMemo(
    () => Object.fromEntries(vendorMatch.unmatched.filter((u) => u.inactiveInQbo).map((u) => [u.payeeKey, u])),
    [vendorMatch.unmatched],
  )

  const mergedCustomerOverrides = R.useMemo(
    () => ({ ...iifConfig.customers, ...qboConfig.resellCustomerOverrides }),
    [iifConfig.customers, qboConfig.resellCustomerOverrides],
  )

  const customerMatch = R.useMemo(
    () => QbOnline.matchCustomersByExactName(resellEntries, customers, mergedCustomerOverrides),
    [resellEntries, customers, mergedCustomerOverrides],
  )
  const inactiveCustomerByKey = R.useMemo(
    () => Object.fromEntries(customerMatch.unmatched.filter((u) => u.inactiveInQbo).map((u) => [u.customerKey, u])),
    [customerMatch.unmatched],
  )

  const resolvedAccounts = R.useMemo(
    () => QbOnline.resolveQboAccounts({ qboAccounts: accounts, qboConfig, iifConfig }),
    [accounts, qboConfig, iifConfig],
  )

  const resolvedResell = R.useMemo(
    () => QbOnline.resolveQboResellConfig({ qboItems: items, qboAccounts: accounts, qboConfig, iifConfig }),
    [items, accounts, qboConfig, iifConfig],
  )

  const usedAccountKeys = R.useMemo(() => {
    const set = new Set()
    for (const entry of entries) {
      for (const line of entry.lines || []) {
        if (line.accountKey) set.add(line.accountKey)
      }
    }
    return set
  }, [entries])

  const balanceByEntryId = R.useMemo(() => {
    const map = {}
    for (const entry of entries) {
      map[entry.id] = QbOnline.computeSettlementBalance(qboConfig.posted, entry, activeRealmId)
    }
    return map
  }, [entries, qboConfig.posted, activeRealmId])

  const loadSummaryByEntryId = R.useMemo(() => {
    const map = {}
    for (const entry of entries) {
      if (!QbOnline.isPerLoadEntry(entry)) continue
      // A bill from before loads were tracked is finished as a whole settlement.
      const pending = balanceByEntryId[entry.id]?.pendingPartial
      if (pending && !pending.loadIds) continue
      map[entry.id] = QbOnline.getEntryLoadSelectionSummary(entry, loadSelection.selectedByEntry[entry.id] || [], qboConfig.postedLoads, activeRealmId, qboConfig.posted)
    }
    return map
  }, [entries, loadSelection.selectedByEntry, qboConfig.postedLoads, qboConfig.posted, activeRealmId, balanceByEntryId])

  // Keep default selection in sync with ready (unposted or positive delta + non-inactive) settlement entries
  R.useEffect(() => {
    setSelectedIds((prev) => {
      const next = {}
      for (const entry of entries) {
        const balance = balanceByEntryId[entry.id]
        const blockedInactive = listsLoaded && Boolean(inactiveVendorByKey[entry.payeeKey])
        if (!balance?.canPost || blockedInactive) {
          next[entry.id] = false
        } else if (entry.id in prev) {
          next[entry.id] = Boolean(prev[entry.id])
        } else {
          next[entry.id] = true
        }
      }
      return next
    })
  }, [entries, balanceByEntryId, inactiveVendorByKey, listsLoaded])

  // Loads start out ticked when they are due by the check date. Changing the date or the
  // company starts over. A load that has more to pay later on stays unticked.
  const tickBasis = `${txnDate}|${activeRealmId}`
  const lastTickBasis = R.useRef(tickBasis)
  R.useEffect(() => {
    const startOver = lastTickBasis.current !== tickBasis
    lastTickBasis.current = tickBasis
    setLoadSelection((prev) => {
      const nextSelected = {}
      for (const entry of entries) {
        const summary = loadSummaryByEntryId[entry.id]
        if (!summary) continue
        if (listsLoaded && inactiveVendorByKey[entry.payeeKey]) {
          nextSelected[entry.id] = []
        } else if (!startOver && entry.id in prev.selectedByEntry) {
          const allowed = new Set(summary.unpostedLoadIds)
          nextSelected[entry.id] = prev.selectedByEntry[entry.id].filter((id) => allowed.has(id))
        } else {
          nextSelected[entry.id] = QbOnline.loadIdsDueBy(summary, txnDate)
        }
      }
      if (JSON.stringify(prev.selectedByEntry) === JSON.stringify(nextSelected)) return prev
      return { ...prev, selectedByEntry: nextSelected, history: startOver ? [] : prev.history }
    })
  }, [entries, loadSummaryByEntryId, inactiveVendorByKey, listsLoaded, tickBasis])

  // Keep default selection in sync with ready (unsynced + non-inactive) resell invoices
  R.useEffect(() => {
    setSelectedInvoiceIds((prev) => {
      const next = {}
      for (const entry of resellEntries) {
        const synced = QbOnline.isResellInvoiceSynced(qboConfig.postedInvoices, entry.id, activeRealmId, entry.paidAt)
        const blockedInactive = listsLoaded && Boolean(inactiveCustomerByKey[entry.customerKey])
        if (synced || blockedInactive) {
          next[entry.id] = false
        } else if (entry.id in prev) {
          next[entry.id] = Boolean(prev[entry.id])
        } else {
          next[entry.id] = true
        }
      }
      return next
    })
  }, [resellEntries, qboConfig.postedInvoices, activeRealmId, inactiveCustomerByKey, listsLoaded])

  const selectedEntries = R.useMemo(() => {
    const out = []
    for (const entry of entries) {
      const blockedInactive = listsLoaded && Boolean(inactiveVendorByKey[entry.payeeKey])
      if (blockedInactive) continue
      if (loadSummaryByEntryId[entry.id]) {
        const chosenIds = loadSelection.selectedByEntry[entry.id] || []
        if (!chosenIds.length) continue
        const built = QbOnline.buildEntryFromSelectedLoads(entry, chosenIds, qboConfig.postedLoads, activeRealmId, qboConfig.posted)
        if (built) out.push(built)
      } else if (selectedIds[entry.id] && balanceByEntryId[entry.id]?.canPost) {
        out.push(entry)
      }
    }
    return out
  }, [entries, selectedIds, loadSelection.selectedByEntry, loadSummaryByEntryId, balanceByEntryId, qboConfig.postedLoads, qboConfig.posted, activeRealmId, inactiveVendorByKey, listsLoaded])

  const selectedResellEntries = R.useMemo(
    () => resellEntries.filter((e) => selectedInvoiceIds[e.id] && !QbOnline.isResellInvoiceSynced(qboConfig.postedInvoices, e.id, activeRealmId, e.paidAt)),
    [resellEntries, selectedInvoiceIds, qboConfig.postedInvoices, activeRealmId],
  )

  const previewPlan = R.useMemo(
    () =>
      QbOnline.prepareQboSyncPlan({
        entries: selectedEntries,
        qboVendors: vendors,
        qboAccounts: accounts,
        qboConfig,
        iifConfig,
        entryType,
        txnDate,
        realmId: activeRealmId,
        autoCreateVendors: true,
      }),
    [selectedEntries, vendors, accounts, qboConfig, iifConfig, entryType, txnDate, activeRealmId],
  )

  const previewResellPlan = R.useMemo(
    () =>
      QbOnline.prepareQboResellSyncPlan({
        entries: selectedResellEntries,
        qboCustomers: customers,
        qboItems: items,
        qboAccounts: accounts,
        qboConfig,
        iifConfig,
        realmId: activeRealmId,
        autoCreateCustomers: true,
      }),
    [selectedResellEntries, customers, items, accounts, qboConfig, iifConfig, activeRealmId],
  )

  const bankAccountOptions = R.useMemo(
    () => accounts.filter((a) => a.Active !== false && (a.AccountType === 'Bank' || a.AccountSubType === 'Checking')),
    [accounts],
  )
  const apAccountOptions = R.useMemo(
    () => accounts.filter((a) => a.Active !== false && a.AccountType === 'Accounts Payable'),
    [accounts],
  )
  const expenseAccountOptions = R.useMemo(
    () =>
      accounts.filter(
        (a) =>
          a.Active !== false &&
          ['Expense', 'Cost of Goods Sold', 'Other Expense', 'Other Current Asset'].includes(a.AccountType),
      ),
    [accounts],
  )
  const activeItemOptions = R.useMemo(
    () => items.filter((it) => it.Active !== false && it.Type !== 'Category'),
    [items],
  )

  const postedCount = entries.filter((e) => {
    const summary = loadSummaryByEntryId[e.id]
    if (summary) return summary.unpostedCount === 0 && summary.totalCount > 0
    return balanceByEntryId[e.id]?.status === 'posted'
  }).length
  const selectedTotalAmount = selectedEntries.reduce((sum, item) => {
    if (item.loadSelectionMode) return sum + (Number(item.net) || 0)
    return sum + (Number(balanceByEntryId[item.id]?.toPost) || 0)
  }, 0)
  const overpostedEntries = entries.filter((e) => !loadSummaryByEntryId[e.id] && balanceByEntryId[e.id]?.status === 'overposted')
  const overpaidLoads = R.useMemo(() => {
    const seen = new Map()
    for (const entry of entries) {
      const summary = loadSummaryByEntryId[entry.id]
      if (!summary) continue
      const owner = entry.settlementKey || entry.id
      for (const load of summary.overpaid) seen.set(`${owner}|${load.loadId}`, { ...load, payeeName: entry.payeeName })
      if (summary.unmatched > 0) seen.set(owner, { loadId: owner, payeeName: entry.payeeName, unmatched: summary.unmatched })
    }
    return [...seen.values()]
  }, [entries, loadSummaryByEntryId])
  const postedResellCount = resellEntries.filter((e) => QbOnline.isResellInvoiceSynced(qboConfig.postedInvoices, e.id, activeRealmId, e.paidAt)).length
  const inactiveVendorsForAll = listsLoaded ? vendorMatch.unmatched.filter((u) => u.inactiveInQbo) : []
  const missingPayeeKeys = new Set(entries.filter((e) => e.missingPayee).map((e) => e.payeeKey))
  const vendorsToCreateForAll = listsLoaded ? vendorMatch.unmatched.filter((u) => !u.inactiveInQbo && !missingPayeeKeys.has(u.payeeKey)) : []
  const inactiveCustomersForAll = listsLoaded ? customerMatch.unmatched.filter((u) => u.inactiveInQbo) : []
  const customersToCreateForAll = listsLoaded ? customerMatch.unmatched.filter((u) => !u.inactiveInQbo) : []
  const hasResellFreight = R.useMemo(
    () => resellEntries.some((e) => (e.lines || []).some((l) => l.kind === 'freight' && Number(l.amount) > 0)),
    [resellEntries],
  )

  async function handleSaveCredentials() {
    setError('')
    setNote('')
    const cid = clientIdInput.trim()
    const csec = clientSecretInput.trim()
    if (!cid || !csec) {
      setError('Enter both Client ID and Client Secret before saving.')
      return
    }
    setBusy('save-creds')
    try {
      const res = await window.hmcDesktop.qboSaveCredentials({
        clientId: cid,
        clientSecret: csec,
      })
      if (!res?.ok) {
        setError(res?.message || 'Could not save QuickBooks Online credentials.')
        return
      }
      setConn(res)
      setClientIdInput('')
      setClientSecretInput('')
      setNote('QuickBooks Online credentials saved securely.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save QuickBooks Online credentials.')
    } finally {
      setBusy('')
    }
  }

  async function handleClearCredentials() {
    setError('')
    setNote('')
    setBusy('clear-creds')
    try {
      const res = await window.hmcDesktop.qboClearCredentials()
      if (!res?.ok) {
        setError(res?.message || 'Could not clear QuickBooks Online credentials.')
        return
      }
      setConn(res)
      setClientIdInput('')
      setClientSecretInput('')
      setNote('Cleared saved QuickBooks Online credentials.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear QuickBooks Online credentials.')
    } finally {
      setBusy('')
    }
  }

  async function handleConnect() {
    setError('')
    setNote('')
    setBusy('connect')
    try {
      const res = await window.hmcDesktop.qboConnect({ environment: qboConfig.environment })
      if (!res?.ok) {
        setError(res?.message || 'QuickBooks Online connection failed.')
        return
      }
      clearLists()
      setConn(res)
      setNote(`Connected to QuickBooks Online (${res.companyName || `Realm ${res.realmId}`}).`)
      await refreshStatusAndLists(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QuickBooks Online connection failed.')
    } finally {
      setBusy('')
    }
  }

  async function handleDisconnect() {
    setError('')
    setNote('')
    setBusy('disconnect')
    try {
      const res = await window.hmcDesktop.qboDisconnect()
      if (res?.ok) {
        setConn(res)
        clearLists()
        setNote('Disconnected from QuickBooks Online and cleared local tokens.')
      } else {
        setError(res?.message || 'Could not disconnect QuickBooks Online.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect QuickBooks Online.')
    } finally {
      setBusy('')
    }
  }

  function selectAllReady(checked) {
    if (isResell) {
      const next = {}
      for (const entry of resellEntries) {
        const synced = QbOnline.isResellInvoiceSynced(qboConfig.postedInvoices, entry.id, activeRealmId, entry.paidAt)
        const blockedInactive = listsLoaded && Boolean(inactiveCustomerByKey[entry.customerKey])
        next[entry.id] = checked && !synced && !blockedInactive
      }
      setSelectedInvoiceIds(next)
      return
    }
    const next = {}
    const nextLoads = {}
    for (const entry of entries) {
      const balance = balanceByEntryId[entry.id]
      const blockedInactive = listsLoaded && Boolean(inactiveVendorByKey[entry.payeeKey])
      next[entry.id] = checked && Boolean(balance?.canPost) && !blockedInactive
      if (QbOnline.isPerLoadEntry(entry)) {
        const summary = loadSummaryByEntryId[entry.id]
        nextLoads[entry.id] = checked && !blockedInactive && summary ? QbOnline.loadIdsDueBy(summary, txnDate) : []
      }
    }
    setSelectedIds(next)
    setLoadSelection((prev) => QbOnline.applyLoadSelectionChange(prev, nextLoads))
  }

  async function handleSyncNextInvoiceFromQbo() {
    setError('')
    setNote('')
    if (!desktopQbo || typeof window.hmcDesktop.qboNextInvoiceNumber !== 'function') {
      setError('QuickBooks Online invoice sequence sync is available in the desktop app.')
      return
    }
    if (!conn.connected) {
      setError('Connect QuickBooks Online before syncing the invoice sequence.')
      return
    }
    setBusy('invoice-seq')
    try {
      const res = await window.hmcDesktop.qboNextInvoiceNumber({ fallback: currentNextInvoiceSeq })
      if (!res?.ok) {
        setError(res?.message || 'Could not read QuickBooks Online invoice numbers.')
        return
      }
      setQboInvoiceSeq(res)
      if (res.found) {
        const nextSeq = applyNextInvoiceSequence(res.nextInvoiceNumber)
        const previewCommodity = commodity !== 'all' && commodity !== ALL ? commodity : 'corn_silage'
        const preview = QbOnline.formatResellInvoiceNumber(nextSeq, previewCommodity)
        setNote(
          `Synced next invoice sequence from QuickBooks Online: highest QBO invoice ${res.highestDocNumber} → next set to ${nextSeq} (e.g. ${preview}).`,
        )
      } else {
        setNote(
          `No numbered invoices found in QuickBooks Online (${res.scannedCount || 0} checked). Keeping next sequence at ${currentNextInvoiceSeq}.`,
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sync invoice sequence from QuickBooks Online.')
    } finally {
      setBusy('')
    }
  }

  async function handleSync() {
    setError('')
    setNote('')
    if (!conn.connected) {
      setError('Connect QuickBooks Online before sending settlements.')
      return
    }
    if (!selectedEntries.length) {
      setError('Select at least one unposted settlement to send.')
      return
    }
    if (listsLoaded && !previewPlan.ok) {
      if (previewPlan.missingAccounts.length) setShowAccounts(true)
      setError(previewPlan.errors.join(' | '))
      return
    }

    setBusy('sync')
    try {
      const res = await window.hmcDesktop.qboSyncSettlements({
        entries: selectedEntries,
        entryType,
        txnDate,
        realmId: activeRealmId,
        closed: QbRecovery.closedPaid(cass.closedSeasons, activeRealmId),
        qboConfig: cass.quickbooksOnline,
        iifConfig: cass.quickbooksIif,
      })

      if (Array.isArray(res?.createdVendors) && res.createdVendors.length > 0) {
        setVendors((prev) => [...prev, ...res.createdVendors])
      }

      recordResult(res)

      if (!res?.ok) {
        if (Array.isArray(res?.missingAccounts) && res.missingAccounts.length) setShowAccounts(true)
        const parts = []
        if (res?.posted?.length) parts.push(`Posted ${res.posted.filter((p) => !p.partial && !p.recovered).length}`)
        if (res?.skipped?.length) parts.push(`skipped ${res.skipped.length} already posted`)
        if (res?.errors?.length) parts.push(res.errors.join(' | '))
        else if (res?.message) parts.push(res.message)
        setError(parts.join(' — ') || 'QuickBooks Online sync failed.')
        return
      }

      const postedComplete = (res.posted || []).filter((p) => !p.partial && !p.recovered).length
      const foundCount = (res.posted || []).filter((p) => p.recovered && !p.partial).length
      const skippedCount = (res.skipped || []).length
      const createdCount = (res.createdVendors || []).length
      const kindLabel = entryType === 'bill' ? 'bill + payment' : 'check'
      setNote(
        `QuickBooks Online sync complete: posted ${postedComplete} ${kindLabel}${postedComplete === 1 ? '' : 's'}${createdCount ? `, auto-created ${createdCount} vendor${createdCount === 1 ? '' : 's'}` : ''}${foundCount ? `, ${foundCount} already in QuickBooks and not sent again` : skippedCount ? `, skipped ${skippedCount} already posted` : ''}.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QuickBooks Online sync failed.')
    } finally {
      setBusy('')
    }
  }

  async function handleSyncResell() {
    setError('')
    setNote('')
    if (!conn.connected) {
      setError('Connect QuickBooks Online before sending resell invoices.')
      return
    }
    if (!selectedResellEntries.length) {
      setError('Select at least one resell invoice to send.')
      return
    }
    if (listsLoaded && !previewResellPlan.ok) {
      if (previewResellPlan.missingItems.length) setShowAccounts(true)
      setError(previewResellPlan.errors.join(' | '))
      return
    }

    setBusy('sync-resell')
    try {
      const res = await window.hmcDesktop.qboSyncResellInvoices({
        entries: selectedResellEntries,
        realmId: activeRealmId,
        qboConfig: cass.quickbooksOnline,
        iifConfig: cass.quickbooksIif,
      })

      if (Array.isArray(res?.createdCustomers) && res.createdCustomers.length > 0) {
        setCustomers((prev) => [...prev, ...res.createdCustomers])
      }

      recordResult(res)

      if (!res?.ok) {
        if (Array.isArray(res?.missingItems) && res.missingItems.length) setShowAccounts(true)
        const parts = []
        if (res?.posted?.length) parts.push(`Synced ${res.posted.filter((p) => !p.partial).length}`)
        if (res?.skipped?.length) parts.push(`skipped ${res.skipped.length} already synced`)
        if (res?.errors?.length) parts.push(res.errors.join(' | '))
        else if (res?.message) parts.push(res.message)
        setError(parts.join(' — ') || 'QuickBooks Online resell sync failed.')
        return
      }

      const postedComplete = (res.posted || []).filter((p) => !p.partial).length
      const paidCount = (res.posted || []).filter((p) => p.qboPaymentId).length
      const createdCount = (res.createdCustomers || []).length
      const skippedCount = (res.skipped || []).length
      setNote(
        `QuickBooks Online resell sync complete: synced ${postedComplete} invoice${postedComplete === 1 ? '' : 's'}${paidCount ? ` (${paidCount} with linked payment)` : ''}${createdCount ? `, auto-created ${createdCount} customer${createdCount === 1 ? '' : 's'}` : ''}${skippedCount ? `, skipped ${skippedCount} already synced` : ''}.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QuickBooks Online resell sync failed.')
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="panel panel-pad" style={style} data-qbo-sync="1">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 className="section-title">QuickBooks Online API sync</h2>
          <p className="muted">
            Connect via OAuth 2.0 to post settlements (Checks / Bills) or Resell invoices (Invoices + linked Payments) directly to QuickBooks Online. Missing Vendors and Customers are auto-created on sync.
          </p>
        </div>
        <div className="btn-row" style={{ marginTop: 0 }}>
          {desktopQbo && conn.connected ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={Boolean(busy)}
              data-qbo-toggle-accounts="1"
              onClick={() => setShowAccounts((open) => !open)}
            >
              {showAccounts
                ? (isResell ? 'Hide QBO items' : 'Hide QBO accounts')
                : isResell
                  ? `QBO items${previewResellPlan.missingItems.length ? ` (${previewResellPlan.missingItems.length} needed)` : ''}`
                  : `QBO accounts${previewPlan.missingAccounts.length ? ` (${previewPlan.missingAccounts.length} needed)` : ''}`}
            </button>
          ) : null}
          {desktopQbo && conn.connected ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={Boolean(busy)}
              data-qbo-refresh="1"
              onClick={() => refreshStatusAndLists(true)}
            >
              {busy === 'lists' ? 'Refreshing…' : 'Refresh QBO lists'}
            </button>
          ) : null}
        </div>
      </div>

      {!desktopQbo ? (
        <div className="banner" style={{ marginTop: 12 }}>
          QuickBooks Online OAuth sync is available in the Simple Harvest desktop app (macOS and Windows), where tokens are stored in the OS keychain.
        </div>
      ) : (
        <div style={{ marginTop: 12 }}>
          <div className="form-grid" style={{ alignItems: 'end' }}>
            <div className="field">
              <label>Connection status</label>
              <div style={{ padding: '8px 0' }} data-qbo-connection-status="1">
                {conn.connected ? (
                  <span>
                    <strong>Connected</strong>
                    {conn.companyName ? ` — ${conn.companyName}` : ''}
                    {` (Realm ${conn.realmId}, ${conn.environment === 'production' ? 'Production' : 'Sandbox'})`}
                  </span>
                ) : (
                  <span className="muted">Not connected</span>
                )}
              </div>
            </div>
            {!conn.connected ? (
              <div className="field">
                <label>QuickBooks Online environment</label>
                <select
                  value={qboConfig.environment}
                  data-qbo-environment="1"
                  onChange={(event) =>
                    updateCass((draft) => {
                      draft.quickbooksOnline = { ...QbOnline.normalizeQbOnlineState(draft.quickbooksOnline), environment: event.target.value === 'production' ? 'production' : 'sandbox' }
                    })
                  }
                >
                  <option value="sandbox">Sandbox (recommended for first test)</option>
                  <option value="production">Production (live company)</option>
                </select>
              </div>
            ) : (
              <div className="field">
                <label>Token storage</label>
                <div className="muted" style={{ padding: '8px 0' }}>
                  {conn.storageMode === 'os-keychain' ? 'OS keychain (macOS Keychain / Windows DPAPI)' : 'Encrypted local file'}
                </div>
              </div>
            )}
          </div>

          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border, #d8dde6)' }} data-qbo-credentials="1">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <h3 className="section-title" style={{ fontSize: '0.95rem', margin: 0 }}>Intuit OAuth app credentials</h3>
              <span className="muted" data-qbo-credentials-status="1">
                {conn.configured
                  ? (conn.credentialSource === 'in-app' ? 'Credentials saved' : 'Credentials saved (from environment)')
                  : 'Not set'}
              </span>
            </div>
            <p className="muted" style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                {conn.storageMode === 'os-keychain'
                  ? 'Stored encrypted in the OS keychain'
                  : 'Stored in an encrypted file on this computer'}{' '}
                (never in company data, exports, or logs). Redirect URI:{' '}
                <code data-qbo-redirect-uri="1">{activeRedirectUri}</code>
              </span>
              {activeRedirectUri ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '2px 8px', fontSize: '0.82rem' }}
                  data-qbo-copy-redirect="1"
                  onClick={handleCopyRedirectUri}
                >
                  {copiedRedirect ? 'Copied' : 'Copy'}
                </button>
              ) : null}
            </p>
            <details
              style={{ marginTop: 8, padding: '8px 12px', borderRadius: 6, background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border, #d8dde6)' }}
              open={!conn.connected}
              data-qbo-setup-guide="1"
            >
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                How to set up QuickBooks Online ({activeEnvironment === 'production' ? 'Production' : 'Sandbox'})
              </summary>
              {activeEnvironment === 'production' ? (
                <ol className="muted" style={{ margin: '8px 0 4px', paddingLeft: 20, lineHeight: 1.5 }}>
                  <li>Select <strong>Production (live company)</strong> above.</li>
                  <li>Sign in at <code>developer.intuit.com</code> and open your app&rsquo;s <strong>Production</strong> keys &amp; credentials settings.</li>
                  <li>Add <code>{activeRedirectUri || 'https://simpleharvestmanager.com/api/qbo/callback'}</code> to your <strong>Production</strong> Redirect URIs (use the <strong>Copy</strong> button above).</li>
                  <li>Paste your <strong>Production</strong> Client ID and Client Secret below and click <strong>Save</strong>. Do not use Development/Sandbox keys for Production, or Production keys for Sandbox.</li>
                  <li>Click <strong>Connect QuickBooks Online</strong> and approve access in the browser on this same computer. The browser returns to Simple Harvest automatically.</li>
                </ol>
              ) : (
                <ol className="muted" style={{ margin: '8px 0 4px', paddingLeft: 20, lineHeight: 1.5 }}>
                  <li>Select <strong>Sandbox (recommended for first test)</strong> above.</li>
                  <li>Sign in at <code>developer.intuit.com</code> and open your app&rsquo;s <strong>Development</strong> keys &amp; credentials settings.</li>
                  <li>Add <code>{activeRedirectUri || 'http://localhost:43821/qbo/callback'}</code> to your <strong>Development</strong> Redirect URIs (use the <strong>Copy</strong> button above).</li>
                  <li>Paste your <strong>Development</strong> Client ID and Client Secret below and click <strong>Save</strong>. Do not mix Development and Production keys.</li>
                  <li>Click <strong>Connect QuickBooks Online</strong> and approve access to your Sandbox company in the browser on this same computer.</li>
                </ol>
              )}
              <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
                Simple Harvest never asks for or stores your QuickBooks password.
              </p>
            </details>
            <div className="form-grid" style={{ marginTop: 8 }}>
              <div className="field">
                <label>Client ID</label>
                <input
                  type="text"
                  autoComplete="off"
                  value={clientIdInput}
                  placeholder={conn.configured ? 'Saved (enter new value to replace)' : 'Intuit Client ID'}
                  data-qbo-client-id="1"
                  onChange={(event) => setClientIdInput(event.target.value)}
                />
              </div>
              <div className="field">
                <label>Client Secret</label>
                <input
                  type="password"
                  autoComplete="off"
                  value={clientSecretInput}
                  placeholder={conn.configured ? 'Saved (enter new value to replace)' : 'Intuit Client Secret'}
                  data-qbo-client-secret="1"
                  onChange={(event) => setClientSecretInput(event.target.value)}
                />
              </div>
            </div>
            <div className="btn-row" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={Boolean(busy) || !clientIdInput.trim() || !clientSecretInput.trim()}
                data-qbo-save-credentials="1"
                onClick={handleSaveCredentials}
              >
                {busy === 'save-creds' ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={Boolean(busy) || !conn.hasSavedCredentials}
                data-qbo-clear-credentials="1"
                onClick={handleClearCredentials}
              >
                {busy === 'clear-creds' ? 'Clearing…' : 'Clear'}
              </button>
            </div>
          </div>

          <div className="btn-row" style={{ marginTop: 12 }}>
            {!conn.connected ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(busy) || !conn.configured}
                data-qbo-connect="1"
                onClick={handleConnect}
              >
                {busy === 'connect' ? 'Waiting for browser sign-in…' : 'Connect QuickBooks Online'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={Boolean(busy)}
                data-qbo-disconnect="1"
                onClick={handleDisconnect}
              >
                {busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect QuickBooks Online'}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="btn-row" style={{ marginTop: 16 }}>
        <button
          type="button"
          className={`chip${!isResell ? ' is-active' : ''}`}
          data-qbo-mode="settlements"
          onClick={() => setSyncMode('settlements')}
        >
          Settlements (AP)
        </button>
        <button
          type="button"
          className={`chip${isResell ? ' is-active' : ''}`}
          data-qbo-mode="resell"
          onClick={() => setSyncMode('resell')}
        >
          Resell billing (AR){resellEntries.length ? ` (${resellEntries.length})` : ''}
        </button>
      </div>

      {isResell ? (
        <div
          style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border, #d8dde6)' }}
          data-qbo-resell-numbering="1"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h3 className="section-title" style={{ fontSize: '0.95rem', margin: 0 }}>Resell invoice numbering</h3>
            <span className="muted" data-resell-invoice-preview="1">
              {commodity !== 'all' && commodity !== ALL
                ? `Next invoice #: ${QbOnline.formatResellInvoiceNumber(currentNextInvoiceSeq, commodity)}`
                : `Preview: ${QbOnline.formatResellInvoiceNumber(currentNextInvoiceSeq, 'corn_silage')}, ${QbOnline.formatResellInvoiceNumber(currentNextInvoiceSeq, 'alfalfa_silage')}, ${QbOnline.formatResellInvoiceNumber(currentNextInvoiceSeq, 'hmc')}`}
            </span>
          </div>
          <p className="muted" style={{ marginTop: 4 }}>
            New resell invoices use <code>SH&lt;seq&gt;-&lt;CODE&gt;</code> (Simple Harvest prefix + QuickBooks sequence + commodity code). Existing invoice numbers are never changed.
          </p>
          <div className="form-grid" style={{ marginTop: 8, alignItems: 'end' }}>
            <div className="field">
              <label>Next invoice sequence #</label>
              <input
                type="number"
                min={1}
                step={1}
                value={nextInvoiceInput}
                data-resell-next-invoice="1"
                onChange={(event) => {
                  const raw = event.target.value
                  setNextInvoiceInput(raw)
                  const parsed = Math.floor(Number(raw))
                  if (Number.isFinite(parsed) && parsed >= 1 && typeof setResellSettings === 'function') {
                    setResellSettings({ nextInvoiceNumber: parsed })
                  }
                }}
                onBlur={() => applyNextInvoiceSequence(nextInvoiceInput)}
              />
            </div>
            {desktopQbo && conn.connected ? (
              <div className="field">
                <label>QuickBooks Online sequence</label>
                <div className="btn-row" style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={Boolean(busy)}
                    data-qbo-sync-invoice-seq="1"
                    onClick={handleSyncNextInvoiceFromQbo}
                  >
                    {busy === 'invoice-seq' ? 'Syncing…' : 'Sync next # from QBO'}
                  </button>
                  {qboInvoiceSeq?.found ? (
                    <span className="muted" style={{ alignSelf: 'center' }} data-qbo-highest-invoice="1">
                      QBO highest: {qboInvoiceSeq.highestDocNumber} (next {qboInvoiceSeq.nextInvoiceNumber})
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {!isResell ? (
        <div className="form-grid" style={{ marginTop: 12 }}>
          <div className="field">
            <label>QuickBooks Online transaction type</label>
            <select value={entryType} data-qbo-entry-type="1" onChange={(event) => setEntryType(event.target.value)}>
              <option value="check">Direct checks (Purchase, PaymentType=Check)</option>
              <option value="bill">Bills + Check BillPayment (Bill linked to BillPayment)</option>
            </select>
          </div>
          <div className="field">
            <label>Check date (ticks payments due by this date)</label>
            <input type="date" value={txnDate} data-qbo-date="1" onChange={(event) => setTxnDate(event.target.value)} />
          </div>
        </div>
      ) : null}

      {!isResell ? (
        <div className="export-kind-list" style={{ marginTop: 12 }}>
          {[
            ['grower', 'Growers', 'Grower net payout checks or bills'],
            ['landowner', 'Landowner splits', 'Separate landowner split checks or bills'],
            ['hauler', 'Haulers', 'Trucking / hauling company settlements (CASS commodities)'],
            ['chopper', 'Choppers', 'Chopping company settlements (CASS commodities)'],
          ].map(([key, title, hint]) => (
            <label key={key} className="export-kind-row">
              <input
                type="checkbox"
                checked={!!include[key]}
                data-qbo-include={key}
                onChange={() => setInclude((prev) => ({ ...prev, [key]: !prev[key] }))}
              />
              <span>
                <strong>{title}</strong>
                <span className="muted"> ({hint})</span>
              </span>
            </label>
          ))}
        </div>
      ) : null}

      {!isResell ? (
        <div
          style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border, #d8dde6)' }}
          data-qbo-tranche-toggle="1"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: '0.9rem' }}>Tranche payout mode</strong>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button
                type="button"
                className={`chip${trancheMode === 'full' ? ' is-active' : ''}`}
                data-qbo-tranche-mode="full"
                aria-pressed={trancheMode === 'full'}
                onClick={() => setTrancheMode('full')}
              >
                Mode A: Pay 100% of selected loads now
              </button>
              <button
                type="button"
                className={`chip${trancheMode === 'tranche' ? ' is-active' : ''}`}
                data-qbo-tranche-mode="tranche"
                aria-pressed={trancheMode === 'tranche'}
                onClick={() => setTrancheMode('tranche')}
              >
                Mode B: Keep multi-tranche due-date splits
              </button>
            </div>
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }} data-qbo-tranche-active={trancheMode}>
            {trancheMode === 'full'
              ? 'Active mode: Paying 100% of selected loads now (ignoring future tranche due dates). Switch back to Mode B at any time before posting.'
              : 'Active mode: Keeping multi-tranche due-date splits (each scheduled due date posts as its own check or bill). Switch to Mode A at any time before posting.'}
          </p>
        </div>
      ) : null}

      {!isResell ? (
        <div className="dash-season" style={{ marginTop: 16, marginBottom: 0 }}>
          <div className="dash-season-stat">
            <span className="dash-season-label">Selected to send</span>
            <strong>{selectedEntries.length}</strong>
          </div>
          <div className="dash-season-stat">
            <span className="dash-season-label">Selected total</span>
            <strong>{fmtMoney(selectedTotalAmount)}</strong>
          </div>
          <div className="dash-season-stat">
            <span className="dash-season-label">Already posted</span>
            <strong>{postedCount}</strong>
          </div>
          <div className="dash-season-stat">
            <span className="dash-season-label">Vendors to auto-create</span>
            <strong>{vendorsToCreateForAll.length}</strong>
          </div>
        </div>
      ) : (
        <div className="dash-season" style={{ marginTop: 16, marginBottom: 0 }}>
          <div className="dash-season-stat">
            <span className="dash-season-label">Selected to send</span>
            <strong>{selectedResellEntries.length}</strong>
          </div>
          <div className="dash-season-stat">
            <span className="dash-season-label">Selected total</span>
            <strong>{fmtMoney(selectedResellEntries.reduce((sum, item) => sum + (Number(item.amount) || 0), 0))}</strong>
          </div>
          <div className="dash-season-stat">
            <span className="dash-season-label">Already synced</span>
            <strong>{postedResellCount}</strong>
          </div>
          <div className="dash-season-stat">
            <span className="dash-season-label">Customers to auto-create</span>
            <strong>{customersToCreateForAll.length}</strong>
          </div>
        </div>
      )}

      {!isResell && listsLoaded && inactiveVendorsForAll.length > 0 ? (
        <div className="banner bad" style={{ marginTop: 16 }} data-qbo-inactive-vendors="1">
          <strong>Inactive QuickBooks Online vendors (reactivate in QBO before syncing):</strong>
          <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
            {inactiveVendorsForAll.map((item) => (
              <li key={item.payeeKey}>
                <strong>{item.expectedVendorName}</strong> ({ROLE_LABELS[item.role] || item.role})
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {isResell && listsLoaded && inactiveCustomersForAll.length > 0 ? (
        <div className="banner bad" style={{ marginTop: 16 }} data-qbo-inactive-customers="1">
          <strong>Inactive QuickBooks Online customers (reactivate in QBO before syncing):</strong>
          <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
            {inactiveCustomersForAll.map((item) => (
              <li key={item.customerKey}>
                <strong>{item.expectedCustomerName}</strong>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {conn.connected && showAccounts && isResell ? (
        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border, #d8dde6)' }} data-qbo-resell-items="1">
          <h3 className="section-title" style={{ fontSize: '1rem' }}>QuickBooks Online Resell Product/Service mapping</h3>
          <p className="muted">
            Select the QuickBooks Online Product/Service Items used on synced resell invoice lines, plus an optional deposit account for linked Payments.
          </p>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label>Resell product item *</label>
              <select
                value={resolvedResell.productItem?.id || ''}
                data-qbo-resell-product-item="1"
                onChange={(event) => {
                  const it = items.find((x) => x.Id === event.target.value)
                  updateQboConfig((cfg) => {
                    cfg.resellProductItemId = it?.Id || ''
                    cfg.resellProductItemName = it?.FullyQualifiedName || it?.Name || ''
                  })
                }}
              >
                <option value="">Select a QBO Product/Service item…</option>
                {(activeItemOptions.length ? activeItemOptions : items).map((it) => (
                  <option key={it.Id} value={it.Id}>
                    {it.FullyQualifiedName || it.Name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Resell freight item{hasResellFreight ? ' *' : ' (optional)'}</label>
              <select
                value={resolvedResell.freightItem?.id || ''}
                data-qbo-resell-freight-item="1"
                onChange={(event) => {
                  const it = items.find((x) => x.Id === event.target.value)
                  updateQboConfig((cfg) => {
                    cfg.resellFreightItemId = it?.Id || ''
                    cfg.resellFreightItemName = it?.FullyQualifiedName || it?.Name || ''
                  })
                }}
              >
                <option value="">Select a QBO freight item…</option>
                {(activeItemOptions.length ? activeItemOptions : items).map((it) => (
                  <option key={it.Id} value={it.Id}>
                    {it.FullyQualifiedName || it.Name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Payment deposit account (optional)</label>
              <select
                value={resolvedResell.depositAccount?.id || ''}
                data-qbo-resell-deposit-account="1"
                onChange={(event) => {
                  const acct = accounts.find((a) => a.Id === event.target.value)
                  updateQboConfig((cfg) => {
                    cfg.resellPaymentDepositAccountId = acct?.Id || ''
                    cfg.resellPaymentDepositAccountName = acct?.FullyQualifiedName || acct?.Name || ''
                  })
                }}
              >
                <option value="">Default (Undeposited Funds)</option>
                {(bankAccountOptions.length ? bankAccountOptions : accounts).map((acct) => (
                  <option key={acct.Id} value={acct.Id}>
                    {acct.FullyQualifiedName || acct.Name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      ) : null}

      {conn.connected && showAccounts && !isResell ? (
        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border, #d8dde6)' }} data-qbo-accounts="1">
          <h3 className="section-title" style={{ fontSize: '1rem' }}>QuickBooks Online Chart of Accounts mapping</h3>
          <p className="muted">
            Select the QuickBooks Online bank and expense accounts for synced settlements. Matching names from QuickBooks Desktop mapping are auto-selected when found.
          </p>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label>Bank account for checks / BillPayments *</label>
              <select
                value={resolvedAccounts.bankAccount?.id || ''}
                data-qbo-bank-account="1"
                onChange={(event) => {
                  const acct = accounts.find((a) => a.Id === event.target.value)
                  updateQboConfig((cfg) => {
                    cfg.bankAccountId = acct?.Id || ''
                    cfg.bankAccountName = acct?.FullyQualifiedName || acct?.Name || ''
                  })
                }}
              >
                <option value="">Select a QBO Bank account…</option>
                {(bankAccountOptions.length ? bankAccountOptions : accounts).map((acct) => (
                  <option key={acct.Id} value={acct.Id}>
                    {acct.FullyQualifiedName || acct.Name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Accounts Payable account for Bills (optional)</label>
              <select
                value={resolvedAccounts.apAccount?.id || ''}
                data-qbo-ap-account="1"
                onChange={(event) => {
                  const acct = accounts.find((a) => a.Id === event.target.value)
                  updateQboConfig((cfg) => {
                    cfg.apAccountId = acct?.Id || ''
                    cfg.apAccountName = acct?.FullyQualifiedName || acct?.Name || ''
                  })
                }}
              >
                <option value="">Default QBO Accounts Payable</option>
                {apAccountOptions.map((acct) => (
                  <option key={acct.Id} value={acct.Id}>
                    {acct.FullyQualifiedName || acct.Name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-grid" style={{ marginTop: 12 }}>
            {QbIif.ACCOUNT_FIELDS.map((field) => {
              const requiredNow = usedAccountKeys.has(field.key)
              const resolved = resolvedAccounts.expenseAccounts[field.key]
              return (
                <div key={field.key} className="field">
                  <label>
                    {field.label}
                    {requiredNow ? ' *' : ''}
                    {requiredNow && !resolved?.id ? ' (unmapped)' : ''}
                  </label>
                  <select
                    value={resolved?.id || ''}
                    data-qbo-account={field.key}
                    onChange={(event) => {
                      const acct = accounts.find((a) => a.Id === event.target.value)
                      updateQboConfig((cfg) => {
                        cfg.accounts[field.key] = acct?.Id || ''
                        cfg.accountNames[field.key] = acct?.FullyQualifiedName || acct?.Name || ''
                      })
                    }}
                  >
                    <option value="">Select a QBO expense account…</option>
                    {(expenseAccountOptions.length ? expenseAccountOptions : accounts).map((acct) => (
                      <option key={acct.Id} value={acct.Id}>
                        {acct.FullyQualifiedName || acct.Name}
                      </option>
                    ))}
                  </select>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {!isResell ? (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h3 className="section-title" style={{ fontSize: '1rem', margin: 0 }}>Settlements to sync</h3>
            {entries.length > 0 ? (
              <div className="btn-row" style={{ marginTop: 0 }}>
                <button type="button" className="btn btn-secondary" onClick={() => selectAllReady(true)}>
                  Select all due
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => selectAllReady(false)}>
                  Clear selection
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!loadSelection.history.length}
                  data-qbo-undo-selection="1"
                  onClick={() => setLoadSelection((prev) => QbOnline.undoLoadSelection(prev))}
                >
                  Undo selection
                </button>
              </div>
            ) : null}
          </div>

          <ChopperHoldNote holds={holdsOf(inputs)} />

          {overpaidLoads.length > 0 ? (
            <div className="banner bad" style={{ marginTop: 12 }} data-qbo-overpaid="1">
              <strong>Overpaid loads (nothing is sent for these on its own):</strong>
              <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                {overpaidLoads.map((load) => (
                  <li key={load.loadId}>
                    <strong>{load.payeeName}</strong>
                    {load.unmatched > 0
                      ? `: paid ${fmtMoney(load.unmatched)} more than the loads now figure to.`
                      : `, ticket ${load.ticketNumber}: paid ${fmtMoney(load.paid)}, now figures to ${fmtMoney(load.figured)}, overpaid by ${fmtMoney(load.over)}.${load.gone ? ' The load is no longer in the settlement.' : ''}${load.offset > 0 ? ` ${fmtMoney(load.offset)} comes off this load's other payments.` : ''}`}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {overpostedEntries.length > 0 ? (
            <div className="banner bad" style={{ marginTop: 12 }} data-qbo-overposted="1">
              <strong>Overposted settlements (sending blocked):</strong>
              <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                {overpostedEntries.map((entry) => {
                  const bal = balanceByEntryId[entry.id]
                  return (
                    <li key={entry.id}>
                      <strong>{entry.payeeName}</strong>: Posted {fmtMoney(bal.postedTotal)}, current total {fmtMoney(bal.currentNet)} — overposted by {fmtMoney(bal.overpostedBy)}. Adjust or void in QuickBooks Online.
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}

          {payNotes.length ? (
            <div className="banner warn" style={{ marginTop: 12 }} data-pay-notes="1">
              <strong>Check before you pay:</strong>
              <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                {payNotes.map(({ payeeName, note }) => (
                  <li key={`${payeeName}:${note}`}>
                    <strong>{payeeName}</strong>: {note}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {entries.length > 0 ? (
            <div className="dairy-table-scroll" style={{ marginTop: 8 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Send</th>
                    <th>Role</th>
                    <th>Payee</th>
                    <th>Loads</th>
                    <th>Commodity</th>
                    <th>Due</th>
                    <th>Total</th>
                    <th>Posted</th>
                    <th>Selected to post</th>
                    <th>QBO Vendor match</th>
                    <th>Sync status</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => {
                    const balance = balanceByEntryId[entry.id]
                    const summary = loadSummaryByEntryId[entry.id]
                    const isPerLoad = Boolean(summary)
                    const postedRec = balance?.record || QbOnline.findPostedRecord(qboConfig.posted, entry.id, activeRealmId)
                    const matchedVendor = vendorMatch.matchedByPayeeKey[entry.payeeKey]
                    const isInactive = Boolean(inactiveVendorByKey[entry.payeeKey])
                    const expectedName = QbOnline.expectedVendorNameForEntry(entry, iifConfig.vendors)
                    const isExpanded = Boolean(expandedRows[entry.id])

                    const disabled = isPerLoad
                      ? summary.unpostedCount === 0 || (listsLoaded && isInactive)
                      : !balance?.canPost || (listsLoaded && isInactive)

                    const rowChecked = isPerLoad
                      ? summary.allUnpostedSelected && !disabled
                      : Boolean(selectedIds[entry.id]) && !disabled
                    const rowIndeterminate = isPerLoad && !disabled && summary.indeterminate
                    const rowToPost = isPerLoad ? summary.selectedNet : (balance?.toPost ?? 0)
                    const rowPostedTotal = isPerLoad ? summary.postedNet : (balance?.postedTotal ?? 0)
                    const chosenLoadSet = new Set(loadSelection.selectedByEntry[entry.id] || [])

                    return (
                      <R.Fragment key={entry.id}>
                        <tr data-qbo-row={entry.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              {isPerLoad ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary"
                                  style={{ padding: '2px 6px', minWidth: 24, lineHeight: 1 }}
                                  aria-expanded={isExpanded}
                                  aria-label={isExpanded ? `Collapse loads for ${entry.payeeName}` : `Expand loads for ${entry.payeeName}`}
                                  data-qbo-expand={entry.id}
                                  onClick={() =>
                                    setExpandedRows((prev) => ({
                                      ...prev,
                                      [entry.id]: !prev[entry.id],
                                    }))
                                  }
                                >
                                  {isExpanded ? '▾' : '▸'}
                                </button>
                              ) : null}
                              <IndeterminateCheckbox
                                checked={rowChecked}
                                indeterminate={rowIndeterminate}
                                disabled={disabled}
                                title={isPerLoad ? 'Select all unposted loads' : 'Select settlement'}
                                data-qbo-select={entry.id}
                                onChange={() => {
                                  if (isPerLoad) {
                                    setLoadSelection((prev) =>
                                      QbOnline.toggleAllLoadsSelection(
                                        prev,
                                        entry.id,
                                        summary.unpostedLoadIds,
                                        !summary.allUnpostedSelected,
                                      ),
                                    )
                                  } else {
                                    setSelectedIds((prev) => ({
                                      ...prev,
                                      [entry.id]: !prev[entry.id],
                                    }))
                                  }
                                }}
                              />
                            </div>
                          </td>
                          <td>{ROLE_LABELS[entry.role] || entry.role}</td>
                          <td>
                            {entry.payeeName}
                            {entry.lien ? <div className="muted">Lien holder: {entry.lien.name}</div> : null}
                          </td>
                          <td data-qbo-loads-summary={entry.id}>
                            {isPerLoad ? (
                              <span>
                                {summary.waitingBill ? <strong data-qbo-waiting-bill={entry.id}>Bill #{summary.waitingBill} created, not paid. </strong> : null}
                                {summary.selectedCount} of {summary.totalCount} loads
                                {summary.postedCount > 0 ? (
                                  <span className="muted"> ({summary.postedCount} posted)</span>
                                ) : null}
                              </span>
                            ) : (
                              <span className="muted">Settlement</span>
                            )}
                          </td>
                          <td>
                            {entry.commodityName}
                            {entry.closedAt ? <div className="muted">Season closed {M.F.localDay(entry.closedAt)}</div> : null}
                          </td>
                          <td>{entry.dueDate || '—'}</td>
                          <td>{fmtMoney(isPerLoad ? summary.totalNet : (balance?.currentNet ?? entry.net))}</td>
                          <td>{rowPostedTotal > 0 ? fmtMoney(rowPostedTotal) : '—'}</td>
                          <td>
                            {!isPerLoad && balance?.status === 'overposted' ? (
                              <strong style={{ color: 'var(--danger, #b42318)' }}>
                                Overposted ({fmtMoney(balance.overpostedBy)})
                              </strong>
                            ) : rowToPost > 0 ? (
                              <strong>{fmtMoney(rowToPost)}</strong>
                            ) : (
                              <span className="muted">{fmtMoney(0)}</span>
                            )}
                          </td>
                          <td>
                            {entry.missingPayee ? (
                              <strong style={{ color: 'var(--danger, #b42318)' }}>No matching {entry.missingPayee.role} on file</strong>
                            ) : !listsLoaded ? (
                              <span className="muted">Connect to verify ({expectedName})</span>
                            ) : matchedVendor ? (
                              <span>
                                {matchedVendor.displayName}{' '}
                                {!isOwner && iifConfig.vendors[entry.payeeKey] ? (
                                  <button type="button" className="btn btn-secondary" style={{ padding: '2px 6px' }} data-qbo-vendor-change={entry.payeeKey} onClick={() => updateQboConfig((own) => { delete own.vendors[entry.payeeKey] })}>Change</button>
                                ) : null}
                              </span>
                            ) : isInactive ? (
                              <strong style={{ color: 'var(--danger, #b42318)' }}>Inactive in QBO: {expectedName}</strong>
                            ) : isOwner ? (
                              <span className="muted">Will auto-create: <strong>{expectedName}</strong></span>
                            ) : (
                              <select
                                value=""
                                data-qbo-vendor={entry.payeeKey}
                                onChange={(event) => updateQboConfig((own) => { own.vendors[entry.payeeKey] = event.target.value })}
                              >
                                <option value="">Create {expectedName}</option>
                                {vendors.filter((vendor) => vendor.Active !== false).map((vendor) => (
                                  <option key={vendor.Id} value={vendor.DisplayName}>{vendor.DisplayName}</option>
                                ))}
                              </select>
                            )}
                          </td>
                          <td>
                            {!isPerLoad && balance?.status === 'overposted' ? (
                              <strong style={{ color: 'var(--danger, #b42318)' }}>{formatPostedBadge(postedRec, balance)}</strong>
                            ) : isPerLoad && summary.overpaid.some((load) => !load.gone) ? (
                              <strong style={{ color: 'var(--danger, #b42318)' }}>
                                Overpaid by {fmtMoney(summary.overpaid.reduce((sum, load) => sum + (load.gone ? 0 : load.over), 0))}
                              </strong>
                            ) : isPerLoad && summary.unpostedCount === 0 && summary.totalCount > 0 ? (
                              <span>{postedRec ? formatPostedBadge(postedRec, { ...balance, status: 'posted', postedTotal: summary.postedNet }) : 'All loads posted'}</span>
                            ) : isPerLoad && summary.postedNet > 0 ? (
                              <span>
                                {summary.postedCount} of {summary.totalCount} posted ({fmtMoney(summary.postedNet)})
                              </span>
                            ) : postedRec ? (
                              <span>{formatPostedBadge(postedRec, balance)}</span>
                            ) : (
                              <span className="muted">Not synced</span>
                            )}
                          </td>
                        </tr>
                        {isPerLoad && isExpanded ? (
                          <tr data-qbo-loads-row={entry.id}>
                            <td colSpan={11} style={{ padding: '8px 12px 12px 36px', background: 'var(--surface-alt, #f8fafc)' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.88rem' }}>
                                  <IndeterminateCheckbox
                                    checked={rowChecked}
                                    indeterminate={rowIndeterminate}
                                    disabled={disabled}
                                    data-qbo-all-loads={entry.id}
                                    onChange={() =>
                                      setLoadSelection((prev) =>
                                        QbOnline.toggleAllLoadsSelection(
                                          prev,
                                          entry.id,
                                          summary.unpostedLoadIds,
                                          !summary.allUnpostedSelected,
                                        ),
                                      )
                                    }
                                  />
                                  <strong>All loads</strong>
                                  <span className="muted">
                                    ({summary.selectedCount} of {summary.totalCount} loads selected · {fmtMoney(summary.selectedNet)})
                                  </span>
                                </label>
                                <span className="muted" style={{ fontSize: '0.84rem' }}>
                                  Selected loads post as one {entryType === 'bill' ? 'bill + payment' : 'check'} with ticket numbers in the memo.
                                </span>
                              </div>
                              <table className="data-table" style={{ margin: 0, fontSize: '0.88rem' }}>
                                <thead>
                                  <tr>
                                    <th style={{ width: 40 }}>Pay</th>
                                    <th>Ticket #</th>
                                    <th>Date</th>
                                    <th>Tons</th>
                                    <th>Net</th>
                                    <th>To pay</th>
                                    <th>Status</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {summary.rows.map((row) => {
                                    const { load } = row
                                    const loadDisabled = !(row.remaining > 0) || (listsLoaded && isInactive)
                                    const loadChecked = !loadDisabled && chosenLoadSet.has(load.loadId)

                                    return (
                                      <tr key={load.loadId} data-qbo-load-row={`${entry.id}:${load.loadId}`}>
                                        <td>
                                          <input
                                            type="checkbox"
                                            checked={loadChecked}
                                            disabled={loadDisabled}
                                            data-qbo-load-select={`${entry.id}:${load.loadId}`}
                                            onChange={() =>
                                              setLoadSelection((prev) =>
                                                QbOnline.toggleSingleLoadSelection(prev, entry.id, load.loadId),
                                              )
                                            }
                                          />
                                        </td>
                                        <td>{load.ticketNumber || load.loadId}</td>
                                        <td>{load.date || '—'}</td>
                                        <td>{Number(load.tons || 0).toFixed(2)}</td>
                                        <td>{fmtMoney(row.figured)}</td>
                                        <td>{fmtMoney(row.remaining)}</td>
                                        <td><LoadStatus row={row} checkDate={txnDate} /></td>
                                      </tr>
                                    )
                                  })}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        ) : null}
                      </R.Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted" style={{ marginTop: 8 }}>No active settlements for the selected commodity and payee roles.</p>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h3 className="section-title" style={{ fontSize: '1rem', margin: 0 }}>Resell invoices to sync</h3>
            {resellEntries.length > 0 ? (
              <div className="btn-row" style={{ marginTop: 0 }}>
                <button type="button" className="btn btn-secondary" onClick={() => selectAllReady(true)}>
                  Select all ready
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => selectAllReady(false)}>
                  Clear selection
                </button>
              </div>
            ) : null}
          </div>

          {resellEntries.length > 0 ? (
            <div className="dairy-table-scroll" style={{ marginTop: 8 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Send</th>
                    <th>Invoice #</th>
                    <th>Sale</th>
                    <th>Buyer</th>
                    <th>Commodity</th>
                    <th>Date</th>
                    <th>Loads</th>
                    <th>Amount</th>
                    <th>Paid</th>
                    <th>QBO Customer</th>
                    <th>Sync status</th>
                  </tr>
                </thead>
                <tbody>
                  {resellEntries.map((entry) => {
                    const postedRec = QbOnline.findPostedInvoiceRecord(qboConfig.postedInvoices, entry.id, activeRealmId)
                    const isSynced = QbOnline.isResellInvoiceSynced(qboConfig.postedInvoices, entry.id, activeRealmId, entry.paidAt)
                    const matchedCustomer = customerMatch.matchedByCustomerKey[entry.customerKey]
                    const isInactive = Boolean(inactiveCustomerByKey[entry.customerKey])
                    const expectedName = QbOnline.expectedCustomerNameForEntry(entry, mergedCustomerOverrides)
                    const disabled = isSynced || (listsLoaded && isInactive)

                    return (
                      <tr key={entry.id} data-qbo-resell-row={entry.id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={Boolean(selectedInvoiceIds[entry.id]) && !disabled}
                            disabled={disabled}
                            data-qbo-resell-select={entry.id}
                            onChange={() =>
                              setSelectedInvoiceIds((prev) => ({
                                ...prev,
                                [entry.id]: !prev[entry.id],
                              }))
                            }
                          />
                        </td>
                        <td>{entry.invoiceNumber}</td>
                        <td>{entry.saleNumber}</td>
                        <td>{entry.customerName}</td>
                        <td>{entry.commodityName}</td>
                        <td>{entry.date || '—'}</td>
                        <td>{entry.loadCount}</td>
                        <td>{fmtMoney(entry.amount)}</td>
                        <td>{entry.paidAt || 'Unpaid'}</td>
                        <td>
                          {!listsLoaded ? (
                            <span className="muted">Connect to verify ({expectedName})</span>
                          ) : matchedCustomer ? (
                            <span>
                              {matchedCustomer.displayName}{' '}
                              {!isOwner && iifConfig.customers[entry.customerKey] ? (
                                <button type="button" className="btn btn-secondary" style={{ padding: '2px 6px' }} data-qbo-customer-change={entry.customerKey} onClick={() => updateQboConfig((own) => { delete own.customers[entry.customerKey] })}>Change</button>
                              ) : null}
                            </span>
                          ) : isInactive ? (
                            <strong style={{ color: 'var(--danger, #b42318)' }}>Inactive in QBO: {expectedName}</strong>
                          ) : isOwner ? (
                            <span className="muted">Will auto-create: <strong>{expectedName}</strong></span>
                          ) : (
                            <select
                              value=""
                              data-qbo-customer={entry.customerKey}
                              onChange={(event) => updateQboConfig((own) => { own.customers[entry.customerKey] = event.target.value })}
                            >
                              <option value="">Create {expectedName}</option>
                              {customers.filter((customer) => customer.Active !== false).map((customer) => (
                                <option key={customer.Id} value={customer.DisplayName}>{customer.DisplayName}</option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td>
                          {postedRec ? (
                            <span>{formatPostedInvoiceBadge(postedRec, entry)}</span>
                          ) : (
                            <span className="muted">Not synced</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted" style={{ marginTop: 8 }}>No resell invoices found for the selected commodity. Create an invoice on the Resell tab first.</p>
          )}
        </div>
      )}

      <div className="btn-row" style={{ marginTop: 16 }}>
        {!isResell ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!desktopQbo || !conn.connected || Boolean(busy) || selectedEntries.length === 0}
            data-qbo-send="1"
            onClick={handleSync}
          >
            {busy === 'sync'
              ? 'Syncing to QuickBooks Online…'
              : `Send ${selectedEntries.length} ${selectedEntries.length === 1 ? 'settlement' : 'settlements'} to QuickBooks Online`}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!desktopQbo || !conn.connected || Boolean(busy) || selectedResellEntries.length === 0}
            data-qbo-send-resell="1"
            onClick={handleSyncResell}
          >
            {busy === 'sync-resell'
              ? 'Syncing resell invoices to QuickBooks Online…'
              : `Send ${selectedResellEntries.length} resell ${selectedResellEntries.length === 1 ? 'invoice' : 'invoices'} to QuickBooks Online`}
          </button>
        )}
      </div>

      {error ? (
        <div className="banner bad" style={{ marginTop: 12 }} data-qbo-error="1">
          {error}
        </div>
      ) : null}
      {note ? (
        <div className="banner ok" style={{ marginTop: 12 }} data-qbo-note="1">
          {note}
        </div>
      ) : null}
    </section>
  )
}
