'use strict'

const M = require('./cassMath.cjs')
const forms = require('./contractForms.cjs')
const { hmcRuleLandowner } = require('./hmcRules.cjs')

const COMMODITIES = M.CASS_SCREEN_COMMODITIES || [
  { id: 'hmc', label: 'High Moisture Corn', short: 'HMC' },
  { id: 'dry_corn', label: 'Dry Corn', short: 'Dry Corn' },
  { id: 'corn_silage', label: 'Corn Silage', short: 'Corn Silage' },
  { id: 'sorghum_silage', label: 'Sorghum Silage', short: 'Sorghum' },
  { id: 'alfalfa_silage', label: 'Alfalfa Haylage', short: 'Alfalfa' },
  { id: 'small_grains_silage', label: 'Small Grains Silage', short: 'Small Grains' },
]

function isBushelCommodity(id) {
  return id === 'hmc' || M.isDryCorn(id)
}

function clean(value) {
  return String(value == null ? '' : value).trim()
}

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function round(value, digits = 2) {
  const f = Math.pow(10, digits)
  return Math.round((num(value) + Number.EPSILON) * f) / f
}

function normName(value) {
  return clean(value).toLowerCase().replace(/\s+/g, ' ')
}

function extractYear(value) {
  const m = /\b(19\d{2}|20\d{2})\b/.exec(String(value || ''))
  return m ? m[1] : ''
}

/** The year a load came in, on this computer's clock. */
function loadYear(load) {
  const dated = load.arrivedAt || load.date || load.harvestDate
  return extractYear(M.F.localDay(dated || '') || dated)
}

function fullAddress(address, cityStateZip) {
  const a = clean(address)
  const b = clean(cityStateZip)
  if (a && b) return `${a}, ${b}`
  return a || b
}

function contractAcres(contract) {
  if (!contract) return 0
  const direct = num(contract.acres)
  if (direct > 0) return direct
  const fields = Array.isArray(contract.fields) ? contract.fields : []
  return fields.reduce((sum, f) => sum + num(f && f.acres), 0)
}

function contractFieldCount(contract) {
  if (!contract) return 0
  const fields = Array.isArray(contract.fields) ? contract.fields : []
  if (!fields.length) return 0
  const meaningful = fields.filter((f) => {
    if (!f) return false
    return Boolean(
      clean(f.name)
      || clean(f.location)
      || clean(f.crossroads)
      || num(f.acres) > 0
      || f.latitude != null
      || clean(f.landownerName),
    )
  })
  return meaningful.length
}

function formatPayoutDates(contract, commodity) {
  if (forms.BODIES[commodity] && contract?.tranches?.length) {
    return [...new Set(contract.tranches.map((row) => forms.trancheDue(contract, row, commodity) || forms.payoutText(contract, row, commodity)))]
  }
  const dates = new Set()
  if (clean(contract?.payoutDueDate)) dates.add(clean(contract.payoutDueDate))
  const tranches = Array.isArray(contract?.tranches) ? contract.tranches : []
  for (const t of tranches) {
    if (clean(t?.payoutDueDate)) dates.add(clean(t.payoutDueDate))
    else if (clean(t?.label)) dates.add(clean(t.label))
  }
  return [...dates]
}

function formatPriceSummary(contract, commodity) {
  if (!contract) return '—'
  if (commodity === 'hmc') {
    const tranches = Array.isArray(contract.tranches) ? contract.tranches : []
    const prices = tranches
      .map((t) => {
        const p = num(t.fixedPricePerBu) || (num(t.cmePrice) > 0 ? num(t.cmePrice) + num(t.basis) + num(t.infoPremium) : 0)
        return p > 0 ? `$${p.toFixed(2)}/bu` : ''
      })
      .filter(Boolean)
    if (prices.length) return [...new Set(prices)].join(', ')
    if (num(contract.pricePerBu) > 0) return `$${num(contract.pricePerBu).toFixed(2)}/bu`
    return '—'
  }
  if (M.isDryCorn(commodity)) {
    return num(contract.pricePerBu) > 0 ? `$${num(contract.pricePerBu).toFixed(2)}/bu` : 'Default rule'
  }
  if (num(contract.pricePerPayTon) > 0) {
    return `$${num(contract.pricePerPayTon).toFixed(2)}/pay ton`
  }
  return 'Default rule'
}

