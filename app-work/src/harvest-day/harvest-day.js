/**
 * Harvest Day screen.
 * Packing, cover, inoculant, and labour follow figuring.cjs, the same
 * formulas as the HMC PGCIL screen. These silage commodities do not use
 * electricity, and loader and mill operators stay on the HMC sheet.
 * Plastics, oxygen barrier, and inoculant models are saved once and chosen
 * per commodity. Every matched load is paid.
 */

const F = window.HmcFiguring
const STORAGE_KEY = 'hmc-harvest-day-v2'

const state = {
  baseLoads: [],
  samples: [],
  lines: [],
  filter: 'all',
  search: '',
  paths: { scalePath: '', labPath: '' },
  rates: { grower: 0, truck: 0, chopping: 0 },
  holds: {},
  excluded: {},
  programs: {},
  parts: { covers: [], barriers: [], inoculants: [] },
  fields: [],
  pileScales: [],
  routeNote: '',
}

let idSeq = 1

const rowsEl = document.querySelector('#rows')
const emptyEl = document.querySelector('#empty')
const totalsEl = document.querySelector('#totals')
const fileNote = document.querySelector('#file-note')
const lead = document.querySelector('#lead')
const pgcilSettings = document.querySelector('#pgcil-settings')
const pgcilReadout = document.querySelector('#pgcil-readout')
const pileList = document.querySelector('#pile-list')
const fieldList = document.querySelector('#field-list')
const excludedEl = document.querySelector('#excluded-tests')
const routeNote = document.querySelector('#route-note')

function nextId(prefix) {
  idSeq += 1
  return `${prefix}-${idSeq}`
}

function profileId() {
  return document.querySelector('#profile').value
}

function commodityId() {
  const select = document.querySelector('#pgcil-commodity')
  return select && select.value ? select.value : profileId()
}

function programFor(id) {
  if (!state.programs[id]) {
    state.programs[id] = id === 'hmc' ? F.defaultHmcPgcil() : F.defaultSilageProgram()
  }
  const program = state.programs[id]
  if (!program.labourDetail) program.labourDetail = {}
  program.labourDetail.roles = id === 'hmc' ? F.ensureHmcRoles(program.labourDetail.roles) : F.silageRoles(program.labourDetail.roles)
  return program
}

function pricingProgram() {
  return programFor(commodityId())
}

function harvestProgram() {
  return programFor(profileId())
}

function yearOf(load) {
  const dated = String(load?.arrivedAt || '')
  if (/^\d{4}/.test(dated)) return dated.slice(0, 4)
  return ''
}

function money(tons, rate) {
  const price = Number(rate)
  if (tons == null || !Number.isFinite(Number(tons)) || !(price > 0)) return null
  return Math.round(Number(tons) * price * 100) / 100
}

function formatMoney(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

function formatTons(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })
}

function formatWhen(iso, wall) {
  if (wall) return wall
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function setPath(root, path, value) {
  const parts = path.split('.')
  let cursor = root
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]
    const next = parts[i + 1]
    if (cursor[key] == null) cursor[key] = /^\d+$/.test(next) ? [] : {}
    cursor = cursor[key]
  }
  cursor[parts[parts.length - 1]] = value
}

function readControl(input) {
  if (input.type === 'checkbox') return input.checked
  if (input.dataset.emptyOk && input.value.trim() === '') return ''
  if (input.type === 'number') return Number(input.value) || 0
  return input.value
}

function settleLoad(load, sample, gapMinutes) {
  const matched = Boolean(sample && sample.sampledAt)
  const moisturePct = matched ? sample.moisturePct : null
  const dryMatterPct = matched ? sample.dryMatterPct : null
  const stop = matched
    ? F.moistureStop(profileId(), moisturePct)
    : { status: 'unmatched', overCap: false, maxMoisturePct: F.contractRule(profileId())?.maxMoisturePct ?? null }
  return {
    ticketNumber: load.ticketNumber,
    customer: load.customer,
    arrivedAt: load.arrivedAt,
    arrivedWall: load.arrivedWall || '',
    wetTons: load.wetTons,
    moisturePct,
    dryMatterPct,
    sampleId: matched ? sample.sampleId : null,
    labNumber: matched ? sample.labNumber || '' : '',
    gapMinutes: matched ? gapMinutes : null,
    profileId: profileId(),
    matched,
    contractStatus: matched ? stop.status : 'unmatched',
    overCap: Boolean(stop.overCap),
    maxMoisturePct: stop.maxMoisturePct,
    payTons: matched ? F.payTonsFor(load.wetTons, dryMatterPct, profileId()) : null,
    haulTons: matched ? F.haulTonsFor(load.wetTons, dryMatterPct, profileId()) : null,
  }
}

function rebuild() {
  const tagged = state.samples.some((sample) => sample.customer)
  if (!tagged) {
    state.lines = state.baseLoads.map((load) => ({ ...load }))
    return
  }
  const excluded = Object.keys(state.excluded).filter((id) => state.excluded[id])
  state.lines = F.rematchLoads(state.baseLoads, state.samples, excluded).map((row) =>
    settleLoad(row.load, row.sample, row.gapMinutes),
  )
}

function sheetProgram() {
  const program = F.normalizeProgram(harvestProgram())
  if (program.labourDetail.useActualCampaign) {
    program.campaign = { ...program.campaign, ...F.campaignFromLines(state.lines) }
  }
  return program
}

