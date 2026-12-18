import { h, R } from './react.js'
import { D } from './deps.js'
import { useCass, updateCass, programFor, M, QbIif, QbOnline } from './store.js'
import { fmtMoney } from './ui.jsx'

const ALL = 'cass'

function todayStamp() {
  return new Date().toISOString().slice(0, 10)
}

function buildInputsForCommodity(cass, commodity, extras) {
  if (commodity === 'hmc') {
    return [
      {
        commodity: 'hmc',
        growers: extras.growers,
        contracts: extras.hmcContracts,
        loads: extras.hmcLoads,
        settings: extras.dairySettings,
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

function formatPostedBadge(record) {
  if (!record) return ''
  if (record.partial && record.qboBillId) {
    return `Bill #${record.qboBillId} posted (payment retry needed)`
  }
  if (record.entryType === 'bill' && record.qboBillId) {
    return `Posted (Bill #${record.qboBillId}${record.qboBillPaymentId ? ` / Pay #${record.qboBillPaymentId}` : ''})`
  }
  return `Posted (Check #${record.qboTxnId})`
}

export function QuickBooksOnlinePanel({ commodity, style }) {
  const cass = useCass()
  const growers = D.useStore((st) => st.growers) || []
  const hmcContracts = D.useStore((st) => st.contracts) || []
  const hmcLoads = D.useStore((st) => st.loads) || []
  const truckUnits = D.useStore((st) => st.truckUnits) || []
  const truckingCompanies = D.useStore((st) => st.truckingCompanies) || []
  const dairySettings = D.useStore((st) => st.dairySettings)

  const desktopQbo =
    typeof window !== 'undefined' &&
    window.hmcDesktop?.isDesktop &&
    typeof window.hmcDesktop.qboStatus === 'function'

  const qboConfig = R.useMemo(
    () => QbOnline.normalizeQbOnlineState(cass.quickbooksOnline),
    [cass.quickbooksOnline],
  )
  const iifConfig = R.useMemo(
    () => QbIif.normalizeQbIifState(cass.quickbooksIif),
    [cass.quickbooksIif],
  )

  const [conn, setConn] = R.useState({
    configured: false,
    credentialSource: 'none',
    hasSavedCredentials: false,
    connected: false,
    realmId: '',
    companyName: '',
    environment: qboConfig.environment || 'sandbox',
    redirectUri: 'http://localhost:43821/qbo/callback',
    storageMode: 'os-keychain',
  })
  const [clientIdInput, setClientIdInput] = R.useState('')
  const [clientSecretInput, setClientSecretInput] = R.useState('')
  const [vendors, setVendors] = R.useState([])
  const [accounts, setAccounts] = R.useState([])
  const [listsLoaded, setListsLoaded] = R.useState(false)
  const [entryType, setEntryType] = R.useState('check')
  const [txnDate, setTxnDate] = R.useState(() => todayStamp())
  const [include, setInclude] = R.useState({
    grower: true,
    landowner: true,
    hauler: true,
    chopper: true,
  })
  const [selectedIds, setSelectedIds] = R.useState({})
  const [showAccounts, setShowAccounts] = R.useState(false)
  const [busy, setBusy] = R.useState('')
  const [note, setNote] = R.useState('')
  const [error, setError] = R.useState('')

  function updateQboConfig(mutate) {
    updateCass((draft) => {
      draft.quickbooksOnline = QbOnline.normalizeQbOnlineState(draft.quickbooksOnline)
      mutate(draft.quickbooksOnline)
    })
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
            setListsLoaded(true)
            if (lists.companyName) {
              setConn((prev) => ({ ...prev, companyName: lists.companyName }))
            }
          } else if (lists?.message) {
            setError(lists.message)
          }
        } else if (!status.connected) {
          setVendors([])
          setAccounts([])
          setListsLoaded(false)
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
  }, [commodity, entryType])

  const inputs = R.useMemo(
    () =>
      buildInputsForCommodity(cass, commodity, {
        growers,
        hmcContracts,
        hmcLoads,
        truckUnits,
        truckingCompanies,
        dairySettings,
      }),
    [cass, commodity, growers, hmcContracts, hmcLoads, truckUnits, truckingCompanies, dairySettings],
  )

  const entries = R.useMemo(() => {
    const all = []
    for (const input of inputs) {
      all.push(...QbIif.collectCommodityEntries({ ...input, include }))
    }
    return all
  }, [inputs, include])

  const activeRealmId = conn.connected ? conn.realmId : ''

  const vendorMatch = R.useMemo(
    () => QbOnline.matchVendorsByExactName(entries, vendors, iifConfig.vendors),
    [entries, vendors, iifConfig.vendors],
  )

  const resolvedAccounts = R.useMemo(
    () => QbOnline.resolveQboAccounts({ qboAccounts: accounts, qboConfig, iifConfig }),
    [accounts, qboConfig, iifConfig],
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

  // Keep default selection in sync with ready (unposted + matched) entries
  R.useEffect(() => {
    setSelectedIds((prev) => {
      const next = {}
      for (const entry of entries) {
        const alreadyPosted = QbOnline.isSettlementPosted(qboConfig.posted, entry.id, activeRealmId)
        const matched = Boolean(vendorMatch.matchedByPayeeKey[entry.payeeKey])
        if (alreadyPosted) {
          next[entry.id] = false
        } else if (entry.id in prev) {
          next[entry.id] = Boolean(prev[entry.id]) && (!listsLoaded || matched)
        } else {
          next[entry.id] = !listsLoaded || matched
        }
      }
      return next
    })
  }, [entries, qboConfig.posted, activeRealmId, vendorMatch.matchedByPayeeKey, listsLoaded])

  const selectedEntries = R.useMemo(
    () => entries.filter((e) => selectedIds[e.id] && !QbOnline.isSettlementPosted(qboConfig.posted, e.id, activeRealmId)),
    [entries, selectedIds, qboConfig.posted, activeRealmId],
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
      }),
    [selectedEntries, vendors, accounts, qboConfig, iifConfig, entryType, txnDate, activeRealmId],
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

  const postedCount = entries.filter((e) => QbOnline.isSettlementPosted(qboConfig.posted, e.id, activeRealmId)).length
  const unmatchedForAll = listsLoaded ? vendorMatch.unmatched : []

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
        setVendors([])
        setAccounts([])
        setListsLoaded(false)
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
    const next = {}
    for (const entry of entries) {
      const alreadyPosted = QbOnline.isSettlementPosted(qboConfig.posted, entry.id, activeRealmId)
      const matched = !listsLoaded || Boolean(vendorMatch.matchedByPayeeKey[entry.payeeKey])
      next[entry.id] = checked && !alreadyPosted && matched
    }
    setSelectedIds(next)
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
        qboConfig,
        iifConfig,
      })

      if (Array.isArray(res?.posted) && res.posted.length > 0) {
        updateQboConfig((cfg) => {
          for (const rec of res.posted) {
            cfg.posted = QbOnline.recordPostedSettlement(cfg.posted, rec)
          }
        })
      }

      if (!res?.ok) {
        if (Array.isArray(res?.missingAccounts) && res.missingAccounts.length) setShowAccounts(true)
        const parts = []
        if (res?.posted?.length) parts.push(`Posted ${res.posted.filter((p) => !p.partial).length}`)
        if (res?.skipped?.length) parts.push(`skipped ${res.skipped.length} already posted`)
        if (res?.errors?.length) parts.push(res.errors.join(' | '))
        else if (res?.message) parts.push(res.message)
        setError(parts.join(' — ') || 'QuickBooks Online sync failed.')
        return
      }

      const postedComplete = (res.posted || []).filter((p) => !p.partial).length
      const skippedCount = (res.skipped || []).length
      const kindLabel = entryType === 'bill' ? 'bill + payment' : 'check'
      setNote(
        `QuickBooks Online sync complete: posted ${postedComplete} ${kindLabel}${postedComplete === 1 ? '' : 's'}${skippedCount ? `, skipped ${skippedCount} already posted` : ''}.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QuickBooks Online sync failed.')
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
            Connect via OAuth 2.0 to post selected settlements directly to QuickBooks Online as Checks (Purchase) or Bills with matching Check BillPayments.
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
              {showAccounts ? 'Hide QBO accounts' : `QBO accounts${previewPlan.missingAccounts.length ? ` (${previewPlan.missingAccounts.length} needed)` : ''}`}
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
                    updateQboConfig((cfg) => {
                      cfg.environment = event.target.value === 'production' ? 'production' : 'sandbox'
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
            <p className="muted" style={{ marginTop: 4 }}>
              Stored encrypted in the OS keychain (never in company data, exports, or logs). Redirect URI: <code>{conn.redirectUri || 'http://localhost:43821/qbo/callback'}</code>
            </p>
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

      <div className="form-grid" style={{ marginTop: 16 }}>
        <div className="field">
          <label>QuickBooks Online transaction type</label>
          <select value={entryType} data-qbo-entry-type="1" onChange={(event) => setEntryType(event.target.value)}>
            <option value="check">Direct checks (Purchase, PaymentType=Check)</option>
            <option value="bill">Bills + Check BillPayment (Bill linked to BillPayment)</option>
          </select>
        </div>
        <div className="field">
          <label>Transaction date</label>
          <input type="date" value={txnDate} data-qbo-date="1" onChange={(event) => setTxnDate(event.target.value)} />
        </div>
      </div>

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

      <div className="dash-season" style={{ marginTop: 16, marginBottom: 0 }}>
        <div className="dash-season-stat">
          <span className="dash-season-label">Selected to send</span>
          <strong>{selectedEntries.length}</strong>
        </div>
        <div className="dash-season-stat">
          <span className="dash-season-label">Selected total</span>
          <strong>{fmtMoney(selectedEntries.reduce((sum, item) => sum + (Number(item.net) || 0), 0))}</strong>
        </div>
        <div className="dash-season-stat">
          <span className="dash-season-label">Already posted</span>
          <strong>{postedCount}</strong>
        </div>
        <div className="dash-season-stat">
          <span className="dash-season-label">Unmatched vendors</span>
          <strong>{unmatchedForAll.length}</strong>
        </div>
      </div>

      {listsLoaded && unmatchedForAll.length > 0 ? (
        <div className="banner bad" style={{ marginTop: 16 }} data-qbo-unmatched-vendors="1">
          <strong>Unmatched QuickBooks Online vendors (vendors are never created automatically):</strong>
          <p style={{ margin: '4px 0 6px' }}>
            Add these exact vendor names in QuickBooks Online — or map them in the QuickBooks Desktop vendor mapping section above — then click <strong>Refresh QBO lists</strong>.
          </p>
          <ul style={{ margin: '0 0 0 18px', padding: 0 }}>
            {unmatchedForAll.map((item) => (
              <li key={item.payeeKey}>
                <strong>{item.expectedVendorName}</strong> ({ROLE_LABELS[item.role] || item.role}
                {item.payeeName !== item.expectedVendorName ? `, Simple Harvest: ${item.payeeName}` : ''}
                {item.inactiveInQbo ? ', inactive in QuickBooks Online' : ''})
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {conn.connected && showAccounts ? (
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

      <div style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h3 className="section-title" style={{ fontSize: '1rem', margin: 0 }}>Settlements to sync</h3>
          {entries.length > 0 ? (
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

        {entries.length > 0 ? (
          <div className="dairy-table-scroll" style={{ marginTop: 8 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Send</th>
                  <th>Role</th>
                  <th>Payee</th>
                  <th>Commodity</th>
                  <th>Due</th>
                  <th>Net</th>
                  <th>QBO Vendor match</th>
                  <th>Sync status</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const postedRec = QbOnline.findPostedRecord(qboConfig.posted, entry.id, activeRealmId)
                  const isPosted = QbOnline.isSettlementPosted(qboConfig.posted, entry.id, activeRealmId)
                  const matchedVendor = vendorMatch.matchedByPayeeKey[entry.payeeKey]
                  const expectedName = QbOnline.expectedVendorNameForEntry(entry, iifConfig.vendors)
                  const disabled = isPosted || (listsLoaded && !matchedVendor)

                  return (
                    <tr key={entry.id} data-qbo-row={entry.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={Boolean(selectedIds[entry.id]) && !disabled}
                          disabled={disabled}
                          data-qbo-select={entry.id}
                          onChange={() =>
                            setSelectedIds((prev) => ({
                              ...prev,
                              [entry.id]: !prev[entry.id],
                            }))
                          }
                        />
                      </td>
                      <td>{ROLE_LABELS[entry.role] || entry.role}</td>
                      <td>{entry.payeeName}</td>
                      <td>{entry.commodityName}</td>
                      <td>{entry.dueDate || '—'}</td>
                      <td>{fmtMoney(entry.net)}</td>
                      <td>
                        {!listsLoaded ? (
                          <span className="muted">Connect to verify ({expectedName})</span>
                        ) : matchedVendor ? (
                          <span>{matchedVendor.displayName}</span>
                        ) : (
                          <strong style={{ color: 'var(--danger, #b42318)' }}>Unmatched: {expectedName}</strong>
                        )}
                      </td>
                      <td>
                        {postedRec ? (
                          <span>{formatPostedBadge(postedRec)}</span>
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
          <p className="muted" style={{ marginTop: 8 }}>No active settlements for the selected commodity and payee roles.</p>
        )}
      </div>

      <div className="btn-row" style={{ marginTop: 16 }}>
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