function collectLandowners(grower, allContracts) {
  const map = new Map()
  const add = (name, phone, address, source, splitOn, splitPercent) => {
    const n = clean(name)
    const p = clean(phone)
    const a = clean(address)
    if (!n && !p && !a && !splitOn) return
    const key = n ? normName(n) : `|${p.replace(/\D/g, '')}|${normName(a)}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, {
        name: n || (splitOn ? 'Landowner (unnamed)' : ''),
        phone: p,
        address: a,
        splitOn: Boolean(splitOn),
        splitPercent: splitOn ? num(splitPercent) : 0,
        sources: source ? [source] : [],
      })
    } else {
      if (!existing.phone && p) existing.phone = p
      if (!existing.address && a) existing.address = a
      if (splitOn) {
        existing.splitOn = true
        if (num(splitPercent) > 0 && !(existing.splitPercent > 0)) existing.splitPercent = num(splitPercent)
      }
      if (source && !existing.sources.includes(source)) existing.sources.push(source)
    }
  }

  if (grower) {
    add(
      grower.landownerName,
      grower.landownerPhone,
      grower.landownerAddress,
      'Grower record',
      grower.landownerSplit,
      grower.landownerSplitPercent,
    )
  }

  for (const c of allContracts) {
    const owner = hmcRuleLandowner(c, grower)
    if (owner.on || clean(c.landownerName) || clean(c.landownerPhone) || clean(c.landownerAddress)) {
      add(
        owner.hasName ? owner.name : clean(c.landownerName),
        owner.phone || clean(c.landownerPhone),
        owner.address || clean(c.landownerAddress),
        c.name || M.commodityLabel(c.commodity),
        owner.on,
        owner.percent,
      )
    }
    const fields = Array.isArray(c.fields) ? c.fields : []
    for (const f of fields) {
      if (f && (clean(f.landownerName) || clean(f.landownerPhone) || clean(f.landownerAddress))) {
        add(f.landownerName, f.landownerPhone, f.landownerAddress, f.name || 'Field', false, 0)
      }
    }
  }

  return [...map.values()]
}

function collectArchivedYears(grower, archivedSeasons) {
  const years = new Set()
  const gId = grower && grower.id
  const gNorm = normName(grower && grower.name)
  for (const entry of archivedSeasons || []) {
    if (!entry) continue
    const manifest = entry.manifest || {}
    const data = entry.data || {}
    const manifestYear = extractYear(manifest.year || manifest.season || manifest.label || manifest.createdAt)
    const hmcState = data.hmc?.state || data.hmc || {}
    const cassState = data.cass || {}

    const archivedGrowers = Array.isArray(hmcState.growers) ? hmcState.growers : []
    const matchedGrowerIds = new Set()
    if (gId) matchedGrowerIds.add(gId)
    for (const ag of archivedGrowers) {
      if (ag && ((gId && ag.id === gId) || (gNorm && normName(ag.name) === gNorm))) {
        if (ag.id) matchedGrowerIds.add(ag.id)
      }
    }

    let foundInArchive = false
    const checkContract = (c) => {
      if (!c || !matchedGrowerIds.has(c.growerId)) return
      foundInArchive = true
      const y = extractYear(c.harvestYear) || extractYear(c.contractDate) || manifestYear
      if (y) years.add(y)
    }

    for (const c of Array.isArray(hmcState.contracts) ? hmcState.contracts : []) checkContract(c)
    for (const c of Array.isArray(cassState.contracts) ? cassState.contracts : []) checkContract(c)

    for (const l of Array.isArray(hmcState.loads) ? hmcState.loads : []) {
      if (l && matchedGrowerIds.has(l.growerId)) {
        foundInArchive = true
        const y = loadYear(l) || manifestYear
        if (y) years.add(y)
      }
    }
    if (foundInArchive && manifestYear) years.add(manifestYear)
  }
  return years
}

/**
 * Build a structured summary of all growers with all of their contract,
 * landowner, split payee, acreage, field, tenure, and yield information.
 */
function buildGrowerSummary(input = {}) {
  const includeInactive = Boolean(input.includeInactive)
  const rawGrowers = Array.isArray(input.growers) ? input.growers : []
  const growers = rawGrowers
    .filter((g) => g && (includeInactive || g.active !== false))
    .slice()
    .sort((a, b) => clean(a.name).localeCompare(clean(b.name), undefined, { sensitivity: 'base' }))

  const hmcContracts = Array.isArray(input.hmcContracts) ? input.hmcContracts : []
  const cassContracts = Array.isArray(input.cassContracts) ? input.cassContracts : []
  const hmcLoads = Array.isArray(input.hmcLoads) ? input.hmcLoads : []
  const linesByCommodity = input.linesByCommodity || {}
  const archivedSeasons = Array.isArray(input.archivedSeasons) ? input.archivedSeasons : []
  const calculateLoad = input.calculateLoad

  const rows = growers.map((grower) => {
    const myHmc = hmcContracts
      .filter((c) => c && c.growerId === grower.id && (includeInactive || c.active !== false))
      .map((c) => ({ ...c, commodity: 'hmc' }))
    const myCass = cassContracts
      .filter((c) => c && c.growerId === grower.id && (includeInactive || c.active !== false))
    const allContracts = [...myHmc, ...myCass]

    const byCommodity = {}
    for (const comm of COMMODITIES) {
      byCommodity[comm.id] = {
        id: comm.id,
        label: comm.label,
        short: comm.short,
        contractCount: 0,
        acres: 0,
        fields: 0,
        contractedTons: 0,
        contractedBushels: 0,
        deliveredBushels: 0,
        deliveredPayTons: 0,
        deliveredWetTons: 0,
        loadCount: 0,
        avgBuPerAcre: null,
        avgPayTonsPerAcre: null,
        avgWetTonsPerAcre: null,
      }
    }

    const years = collectArchivedYears(grower, archivedSeasons)

    for (const c of allContracts) {
      const bucket = byCommodity[c.commodity]
      if (!bucket) continue
      bucket.contractCount += 1
      bucket.acres += contractAcres(c)
      bucket.fields += contractFieldCount(c)
      bucket.contractedTons += num(c.contractedTons)
      bucket.contractedBushels += num(c.contractedBushels)
      const y = extractYear(c.harvestYear) || extractYear(c.contractDate)
      if (y) years.add(y)
    }

    // HMC loads
    for (const load of hmcLoads) {
      if (!load || load.growerId !== grower.id) continue
      byCommodity.hmc.loadCount += 1
      byCommodity.hmc.deliveredBushels += num(M.hmcLoadBushels(load, calculateLoad)) || num(load.correctedBushels || load.bushels)
      byCommodity.hmc.deliveredWetTons += num(load.wetTons || load.deliveredTons || load.netTons)
      const y = loadYear(load)
      if (y) years.add(y)
    }

    // CASS loads (dry_corn + silage commodities)
    for (const comm of COMMODITIES) {
      if (comm.id === 'hmc') continue
      const lines = Array.isArray(linesByCommodity[comm.id]) ? linesByCommodity[comm.id] : []
      for (const line of lines) {
        if (!line || line.growerId !== grower.id) continue
        const bucket = byCommodity[comm.id]
        bucket.loadCount += 1
        if (M.isDryCorn(comm.id)) {
          bucket.deliveredBushels += num(line.correctedBushels || line.bushels)
          bucket.deliveredWetTons += num(line.wetTons)
        } else {
          bucket.deliveredPayTons += num(line.payTons)
          bucket.deliveredWetTons += num(line.wetTons)
        }
        const y = loadYear(line)
        if (y) years.add(y)
      }
    }

    let totalAcres = 0
    let totalFields = 0
    let bushelAcres = 0
    let totalDeliveredBushels = 0
    let tonAcres = 0
    let totalDeliveredPayTons = 0
    let totalDeliveredWetTons = 0

    for (const comm of COMMODITIES) {
      const b = byCommodity[comm.id]
      b.acres = round(b.acres, 2)
      totalAcres += b.acres
      totalFields += b.fields
      if (isBushelCommodity(comm.id)) {
        if (b.acres > 0 && b.deliveredBushels > 0) {
          b.avgBuPerAcre = round(b.deliveredBushels / b.acres, 2)
        }
        if (b.acres > 0 && b.deliveredBushels > 0) {
          bushelAcres += b.acres
          totalDeliveredBushels += b.deliveredBushels
        }
      } else {
        if (b.acres > 0 && b.deliveredPayTons > 0) {
          b.avgPayTonsPerAcre = round(b.deliveredPayTons / b.acres, 2)
        }
        if (b.acres > 0 && b.deliveredWetTons > 0) {
          b.avgWetTonsPerAcre = round(b.deliveredWetTons / b.acres, 2)
        }
        if (b.acres > 0 && (b.deliveredPayTons > 0 || b.deliveredWetTons > 0)) {
          tonAcres += b.acres
          totalDeliveredPayTons += b.deliveredPayTons
          totalDeliveredWetTons += b.deliveredWetTons
        }
      }
    }

    totalAcres = round(totalAcres, 2)
    const avgBushelsPerAcre = bushelAcres > 0 && totalDeliveredBushels > 0 ? round(totalDeliveredBushels / bushelAcres, 2) : null
    const avgPayTonsPerAcre = tonAcres > 0 && totalDeliveredPayTons > 0 ? round(totalDeliveredPayTons / tonAcres, 2) : null
    const avgWetTonsPerAcre = tonAcres > 0 && totalDeliveredWetTons > 0 ? round(totalDeliveredWetTons / tonAcres, 2) : null

    const landowners = collectLandowners(grower, allContracts)
    const sortedYears = [...years].sort()

    // Agent: read grower.agent or contract.agent if present; otherwise empty
    const agent = clean(grower.agent)
      || clean((allContracts.find((c) => clean(c.agent)) || {}).agent)

    // Split payees summary
    const splitPayees = []
    const splitContracts = allContracts.filter((c) => hmcRuleLandowner(c, grower).on)
    if (grower.landownerSplit || splitContracts.length > 0) {
      const pct = num(grower.landownerSplitPercent)
      const ownerName = clean(grower.landownerName) || (landowners[0] && landowners[0].name) || 'Landowner'
      if (pct > 0) {
        splitPayees.push(`Landowner split: ${ownerName} (${pct}% Landowner / ${round(100 - pct, 2)}% Grower)`)
      } else {
        const contractPcts = [...new Set(splitContracts.map((c) => hmcRuleLandowner(c, grower).percent).filter((p) => p > 0))]
        if (contractPcts.length) {
          splitPayees.push(`Landowner split: ${ownerName} (${contractPcts.map((p) => `${p}%`).join(', ')})`)
        } else {
          splitPayees.push(`Landowner split: ${ownerName} (percent not set)`)
        }
      }
    }
    if (clean(grower.lienHolder)) {
      const lhParts = [clean(grower.lienHolder), clean(grower.lienHolderPhone), clean(grower.lienHolderAddress)].filter(Boolean)
      splitPayees.push(`Lien holder / lender (joint check): ${lhParts.join(' · ')}`)
    }

    const contractDetails = allContracts.map((c) => {
      const owner = hmcRuleLandowner(c, grower)
      return {
        id: c.id,
        commodity: c.commodity,
        commodityLabel: M.commodityLabel(c.commodity),
        name: clean(c.name) || 'Contract',
        active: c.active !== false,
        harvestYear: clean(c.harvestYear),
        contractDate: clean(c.contractDate),
        acres: round(contractAcres(c), 2),
        fields: contractFieldCount(c),
        contractedTons: num(c.contractedTons),
        contractedBushels: num(c.contractedBushels),
        priceSummary: formatPriceSummary(c, c.commodity),
        payoutDates: formatPayoutDates(c, c.commodity),
        varieties: clean(c.varieties),
        crop: clean(c.crop),
        plantedSeason: clean(c.plantedSeason),
        yearPlanted: clean(c.yearPlanted),
        scaleNames: clean(c.scaleNames),
        infoPremiumAddon: Boolean(c.infoPremiumAddon),
        landownerSplit: owner.on ? `${owner.percent > 0 ? `${owner.percent}%` : 'Yes'} (${owner.name})` : 'No',
        specialRecitals: clean(c.specialRecitals),
      }
    })

    return {
      id: grower.id,
      name: clean(grower.name) || 'Unnamed Grower',
      active: grower.active !== false,
      contactName: clean(grower.contactName),
      agent,
      phone: clean(grower.phone),
      email: clean(grower.email),
      address: clean(grower.address),
      cityStateZip: clean(grower.cityStateZip),
      fullAddress: fullAddress(grower.address, grower.cityStateZip),
      lienHolder: clean(grower.lienHolder),
      lienHolderPhone: clean(grower.lienHolderPhone),
      lienHolderAddress: clean(grower.lienHolderAddress),
      landownerSplit: Boolean(grower.landownerSplit),
      landownerSplitPercent: num(grower.landownerSplitPercent),
      landownerName: clean(grower.landownerName),
      landownerPhone: clean(grower.landownerPhone),
      landownerAddress: clean(grower.landownerAddress),
      landowners,
      splitPayees,
      byCommodity,
      totalAcres,
      totalFields,
      contractCount: allContracts.length,
      years: sortedYears,
      yearsCount: sortedYears.length,
      avgBushelsPerAcre,
      avgPayTonsPerAcre,
      avgWetTonsPerAcre,
      contracts: contractDetails,
    }
  })

  const totals = {
    growerCount: rows.length,
    contractCount: rows.reduce((s, r) => s + r.contractCount, 0),
    totalAcres: round(rows.reduce((s, r) => s + r.totalAcres, 0), 2),
    totalFields: rows.reduce((s, r) => s + r.totalFields, 0),
    acresByCommodity: Object.fromEntries(
      COMMODITIES.map((c) => [c.id, round(rows.reduce((s, r) => s + r.byCommodity[c.id].acres, 0), 2)]),
    ),
    fieldsByCommodity: Object.fromEntries(
      COMMODITIES.map((c) => [c.id, rows.reduce((s, r) => s + r.byCommodity[c.id].fields, 0)]),
    ),
  }

  return {
    asOf: clean(input.asOf) || M.F.localDay(),
    company: input.company || {},
    commodities: COMMODITIES,
    rows,
    totals,
  }
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function fmtNum(value, digits = 1) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

function fmtYield(row) {
  const parts = []
  if (row.avgBushelsPerAcre != null) parts.push(`${fmtNum(row.avgBushelsPerAcre, 1)} bu/ac`)
  if (row.avgPayTonsPerAcre != null) parts.push(`${fmtNum(row.avgPayTonsPerAcre, 2)} pay t/ac`)
  else if (row.avgWetTonsPerAcre != null) parts.push(`${fmtNum(row.avgWetTonsPerAcre, 2)} wet t/ac`)
  return parts.length ? parts.join(' · ') : '—'
}

/**
 * Printable HTML body for DocViewer (and standalone HTML export).
 */
function growerSummaryHtml(summary, opts = {}) {
  const s = summary || buildGrowerSummary()
  const comp = s.company || {}
  const companyLine = [comp.legalName || comp.shortName || '', comp.cityStateZip || ''].filter(Boolean).join(' · ')
  const commodities = s.commodities || COMMODITIES

  const overviewRows = s.rows
    .map((r) => {
      const commCells = commodities
        .map((c) => {
          const b = r.byCommodity[c.id]
          if (!b || (!b.acres && !b.fields && !b.contractCount)) return '<td class="n muted">—</td>'
          return `<td class="n">${fmtNum(b.acres, 1)} ac<div class="sub">${b.fields} fld${b.fields === 1 ? '' : 's'}</div></td>`
        })
        .join('')
      return `<tr>
        <td><strong>${esc(r.name)}</strong>${r.active ? '' : ' <span class="sub">(inactive)</span>'}</td>
        <td>${esc(r.phone || '—')}</td>
        <td class="n">${r.yearsCount ? `${r.yearsCount}<div class="sub">${esc(r.years.join(', '))}</div>` : '—'}</td>
        ${commCells}
        <td class="n"><strong>${fmtNum(r.totalAcres, 1)}</strong><div class="sub">${r.totalFields} fld${r.totalFields === 1 ? '' : 's'}</div></td>
        <td class="n">${esc(fmtYield(r))}</td>
      </tr>`
    })
    .join('\n')

  const totalCommCells = commodities
    .map((c) => {
      const ac = s.totals.acresByCommodity[c.id] || 0
      const fl = s.totals.fieldsByCommodity[c.id] || 0
      return `<td class="n"><strong>${ac ? fmtNum(ac, 1) : '—'}</strong>${fl ? `<div class="sub">${fl} fld${fl === 1 ? '' : 's'}</div>` : ''}</td>`
    })
    .join('')

  const detailCards = s.rows
    .map((r) => {
      const landownerHtml = r.landowners.length
        ? r.landowners
            .map(
              (o) =>
                `<div><strong>${esc(o.name || 'Landowner')}</strong>${o.splitOn ? ` · Split ${o.splitPercent > 0 ? `${o.splitPercent}%` : '(percent not set)'}` : ''}${o.phone ? ` · ${esc(o.phone)}` : ''}${o.address ? ` · ${esc(o.address)}` : ''}</div>`,
            )
            .join('')
        : '—'

      const splitHtml = r.splitPayees.length
        ? r.splitPayees.map((line) => `<div>${esc(line)}</div>`).join('')
        : 'None'

      const contractsHtml = r.contracts.length
        ? `<table class="gs-subgrid">
            <thead>
              <tr>
                <th>Commodity</th>
                <th>Contract</th>
                <th>Year</th>
                <th>Date</th>
                <th class="n">Acres</th>
                <th class="n">Fields</th>
                <th>Price</th>
                <th>Payout date(s)</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              ${r.contracts
                .map((c) => {
                  const extras = [
                    c.varieties ? `Varieties: ${c.varieties}` : '',
                    c.crop ? `Crop: ${c.crop}` : '',
                    c.plantedSeason ? `Planted: ${c.plantedSeason}` : '',
                    c.yearPlanted ? `Yr planted: ${c.yearPlanted}` : '',
                    c.contractedTons > 0 ? `Est. tons: ${fmtNum(c.contractedTons, 0)}` : '',
                    c.contractedBushels > 0 ? `Est. bu: ${fmtNum(c.contractedBushels, 0)}` : '',
                    c.scaleNames ? `Scale: ${c.scaleNames}` : '',
                    c.infoPremiumAddon ? 'Info premium' : '',
                    c.landownerSplit !== 'No' ? `Split: ${c.landownerSplit}` : '',
                    c.specialRecitals ? `Notes: ${c.specialRecitals}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  return `<tr>
                    <td>${esc(c.commodityLabel)}</td>
                    <td>${esc(c.name)}</td>
                    <td>${esc(c.harvestYear || '—')}</td>
                    <td>${esc(c.contractDate || '—')}</td>
                    <td class="n">${c.acres ? fmtNum(c.acres, 1) : '—'}</td>
                    <td class="n">${c.fields || '—'}</td>
                    <td>${esc(c.priceSummary)}</td>
                    <td>${esc(c.payoutDates.join(', ') || '—')}</td>
                    <td>${esc(extras || '—')}</td>
                  </tr>`
                })
                .join('')}
            </tbody>
          </table>`
        : '<p class="muted" style="margin:6px 0 0">No contracts on file.</p>'

      return `<section class="gs-card">
        <div class="gs-card-head">
          <div>
            <h2>${esc(r.name)}${r.active ? '' : ' <span class="badge">Inactive</span>'}</h2>
            <div class="sub">${esc(r.fullAddress || 'Address not set')}</div>
          </div>
          <div class="gs-card-stats">
            <span><strong>${fmtNum(r.totalAcres, 1)}</strong> total ac</span>
            <span><strong>${r.totalFields}</strong> field${r.totalFields === 1 ? '' : 's'}</span>
            <span><strong>${r.yearsCount}</strong> yr${r.yearsCount === 1 ? '' : 's'}${r.years.length ? ` (${esc(r.years.join(', '))})` : ''}</span>
            <span>Yield: <strong>${esc(fmtYield(r))}</strong></span>
          </div>
        </div>
        <table class="gs-info">
          <tr>
            <td class="lbl">Contact / Rep</td><td>${esc(r.contactName || '—')}</td>
            <td class="lbl">Contact #</td><td>${esc(r.phone || '—')}</td>
            <td class="lbl">Email</td><td>${esc(r.email || '—')}</td>
          </tr>
          <tr>
            <td class="lbl">Agent</td><td>${esc(r.agent || '—')}</td>
            <td class="lbl">Lien holder</td><td colspan="3">${esc([r.lienHolder, r.lienHolderPhone, r.lienHolderAddress].filter(Boolean).join(' · ') || '—')}</td>
          </tr>
          <tr>
            <td class="lbl">Landowner info</td><td colspan="5">${landownerHtml}</td>
          </tr>
          <tr>
            <td class="lbl">Split payees</td><td colspan="5">${splitHtml}</td>
          </tr>
        </table>
        ${contractsHtml}
      </section>`
    })
    .join('\n')

  const body = `<div class="gs-print-sheet">
    <style>
      .gs-print-sheet { font-family: "Aptos Narrow", "Calibri", Arial, sans-serif; color: #161b18; font-size: 9pt; }
      .gs-head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #1f3d2b; padding-bottom: 8px; margin-bottom: 12px; }
      .gs-head h1 { margin: 0; font-size: 16pt; color: #1f3d2b; }
      .gs-meta { font-size: 9pt; color: #47524a; margin-top: 2px; }
      .gs-kpis { display: flex; gap: 16px; font-size: 9.5pt; }
      .gs-grid, .gs-subgrid, .gs-info { width: 100%; border-collapse: collapse; }
      .gs-grid th, .gs-grid td { border: 1px solid #8a8579; padding: 4px 5px; vertical-align: top; }
      .gs-grid th { background: #1f3d2b; color: #faf7f0; font-weight: 600; text-align: left; }
      .gs-grid th.n, .gs-grid td.n, .gs-subgrid th.n, .gs-subgrid td.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .gs-grid tfoot td { background: #f3efe4; font-weight: 600; }
      .sub { font-size: 7.5pt; color: #556058; font-weight: 400; }
      .muted { color: #6c756e; }
      .gs-card { border: 1px solid #b8b2a3; border-radius: 4px; padding: 8px 10px; margin-top: 12px; break-inside: avoid; page-break-inside: avoid; }
      .gs-card-head { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #d5cfc0; padding-bottom: 5px; margin-bottom: 6px; gap: 12px; flex-wrap: wrap; }
      .gs-card-head h2 { margin: 0; font-size: 11.5pt; color: #1f3d2b; }
      .gs-card-stats { display: flex; gap: 12px; font-size: 8.5pt; flex-wrap: wrap; }
      .gs-info { margin-bottom: 6px; font-size: 8.5pt; }
      .gs-info td { border: 1px solid #d5cfc0; padding: 3px 6px; vertical-align: top; }
      .gs-info td.lbl { background: #f3efe4; font-weight: 600; width: 12%; white-space: nowrap; }
      .gs-subgrid { font-size: 8pt; margin-top: 4px; }
      .gs-subgrid th, .gs-subgrid td { border: 1px solid #c9c2b2; padding: 3px 5px; vertical-align: top; }
      .gs-subgrid th { background: #eef2ee; color: #1f3d2b; text-align: left; font-weight: 600; }
      .badge { font-size: 7.5pt; background: #e8e2d5; color: #47524a; padding: 1px 5px; border-radius: 3px; font-weight: 600; }
      @media print { .gs-card { break-inside: avoid; page-break-inside: avoid; } }
    </style>
    <div class="gs-head">
      <div>
        <h1>Grower Contract Summary</h1>
        <div class="gs-meta">${companyLine ? `${esc(companyLine)} · ` : ''}As of ${esc(s.asOf)}</div>
      </div>
      <div class="gs-kpis">
        <span><strong>${s.totals.growerCount}</strong> grower${s.totals.growerCount === 1 ? '' : 's'}</span>
        <span><strong>${s.totals.contractCount}</strong> contract${s.totals.contractCount === 1 ? '' : 's'}</span>
        <span><strong>${fmtNum(s.totals.totalAcres, 1)}</strong> total acres</span>
        <span><strong>${s.totals.totalFields}</strong> total fields</span>
      </div>
    </div>
    ${
      s.rows.length
        ? `<table class="gs-grid">
            <thead>
              <tr>
                <th>Grower</th>
                <th>Contact #</th>
                <th class="n">Years</th>
                ${commodities.map((c) => `<th class="n">${esc(c.short)}</th>`).join('')}
                <th class="n">Total Acres</th>
                <th class="n">Avg Yield / Acre</th>
              </tr>
            </thead>
            <tbody>${overviewRows}</tbody>
            <tfoot>
              <tr>
                <td colspan="3"><strong>Totals (${s.totals.growerCount} growers)</strong></td>
                ${totalCommCells}
                <td class="n"><strong>${fmtNum(s.totals.totalAcres, 1)}</strong><div class="sub">${s.totals.totalFields} flds</div></td>
                <td class="n">—</td>
              </tr>
            </tfoot>
          </table>
          ${detailCards}`
        : '<p class="muted">No growers found.</p>'
    }
  </div>`

  if (!opts.standalone) return body

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Grower Contract Summary — ${esc(s.asOf)}</title>
  <style>
    @page { size: letter landscape; margin: 0.35in; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 12px; background: #fff; }
    @media print { body { padding: 0; } }
  </style>
</head>
<body>${body}</body>
</html>`
}

function csvCell(value) {
  const text = String(value == null ? '' : value)
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/**
 * RFC-4180 CSV with one row per grower and all summary fields.
 */
function growerSummaryCsv(summary) {
  const s = summary || buildGrowerSummary()
  const commodities = s.commodities || COMMODITIES

  const headers = [
    'Grower Name',
    'Status',
    'Address',
    'City / State / ZIP',
    'Contact / Rep',
    'Contact Number',
    'Email',
    'Agent',
    'Landowner Split',
    'Landowner Split %',
    'Landowner Name',
    'Landowner Address',
    'Landowner Contact Number',
    'All Landowners',
    'Split Payees',
    'Lien Holder',
    'Lien Holder Phone',
    'Lien Holder Address',
    'Years Contracting',
    'Contract Years',
    'Total Contracts',
    'Total Acres Contracted',
    'Total Fields',
    'Avg Bushels / Acre',
    'Avg Pay Tons / Acre',
    'Avg Wet Tons / Acre',
    ...commodities.flatMap((c) => [`${c.short} Acres`, `${c.short} Fields`]),
    'Contract Details',
  ]

  const lines = [headers.map(csvCell).join(',')]
  for (const r of s.rows) {
    const allOwners = r.landowners
      .map((o) => [o.name, o.phone, o.address].filter(Boolean).join(' | '))
      .join('; ')
    const contractText = r.contracts
      .map((c) => `${c.commodityLabel}: ${c.name} (${c.harvestYear || 'n/a'}, ${c.acres} ac, ${c.fields} flds, ${c.priceSummary})`)
      .join('; ')

    const row = [
      r.name,
      r.active ? 'Active' : 'Inactive',
      r.address,
      r.cityStateZip,
      r.contactName,
      r.phone,
      r.email,
      r.agent,
      r.landownerSplit ? 'Yes' : 'No',
      r.landownerSplitPercent || '',
      r.landownerName,
      r.landownerAddress,
      r.landownerPhone,
      allOwners,
      r.splitPayees.join('; '),
      r.lienHolder,
      r.lienHolderPhone,
      r.lienHolderAddress,
      r.yearsCount,
      r.years.join(', '),
      r.contractCount,
      r.totalAcres,
      r.totalFields,
      r.avgBushelsPerAcre == null ? '' : r.avgBushelsPerAcre,
      r.avgPayTonsPerAcre == null ? '' : r.avgPayTonsPerAcre,
      r.avgWetTonsPerAcre == null ? '' : r.avgWetTonsPerAcre,
      ...commodities.flatMap((c) => [r.byCommodity[c.id].acres, r.byCommodity[c.id].fields]),
      contractText,
    ]
    lines.push(row.map(csvCell).join(','))
  }

  return `${lines.join('\r\n')}\r\n`
}

function buildGrowerSummaryFiles(summary) {
  const s = summary || buildGrowerSummary()
  const stamp = s.asOf || M.F.localDay()
  return [
    {
      relativePath: `Grower_Contract_Summary_${stamp}.html`,
      content: growerSummaryHtml(s, { standalone: true }),
    },
    {
      relativePath: `Grower_Contract_Summary_${stamp}.csv`,
      content: growerSummaryCsv(s),
    },
  ]
}

module.exports = {
  buildGrowerSummary,
  formatPayoutDates,
  growerSummaryHtml,
  growerSummaryCsv,
  buildGrowerSummaryFiles,
}
