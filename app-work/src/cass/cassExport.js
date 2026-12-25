import M from './cassMath.cjs'
import forms from './contractForms.cjs'
import QbIif from './quickbooksIif.cjs'
import { settlementSheet, loadSheet, commodityStatementSheet, packerSettlementSheet } from './docs.js'

export const CASS_EXPORT_KINDS = [
  { id: 'contracts', label: 'Contracts', hint: 'Filled contract for each grower on this commodity' },
  { id: 'settlements', label: 'Settlement sheets', hint: 'Grower settlement sheet, plus one file with every grower' },
  { id: 'growerLoads', label: 'Grower load sheets', hint: 'Every load on the grower settlement' },
  { id: 'chopperSettlements', label: 'Chopper settlement sheet', hint: 'Chopping settlement for each chopper company' },
  { id: 'haulerSettlements', label: 'Hauler settlement sheet', hint: 'Hauling settlement for each company, with its trucks in sections' },
  { id: 'haulerLoads', label: 'Hauler load sheets', hint: 'Load sheet for each hauler, trucks in their own sections' },
  { id: 'truckSettlements', label: 'Truck settlement sheets', hint: 'Settlement for each truck number' },
  { id: 'truckLoads', label: 'Truck load sheets', hint: 'Load sheet for each truck number' },
  { id: 'packerSettlements', label: 'Packer settlement sheet', hint: 'Packing settlement for each packer company, with operator pay, mobilization, and fuel deduct' },
  { id: 'dairyAnalytics', label: 'Dairy analytics', hint: 'Commodity statement: tons, grower, chopping, trucking, PGCIL, shrink, and interest' },
]

const FOLDERS = {
  contracts: '01 Contracts',
  settlements: '02 Settlement sheets',
  growerLoads: '03 Grower load sheets',
  chopperSettlements: '04 Chopper settlement',
  haulerSettlements: '05 Hauler settlement',
  haulerLoads: '06 Hauler load sheets',
  truckSettlements: '07 Truck settlement sheets',
  truckLoads: '08 Truck load sheets',
  packerSettlements: '10 Packer settlement',
  dairyAnalytics: '09 Dairy analytics',
}

function emptyCounts() {
  return {
    contracts: 0,
    settlements: 0,
    growerLoads: 0,
    chopperSettlements: 0,
    haulerSettlements: 0,
    haulerLoads: 0,
    truckSettlements: 0,
    truckLoads: 0,
    packerSettlements: 0,
    dairyAnalytics: 0,
  }
}