function presentedLines() {
  const program = sheetProgram()
  const shares = F.acreShares(state.lines, state.fields, yearOf)
  const lines = state.lines.map((line) => {
    const holdGrower = Boolean(state.holds[line.ticketNumber])
    const growerAmount = money(line.payTons, state.rates.grower)
    const includeGrower = line.matched && !holdGrower && growerAmount != null
    const mileage = F.mileageForLoad(line, state.fields, yearOf(line))
    const costs = F.calculateSilagePgcil(
      {
        adjustedTons: line.payTons || 0,
        ...(line.haulTons == null ? {} : { haulTons: line.haulTons, chopTons: line.haulTons }),
        straightTons: line.wetTons || 0,
        acres: shares.get(line.ticketNumber) || 0,
        miles: mileage.miles || 0,
      },
      program,
    )
    return {
      ...line,
      holdGrower,
      includeGrower,
      growerAmount,
      growerOnCheck: includeGrower ? growerAmount : null,
      growerHeld: holdGrower ? growerAmount : null,
      truckAmount: money(line.haulTons ?? line.payTons, state.rates.truck),
      choppingAmount: money(line.haulTons ?? line.payTons, state.rates.chopping),
      miles: mileage.miles,
      mileSource: mileage.source,
      pgcil: costs,
    }
  })
  if (program.chopping.basis === 'acre') {
    const groups = new Map()
    for (const line of lines) {
      const field = F.matchField(state.fields, line.customer, yearOf(line))
      const key = field ? field.id : ''
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(line)
    }
    for (const [key, group] of groups) {
      const field = state.fields.find((item) => item.id === key)
      const target = field ? F.money(F.num(field.acres) * F.num(program.chopping.rate)) : 0
      let running = 0
      group.forEach((line, index) => {
        const amount = index === group.length - 1 ? F.money(target - running) : line.pgcil.chopping
        if (index !== group.length - 1) running += amount
        const delta = F.money(amount - line.pgcil.chopping)
        line.pgcil.chopping = amount
        line.pgcil.total = F.money(line.pgcil.total + delta)
      })
    }
  }
  return lines
}

function sampleLabel(line) {
  if (!line.sampleId) return '—'
  if (line.gapMinutes != null && line.gapMinutes > 180) {
    return `${line.sampleId} (${Math.round(line.gapMinutes / 60)}h away)`
  }
  return line.sampleId
}

function statusLabel(line) {
  if (line.holdGrower && line.overCap) return 'Stop · held'
  if (line.holdGrower) return 'Held'
  if (line.overCap) return 'Stop'
  if (line.contractStatus === 'accepted') return 'Paid'
  if (line.contractStatus === 'unmatched') return 'No sample'
  return 'No moisture'
}

function visibleLines(lines) {
  const query = state.search.trim().toLowerCase()
  return lines.filter((line) => {
    if (query && !String(line.customer).toLowerCase().includes(query)) return false
    if (state.filter === 'refused') return line.overCap
    if (state.filter === 'held') return line.holdGrower
    if (state.filter === 'accepted') return line.contractStatus === 'accepted' && !line.holdGrower
    if (state.filter === 'unmatched') return line.contractStatus === 'unmatched'
    return true
  })
}

function sum(lines, pick) {
  return lines.reduce((total, line) => {
    const value = pick(line)
    return value == null ? total : total + Number(value)
  }, 0)
}

function numInput(path, value, step, extra = '') {
  return `<input data-path="${path}" type="number" min="0" step="${step}" value="${value ?? 0}" ${extra} />`
}

function equipBlock(title, hint, path, eq) {
  const lease = eq.costMode === 'lease'
  const ownedFields = lease
    ? `<label class="field">Lease price $/hour${numInput(`${path}.leasePricePerHour`, eq.leasePricePerHour, '0.01')}</label>`
    : `<label class="field">Purchase price $${numInput(`${path}.purchasePrice`, eq.purchasePrice, '1')}</label>
       <label class="field">Salvage value $${numInput(`${path}.salvageValue`, eq.salvageValue, '1')}</label>
       <label class="field">Expected life (years)${numInput(`${path}.expectedLifeYears`, eq.expectedLifeYears, '0.1')}</label>
       <label class="field">Annual hours of use${numInput(`${path}.annualHoursOfUse`, eq.annualHoursOfUse, '1')}</label>
       <label class="field">Depreciation $/hour<input data-computed="${path}.depreciation" readonly value="${F.depreciationPerHour(eq).toFixed(2)}" /></label>`
  return `<section class="cost-block">
    <h3>${title}</h3>
    <p class="muted hint">${hint} Owned: depreciation $/hr = (purchase − salvage) ÷ (life years × annual hours). Lease: enter lease $/hour. Total $/hr = (capital + maintenance + operating) × how many machines. Operator wages are not included here.</p>
    <div class="equip-grid">
      <label class="field">Equipment label<input data-path="${path}.label" data-kind="text" value="${escapeHtml(eq.label)}" /></label>
      <label class="field">How many machines${numInput(`${path}.unitCount`, eq.unitCount || 1, '1')}</label>
      <label class="field">Cost mode<select data-path="${path}.costMode">
        <option value="owned" ${lease ? '' : 'selected'}>Owned (depreciation)</option>
        <option value="lease" ${lease ? 'selected' : ''}>Lease $/hour</option>
      </select></label>
      ${ownedFields}
      <label class="field">Maintenance $/hour${numInput(`${path}.maintenanceCostPerHour`, eq.maintenanceCostPerHour, '0.01')}</label>
      <label class="field">Operating / fuel $/hour${numInput(`${path}.operatingCostPerHour`, eq.operatingCostPerHour, '0.01')}</label>
      <label class="field">Total $/hour<input data-computed="${path}.perHour" readonly value="${F.equipmentPerHour(eq).toFixed(2)}" /></label>
    </div>
  </section>`
}

function partOptions(kind, selectedId) {
  const listName = kind === 'cover' ? 'covers' : kind === 'barrier' ? 'barriers' : 'inoculants'
  const list = state.parts[listName] || []
  const options = ['<option value="">Custom numbers</option>']
  const sorted = list.slice().sort((left, right) => F.partLabel(kind, left).localeCompare(F.partLabel(kind, right)))
  for (const part of sorted) {
    options.push(
      `<option value="${escapeHtml(part.id)}" ${part.id === selectedId ? 'selected' : ''}>${escapeHtml(F.partLabel(kind, part))}</option>`,
    )
  }
  return options.join('')
}

function partPicker(kind, selectedId) {
  const labels = {
    cover: 'Saved bunker cover',
    barrier: 'Saved oxygen barrier',
    inoculant: 'Saved inoculant',
  }
  return `<div class="part-row">
    <label class="field">${labels[kind]}
      <select data-part-kind="${kind}">${partOptions(kind, selectedId)}</select>
    </label>
    <button class="mini-btn" type="button" data-save-part="${kind}">Save part</button>
  </div>`
}

