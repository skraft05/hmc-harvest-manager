import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { saveRecord } from './saveRecord.js'
import { useCass, updateCass, newId, M, QbOnline } from './store.js'
import { CommodityPicker, CommodityBar, Header, Results, fmtMoney, fmtTons, fmtDate, Num, Text, Select, Empty, useDocument, today, NoteLine } from './ui.jsx'
import { useView } from './pgcil.jsx'
import { billOfLading, invoiceDoc, quoteDoc } from './docs.js'
import { QuickBooksOnlinePanel } from './quickbooksOnlinePanel.jsx'

const FREIGHT = [
  ['none', 'FOB our scale (buyer hauls)'],
  ['per_ton', '$ / ton delivered'],
  ['per_mile', '$ / loaded mile per load'],
  ['per_load', 'Flat $ / load'],
]

function saleStatus(sale) {
  if (sale.status === 'void') return 'Void'
  if (sale.status === 'quote') return 'Quote'
  const t = M.saleTotals(sale)
  if (sale.invoices?.length && !t.unbilledLoads.length) return t.paid >= t.billed && t.billed > 0 ? 'Paid' : 'Billed'
  return 'Confirmed'
}

function buyerOf(customers, sale) {
  return customers.find((c) => c.id === sale.customerId) || null
}

function QuoteForm({ commodity, onSaved }) {
  const customers = D.useStore((st) => st.resellCustomers).filter((c) => c.active !== false)
  const [draft, setDraft] = R.useState({
    commodity: commodity === 'all' ? 'corn_silage' : commodity,
    customerId: '',
    buyerName: '',
    tons: 0,
    pricePerTon: 0,
    freightMode: 'none',
    freightRate: 0,
    miles: 0,
    estimatedLoads: 0,
    validUntil: '',
    deliveryAddress: '',
    notes: '',
  })
  R.useEffect(() => {
    if (commodity !== 'all') setDraft((d) => ({ ...d, commodity }))
  }, [commodity])
  const set = (key, value) => setDraft((d) => ({ ...d, [key]: value }))
  const est = M.quoteEstimate(draft)
  const buyer = customers.find((c) => c.id === draft.customerId)
  const canSave = (draft.customerId || draft.buyerName.trim()) && M.num(draft.tons) > 0 && M.num(draft.pricePerTon) > 0
  const [problem, setProblem] = R.useState('')
  function save() {
    let number = ''
    const kept = saveRecord(() => updateCass((d) => {
      number = `Q-${d.nextQuoteNumber}`
      d.nextQuoteNumber += 1
      d.sales.unshift({
        ...draft,
        id: newId('sale'),
        buyerName: buyer ? buyer.name : draft.buyerName.trim(),
        deliveryAddress: draft.deliveryAddress || buyer?.deliveryAddress?.address || '',
        billingAddress: buyer?.billingAddress?.address || '',
        status: 'quote',
        quoteNumber: number,
        saleNumber: '',
        createdAt: new Date().toISOString(),
        confirmedAt: '',
        loads: [],
        invoices: [],
      })
    }))
    setProblem(kept.ok ? '' : kept.message)
    if (!kept.ok) return
    onSaved(number)
    setDraft((d) => ({ ...d, customerId: '', buyerName: '', tons: 0, notes: '', deliveryAddress: '' }))
  }
  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">New quote</h2>
      <div className="field-grid cols-4">
        {commodity === 'all' ? (
          <CommodityPicker value={draft.commodity} onChange={(v) => set('commodity', v)} label="Commodity to sell" />
        ) : (
          <div className="field">
            <label>Commodity to sell</label>
            <input readOnly value={M.commodityLabel(draft.commodity)} />
          </div>
        )}
        <Select label="Buyer" blank="New buyer (type name)" value={draft.customerId} onChange={(v) => set('customerId', v)} options={customers.map((c) => [c.id, c.name])} />
        {!draft.customerId ? <Text label="New buyer name" value={draft.buyerName} onChange={(v) => set('buyerName', v)} /> : null}
        <Num label="Tons" step="0.01" value={draft.tons} onChange={(v) => set('tons', v)} />
        <Num label="Price $ / ton" value={draft.pricePerTon} onChange={(v) => set('pricePerTon', v)} />
        <Select label="Freight" value={draft.freightMode} onChange={(v) => set('freightMode', v)} options={FREIGHT} />
        {draft.freightMode !== 'none' ? <Num label="Freight rate $" value={draft.freightRate} onChange={(v) => set('freightRate', v)} /> : null}
        {draft.freightMode === 'per_mile' ? <Num label="Loaded miles one way" step="0.1" value={draft.miles} onChange={(v) => set('miles', v)} /> : null}
        {draft.freightMode === 'per_mile' || draft.freightMode === 'per_load' ? <Num label="Estimated loads" step="1" value={draft.estimatedLoads} onChange={(v) => set('estimatedLoads', v)} /> : null}
        <Text label="Good through" type="date" value={draft.validUntil} onChange={(v) => set('validUntil', v)} />
        <Text label="Delivery address" value={draft.deliveryAddress} onChange={(v) => set('deliveryAddress', v)} placeholder={buyer?.deliveryAddress?.address || ''} />
        <div className="field" style={{ gridColumn: '1 / -1' }}>
          <label>Notes</label>
          <textarea rows={2} value={draft.notes} onChange={(e) => set('notes', e.target.value)} />
        </div>
      </div>
      <p className="muted">
        Estimate: {fmtTons(est.tons)} tons × {fmtMoney(draft.pricePerTon)} = {fmtMoney(est.product)}
        {est.freight ? ` + ${fmtMoney(est.freight)} freight` : ''} = <strong>{fmtMoney(est.total)}</strong>. Final billing is by net scale weight on each bill of lading.
      </p>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={!canSave} onClick={save}>
          Save quote
        </button>
      </div>
      {problem ? <NoteLine text={problem} /> : null}
    </section>
  )
}

