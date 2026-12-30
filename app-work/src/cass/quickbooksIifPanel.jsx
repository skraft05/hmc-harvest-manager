import { h, R } from './react.js'
import { D } from './deps.js'
import { ChopperHoldNote, holdsOf } from './chopperShares.jsx'
import { useCass, updateCass, programFor, M, QbIif, QbOnline, Closed } from './store.js'
import { buildQuickBooksIifExport, buildQuickBooksResellIifExport } from './cassExport.js'
import { fmtMoney, today } from './ui.jsx'

const ALL = 'cass'

function downloadTextFile(text, filename) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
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

export function QuickBooksIifPanel({ commodity, style }) {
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

  const config = R.useMemo(() => QbIif.normalizeQbIifState(cass.quickbooksIif), [cass.quickbooksIif])
  const [entryType, setEntryType] = R.useState('check')
  const isResell = entryType === 'invoice'
  const [txnDate, setTxnDate] = R.useState(today)
  const [include, setInclude] = R.useState({
    grower: true,
    landowner: true,
    hauler: true,
    chopper: true,
  })
  const [showMapping, setShowMapping] = R.useState(false)
  const [busy, setBusy] = R.useState(false)
  const [note, setNote] = R.useState('')
  const [error, setError] = R.useState('')

  R.useEffect(() => {
    setNote('')
    setError('')
  }, [commodity, entryType])

  const label = commodity === ALL ? 'All_CASS_Commodities' : M.commodityLabel(commodity)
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

  const payNotes = R.useMemo(() => inputs.flatMap((input) => QbIif.collectPayNotes(input)), [inputs])

  const built = R.useMemo(
    () =>
      isResell
        ? buildQuickBooksResellIifExport({
            sales: cass.sales || [],
            resellCustomers,
            config,
            commodity: commodity === ALL ? 'all' : commodity,
            label,
          })
        : buildQuickBooksIifExport({
            inputs,
            closed: Closed.payableEntries({ cass, hmc: { growers, truckingCompanies }, commodities: inputs.map((input) => input.commodity), include }),
            config,
            entryType,
            txnDate,
            include,
            label,
          }),
    [isResell, cass, growers, truckingCompanies, resellCustomers, inputs, config, entryType, txnDate, include, commodity, label],
  )

  const closedCount = isResell ? 0 : built.entries.filter((entry) => entry.closedAt).length

  const resellBuyers = R.useMemo(() => {
    if (!isResell) return []
    const map = new Map()
    for (const entry of built.entries || []) {
      if (!entry?.customerKey) continue
      if (!map.has(entry.customerKey)) {
        map.set(entry.customerKey, {
          customerKey: entry.customerKey,
          customerName: entry.customerName,
          total: 0,
        })
      }
      map.get(entry.customerKey).total += Number(entry.amount) || 0
    }
    return [...map.values()].sort((a, b) => a.customerName.localeCompare(b.customerName))
  }, [isResell, built.entries])

  const hasResellFreight = R.useMemo(
    () => isResell && (built.entries || []).some((e) => (e.lines || []).some((l) => l.kind === 'freight' && Number(l.amount) > 0)),
    [isResell, built.entries],
  )

  const payees = R.useMemo(() => {
    const map = new Map()
    for (const entry of built.entries || []) {
      if (!entry?.payeeKey) continue
      if (!map.has(entry.payeeKey)) {
        map.set(entry.payeeKey, {
          payeeKey: entry.payeeKey,
          payeeName: entry.payeeName,
          role: entry.role,
          total: 0,
        })
      }
      map.get(entry.payeeKey).total += Number(entry.net) || 0
    }
    return [...map.values()].sort((a, b) => a.role.localeCompare(b.role) || a.payeeName.localeCompare(b.payeeName))
  }, [built.entries])

  const usedAccountKeys = R.useMemo(() => {
    const set = new Set()
    for (const entry of built.entries || []) {
      for (const line of entry.lines || []) {
        if (line.accountKey) set.add(line.accountKey)
      }
    }
    return set
  }, [built.entries])

  const desktop = typeof window !== 'undefined' && window.hmcDesktop?.isDesktop && typeof window.hmcDesktop.exportToFolder === 'function'
  const hasEntries = (built.entries || []).length > 0
  const unmappedCount = (built.missingAccounts?.length || 0) + (built.missingVendors?.length || 0)

  function updateConfig(mutate) {
    updateCass((draft) => {
      draft.quickbooksIif = QbIif.normalizeQbIifState(draft.quickbooksIif)
      mutate(draft.quickbooksIif)
    })
  }

  function setAccountField(key, value) {
    updateConfig((cfg) => {
      cfg.accounts[key] = value
    })
  }

  function setVendorField(key, value) {
    updateConfig((cfg) => {
      cfg.vendors[key] = value
    })
  }

  function fillMissingVendorsFromNames() {
    updateConfig((cfg) => {
      for (const payee of payees) {
        if (!String(cfg.vendors[payee.payeeKey] || '').trim()) {
          cfg.vendors[payee.payeeKey] = payee.payeeName
        }
      }
    })
  }

  async function run(mode) {
    setError('')
    setNote('')
    if (!hasEntries) {
      setError(
        isResell
          ? 'No resell invoices to export for the selected commodity.'
          : 'No settlement payouts to export for the selected commodity and payee types.',
      )
      return
    }
    if (!built.ok) {
      setShowMapping(true)
      setError(built.errors.join(' | '))
      return
    }
    setBusy(true)
    const kindWord = isResell ? 'resell invoices' : (entryType === 'bill' ? 'bills' : 'checks')
    try {
      if (mode === 'folder') {
        const result = await window.hmcDesktop.exportToFolder(built.files)
        if (result?.cancelled) setNote('QuickBooks IIF export cancelled.')
        else if (result?.ok) setNote(`Exported ${built.filename} (${built.count} ${kindWord}, ${fmtMoney(built.total)}).`)
        else setError(result?.message || 'QuickBooks IIF export failed.')
      } else {
        downloadTextFile(built.iif, built.filename)
        setNote(`Downloaded ${built.filename} (${built.count} ${kindWord}, ${fmtMoney(built.total)}). Back up your QuickBooks company file before importing.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QuickBooks IIF export failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel panel-pad" style={style} data-qb-iif-export="1">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 className="section-title">QuickBooks Desktop (.IIF) export</h2>
          <p className="muted">
            Exports settlements for growers, landowner splits, haulers, and choppers using the same settlement math as the printable sheets.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          data-qb-iif-toggle-mapping="1"
          onClick={() => setShowMapping((open) => !open)}
        >
          {showMapping ? 'Hide QuickBooks mapping' : `QuickBooks mapping${unmappedCount ? ` (${unmappedCount} needed)` : ''}`}
        </button>
      </div>

      <details
        style={{ marginTop: 10, padding: '8px 12px', borderRadius: 6, background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border, #d8dde6)' }}
        data-qb-iif-setup-guide="1"
      >
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
          How to set up and import QuickBooks Desktop (.IIF)
        </summary>
        <ol className="muted" style={{ margin: '8px 0 4px', paddingLeft: 20, lineHeight: 1.5 }}>
          <li>Open <strong>QuickBooks mapping</strong> above and enter your bank, Accounts Payable, expense, and income account names to match your QuickBooks Desktop Chart of Accounts (exact spelling).</li>
          <li>Match vendor or customer names to QuickBooks Desktop, or use <strong>Copy Simple Harvest names into blank rows</strong> to let QuickBooks create new names on import.</li>
          <li>Back up your QuickBooks Desktop company file before importing (<strong>File → Back Up Company</strong>).</li>
          <li>Choose the entry type and transaction date below, then click <strong>Export .IIF</strong> (or <strong>Save to folder</strong>).</li>
          <li>In QuickBooks Desktop, choose <strong>File → Utilities → Import → IIF Files</strong> and pick the exported <code>.iif</code> file.</li>
          <li>Review the imported entries in QuickBooks Desktop, and mark closed-season payouts paid on the payout calendar so they are not exported again.</li>
        </ol>
      </details>

      <div className="form-grid" style={{ marginTop: 12 }}>
        <div className="field">
          <label>QuickBooks entry type</label>
          <select value={entryType} data-qb-iif-entry-type="1" onChange={(event) => setEntryType(event.target.value)}>
            <option value="check">Direct checks (TRNSTYPE=CHECK, To Print)</option>
            <option value="bill">Bills (TRNSTYPE=BILL, Accounts Payable)</option>
            <option value="invoice">Resell invoices (TRNSTYPE=INVOICE + CUST records)</option>
          </select>
        </div>
        {!isResell ? (
          <div className="field">
            <label>Transaction date</label>
            <input type="date" value={txnDate} data-qb-iif-date="1" onChange={(event) => setTxnDate(event.target.value)} />
          </div>
        ) : (
          <div className="field">
            <label>
              Next resell invoice sequence # (e.g.{' '}
              <code>{QbOnline.formatResellInvoiceNumber(currentNextInvoiceSeq, commodity === ALL ? 'corn_silage' : commodity)}</code>)
            </label>
            <input
              type="number"
              min={1}
              step={1}
              value={currentNextInvoiceSeq}
              data-qb-iif-next-invoice="1"
              onChange={(event) => {
                const parsed = Math.floor(Number(event.target.value))
                if (Number.isFinite(parsed) && parsed >= 1 && typeof setResellSettings === 'function') {
                  setResellSettings({ nextInvoiceNumber: parsed })
                }
              }}
            />
          </div>
        )}
      </div>

      {!isResell ? (
        <div className="export-kind-list" style={{ marginTop: 12 }}>
          {[
            ['grower', 'Growers', 'Grower net payout checks or bills'],
            ['landowner', 'Landowner splits', 'Separate checks or bills when a contract splits pay with a landowner'],
            ['hauler', 'Haulers', 'Trucking / hauling company settlements (CASS commodities)'],
            ['chopper', 'Choppers', 'Chopping company settlements (CASS commodities)'],
          ].map(([key, title, hint]) => (
            <label key={key} className="export-kind-row">
              <input
                type="checkbox"
                checked={!!include[key]}
                data-qb-iif-include={key}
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

      {!isResell && include.chopper ? <ChopperHoldNote holds={holdsOf(inputs)} /> : null}

      <div className="dash-season" style={{ marginTop: 16, marginBottom: 0 }}>
        <div className="dash-season-stat">
          <span className="dash-season-label">{isResell ? 'Resell invoices ready' : (entryType === 'bill' ? 'Bills ready' : 'Checks ready')}</span>
          <strong>{built.entries.length}</strong>
          {closedCount ? <span className="muted" data-qb-iif-closed="1">{closedCount} from closed seasons. After you import the file, mark them paid on the payout calendar so they are not exported again.</span> : null}
        </div>
        <div className="dash-season-stat">
          <span className="dash-season-label">{isResell ? 'Total billed' : 'Total payout'}</span>
          <strong>{fmtMoney(built.entries.reduce((sum, item) => sum + (Number(isResell ? item.amount : item.net) || 0), 0))}</strong>
        </div>
        <div className="dash-season-stat">
          <span className="dash-season-label">Unmapped items</span>
          <strong>{unmappedCount}</strong>
        </div>
      </div>

      {!isResell && payNotes.length ? (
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

      {hasEntries && !built.ok ? (
        <div className="banner bad" style={{ marginTop: 16 }} data-qb-iif-validation="1">
          <strong>Fix these before exporting:</strong>
          <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
            {built.errors.map((msg) => (
              <li key={msg}>{msg}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {showMapping && isResell ? (
        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border, #d8dde6)' }} data-qb-iif-resell-mapping="1">
          <h3 className="section-title" style={{ fontSize: '1rem' }}>QuickBooks Desktop resell invoice mapping</h3>
          <p className="muted">
            Customer records (<code>!CUST</code>) are included automatically so QuickBooks Desktop matches or creates buyers on import. Account names must match your QuickBooks Chart of Accounts character-for-character.
          </p>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label>Accounts Receivable account *</label>
              <input
                type="text"
                value={config.arAccount}
                placeholder="Accounts Receivable"
                data-qb-iif-ar-account="1"
                onChange={(event) => updateConfig((cfg) => { cfg.arAccount = event.target.value })}
              />
            </div>
            <div className="field">
              <label>Resell product income account *</label>
              <input
                type="text"
                value={config.resellProductAccount}
                placeholder="e.g. Feed Sales"
                data-qb-iif-resell-product-account="1"
                onChange={(event) => updateConfig((cfg) => { cfg.resellProductAccount = event.target.value })}
              />
            </div>
            <div className="field">
              <label>Resell freight income account{hasResellFreight ? ' *' : ' (optional)'}</label>
              <input
                type="text"
                value={config.resellFreightAccount}
                placeholder="e.g. Freight Income"
                data-qb-iif-resell-freight-account="1"
                onChange={(event) => updateConfig((cfg) => { cfg.resellFreightAccount = event.target.value })}
              />
            </div>
            <div className="field">
              <label>Resell product item name (optional)</label>
              <input
                type="text"
                value={config.resellProductItem}
                placeholder="e.g. Resell Feed"
                data-qb-iif-resell-product-item="1"
                onChange={(event) => updateConfig((cfg) => { cfg.resellProductItem = event.target.value })}
              />
            </div>
            <div className="field">
              <label>Resell freight item name (optional)</label>
              <input
                type="text"
                value={config.resellFreightItem}
                placeholder="e.g. Freight"
                data-qb-iif-resell-freight-item="1"
                onChange={(event) => updateConfig((cfg) => { cfg.resellFreightItem = event.target.value })}
              />
            </div>
          </div>

          {resellBuyers.length ? (
            <div style={{ marginTop: 16 }}>
              <h4 style={{ margin: '0 0 8px', fontSize: '0.92rem' }}>Buyer to QuickBooks customer name overrides (optional)</h4>
              <div className="dairy-table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Simple Harvest buyer</th>
                      <th>Billed total</th>
                      <th>QuickBooks Customer name override (blank = use buyer name)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resellBuyers.map((buyer) => (
                      <tr key={buyer.customerKey}>
                        <td>{buyer.customerName}</td>
                        <td>{fmtMoney(buyer.total)}</td>
                        <td>
                          <input
                            type="text"
                            value={String(config.customers?.[buyer.customerKey] || '')}
                            placeholder={buyer.customerName}
                            data-qb-iif-customer={buyer.customerKey}
                            onChange={(event) =>
                              updateConfig((cfg) => {
                                cfg.customers[buyer.customerKey] = event.target.value
                              })
                            }
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {showMapping && !isResell ? (
        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border, #d8dde6)' }} data-qb-iif-mapping="1">
          <h3 className="section-title" style={{ fontSize: '1rem' }}>QuickBooks Desktop account and vendor mapping</h3>
          <p className="muted">
            Saved once for your company so nothing is retyped each export. Every bank, expense, and vendor name must match QuickBooks Desktop
            <strong> character-for-character</strong>: a misspelled account name causes QuickBooks Desktop to create a new account on import.
          </p>

          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label>Bank account for checks (exact QuickBooks name)</label>
              <input
                type="text"
                value={config.bankAccount}
                placeholder="e.g. Operating Checking"
                data-qb-iif-bank-account="1"
                onChange={(event) => updateConfig((cfg) => { cfg.bankAccount = event.target.value })}
              />
            </div>
            <div className="field">
              <label>Accounts Payable account for bills (exact QuickBooks name)</label>
              <input
                type="text"
                value={config.apAccount}
                placeholder="Accounts Payable"
                data-qb-iif-ap-account="1"
                onChange={(event) => updateConfig((cfg) => { cfg.apAccount = event.target.value })}
              />
            </div>
          </div>

          <h4 style={{ margin: '16px 0 8px', fontSize: '0.92rem' }}>Chart-of-accounts expense lines (exact QuickBooks names)</h4>
          <div className="form-grid">
            {QbIif.ACCOUNT_FIELDS.map((acct) => {
              const requiredNow = usedAccountKeys.has(acct.key)
              const missing = requiredNow && !String(config.accounts[acct.key] || '').trim()
              return (
                <div key={acct.key} className="field">
                  <label>
                    {acct.label}
                    {requiredNow ? ' *' : ''}
                    {missing ? ' (unmapped)' : ''}
                  </label>
                  <input
                    type="text"
                    value={config.accounts[acct.key] || ''}
                    placeholder={acct.hint}
                    data-qb-iif-account={acct.key}
                    onChange={(event) => setAccountField(acct.key, event.target.value)}
                  />
                </div>
              )
            })}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, gap: 12, flexWrap: 'wrap' }}>
            <h4 style={{ margin: 0, fontSize: '0.92rem' }}>Payee to QuickBooks vendor names (exact match)</h4>
            {payees.length ? (
              <button type="button" className="btn btn-secondary" onClick={fillMissingVendorsFromNames}>
                Copy Simple Harvest names into blank rows
              </button>
            ) : null}
          </div>

          {payees.length ? (
            <div className="dairy-table-scroll" style={{ marginTop: 8 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Role</th>
                    <th>Simple Harvest payee</th>
                    <th>Settlement total</th>
                    <th>QuickBooks Vendor name (exact)</th>
                  </tr>
                </thead>
                <tbody>
                  {payees.map((payee) => {
                    const mapped = String(config.vendors[payee.payeeKey] || '')
                    return (
                      <tr key={payee.payeeKey}>
                        <td>{ROLE_LABELS[payee.role] || payee.role}</td>
                        <td>{payee.payeeName}</td>
                        <td>{fmtMoney(payee.total)}</td>
                        <td>
                          <input
                            type="text"
                            value={mapped}
                            placeholder={`Exact QB vendor for ${payee.payeeName}`}
                            data-qb-iif-vendor={payee.payeeKey}
                            onChange={(event) => setVendorField(payee.payeeKey, event.target.value)}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted" style={{ marginTop: 8 }}>No active settlement payees found for this commodity yet.</p>
          )}
        </div>
      ) : null}

      <div className="btn-row" style={{ marginTop: 16 }}>
        {desktop ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !hasEntries || !built.ok}
            data-qb-iif-export-folder="1"
            onClick={() => run('folder')}
          >
            {busy ? 'Exporting…' : 'Choose folder & export (.iif)'}
          </button>
        ) : null}
        <button
          type="button"
          className={desktop ? 'btn btn-secondary' : 'btn btn-primary'}
          disabled={busy || !hasEntries || !built.ok}
          data-qb-iif-download="1"
          onClick={() => run('download')}
        >
          {busy ? 'Preparing…' : `Download .IIF (${isResell ? 'Resell Invoices' : (entryType === 'bill' ? 'Bills' : 'Checks')})`}
        </button>
      </div>

      {error ? (
        <div className="banner bad" style={{ marginTop: 12 }}>
          {error}
        </div>
      ) : null}
      {note ? (
        <div className="banner ok" style={{ marginTop: 12 }}>
          {note}
        </div>
      ) : null}
    </section>
  )
}