function rollFields(title, path, roll, kind, selectedId) {
  return `<div>
    <h3>${title}</h3>
    ${partPicker(kind, selectedId)}
    <div class="equip-grid">
      <label class="field">Product / plastic type<input data-path="${path}.productName" data-kind="text" value="${escapeHtml(roll.productName)}" /></label>
      <label class="field">Roll width (ft)${numInput(`${path}.widthFt`, roll.widthFt, '0.1')}</label>
      <label class="field">Roll length (ft)${numInput(`${path}.lengthFt`, roll.lengthFt, '0.1')}</label>
      <label class="field">Cost per roll with shipping $${numInput(`${path}.costPerRollWithShipping`, roll.costPerRollWithShipping, '0.01')}</label>
    </div>
  </div>`
}

function renderSettings() {
  const hmc = commodityId() === 'hmc'
  const program = F.normalizeProgram(pricingProgram(), { keepCrew: hmc })
  const focus = document.activeElement
  const focusPath = focus && focus.dataset ? focus.dataset.path : ''
  const caret = focus && typeof focus.selectionStart === 'number' ? focus.selectionStart : null
  const labour = program.labourDetail
  const inoculant = program.inoculantDetail
  const plastic = program.plasticDetail
  const roles = labour.roles
    .map(
      (role, index) => `<div class="role-row">
        <div class="equip-grid">
          <label class="field">Role<input data-path="labourDetail.roles.${index}.label" data-kind="text" value="${escapeHtml(role.label)}" /></label>
          <label class="field">Headcount${numInput(`labourDetail.roles.${index}.headcount`, role.headcount, '1')}</label>
          <label class="field">Wage $/hour${numInput(`labourDetail.roles.${index}.wagePerHour`, role.wagePerHour, '0.01')}</label>
          <label class="field">Hours adjust<input data-path="labourDetail.roles.${index}.hoursAdjust" type="number" step="0.1" value="${role.hoursAdjust || 0}" /></label>
        </div>
        ${role.custom ? `<button class="mini-btn" type="button" data-remove-role="${index}">Remove position</button>` : ''}
      </div>`,
    )
    .join('')
  const machines = [
    equipBlock(
      'Packing HP — horsepower hour / ton',
      'Packing tractor / packer. Set how many packers.',
      'packingHp',
      program.packingHp,
    ),
  ]
  if (hmc) {
    machines.push(
      equipBlock(
        'Loader',
        'Loader machine cost. Loader operator wages are under labour.',
        'loaderEquipment',
        program.loaderEquipment,
      ),
      equipBlock(
        'Mill',
        'Grinder / roller mill. The mill operator wage is under labour.',
        'grindEquipment',
        program.grindEquipment,
      ),
    )
  }
  const silageBreakouts = hmc
    ? ''
    : `<div class="pgcil-grid">
      <div class="pgcil-card"><h3>Chopping</h3>
        <label class="field">Basis<select data-path="chopping.basis">
          <option value="adjusted_ton" ${program.chopping.basis === 'adjusted_ton' ? 'selected' : ''}>Adjusted ton</option>
          <option value="straight_ton" ${program.chopping.basis === 'straight_ton' ? 'selected' : ''}>Straight ton</option>
          <option value="acre" ${program.chopping.basis === 'acre' ? 'selected' : ''}>Acre</option>
        </select></label>
        <label class="field">$ / ${program.chopping.basis === 'acre' ? 'acre' : program.chopping.basis === 'straight_ton' ? 'straight ton' : 'adjusted ton'}${numInput('chopping.rate', program.chopping.rate, '0.01')}</label>
        <p class="muted hint">Acre uses the field size, split across that field's loads by pay tons.</p>
      </div>
      <div class="pgcil-card"><h3>Trucking</h3>
        <label class="field">Method<select data-path="trucking.mode">
          <option value="flat_load" ${program.trucking.mode === 'flat_load' ? 'selected' : ''}>Flat rate / load</option>
          <option value="adjusted_ton_miles" ${program.trucking.mode === 'adjusted_ton_miles' ? 'selected' : ''}>Adjusted ton + miles</option>
          <option value="straight_ton_miles" ${program.trucking.mode === 'straight_ton_miles' ? 'selected' : ''}>Straight ton + miles</option>
        </select></label>
        ${
          program.trucking.mode === 'flat_load'
            ? `<label class="field">Flat $ / load${numInput('trucking.flatPerLoad', program.trucking.flatPerLoad, '0.01')}</label>`
            : `<label class="field">$ / ${program.trucking.mode === 'adjusted_ton_miles' ? 'adjusted ton' : 'straight ton'}${numInput(program.trucking.mode === 'adjusted_ton_miles' ? 'trucking.adjustedTonRate' : 'trucking.straightTonRate', program.trucking.mode === 'adjusted_ton_miles' ? program.trucking.adjustedTonRate : program.trucking.straightTonRate, '0.01')}</label>
               <label class="field">$ / mile${numInput('trucking.perMile', program.trucking.perMile, '0.01')}</label>`
        }
        <p class="muted hint">Miles are the field entrance to that field's pile scale.</p>
      </div>
      <div class="pgcil-card"><h3>Fuel surcharge</h3>
        <label class="field">Basis<select data-path="fuelSurcharge.basis">
          <option value="none" ${program.fuelSurcharge.basis === 'none' ? 'selected' : ''}>None</option>
          <option value="percent_trucking" ${program.fuelSurcharge.basis === 'percent_trucking' ? 'selected' : ''}>% of trucking</option>
          <option value="adjusted_ton" ${program.fuelSurcharge.basis === 'adjusted_ton' ? 'selected' : ''}>$ / adjusted ton</option>
          <option value="straight_ton" ${program.fuelSurcharge.basis === 'straight_ton' ? 'selected' : ''}>$ / straight ton</option>
          <option value="mile" ${program.fuelSurcharge.basis === 'mile' ? 'selected' : ''}>$ / mile</option>
          <option value="flat" ${program.fuelSurcharge.basis === 'flat' ? 'selected' : ''}>Flat $ / load</option>
        </select></label>
        <label class="field">${program.fuelSurcharge.basis === 'percent_trucking' ? '%' : '$'}${numInput('fuelSurcharge.rate', program.fuelSurcharge.rate, '0.01')}</label>
      </div>
    </div>`
  pgcilSettings.innerHTML = [
    ...machines,
    `<section class="cost-block">
      <h3>Cover</h3>
      <p class="muted hint">Plastic $/ton = roll cost ÷ tons one roll covers. Tons per roll = width × length × bunker density ÷ 2,000. Save a plastic once, then pick it on any commodity.</p>
      ${rollFields('Bunker cover', 'plasticDetail.cover', plastic.cover, 'cover', plastic.coverPartId)}
      <div class="equip-grid">
        <label class="field">Bunker density lb / sq ft${numInput('plasticDetail.densityLbPerSqFt', plastic.densityLbPerSqFt, '1')}</label>
        <label class="field override-label"><input data-path="plasticDetail.oxygenBarrierEnabled" type="checkbox" ${plastic.oxygenBarrierEnabled ? 'checked' : ''} /> Oxygen barrier</label>
      </div>
      ${plastic.oxygenBarrierEnabled ? rollFields('Oxygen barrier', 'plasticDetail.oxygenBarrier', plastic.oxygenBarrier, 'barrier', plastic.barrierPartId) : `<h3>Oxygen barrier</h3>${partPicker('barrier', plastic.barrierPartId)}`}
    </section>`,
    `<section class="cost-block">
      <h3>Inoculant</h3>
      <p class="muted hint">Product $/ton = price per unit ÷ tons covered per unit, doubled when the dose is double. Water is priced per 1,000 gallons. One company can have more than one model. Saving stores the model; the dose on this commodity can be changed after you pick it.</p>
      ${partPicker('inoculant', inoculant.partId)}
      <div class="equip-grid">
        <label class="field">Model<input data-path="inoculantDetail.productName" data-kind="text" value="${escapeHtml(inoculant.productName)}" /></label>
        <label class="field">Company<input data-path="inoculantDetail.company" data-kind="text" value="${escapeHtml(inoculant.company)}" /></label>
        <label class="field">Unit<input data-path="inoculantDetail.unitLabel" data-kind="text" value="${escapeHtml(inoculant.unitLabel)}" /></label>
        <label class="field">Price per unit $${numInput('inoculantDetail.pricePerUnit', inoculant.pricePerUnit, '0.01')}</label>
        <label class="field">Tons covered per unit${numInput('inoculantDetail.tonsCoveredPerUnit', inoculant.tonsCoveredPerUnit, '1')}</label>
        <label class="field">Water gallons per unit${numInput('inoculantDetail.waterGallonsPerUnit', inoculant.waterGallonsPerUnit, '1')}</label>
        <label class="field">Water $ / 1,000 gal${numInput('inoculantDetail.waterPricePer1000Gallons', inoculant.waterPricePer1000Gallons, '0.01')}</label>
        <label class="field">Dose<select data-path="inoculantDetail.doseMode">
          <option value="single" ${inoculant.doseMode === 'double' ? '' : 'selected'}>Single</option>
          <option value="double" ${inoculant.doseMode === 'double' ? 'selected' : ''}>Double</option>
        </select></label>
      </div>
    </section>`,
    `<section class="cost-block">
      <h3>Labour</h3>
      <p class="muted hint">${hmc ? 'Labour $/ton = crew wages ÷ campaign tons. This HMC sheet includes the loader operator and the mill operator. Add any other position used on this commodity.' : 'Labour $/ton = crew wages ÷ campaign tons. Add any other position used on this commodity. Loader operators and mill operators are on the HMC sheet only. With “use this harvest” on, tons are the lab-adjusted pay tons on this sheet, including loads over the moisture cap.'}</p>
      <div class="equip-grid">
        <label class="field">Hours basis<select data-path="labourDetail.hoursBasis">
          <option value="per_day" ${labour.hoursBasis === 'per_day' ? 'selected' : ''}>Hours per day</option>
          <option value="full_campaign" ${labour.hoursBasis === 'full_campaign' ? 'selected' : ''}>Full campaign hours</option>
          <option value="total_estimate" ${labour.hoursBasis === 'total_estimate' ? 'selected' : ''}>Total hours and tons</option>
        </select></label>
        <label class="field">Hours per day${numInput('labourDetail.hoursPerDay', labour.hoursPerDay, '0.5')}</label>
        <label class="field">Campaign hours${numInput('labourDetail.campaignHours', labour.campaignHours, '1')}</label>
        <label class="field">Estimated days${numInput('labourDetail.estimatedCampaignDays', labour.estimatedCampaignDays, '1')}</label>
        <label class="field">Estimated total hours${numInput('labourDetail.estimatedTotalHours', labour.estimatedTotalHours, '1')}</label>
        <label class="field">Estimated total tons${numInput('labourDetail.estimatedTotalTons', labour.estimatedTotalTons, '1')}</label>
        <label class="field override-label"><input data-path="labourDetail.useActualCampaign" type="checkbox" ${labour.useActualCampaign ? 'checked' : ''} /> Use this harvest's tons and days</label>
      </div>
      ${roles}
      <button class="btn btn-secondary add-role" type="button" data-add-role="1">Add position</button>
    </section>`,
    silageBreakouts,
  ].join('')
  const note = document.querySelector('#pgcil-note')
  if (note) {
    note.textContent = hmc
      ? 'HMC pricing keeps the loader and the mill operator. Silage loads below still use the crop selected at the top.'
      : 'Pay tons, including loads over the moisture cap, run through every one of these costs. Loader and mill operators are on the HMC sheet only.'
  }
  if (focusPath) {
    const next = pgcilSettings.querySelector(`[data-path="${CSS.escape(focusPath)}"]`)
    if (next) {
      next.focus()
      if (caret != null && next.setSelectionRange) {
        try { next.setSelectionRange(caret, caret) } catch { /* number inputs */ }
      }
    }
  }
}