function ImportTickets({ sale, onDone }) {
  const s = useCass()
  const [tickets, setTickets] = R.useState(null)
  const [picked, setPicked] = R.useState({})
  const [query, setQuery] = R.useState('')
  const [note, setNote] = R.useState('')
  const sold = new Map()
  for (const load of s.sales.flatMap((x) => x.loads || [])) if (load.ticketNumber) sold.set(String(load.ticketNumber), [...(sold.get(String(load.ticketNumber)) || []), load])
  // The number alone can be another scale's ticket, so the date and the weight have to agree too.
  // Loads added before dates were local have an evening ticket under the next day.
  const sameDay = (l, t) => !l.date || !t.arrivedAt || l.date === M.F.localDay(t.arrivedAt) || l.date === String(t.arrivedAt).slice(0, 10)
  const isUsed = (t) => (sold.get(String(t.ticketNumber)) || []).some((l) => sameDay(l, t) && (!(l.tons > 0) || !(t.tons > 0) || Math.abs(l.tons - t.tons) < 0.0051))
  async function pick() {
    if (!window.hmcDesktop || !window.hmcDesktop.readScaleTickets) {
      setNote('Scale workbooks can be imported in the desktop app.')
      return
    }
    const result = await window.hmcDesktop.readScaleTickets()
    if (!result || !result.ok) {
      if (!result?.cancelled) setNote(result?.message || 'Could not read that workbook.')
      return
    }
    setTickets((result.tickets || []).map((ticket, row) => ({ ...ticket, row })))
    setPicked({})
    setNote(`${(result.tickets || []).length} tickets in ${result.fileName || 'the workbook'}.`)
  }
  const shown = (tickets || []).filter((t) => {
    const q = query.trim().toLowerCase()
    return !q || `${t.ticketNumber} ${t.customer} ${t.product} ${t.truckNumber}`.toLowerCase().includes(q)
  })
  function add() {
    const chosen = (tickets || []).filter((t) => picked[t.row])
    const store = D.useStore.getState()
    let loads = []
    const kept = saveRecord(() => {
      loads = chosen.map((t) => ({
        id: newId('bol'),
        bolNumber: store.allocateResellBolNumber(),
        date: M.F.localDay(t.arrivedAt || new Date()),
        ticketNumber: t.ticketNumber,
        truckNumber: t.truckNumber || '',
        truckingCompanyId: '',
        driver: '',
        grossLb: t.grossLb ?? null,
        tareLb: t.tareLb ?? null,
        netLb: t.netLb ?? null,
        tons: t.tons ?? null,
        source: 'import',
        notes: t.product ? `${t.product}${t.customer ? ` · ${t.customer}` : ''}` : '',
      }))
      updateCass((d) => {
        const target = d.sales.find((x) => x.id === sale.id)
        if (target) target.loads.push(...loads)
      })
    })
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    onDone(`${loads.length} load${loads.length === 1 ? '' : 's'} added with bills of lading.`)
  }
  return (
    <section className="panel panel-pad cass-section">
      <h3 className="cass-subhead">Import scale tickets</h3>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button type="button" className="btn btn-secondary" onClick={() => void pick()}>
          Choose scale workbook…
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => onDone('')}>
          Close
        </button>
      </div>
      {note ? <NoteLine text={note} /> : null}
      {tickets ? (
        <Fragment>
          <div className="field" style={{ maxWidth: 320 }}>
            <label>Filter tickets</label>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ticket, customer, product, truck" />
          </div>
          <div className="dairy-table-scroll" style={{ maxHeight: 360 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th />
                  <th>Ticket</th>
                  <th>Time</th>
                  <th>Customer</th>
                  <th>Product</th>
                  <th>Truck</th>
                  <th>Gross lb</th>
                  <th>Tare lb</th>
                  <th>Net tons</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, 500).map((t) => (
                  <tr key={t.row}>
                    <td>
                      <input
                        type="checkbox"
                        disabled={isUsed(t)}
                        checked={Boolean(picked[t.row])}
                        onChange={(e) => setPicked((p) => ({ ...p, [t.row]: e.target.checked }))}
                      />
                    </td>
                    <td>{t.ticketNumber}{isUsed(t) ? <span className="muted"> (on a sale)</span> : null}</td>
                    <td>{fmtDate(t.arrivedAt)}</td>
                    <td>{t.customer}</td>
                    <td>{t.product}</td>
                    <td>{t.truckNumber}</td>
                    <td>{t.grossLb ?? '—'}</td>
                    <td>{t.tareLb ?? '—'}</td>
                    <td>{fmtTons(M.loadTons(t), 3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="btn-row">
            <button type="button" className="btn btn-primary" disabled={!Object.values(picked).some(Boolean)} onClick={add}>
              Add {Object.values(picked).filter(Boolean).length} tickets as loads
            </button>
          </div>
        </Fragment>
      ) : null}
    </section>
  )
}

function ManualLoad({ sale, onDone }) {
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const [load, setLoad] = R.useState({ date: today(), ticketNumber: '', truckNumber: '', truckingCompanyId: '', driver: '', grossLb: 0, tareLb: 0, tons: 0, notes: '' })
  const set = (key, value) => setLoad((l) => ({ ...l, [key]: value }))
  const tons = M.loadTons(load)
  function add() {
    let bolNumber = ''
    const kept = saveRecord(() => {
      bolNumber = D.useStore.getState().allocateResellBolNumber()
      updateCass((d) => {
        const target = d.sales.find((x) => x.id === sale.id)
        if (target) target.loads.push({ ...load, id: newId('bol'), bolNumber, netLb: null, source: 'manual' })
      })
    })
    if (!kept.ok) {
      onDone(kept.message)
      return
    }
    onDone(`BOL ${bolNumber} added.`)
    setLoad((l) => ({ ...l, ticketNumber: '', grossLb: 0, tareLb: 0, tons: 0, notes: '' }))
  }
  return (
    <section className="panel panel-pad cass-section">
      <h3 className="cass-subhead">Enter scale weights</h3>
      <div className="field-grid cols-4">
        <Text label="Date" type="date" value={load.date} onChange={(v) => set('date', v)} />
        <Text label="Scale ticket #" value={load.ticketNumber} onChange={(v) => set('ticketNumber', v)} />
        <Text label="Truck / trailer" value={load.truckNumber} onChange={(v) => set('truckNumber', v)} />
        <Select label="Carrier" blank="—" value={load.truckingCompanyId} onChange={(v) => set('truckingCompanyId', v)} options={truckingCompanies.map((t) => [t.id, t.name])} />
        <Text label="Driver" value={load.driver} onChange={(v) => set('driver', v)} />
        <Num label="Gross lb" step="1" value={load.grossLb} onChange={(v) => set('grossLb', v)} />
        <Num label="Tare lb" step="1" value={load.tareLb} onChange={(v) => set('tareLb', v)} />
        <Num label="Net tons (if no weights)" step="0.001" value={load.tons} onChange={(v) => set('tons', v)} />
        <div className="field" style={{ gridColumn: '1 / -1' }}>
          <label>Notes</label>
          <input value={load.notes} onChange={(e) => set('notes', e.target.value)} />
        </div>
      </div>
      <p className="muted">Net = gross − tare = {fmtTons(tons * 2000, 0)} lb = <strong>{fmtTons(tons, 3)} tons</strong>.</p>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={!(tons > 0)} onClick={add}>
          Add load and bill of lading
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => onDone('')}>
          Close
        </button>
      </div>
    </section>
  )
}

function SaleDetail({ sale }) {
  const s = useCass()
  const customers = D.useStore((st) => st.resellCustomers)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const company = D.useStore((st) => st.companyProfile)
  const resellSettings = D.useStore((st) => st.resellSettings) || {}
  const [docView, openDoc] = useDocument()
  const [mode, setMode] = R.useState('')
  const [note, setNote] = R.useState('')
  const [billPick, setBillPick] = R.useState({})
  const postedInvoices = R.useMemo(
    () => QbOnline.normalizeQbOnlineState(s.quickbooksOnline).postedInvoices,
    [s.quickbooksOnline],
  )
  const findQboInvoice = (invoiceId) => {
    const entries = Object.values(postedInvoices || {})
    return entries.find((rec) => rec && rec.invoiceId === invoiceId) || null
  }
  const buyer = buyerOf(customers, sale)
  const totals = M.saleTotals(sale)
  const invoicedIds = new Set((sale.invoices || []).flatMap((inv) => inv.loadIds || []))
  const status = saleStatus(sale)
  const update = (fn) =>
    updateCass((d) => {
      const target = d.sales.find((x) => x.id === sale.id)
      if (target) fn(target, d)
    })

  function confirm() {
    update((target, d) => {
      target.status = 'confirmed'
      target.saleNumber = `S-${d.nextSaleNumber}`
      target.confirmedAt = new Date().toISOString()
      d.nextSaleNumber += 1
    })
  }

  function makeInvoice() {
    const chosen = totals.unbilledLoads.filter((l) => billPick[l.id] !== false).map((l) => l.id)
    if (!chosen.length) return
    const built = M.invoiceFor(sale, chosen)
    let number = ''
    const kept = saveRecord(() => {
      number = D.useStore.getState().allocateResellInvoiceNumber(sale.commodity)
      update((target) => {
        target.invoices = target.invoices || []
        target.invoices.push({ id: newId('inv'), number, date: today(), dueDate: '', loadIds: built.loadIds, tons: built.tons, amount: built.amount, paidAt: '' })
      })
    })
    if (!kept.ok) {
      setNote(kept.message)
      return
    }
    setBillPick({})
    setNote(`Invoice ${number} for ${fmtMoney(built.amount)}.`)
  }

  const nextInvoicePreview = QbOnline.formatResellInvoiceNumber(resellSettings.nextInvoiceNumber, sale.commodity)

  const haulerName = (id) => truckingCompanies.find((t) => t.id === id)?.name || ''
  return (
    <section className="panel panel-pad cass-section cass-sale">
      <div className="cass-sale-head">
        <div>
          <p className="page-kicker">{M.commodityLabel(sale.commodity)}</p>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {sale.saleNumber || sale.quoteNumber} — {buyer?.name || sale.buyerName} <span className="flag">{status}</span>
          </h2>
          <p className="muted">
            Quote {sale.quoteNumber} {fmtDate(sale.createdAt)}
            {sale.confirmedAt ? ` · confirmed ${fmtDate(sale.confirmedAt)}` : ''} · {fmtTons(sale.tons)} tons at {fmtMoney(sale.pricePerTon)} / ton
          </p>
        </div>
      </div>
      <div className="btn-row" style={{ marginTop: 0 }}>
        {sale.status === 'quote' ? (
          <button type="button" className="btn btn-primary" onClick={confirm}>
            Confirm sale
          </button>
        ) : null}
        <button type="button" className="btn btn-secondary" onClick={() => openDoc(`${sale.status === 'quote' ? 'Quote' : 'Confirmation'} ${sale.saleNumber || sale.quoteNumber}`, quoteDoc({ sale, company, buyer }), 'letter')}>
          {sale.status === 'quote' ? 'Print quote' : 'Print confirmation'}
        </button>
        {sale.status !== 'void' && !(sale.invoices || []).length ? (
          <button type="button" className="btn btn-secondary" onClick={() => update((t) => { t.status = 'void' })}>
            Void
          </button>
        ) : null}
        {sale.status === 'void' ? (
          <button type="button" className="btn btn-secondary" onClick={() => update((t) => { t.status = t.saleNumber ? 'confirmed' : 'quote' })}>
            Restore
          </button>
        ) : null}
      </div>

      {sale.status === 'confirmed' ? (
        <Fragment>
          <Results
            cells={[
              ['Delivered tons', fmtTons(totals.delivered.tons, 3)],
              ['Remaining tons', fmtTons(totals.remainingTons, 3)],
              ['Delivered value', fmtMoney(totals.delivered.total)],
              ['Billed / paid', `${fmtMoney(totals.billed)} / ${fmtMoney(totals.paid)}`],
            ]}
          />
          <h3 className="cass-subhead">Bills of lading</h3>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button type="button" className="btn btn-primary" onClick={() => setMode('manual')}>
              Enter scale weights
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setMode('import')}>
              Import scale tickets
            </button>
          </div>
          {mode === 'manual' ? <ManualLoad sale={sale} onDone={(msg) => { setMode(msg ? 'manual' : ''); setNote(msg) }} /> : null}
          {mode === 'import' ? <ImportTickets sale={sale} onDone={(msg) => { setMode(''); setNote(msg) }} /> : null}
          {note ? <NoteLine text={note} /> : null}
          <div className="dairy-table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Bill</th>
                  <th>BOL #</th>
                  <th>Date</th>
                  <th>Ticket</th>
                  <th>Truck</th>
                  <th>Carrier</th>
                  <th>Gross lb</th>
                  <th>Tare lb</th>
                  <th>Net tons</th>
                  <th>Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(sale.loads || []).map((load) => {
                  const amount = M.saleLoadAmount(sale, load)
                  const billed = invoicedIds.has(load.id)
                  return (
                    <tr key={load.id}>
                      <td>
                        {billed ? (
                          <span className="flag">Billed</span>
                        ) : (
                          <input type="checkbox" checked={billPick[load.id] !== false} onChange={(e) => setBillPick((p) => ({ ...p, [load.id]: e.target.checked }))} />
                        )}
                      </td>
                      <td>{load.bolNumber}</td>
                      <td>{fmtDate(load.date)}</td>
                      <td>{load.ticketNumber || '—'}</td>
                      <td>{load.truckNumber || '—'}</td>
                      <td>
                        <select value={load.truckingCompanyId || ''} onChange={(e) => update((t) => { const l = t.loads.find((x) => x.id === load.id); if (l) l.truckingCompanyId = e.target.value })}>
                          <option value="">—</option>
                          {truckingCompanies.map((c) => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                          ))}
                        </select>
                      </td>
                      <td>{load.grossLb ? Number(load.grossLb).toLocaleString('en-US') : '—'}</td>
                      <td>{load.tareLb ? Number(load.tareLb).toLocaleString('en-US') : '—'}</td>
                      <td>{fmtTons(amount.tons, 3)}</td>
                      <td>{fmtMoney(amount.total)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => openDoc(`Bill of lading ${load.bolNumber}`, billOfLading({ sale, load, company, buyer, hauler: { name: haulerName(load.truckingCompanyId) } }), 'letter')}
                        >
                          BOL
                        </button>{' '}
                        {!billed ? (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => update((t) => { t.loads = t.loads.filter((x) => x.id !== load.id) })}>
                            Remove
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {!(sale.loads || []).length ? <Empty>No loads yet. Enter scale weights or import scale tickets to make bills of lading.</Empty> : null}
          </div>
          {(sale.loads || []).length ? (
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  openDoc(
                    `Bills of lading — ${sale.saleNumber}`,
                    sale.loads.map((load) => billOfLading({ sale, load, company, buyer, hauler: { name: haulerName(load.truckingCompanyId) } })).join(''),
                    'letter',
                  )
                }
              >
                Print all bills of lading
              </button>
            </div>
          ) : null}

          <h3 className="cass-subhead">Billing</h3>
          <p className="muted">
            {totals.unbilledLoads.length} unbilled load{totals.unbilledLoads.length === 1 ? '' : 's'}. Tick the loads above, then create the invoice from their net scale weights. Next invoice #: <strong data-next-resell-invoice-preview="1">{nextInvoicePreview}</strong>.
          </p>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button type="button" className="btn btn-primary" disabled={!totals.unbilledLoads.some((l) => billPick[l.id] !== false)} onClick={makeInvoice}>
              Create invoice
            </button>
          </div>
          {(sale.invoices || []).length ? (
            <div className="dairy-table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Invoice #</th>
                    <th>Date</th>
                    <th>Loads</th>
                    <th>Tons</th>
                    <th>Amount</th>
                    <th>Paid</th>
                    <th>QuickBooks</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {sale.invoices.map((inv) => {
                    const qboRec = findQboInvoice(inv.id)
                    const qboStatus = !qboRec
                      ? 'Not synced'
                      : qboRec.qboPaymentId
                        ? `Inv #${qboRec.qboInvoiceId} / Pay #${qboRec.qboPaymentId}`
                        : inv.paidAt
                          ? `Inv #${qboRec.qboInvoiceId} (payment ready)`
                          : `Inv #${qboRec.qboInvoiceId}`
                    return (
                      <tr key={inv.id}>
                        <td>{inv.number}</td>
                        <td>{fmtDate(inv.date)}</td>
                        <td>{inv.loadIds.length}</td>
                        <td>{fmtTons(inv.tons, 3)}</td>
                        <td>{fmtMoney(inv.amount)}</td>
                        <td>
                          <input
                            type="checkbox"
                            checked={Boolean(inv.paidAt)}
                            onChange={(e) => update((t) => { const i = t.invoices.find((x) => x.id === inv.id); if (i) i.paidAt = e.target.checked ? today() : '' })}
                          />{' '}
                          {inv.paidAt ? fmtDate(inv.paidAt) : ''}
                        </td>
                        <td>
                          <span className={qboRec ? '' : 'muted'}>{qboStatus}</span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => openDoc(`Invoice ${inv.number}`, invoiceDoc({ sale, invoice: { ...inv, ...M.invoiceFor(sale, inv.loadIds) }, company, buyer }), 'letter')}
                          >
                            Print
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </Fragment>
      ) : sale.status === 'quote' ? (
        <p className="muted">Confirm the quote to catalog it as a sale, then make bills of lading and invoices from scale weights.</p>
      ) : null}
      {docView}
    </section>
  )
}

function SalesDesk({ commodity }) {
  const s = useCass()
  const customers = D.useStore((st) => st.resellCustomers)
  const [filter, setFilter] = R.useState('open')
  const [selected, setSelected] = R.useState('')
  const [note, setNote] = R.useState('')
  const mine = s.sales.filter((sale) => commodity === 'all' || sale.commodity === commodity)
  const shown = mine.filter((sale) => {
    const st = saleStatus(sale)
    if (filter === 'quotes') return st === 'Quote'
    if (filter === 'open') return st === 'Quote' || st === 'Confirmed'
    if (filter === 'confirmed') return st === 'Confirmed'
    if (filter === 'billed') return st === 'Billed' || st === 'Paid'
    if (filter === 'void') return st === 'Void'
    return true
  })
  const current = s.sales.find((sale) => sale.id === selected)
  const confirmedTotals = mine
    .filter((sale) => sale.status === 'confirmed')
    .reduce(
      (acc, sale) => {
        const t = M.saleTotals(sale)
        acc.tons += M.num(sale.tons)
        acc.delivered += t.delivered.tons
        acc.billed += t.billed
        acc.paid += t.paid
        return acc
      },
      { tons: 0, delivered: 0, billed: 0, paid: 0 },
    )
  function confirm(sale) {
    updateCass((d) => {
      const target = d.sales.find((x) => x.id === sale.id)
      if (!target || target.status !== 'quote') return
      target.status = 'confirmed'
      target.saleNumber = `S-${d.nextSaleNumber}`
      target.confirmedAt = new Date().toISOString()
      d.nextSaleNumber += 1
    })
    setSelected(sale.id)
  }
  return (
    <Fragment>
      <Results
        cells={[
          ['Open quotes', String(mine.filter((x) => x.status === 'quote').length)],
          ['Confirmed tons', fmtTons(confirmedTotals.tons)],
          ['Delivered tons', fmtTons(confirmedTotals.delivered, 3)],
          ['Billed / paid', `${fmtMoney(confirmedTotals.billed)} / ${fmtMoney(confirmedTotals.paid)}`],
        ]}
      />
      <QuoteForm
        commodity={commodity}
        onSaved={(number) => {
          setNote(`Saved quote ${number}. Confirm it below to catalog the sale.`)
          setFilter('open')
        }}
      />
      <section className="panel panel-pad cass-section">
        <h2 className="section-title">Quotes and sales catalog</h2>
        {note ? <NoteLine text={note} /> : null}
        <div className="btn-row" style={{ marginTop: 0 }}>
          {[
            ['open', 'Open'],
            ['quotes', 'Quotes'],
            ['confirmed', 'Confirmed'],
            ['billed', 'Billed / paid'],
            ['void', 'Void'],
            ['all', 'All'],
          ].map(([id, text]) => (
            <button key={id} type="button" className={`chip${filter === id ? ' is-active' : ''}`} onClick={() => setFilter(id)}>
              {text}
            </button>
          ))}
        </div>
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Number</th>
                <th>Date</th>
                <th>Buyer</th>
                <th>Commodity</th>
                <th>Tons</th>
                <th>$ / ton</th>
                <th>Estimate</th>
                <th>Delivered</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((sale) => {
                const t = M.saleTotals(sale)
                return (
                  <tr key={sale.id} className={sale.id === selected ? 'cass-row-selected' : ''}>
                    <td>{sale.saleNumber || sale.quoteNumber}</td>
                    <td>{fmtDate(sale.confirmedAt || sale.createdAt)}</td>
                    <td>{buyerOf(customers, sale)?.name || sale.buyerName}</td>
                    <td>{M.commodityLabel(sale.commodity)}</td>
                    <td>{fmtTons(sale.tons)}</td>
                    <td>{fmtMoney(sale.pricePerTon)}</td>
                    <td>{fmtMoney(t.quote.total)}</td>
                    <td>{fmtTons(t.delivered.tons, 3)}</td>
                    <td><span className="flag">{saleStatus(sale)}</span></td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {sale.status === 'quote' ? (
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => confirm(sale)}>
                          Confirm
                        </button>
                      ) : null}{' '}
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelected(sale.id === selected ? '' : sale.id)}>
                        {sale.id === selected ? 'Close' : 'Open'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!shown.length ? <Empty>Nothing on this filter.</Empty> : null}
        </div>
      </section>
      {current ? <SaleDetail sale={current} /> : null}
    </Fragment>
  )
}

export function ResellScreen({ Hmc }) {
  const [commodity, setCommodity] = useView('resell', 'all')
  return (
    <div className="page cass-page">
      <CommodityBar note="Quote, confirm, ship on bills of lading from scale weights, and bill by commodity.">
        <CommodityPicker value={commodity} onChange={setCommodity} allowAll label="Quote / sell commodity" />
      </CommodityBar>
      <Header kicker="Outbound sales" title={commodity === 'all' ? 'Resell — all commodities' : `Resell — ${M.commodityLabel(commodity)}`} lead="Every quote is cataloged. Confirm turns a quote into a sale; bills of lading and invoices come from the scale weights." />
      <SalesDesk commodity={commodity} />
      <QuickBooksOnlinePanel commodity={commodity} defaultMode="resell" style={{ marginTop: 16 }} />
      {commodity === 'hmc' && Hmc ? (
        <section className="cass-hmc-legacy">
          <h2 className="section-title">HMC pile pricing and delivery planner</h2>
          <Hmc />
        </section>
      ) : null}
    </div>
  )
}