function safeName(value) {
  const cleaned = String(value || 'Untitled')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .slice(0, 80)
  return cleaned || 'Untitled'
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function printCss(kind) {
  const page =
    kind === 'load'
      ? '@page { size: letter portrait; margin: 0.35in 0.35in 0.6in 0.35in; }'
      : kind === 'contract'
        ? '@page { size: letter portrait; margin: 0.5in; }'
        : '@page { size: letter landscape; margin: 0.28in 0.28in 0.55in 0.28in; }'
  return `
    ${page}
    * { box-sizing: border-box; }
    body { margin: 0; padding: 8px; font-family: "Aptos Narrow", "Calibri Narrow", Arial, sans-serif; font-size: 11pt; color: #111; background: #fff; }
    .sheet { page-break-after: always; break-after: page; }
    .sheet:last-child, .load-sheet:last-child { page-break-after: auto; break-after: auto; }
    table { width: 100%; border-collapse: collapse; }
    .n { text-align: right; white-space: nowrap; }
    .settlement-sheet { font-family: "Aptos Narrow", "Calibri Narrow", Arial, sans-serif; font-size: 12pt; }
    table.xl-sheet { width: 100%; border-collapse: collapse; table-layout: fixed; }
    table.xl-sheet col.col-b { width: 18%; } table.xl-sheet col.col-c { width: 15%; }
    table.xl-sheet col.col-d { width: 14%; } table.xl-sheet col.col-e { width: 3%; }
    table.xl-sheet col.col-f { width: 16%; } table.xl-sheet col.col-g { width: 16%; }
    table.xl-sheet col.col-h { width: 18%; }
    table.xl-sheet td.xl { border: none; padding: 1px 3px; font-size: 11pt; text-align: center; vertical-align: middle; }
    table.xl-sheet td.title { font-size: 16pt; font-weight: 700; padding: 4px; }
    table.xl-sheet td.party { font-size: 12pt; text-align: center; }
    table.xl-sheet td.party.left { text-align: left; padding-left: 4px; }
    table.xl-sheet td.banner { font-weight: 600; }
    table.xl-sheet td.val { white-space: nowrap; }
    table.xl-sheet td.bl { border-left: 1px solid #000; }
    table.xl-sheet td.br { border-right: 1px solid #000; }
    table.xl-sheet td.bt { border-top: 1px solid #000; }
    table.xl-sheet td.bb { border-bottom: 1px solid #000; }
    table.xl-sheet tr.r-gap td { height: 10px; padding: 0; border: none; }
    .load-sheet { font-size: 8pt; page-break-after: always; break-after: page; }
    table.load-grid th, table.load-grid td { border: 1px solid #333; padding: 2px 3px; font-size: 7.5pt; }
    table.load-grid th { background: #e8e8e8; font-weight: 700; text-align: center; }
    table.load-grid .title-row th { font-size: 11pt; text-align: left; background: #f3f3f3; padding: 6px; }
    .contract-doc.word-exact { font-family: Garamond, "Times New Roman", Times, serif; font-size: 11.5pt; line-height: 1.35; }
    .contract-doc.word-exact p { margin: 0 0 8px; }
    .contract-doc.word-exact h2 { font-size: 14pt; margin: 16px 0 8px; }
    @media print { body { padding: 0; } }
  `
}

function printable(title, body, kind) {
  const klass = kind === 'load' ? 'print-load' : kind === 'contract' ? 'print-contract' : 'print-settlement'
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(title)}</title>
  <style>${printCss(kind)}</style>
</head>
<body class="${klass}">
${body || '<p>No content.</p>'}
</body>
</html>`
}

function partyFor(kind, id, settlement, ctx) {
  if (kind === 'grower') {
    return (ctx.growers || []).find((grower) => grower.id === id) || { name: id ? 'Grower' : 'Unassigned grower' }
  }
  if (kind === 'chopper') {
    return (ctx.choppers || []).find((chopper) => chopper.id === id) || { name: id ? 'Chopper' : 'No chopper set' }
  }
  if (kind === 'truck') {
    const companyIds = [...new Set((settlement.lines || []).map((line) => line.truckingCompanyId).filter(Boolean))]
    const hauler = companyIds.length === 1 ? (ctx.truckingCompanies || []).find((company) => company.id === companyIds[0]) : null
    const label = settlement.truckLabel || 'No truck number'
    return {
      name: id ? `Truck ${label}` : 'No truck number',
      contactName: hauler?.name || (companyIds.length > 1 ? 'More than one hauler' : ''),
      phone: hauler?.phone || '',
      address: hauler?.address || '',
      cityStateZip: hauler?.cityStateZip || '',
    }
  }
  const company = (ctx.truckingCompanies || []).find((item) => item.id === id)
  return company || { name: id ? 'Hauler' : 'No hauler set' }
}

function parties(kind, lines, ctx) {
  return M.settlementParties(kind, lines).map((id) => {
    const company =
      kind === 'chopper'
        ? (ctx.choppers || []).find((item) => item.id === id)
        : kind === 'trucking'
          ? (ctx.truckingCompanies || []).find((item) => item.id === id)
          : null
    const settlement = M.settlementFor(kind, id, lines, { company, commodity: ctx.commodity })
    return { id, settlement, party: partyFor(kind, id, settlement, ctx) }
  })
}

function addFile(files, used, relativePath, title, body, kind) {
  const text = String(body || '').trim()
  if (!text) return false
  let path = relativePath
  let n = 2
  while (used.has(path)) {
    path = relativePath.replace(/(\.[^.]+)$/, ` ${n}$1`)
    n += 1
  }
  used.add(path)
  files.push({ relativePath: path, content: printable(title, body, kind) })
  return true
}

function writePartySet(files, used, counts, key, folder, kind, rows, sheetKind, label) {
  const bodies = []
  for (const row of rows) {
    const name = row.party?.name || 'Unassigned'
    const body = sheetKind === 'load' ? loadSheet({ kind, commodity: row.commodity, settlement: row.settlement, party: row.party }) : settlementSheet(row.sheet)
    const title = `${label} — ${name}`
    const file = `${folder}/${FOLDERS[key]}/${safeName(name)} — ${sheetKind === 'load' ? 'Load sheet' : 'Settlement'}.html`
    if (addFile(files, used, file, title, body, sheetKind === 'load' ? 'load' : 'settlement')) {
      counts[key] += 1
      bodies.push(body)
    }
  }
  if (bodies.length) {
    addFile(
      files,
      used,
      `${folder}/${FOLDERS[key]}/All ${label.toLowerCase()}s.html`,
      `All ${label.toLowerCase()}s`,
      bodies.join(''),
      sheetKind === 'load' ? 'load' : 'settlement',
    )
  }
}

/**
 * One commodity's export packet. Files are stored under that commodity's folder
 * so a multi-commodity export stays separated.
 */
export function buildCassExport(input = {}) {
  const commodity = input.commodity
  const wanted = new Set(input.kinds || CASS_EXPORT_KINDS.map((kind) => kind.id))
  const lines = input.lines || []
  const folder = safeName(M.commodityLabel(commodity))
  const files = []
  const used = new Set()
  const counts = emptyCounts()
  const ctx = input
  const sheetBase = {
    commodity,
    company: input.company || {},
    program: input.program,
    pricing: input.pricing || M.defaultPricing(commodity),
    fields: input.fields || [],
  }

  const dry = M.isDryCorn(commodity)
  if (wanted.has('contracts') && !dry) {
    const contracts = (input.contracts || []).filter((contract) => contract && contract.commodity === commodity && contract.active !== false)
    for (const contract of contracts) {
      const grower = (input.growers || []).find((item) => item.id === contract.growerId) || { name: 'Grower' }
      const body = forms.contractHtml(commodity, { grower, contract: { ...contract, commodity }, company: input.company || {} })
      const name = contract.name || 'Contract'
      if (
        addFile(
          files,
          used,
          `${folder}/${FOLDERS.contracts}/${safeName(grower.name)} — ${safeName(name)}.html`,
          `${M.commodityLabel(commodity)} contract — ${grower.name}`,
          body,
          'contract',
        )
      ) {
        counts.contracts += 1
      }
    }
  }

  const sets = [
    ['settlements', 'grower', 'settlement', 'Grower settlement'],
    ['growerLoads', 'grower', 'load', 'Grower load sheet'],
    ['chopperSettlements', 'chopper', 'settlement', 'Chopper settlement'],
    ['haulerSettlements', 'trucking', 'settlement', 'Hauler settlement'],
    ['haulerLoads', 'trucking', 'load', 'Hauler load sheet'],
    ['truckSettlements', 'truck', 'settlement', 'Truck settlement'],
    ['truckLoads', 'truck', 'load', 'Truck load sheet'],
  ]
  for (const [key, kind, sheetKind, label] of sets) {
    if (!wanted.has(key)) continue
    if (dry && kind !== 'grower') continue
    const rows = parties(kind, lines, ctx).map((row) => ({
      ...row,
      commodity,
      sheet: { ...sheetBase, kind, settlement: row.settlement, party: row.party },
    }))
    writePartySet(files, used, counts, key, folder, kind, rows, sheetKind, label)
  }

  if (wanted.has('packerSettlements') && !dry) {
    const tons = input.packerTons != null ? input.packerTons : M.summarize(lines).payTons
    const tonLabel = input.packerTonLabel || 'pay ton'
    const packers =
      input.privatePacker === false
        ? []
        : input.privatePacker === true
          ? (input.packers || []).filter((packer) => packer && packer.active !== false && packer.operatorType !== 'inhouse' && packer.privatePacker !== false)
          : (input.packers || []).filter((packer) => packer && packer.active !== false)
    const bodies = []
    for (const packer of packers) {
      const bill =
        input.privatePacker === true ? M.campaignPackerBills([packer], commodity, tons, true)[0] : M.packerBill(packer, commodity, tons)
      const body = packerSettlementSheet({ commodity, bill, party: packer, company: input.company || {}, tonLabel })
      const title = `Packer settlement — ${packer.name || 'Packer'}`
      if (
        addFile(
          files,
          used,
          `${folder}/${FOLDERS.packerSettlements}/${safeName(packer.name || 'Packer')} — Settlement.html`,
          title,
          body,
          'settlement',
        )
      ) {
        counts.packerSettlements += 1
        bodies.push(body)
      }
    }
    if (bodies.length) {
      addFile(files, used, `${folder}/${FOLDERS.packerSettlements}/All packer settlements.html`, 'All packer settlements', bodies.join(''), 'settlement')
    }
  }

  if (wanted.has('dairyAnalytics')) {
    const statement = M.commodityStatement(lines, {
      shrinkPercent: input.dairySettings?.feedShrinkPercent,
      annualInterestPercent: input.dairySettings?.interest?.annualRatePercent,
      dayCountBasis: input.dairySettings?.interest?.dayCountBasis,
      asOf: input.asOf,
    })
    const body = commodityStatementSheet({ commodity, statement, company: input.company })
    if (
      addFile(
        files,
        used,
        `${folder}/${FOLDERS.dairyAnalytics}/${safeName(M.commodityLabel(commodity))} commodity statement.html`,
        `${M.commodityLabel(commodity)} commodity statement`,
        body,
        'settlement',
      )
    ) {
      counts.dairyAnalytics += 1
    }
  }

  const readme = [
    `${M.commodityLabel(commodity)} export`,
    '',
    'Open any HTML file in a browser. Use Print and choose Save as PDF to keep a copy.',
    'Each commodity has its own folder. Settlement and load sheets use the same layout as the ones on screen.',
    '',
    `Contracts: ${counts.contracts}`,
    `Grower settlement sheets: ${counts.settlements}`,
    `Grower load sheets: ${counts.growerLoads}`,
    `Chopper settlement sheets: ${counts.chopperSettlements}`,
    `Hauler settlement sheets: ${counts.haulerSettlements}`,
    `Hauler load sheets: ${counts.haulerLoads}`,
    `Truck settlement sheets: ${counts.truckSettlements}`,
    `Truck load sheets: ${counts.truckLoads}`,
    `Packer settlement sheets: ${counts.packerSettlements}`,
    `Dairy analytics: ${counts.dairyAnalytics}`,
  ].join('\n')
  files.unshift({ relativePath: `${folder}/READ ME — How to open these files.txt`, content: readme })
  return { files, counts, folder }
}

export function buildCassExports(inputs, kinds) {
  const files = []
  const counts = emptyCounts()
  for (const input of inputs || []) {
    const built = buildCassExport({ ...input, kinds })
    for (const file of built.files) {
      if (file.relativePath.endsWith('READ ME — How to open these files.txt')) continue
      files.push(file)
    }
    for (const key of Object.keys(counts)) counts[key] += built.counts[key] || 0
  }
  const names = (inputs || []).map((input) => M.commodityLabel(input.commodity)).join(', ')
  files.unshift({
    relativePath: 'READ ME — How to open these files.txt',
    content: `CASS export by commodity: ${names || 'none'}\n\nEach commodity is in its own folder. Open an HTML file in a browser, then Print → Save as PDF.\n`,
  })
  return { files, counts }
}

function concatBytes(parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function u16(value) {
  return Uint8Array.of(value & 255, (value >> 8) & 255)
}

function u32(value) {
  return Uint8Array.of(value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >> 24) & 255)
}

function crc32(bytes) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ~crc >>> 0
}

/** A stored (uncompressed) zip so the export downloads without another library. */
export function storeZip(files) {
  const encoder = new TextEncoder()
  const locals = []
  const centrals = []
  let offset = 0
  for (const file of files || []) {
    const name = encoder.encode(String(file.relativePath || 'file.txt').replace(/\\/g, '/'))
    const data = encoder.encode(String(file.content ?? ''))
    const crc = crc32(data)
    const local = concatBytes([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      name,
      data,
    ])
    const central = concatBytes([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0x0800),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ])
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const central = concatBytes(centrals)
  const end = concatBytes([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16((files || []).length),
    u16((files || []).length),
    u32(central.length),
    u32(offset),
    u16(0),
  ])
  return concatBytes([...locals, central, end])
}

/**
 * Builds a QuickBooks Desktop `.IIF` export file from one or more commodity
 * inputs using the same settlement math as the printable settlement sheets.
 */
export function buildQuickBooksIifExport({ inputs = [], closed = [], config = {}, entryType = 'check', txnDate = '', include = {}, label = 'Settlements' } = {}) {
  const entries = []
  for (const input of inputs) {
    entries.push(...QbIif.collectCommodityEntries({ ...input, include }))
  }
  // Closed-season payments go out for what is still unpaid.
  for (const payment of closed) entries.push({ ...payment, ...payment.unpaid })
  const result = QbIif.generateIif({ entries, config, entryType, txnDate })
  const stamp = String(txnDate || new Date().toISOString().slice(0, 10)).slice(0, 10)
  const kindLabel = entryType === 'bill' ? 'Bills' : 'Checks'
  const filename = `${safeName(label)}_QuickBooks_${kindLabel}_${stamp}.iif`
  const files = result.ok ? [{ relativePath: filename, content: result.iif }] : []
  return { ...result, entries, filename, files }
}

/**
 * Builds a QuickBooks Desktop `.IIF` export file for Resell invoices
 * (`!CUST` records + balanced `INVOICE` transactions with per-load lines).
 */
export function buildQuickBooksResellIifExport({ sales = [], resellCustomers = [], config = {}, commodity = 'all', label = 'Resell' } = {}) {
  const entries = QbIif.collectResellInvoiceEntries({ sales, resellCustomers, commodity })
  const result = QbIif.generateResellIif({ entries, config })
  const stamp = new Date().toISOString().slice(0, 10)
  const filename = `${safeName(label)}_QuickBooks_Resell_Invoices_${stamp}.iif`
  const files = result.ok ? [{ relativePath: filename, content: result.iif }] : []
  return { ...result, entries, filename, files }
}