function renderReadout() {
  const hmc = commodityId() === 'hmc'
  const program = F.normalizeProgram(pricingProgram(), { keepCrew: hmc })
  const rates = F.calculateHmcPgcil(program)
  const cells = [
    ['Packing', rates.packingPerTon],
  ]
  if (hmc) {
    cells.push(['Loader', rates.loaderPerTon], ['Mill', rates.grindMillPerTon])
  }
  cells.push(
    ['Cover', rates.coveringPerTon],
    ['Inoculant', rates.inoculantPerTon],
    ['Labour', rates.labourPerTon],
  )
  pgcilReadout.innerHTML = cells
    .map(([label, value]) => `<span>${label} ${formatMoney(value)}/ton</span>`)
    .concat([`<span>${rates.periodHours.toFixed(1)} h · ${formatTons(rates.periodTons)} tons</span>`])
    .join('')
}

function pileOptions(selected) {
  const options = ['<option value="">Choose pile scale</option>']
  for (const pile of state.pileScales) {
    options.push(`<option value="${escapeHtml(pile.id)}" ${pile.id === selected ? 'selected' : ''}>${escapeHtml(pile.name || 'Unnamed scale')}</option>`)
  }
  return options.join('')
}

function renderYards() {
  const focus = document.activeElement
  const marker = focus && focus.dataset ? `${focus.dataset.owner || ''}:${focus.dataset.id || ''}:${focus.dataset.key || ''}` : ''
  pileList.innerHTML = `<table class="pile-table"><thead><tr><th>Name</th><th>Yard</th><th>Latitude</th><th>Longitude</th><th></th></tr></thead><tbody>
    ${state.pileScales
      .map(
        (pile) => `<tr>
          <td><input data-owner="pile" data-id="${escapeHtml(pile.id)}" data-key="name" data-kind="text" value="${escapeHtml(pile.name)}" /></td>
          <td><input data-owner="pile" data-id="${escapeHtml(pile.id)}" data-key="yard" data-kind="text" value="${escapeHtml(pile.yard || '')}" /></td>
          <td><input data-owner="pile" data-id="${escapeHtml(pile.id)}" data-key="lat" type="number" step="0.000001" value="${pile.lat ?? ''}" data-empty-ok="1" /></td>
          <td><input data-owner="pile" data-id="${escapeHtml(pile.id)}" data-key="lng" type="number" step="0.000001" value="${pile.lng ?? ''}" data-empty-ok="1" /></td>
          <td><button class="mini-btn" type="button" data-remove-pile="${escapeHtml(pile.id)}">Remove</button></td>
        </tr>`,
      )
      .join('') || '<tr><td colspan="5">No pile scales yet.</td></tr>'}
  </tbody></table>`
  fieldList.innerHTML = `<table class="yard-table"><thead><tr><th>Field</th><th>Acres</th><th>Year</th><th>Entrance lat</th><th>Entrance long</th><th>Pile scale</th><th>Miles</th><th></th></tr></thead><tbody>
    ${state.fields
      .map((field) => {
        const pile = state.pileScales.find((item) => item.id === field.pileScaleId)
        const straight = field.lat != null && field.lng != null && pile && pile.lat != null && pile.lng != null
          ? F.straightLineMiles(field, pile)
          : null
        const road = field.routeMiles == null ? '—' : `${Number(field.routeMiles).toFixed(2)} road`
        const straightNote = straight == null ? '' : `<span class="mile-note">Straight line ${straight.toFixed(2)} mi is not the pay mileage.</span>`
        return `<tr>
          <td><input data-owner="field" data-id="${escapeHtml(field.id)}" data-key="name" data-kind="text" value="${escapeHtml(field.name)}" /></td>
          <td><input data-owner="field" data-id="${escapeHtml(field.id)}" data-key="acres" type="number" min="0" step="0.1" value="${field.acres || 0}" /></td>
          <td><input data-owner="field" data-id="${escapeHtml(field.id)}" data-key="year" data-kind="text" value="${escapeHtml(field.year || '')}" /></td>
          <td><input data-owner="field" data-id="${escapeHtml(field.id)}" data-key="lat" type="number" step="0.000001" value="${field.lat ?? ''}" data-empty-ok="1" /></td>
          <td><input data-owner="field" data-id="${escapeHtml(field.id)}" data-key="lng" type="number" step="0.000001" value="${field.lng ?? ''}" data-empty-ok="1" /></td>
          <td><select data-owner="field" data-id="${escapeHtml(field.id)}" data-key="pileScaleId">${pileOptions(field.pileScaleId)}</select></td>
          <td>${road}${straightNote}<input data-owner="field" data-id="${escapeHtml(field.id)}" data-key="milesManual" type="number" min="0" step="0.01" placeholder="Manual miles" value="${field.milesManual === '' || field.milesManual == null ? '' : field.milesManual}" data-empty-ok="1" /></td>
          <td>
            <button class="mini-btn" type="button" data-route="${escapeHtml(field.id)}">Route</button>
            <button class="mini-btn" type="button" data-remove-field="${escapeHtml(field.id)}">Remove</button>
          </td>
        </tr>`
      })
      .join('') || '<tr><td colspan="8">No fields yet. Add one, or paste this year’s scouting points.</td></tr>'}
  </tbody></table>`
  routeNote.textContent = state.routeNote
  if (marker) {
    const [owner, id, key] = marker.split(':')
    const next = document.querySelector(`[data-owner="${CSS.escape(owner)}"][data-id="${CSS.escape(id)}"][data-key="${CSS.escape(key)}"]`)
    if (next) next.focus()
  }
}

function renderExcluded() {
  const ids = Object.keys(state.excluded).filter((id) => state.excluded[id])
  excludedEl.innerHTML = ids.length
    ? ids
        .map(
          (id) =>
            `<button class="chip" type="button" data-restore="${escapeHtml(id)}">Restore ${escapeHtml(id)}</button>`,
        )
        .join('')
    : '<p class="muted">No tests are set aside.</p>'
}

function renderTable() {
  const all = presentedLines()
  const lines = visibleLines(all)
  renderReadout()
  const overCap = all.filter((line) => line.overCap).length
  const held = all.filter((line) => line.holdGrower).length
  const cells = [
    ['Loads', String(all.length), ''],
    ['Over cap', String(overCap), overCap ? 'is-warn' : ''],
    ['Pay tons', formatTons(sum(all, (line) => line.payTons)), ''],
    ['Grower on check', formatMoney(sum(all, (line) => line.growerOnCheck)), 'is-good'],
    ['Held off check', formatMoney(sum(all, (line) => line.growerHeld)), held ? 'is-warn' : ''],
    ['Truck + chopping', formatMoney(sum(all, (line) => (line.truckAmount || 0) + (line.choppingAmount || 0))), ''],
    ['PGCIL', formatMoney(sum(all, (line) => line.pgcil.total)), ''],
  ]
  totalsEl.innerHTML = cells
    .map(
      ([label, value, tone]) =>
        `<div class="result-cell ${tone}"><div class="label">${label}</div><div class="value">${value}</div></div>`,
    )
    .join('')
  lead.textContent = overCap
    ? `${overCap} loads are over the moisture cap. They stay on the check. The cap is the harvest stop. Hold grower takes only that grower payment off the check.`
    : 'Every matched load is paid from its lab-adjusted tons.'
  rowsEl.innerHTML = lines
    .map((line) => {
      const rowClass = line.holdGrower ? 'is-override' : line.overCap ? 'is-refused' : ''
      const flagClass = line.holdGrower || line.overCap || line.contractStatus !== 'accepted' ? 'flag-warn' : 'flag-good'
      const grower = line.includeGrower
        ? formatMoney(line.growerOnCheck)
        : line.holdGrower
          ? `<span class="held">${line.growerHeld == null ? 'Held' : `${formatMoney(line.growerHeld)} held`}</span>`
          : '—'
      const miles = line.miles == null ? '—' : `${Number(line.miles).toFixed(2)}`
      const drop = line.sampleId
        ? `<button class="drop-btn" type="button" data-drop="${escapeHtml(line.sampleId)}">Drop test</button>`
        : ''
      return `<tr class="${rowClass}">
        <td>${escapeHtml(line.ticketNumber)}</td>
        <td>${escapeHtml(formatWhen(line.arrivedAt, line.arrivedWall))}</td>
        <td>${escapeHtml(line.customer)}</td>
        <td>${formatTons(line.wetTons)}</td>
        <td>${line.moisturePct == null ? '—' : `${Number(line.moisturePct).toFixed(1)}%`}</td>
        <td>${formatTons(line.payTons)}</td>
        <td>${miles}</td>
        <td><span class="flag ${flagClass}">${statusLabel(line)}</span></td>
        <td><label class="override-label"><input type="checkbox" data-hold="${escapeHtml(line.ticketNumber)}" ${line.holdGrower ? 'checked' : ''} /> Hold</label></td>
        <td>${grower}</td>
        <td>${formatMoney(line.truckAmount)}</td>
        <td>${formatMoney(line.choppingAmount)}</td>
        <td>${formatMoney(line.pgcil.total)}</td>
        <td>${escapeHtml(sampleLabel(line))} ${drop}</td>
      </tr>`
    })
    .join('')
  emptyEl.hidden = lines.length > 0
}

function render(parts = {}) {
  if (parts.settings !== false) renderSettings()
  if (parts.yards !== false) renderYards()
  renderExcluded()
  renderTable()
}

function saveLocal() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      rates: state.rates,
      holds: state.holds,
      excluded: state.excluded,
      programs: state.programs,
      parts: state.parts,
      fields: state.fields,
      pileScales: state.pileScales,
      profileId: profileId(),
      pgcilCommodity: commodityId(),
    }),
  )
}

function rememberIds() {
  for (const item of [...state.fields, ...state.pileScales]) {
    const value = Number(String(item.id || '').split('-').pop())
    if (value >= idSeq) idSeq = value + 1
  }
}

function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    if (saved.rates) state.rates = { ...state.rates, ...saved.rates }
    if (saved.holds) state.holds = saved.holds
    if (saved.excluded) state.excluded = saved.excluded
    if (saved.programs) state.programs = saved.programs
    if (saved.parts) state.parts = F.normalizeParts(saved.parts)
    if (Array.isArray(saved.fields)) state.fields = saved.fields
    if (Array.isArray(saved.pileScales)) state.pileScales = saved.pileScales
    if (saved.profileId) document.querySelector('#profile').value = saved.profileId
    const commodity = document.querySelector('#pgcil-commodity')
    if (commodity) {
      const wanted = saved.pgcilCommodity || profileId()
      if ([...commodity.options].some((option) => option.value === wanted)) commodity.value = wanted
    }
  } catch {
    /* keep defaults */
  }
  rememberIds()
  document.querySelector('#grower-rate').value = state.rates.grower
  document.querySelector('#truck-rate').value = state.rates.truck
  document.querySelector('#chop-rate').value = state.rates.chopping
}

function blankField() {
  return {
    id: nextId('field'),
    name: '',
    acres: 0,
    year: String(new Date().getFullYear()),
    lat: null,
    lng: null,
    pileScaleId: state.pileScales[0] ? state.pileScales[0].id : '',
    routeMiles: null,
    milesManual: '',
    active: true,
  }
}

function blankPile() {
  return { id: nextId('pile'), name: '', yard: '', lat: null, lng: null }
}

async function routeOne(field) {
  const pile = state.pileScales.find((item) => item.id === field.pileScaleId)
  if (field.lat == null || field.lng == null || !pile || pile.lat == null || pile.lng == null) {
    state.routeNote = 'Each route needs the field entrance and the pile scale latitude and longitude.'
    return
  }
  const from = { lat: Number(field.lat), lng: Number(field.lng) }
  const to = { lat: Number(pile.lat), lng: Number(pile.lng) }
  try {
    let miles = null
    if (window.hmcDesktop && window.hmcDesktop.routeMiles) {
      const result = await window.hmcDesktop.routeMiles(from, to)
      if (!result || !result.ok) throw new Error((result && result.message) || 'No driving route')
      miles = result.miles
    } else {
      const response = await fetch(F.osrmRouteUrl(from, to))
      if (!response.ok) throw new Error(`Route HTTP ${response.status}`)
      miles = F.milesFromOsrm(await response.json())
      if (miles == null) throw new Error('No driving route')
    }
    field.routeMiles = miles
    field.routeSource = 'route'
    state.routeNote = `${field.name || 'Field'} to ${pile.name || 'pile scale'}: ${miles.toFixed(2)} miles by road.`
  } catch (error) {
    state.routeNote = `Could not calculate the road miles for ${field.name || 'that field'}. Type the mileage. ${error.message || ''}`
  }
}

async function loadDemo() {
  const demo = window.HARVEST_DAY_DEMO
  if (!demo) {
    const response = await fetch('./demo-lines.json')
    if (!response.ok) throw new Error('Demo file missing')
    const payload = await response.json()
    state.baseLoads = payload.lines || []
    state.samples = payload.samples || []
    fileNote.textContent = payload.note || 'Sample corn silage, September 25–29, 2026.'
  } else {
    state.baseLoads = demo.lines || []
    state.samples = demo.samples || []
    fileNote.textContent = demo.note || 'Sample corn silage, September 25–29, 2026.'
  }
  rebuild()
  render()
}

async function buildFromPaths(scalePath, labPath) {
  const built = await window.hmcDesktop.buildHarvestDay({
    scalePath,
    labPath,
    profileId: profileId(),
    holds: state.holds,
    excludedSampleIds: Object.keys(state.excluded).filter((id) => state.excluded[id]),
    growerPerTon: state.rates.grower,
    truckPerTon: state.rates.truck,
    choppingPerTon: state.rates.chopping,
  })
  if (!built || !built.ok) {
    fileNote.textContent = built && built.message ? built.message : 'Could not read those files.'
    return
  }
  const walls = new Map(state.baseLoads.map((load) => [load.ticketNumber, load.arrivedWall]))
  state.baseLoads = (built.loads || built.lines || []).map((load) => ({
    ticketNumber: load.ticketNumber,
    customer: load.customer,
    arrivedAt: load.arrivedAt,
    arrivedWall: walls.get(load.ticketNumber) || load.arrivedWall || '',
    wetTons: load.wetTons != null ? load.wetTons : load.tons,
  }))
  state.samples = built.samples || []
  state.paths = { scalePath, labPath }
  fileNote.textContent = `${built.loads.length || built.lines.length} scale loads, ${state.samples.length} lab samples.`
  rebuild()
  render()
}

function refreshEquipmentReadouts() {
  const hmc = commodityId() === 'hmc'
  const program = F.normalizeProgram(pricingProgram(), { keepCrew: hmc })
  const keys = hmc ? ['packingHp', 'loaderEquipment', 'grindEquipment'] : ['packingHp']
  for (const key of keys) {
    const depreciation = pgcilSettings.querySelector(`[data-computed="${key}.depreciation"]`)
    const perHour = pgcilSettings.querySelector(`[data-computed="${key}.perHour"]`)
    if (depreciation) depreciation.value = F.depreciationPerHour(program[key]).toFixed(2)
    if (perHour) perHour.value = F.equipmentPerHour(program[key]).toFixed(2)
  }
}

let moneyTimer = 0

function scheduleMoney() {
  refreshEquipmentReadouts()
  clearTimeout(moneyTimer)
  moneyTimer = setTimeout(() => render({ settings: false, yards: false }), 60)
}

function onProgramInput(event) {
  const input = event.target
  if (!input.dataset || !input.dataset.path) return
  const structural = input.tagName === 'SELECT' || input.type === 'checkbox'
  setPath(pricingProgram(), input.dataset.path, readControl(input))
  if (/\.unitCount$/.test(input.dataset.path)) {
    const count = Math.max(1, Math.round(Number(readControl(input)) || 1))
    setPath(pricingProgram(), input.dataset.path, count)
    if (document.activeElement !== input) input.value = String(count)
  }
  saveLocal()
  if (structural) {
    clearTimeout(moneyTimer)
    render({ yards: false })
  } else scheduleMoney()
}

document.querySelector('#filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]')
  if (!button) return
  state.filter = button.dataset.filter
  for (const chip of document.querySelectorAll('#filters .chip')) {
    chip.classList.toggle('is-active', chip === button)
  }
  render({ settings: false, yards: false })
})

rowsEl.addEventListener('change', (event) => {
  const box = event.target
  if (!box.matches('input[type="checkbox"][data-hold]')) return
  if (box.checked) state.holds[box.dataset.hold] = true
  else delete state.holds[box.dataset.hold]
  saveLocal()
  render({ settings: false, yards: false })
})

rowsEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-drop]')
  if (!button) return
  state.excluded[button.dataset.drop] = true
  saveLocal()
  rebuild()
  render({ settings: false, yards: false })
})

document.querySelector('#search').addEventListener('input', (event) => {
  state.search = event.target.value
  render({ settings: false, yards: false })
})

function readRates() {
  state.rates = {
    grower: Number(document.querySelector('#grower-rate').value) || 0,
    truck: Number(document.querySelector('#truck-rate').value) || 0,
    chopping: Number(document.querySelector('#chop-rate').value) || 0,
  }
  saveLocal()
  render({ settings: false, yards: false })
}

for (const id of ['#grower-rate', '#truck-rate', '#chop-rate']) {
  document.querySelector(id).addEventListener('input', readRates)
}

function draftForPart(kind) {
  const program = pricingProgram()
  if (kind === 'inoculant') return { ...program.inoculantDetail, id: program.inoculantDetail?.partId || '' }
  if (kind === 'barrier') return { ...program.plasticDetail.oxygenBarrier, id: program.plasticDetail?.barrierPartId || '' }
  return { ...program.plasticDetail.cover, id: program.plasticDetail?.coverPartId || '' }
}

pgcilSettings.addEventListener('input', onProgramInput)
pgcilSettings.addEventListener('change', (event) => {
  const select = event.target.closest('select[data-part-kind]')
  if (!select) {
    onProgramInput(event)
    return
  }
  const kind = select.dataset.partKind
  const program = pricingProgram()
  if (!select.value) F.clearPartLink(program, kind)
  else {
    const part = F.findPart(state.parts, kind, select.value)
    if (part) F.applyPart(program, kind, part)
  }
  saveLocal()
  clearTimeout(moneyTimer)
  render({ yards: false })
})
pgcilSettings.addEventListener('click', (event) => {
  const addRole = event.target.closest('[data-add-role]')
  if (addRole) {
    pricingProgram().labourDetail.roles.push(F.newLabourRole())
    saveLocal()
    clearTimeout(moneyTimer)
    render({ yards: false })
    const labels = pgcilSettings.querySelectorAll('[data-path^="labourDetail.roles"][data-path$=".label"]')
    const last = labels[labels.length - 1]
    if (last) last.focus()
    return
  }
  const removeRole = event.target.closest('[data-remove-role]')
  if (removeRole) {
    const roles = pricingProgram().labourDetail.roles
    const index = Number(removeRole.dataset.removeRole)
    if (roles[index] && roles[index].custom) roles.splice(index, 1)
    saveLocal()
    clearTimeout(moneyTimer)
    render({ yards: false })
    return
  }
  const button = event.target.closest('[data-save-part]')
  if (!button) return
  const kind = button.dataset.savePart
  const saved = F.savePart(state.parts, kind, draftForPart(kind))
  state.parts = saved.parts
  if (saved.part) F.applyPart(pricingProgram(), kind, saved.part)
  saveLocal()
  clearTimeout(moneyTimer)
  render({ yards: false })
})

function yardRecord(owner, id) {
  const list = owner === 'pile' ? state.pileScales : state.fields
  return list.find((item) => item.id === id)
}

document.querySelector('#yards').addEventListener('input', (event) => {
  const input = event.target
  if (!input.dataset || !input.dataset.owner) return
  const record = yardRecord(input.dataset.owner, input.dataset.id)
  if (!record) return
  const value = readControl(input)
  record[input.dataset.key] = value === '' ? (input.dataset.emptyOk ? '' : null) : value
  if (input.dataset.key === 'lat' || input.dataset.key === 'lng') {
    record[input.dataset.key] = input.value.trim() === '' ? null : Number(input.value)
  }
  saveLocal()
  if (input.dataset.key === 'lat' || input.dataset.key === 'lng') render({ settings: false })
  else renderTable()
})

document.querySelector('#yards').addEventListener('change', (event) => {
  const input = event.target
  if (!input.dataset || input.dataset.owner !== 'field' || input.dataset.key !== 'pileScaleId') return
  const field = yardRecord('field', input.dataset.id)
  if (!field) return
  field.pileScaleId = input.value
  field.routeMiles = null
  saveLocal()
  render()
})

document.querySelector('#yards').addEventListener('click', (event) => {
  const route = event.target.closest('[data-route]')
  const removeField = event.target.closest('[data-remove-field]')
  const removePile = event.target.closest('[data-remove-pile]')
  if (route) {
    const field = yardRecord('field', route.dataset.route)
    if (!field) return
    void routeOne(field).then(() => {
      saveLocal()
      render()
    })
    return
  }
  if (removeField) {
    state.fields = state.fields.filter((field) => field.id !== removeField.dataset.removeField)
    saveLocal()
    render()
    return
  }
  if (removePile) {
    state.pileScales = state.pileScales.filter((pile) => pile.id !== removePile.dataset.removePile)
    saveLocal()
    render()
  }
})

document.querySelector('#add-pile').addEventListener('click', () => {
  state.pileScales.push(blankPile())
  saveLocal()
  render()
})

document.querySelector('#add-field').addEventListener('click', () => {
  state.fields.push(blankField())
  saveLocal()
  render()
})

document.querySelector('#route-all').addEventListener('click', async () => {
  for (const field of state.fields) {
    if (field.milesManual !== '' && field.milesManual != null) continue
    await routeOne(field)
  }
  saveLocal()
  render()
})

document.querySelector('#import-scouting').addEventListener('click', () => {
  const rows = F.parseScoutingTable(document.querySelector('#scouting').value)
  if (!rows.length) {
    state.routeNote = 'Paste field, acres, latitude, longitude, and year. A header row is optional.'
    routeNote.textContent = state.routeNote
    return
  }
  for (const row of rows) {
    const pile = state.pileScales.find((item) => row.pileName && F.namesMatch(item.name, row.pileName))
    state.fields.push({
      id: nextId('field'),
      name: row.name,
      acres: row.acres,
      year: row.year || String(new Date().getFullYear()),
      lat: row.lat,
      lng: row.lng,
      pileScaleId: pile ? pile.id : state.pileScales[0] ? state.pileScales[0].id : '',
      routeMiles: null,
      milesManual: '',
      active: true,
    })
  }
  document.querySelector('#scouting').value = ''
  state.routeNote = `Added ${rows.length} field${rows.length === 1 ? '' : 's'} from scouting points.`
  saveLocal()
  render()
})

document.querySelector('#pgcil-commodity').addEventListener('change', () => {
  saveLocal()
  render({ yards: false })
})

document.querySelector('#profile').addEventListener('change', () => {
  const commodity = document.querySelector('#pgcil-commodity')
  if (commodity) commodity.value = profileId()
  saveLocal()
  if (state.paths.scalePath && state.paths.labPath && window.hmcDesktop) {
    void buildFromPaths(state.paths.scalePath, state.paths.labPath)
    return
  }
  rebuild()
  render()
})

document.querySelector('#reload').addEventListener('click', async () => {
  if (!window.hmcDesktop || !window.hmcDesktop.buildHarvestDay) {
    fileNote.textContent = 'Open this screen from Simple Harvest to pick a new scale workbook and lab CSV.'
    return
  }
  fileNote.textContent = 'Choose the scale workbook, then the lab CSV.'
  const scale = await window.hmcDesktop.pickHarvestFile('scale')
  if (!scale || !scale.ok) return
  const lab = await window.hmcDesktop.pickHarvestFile('lab')
  if (!lab || !lab.ok) return
  await buildFromPaths(scale.path, lab.path)
})

document.querySelector('#clear-holds').addEventListener('click', () => {
  state.holds = {}
  saveLocal()
  render({ settings: false, yards: false })
})

excludedEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-restore]')
  if (!button) return
  delete state.excluded[button.dataset.restore]
  saveLocal()
  rebuild()
  render({ settings: false, yards: false })
})

loadLocal()
loadDemo().catch(() => {
  fileNote.textContent = 'No harvest file is loaded yet.'
  render()
})
