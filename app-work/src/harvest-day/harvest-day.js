/**
 * Harvest Day screen.
 * Pay-ton math matches app-work/electron/silageSettlement.cjs:
 * a refusal keeps the sample, truck and chopping still use pay tons,
 * and the grower amount stays off the check until Override is checked.
 */

const STORAGE_KEY = 'hmc-harvest-day-v1'
const state = {
  lines: [],
  filter: 'all',
  search: '',
  paths: { scalePath: '', labPath: '' },
  rates: { grower: 0, truck: 0, chopping: 0 },
  overrides: {},
  routeMiles: 0,
  programs: {},
}

const rowsEl = document.querySelector('#rows')
const emptyEl = document.querySelector('#empty')
const totalsEl = document.querySelector('#totals')
const fileNote = document.querySelector('#file-note')
const lead = document.querySelector('#lead')
const pgcilSettings = document.querySelector('#pgcil-settings')

const COST_NAMES = ['packing', 'chopping', 'cover', 'inoculant', 'labour']
const COST_LABELS = {
  packing: 'Packing',
  chopping: 'Chopping',
  cover: 'Cover',
  inoculant: 'Inoculant',
  labour: 'Labour',
}

function defaultProgram() {
  const rate = (basis = 'adjusted_ton') => ({ basis, rate: 0, flat: 0 })
  return {
    packing: rate(),
    chopping: rate(),
    trucking: { mode: 'flat_load', flatPerLoad: 0, adjustedTonRate: 0, straightTonRate: 0, perMile: 0 },
    cover: rate(),
    inoculant: rate(),
    labour: rate(),
    fuelSurcharge: { basis: 'none', rate: 0 },
  }
}

function activeProgram() {
  const id = document.querySelector('#profile').value
  if (!state.programs[id]) state.programs[id] = defaultProgram()
  return state.programs[id]
}

function costFromRate(config, line) {
  if (config.basis === 'straight_ton') return Number(line.wetTons || 0) * Number(config.rate || 0)
  if (config.basis === 'acre') return 0
  if (config.basis === 'flat') return Number(config.flat || config.rate || 0)
  return Number(line.payTons || 0) * Number(config.rate || 0)
}

function pgcilFor(line) {
  const p = activeProgram()
  const packing = costFromRate(p.packing, line)
  const chopping = costFromRate(p.chopping, line)
  const cover = costFromRate(p.cover, line)
  const inoculant = costFromRate(p.inoculant, line)
  const labour = costFromRate(p.labour, line)
  const miles = Number(state.routeMiles || 0)
  let trucking = Number(p.trucking.flatPerLoad || 0)
  if (p.trucking.mode === 'adjusted_ton_miles') {
    trucking = Number(line.payTons || 0) * Number(p.trucking.adjustedTonRate || 0) + miles * Number(p.trucking.perMile || 0)
  } else if (p.trucking.mode === 'straight_ton_miles') {
    trucking = Number(line.wetTons || 0) * Number(p.trucking.straightTonRate || 0) + miles * Number(p.trucking.perMile || 0)
  }
  let fuel = 0
  if (p.fuelSurcharge.basis === 'percent_trucking') fuel = trucking * Number(p.fuelSurcharge.rate || 0) / 100
  if (p.fuelSurcharge.basis === 'adjusted_ton') fuel = Number(line.payTons || 0) * Number(p.fuelSurcharge.rate || 0)
  if (p.fuelSurcharge.basis === 'straight_ton') fuel = Number(line.wetTons || 0) * Number(p.fuelSurcharge.rate || 0)
  if (p.fuelSurcharge.basis === 'mile') fuel = miles * Number(p.fuelSurcharge.rate || 0)
  if (p.fuelSurcharge.basis === 'flat') fuel = Number(p.fuelSurcharge.rate || 0)
  return { packing, chopping, trucking, cover, inoculant, labour, fuel, total: packing + chopping + trucking + cover + inoculant + labour + fuel }
}

function money(tons, rate) {
  const price = Number(rate)
  if (tons == null || !Number.isFinite(Number(tons)) || !(price > 0)) return null
  return Math.round(Number(tons) * price * 100) / 100
}

function viewLine(line) {
  const refused = line.contractStatus === 'refused'
  const override = refused && Boolean(state.overrides[line.ticketNumber])
  const includeGrower = line.contractStatus === 'accepted' || override
  const growerAmount = money(line.payTons, state.rates.grower)
  const truckAmount = money(line.payTons, state.rates.truck)
  const choppingAmount = money(line.payTons, state.rates.chopping)
  return {
    ...line,
    override,
    includeGrower,
    growerAmount,
    growerOnCheck: includeGrower ? growerAmount : null,
    growerHeld: includeGrower ? null : growerAmount,
    truckAmount,
    choppingAmount,
  }
}

function formatMoney(value) {
  if (value == null) return '—'
  return value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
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
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function sampleLabel(line) {
  if (!line.sampleId) return '—'
  if (line.gapMinutes != null && line.gapMinutes > 180) {
    const hours = Math.round(line.gapMinutes / 60)
    return `${line.sampleId} (${hours}h away)`
  }
  return line.sampleId
}

function statusLabel(line) {
  if (line.override) return 'Overridden'
  if (line.contractStatus === 'refused') return 'Refused'
  if (line.contractStatus === 'accepted') return 'Accepted'
  if (line.contractStatus === 'unmatched') return 'No sample'
  return 'No moisture'
}

function visibleLines() {
  const query = state.search.trim().toLowerCase()
  return state.lines.map(viewLine).filter((line) => {
    if (query && !String(line.customer).toLowerCase().includes(query)) return false
    if (state.filter === 'refused') return line.contractStatus === 'refused' && !line.override
    if (state.filter === 'overridden') return line.override
    if (state.filter === 'accepted') return line.contractStatus === 'accepted'
    if (state.filter === 'unmatched') return line.contractStatus === 'unmatched'
    return true
  })
}

function sum(lines, pick) {
  return lines.reduce((total, line) => {
    const value = pick(line)
    return value == null ? total : total + value
  }, 0)
}

function renderTotals(lines) {
  const all = state.lines.map(viewLine)
  const refused = all.filter((line) => line.contractStatus === 'refused' && !line.override).length
  const overridden = all.filter((line) => line.override).length
  const cells = [
    ['Loads', String(all.length), ''],
    ['Refused', String(refused), refused ? 'is-bad' : ''],
    ['Overridden', String(overridden), overridden ? 'is-warn' : ''],
    ['Pay tons', formatTons(sum(all, (line) => line.payTons)), ''],
    ['Grower on check', formatMoney(sum(all, (line) => line.growerOnCheck)), 'is-good'],
    ['Truck + chopping', formatMoney(sum(all, (line) => (line.truckAmount || 0) + (line.choppingAmount || 0))), ''],
    ['PGCIL', formatMoney(sum(all, (line) => pgcilFor(line).total)), ''],
  ]
  totalsEl.innerHTML = cells
    .map(
      ([label, value, tone]) =>
        `<div class="result-cell ${tone}"><div class="label">${label}</div><div class="value">${value}</div></div>`,
    )
    .join('')
  const held = sum(all, (line) => line.growerHeld)
  lead.textContent = held > 0
    ? `Grower amount still held off the check: ${formatMoney(held)}. Those loads already adjusted the truck and chopping tons. Check Override to pay the grower too.`
    : 'Scale loads matched to lab samples. Pay tons follow the contract even when moisture is over the cap.'
}

function rateCard(name, config, canUseFlat = true) {
  const choices = [
    ['adjusted_ton', 'Adjusted ton'],
    ['straight_ton', 'Straight ton'],
    ['acre', 'Acre'],
    ...(canUseFlat ? [['flat', 'Flat']] : []),
  ]
  return `<div class="pgcil-card"><h3>${COST_LABELS[name]}</h3>
    <label class="field">Basis<select data-cost="${name}" data-key="basis">${choices.map(([value, label]) => `<option value="${value}" ${config.basis === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <label class="field">${config.basis === 'flat' ? 'Flat $ / load' : '$ / basis'}<input data-cost="${name}" data-key="${config.basis === 'flat' ? 'flat' : 'rate'}" type="number" min="0" step="0.01" value="${config.basis === 'flat' ? config.flat || 0 : config.rate || 0}" /></label>
  </div>`
}

function renderPgcilSettings() {
  const program = activeProgram()
  pgcilSettings.innerHTML = [
    rateCard('packing', program.packing),
    rateCard('chopping', program.chopping, false),
    `<div class="pgcil-card"><h3>Trucking</h3>
      <label class="field">Method<select data-cost="trucking" data-key="mode">
        <option value="flat_load" ${program.trucking.mode === 'flat_load' ? 'selected' : ''}>Flat rate / load</option>
        <option value="adjusted_ton_miles" ${program.trucking.mode === 'adjusted_ton_miles' ? 'selected' : ''}>Adjusted ton + miles</option>
        <option value="straight_ton_miles" ${program.trucking.mode === 'straight_ton_miles' ? 'selected' : ''}>Straight ton + miles</option>
      </select></label>
      ${program.trucking.mode === 'flat_load'
        ? `<label class="field">Flat $ / load<input data-cost="trucking" data-key="flatPerLoad" type="number" min="0" step="0.01" value="${program.trucking.flatPerLoad || 0}" /></label>`
        : `<label class="field">$ / ${program.trucking.mode === 'adjusted_ton_miles' ? 'adjusted ton' : 'straight ton'}<input data-cost="trucking" data-key="${program.trucking.mode === 'adjusted_ton_miles' ? 'adjustedTonRate' : 'straightTonRate'}" type="number" min="0" step="0.01" value="${program.trucking.mode === 'adjusted_ton_miles' ? program.trucking.adjustedTonRate || 0 : program.trucking.straightTonRate || 0}" /></label>
          <label class="field">$ / mile<input data-cost="trucking" data-key="perMile" type="number" min="0" step="0.01" value="${program.trucking.perMile || 0}" /></label>`}
    </div>`,
    rateCard('cover', program.cover),
    rateCard('inoculant', program.inoculant),
    rateCard('labour', program.labour),
    `<div class="pgcil-card"><h3>Fuel surcharge</h3>
      <label class="field">Basis<select data-cost="fuelSurcharge" data-key="basis">
        <option value="none" ${program.fuelSurcharge.basis === 'none' ? 'selected' : ''}>None</option>
        <option value="percent_trucking" ${program.fuelSurcharge.basis === 'percent_trucking' ? 'selected' : ''}>% of trucking</option>
        <option value="adjusted_ton" ${program.fuelSurcharge.basis === 'adjusted_ton' ? 'selected' : ''}>$ / adjusted ton</option>
        <option value="straight_ton" ${program.fuelSurcharge.basis === 'straight_ton' ? 'selected' : ''}>$ / straight ton</option>
        <option value="mile" ${program.fuelSurcharge.basis === 'mile' ? 'selected' : ''}>$ / mile</option>
        <option value="flat" ${program.fuelSurcharge.basis === 'flat' ? 'selected' : ''}>Flat $ / load</option>
      </select></label>
      <label class="field">${program.fuelSurcharge.basis === 'percent_trucking' ? '%' : '$ / basis'}<input data-cost="fuelSurcharge" data-key="rate" type="number" min="0" step="0.01" value="${program.fuelSurcharge.rate || 0}" /></label>
    </div>`,
  ].join('')
}

function render() {
  const lines = visibleLines()
  renderPgcilSettings()
  renderTotals(lines)
  rowsEl.innerHTML = lines
    .map((line) => {
      const rowClass = line.override ? 'is-override' : line.contractStatus === 'refused' ? 'is-refused' : ''
      const flagClass =
        line.override ? 'flag-warn' : line.contractStatus === 'refused' ? 'flag-bad' : line.contractStatus === 'accepted' ? 'flag-good' : 'flag-warn'
      const grower = line.includeGrower
        ? formatMoney(line.growerOnCheck)
        : line.contractStatus === 'refused'
          ? `<span class="held">${line.growerHeld == null ? 'Held' : `${formatMoney(line.growerHeld)} held`}</span>`
          : '—'
      const override = line.contractStatus === 'refused' || line.override
        ? `<label class="override-label"><input type="checkbox" data-ticket="${line.ticketNumber}" ${line.override ? 'checked' : ''} /> Pay grower</label>`
        : '—'
      return `<tr class="${rowClass}">
        <td>${line.ticketNumber}</td>
        <td>${formatWhen(line.arrivedAt, line.arrivedWall)}</td>
        <td>${escapeHtml(line.customer)}</td>
        <td>${formatTons(line.wetTons)}</td>
        <td>${line.moisturePct == null ? '—' : Number(line.moisturePct).toFixed(1) + '%'}</td>
        <td>${formatTons(line.payTons)}</td>
        <td><span class="flag ${flagClass}">${statusLabel(line)}</span></td>
        <td>${override}</td>
        <td>${grower}</td>
        <td>${formatMoney(line.truckAmount)}</td>
        <td>${formatMoney(line.choppingAmount)}</td>
        <td>${formatMoney(pgcilFor(line).total)}</td>
        <td>${escapeHtml(sampleLabel(line))}</td>
      </tr>`
    })
    .join('')
  emptyEl.hidden = lines.length > 0
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function saveLocal() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      rates: state.rates,
      overrides: state.overrides,
      routeMiles: state.routeMiles,
      programs: state.programs,
      profileId: document.querySelector('#profile').value,
    }),
  )
}

function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    if (saved.rates) state.rates = { ...state.rates, ...saved.rates }
    if (saved.overrides) state.overrides = saved.overrides
    if (saved.programs) state.programs = saved.programs
    if (saved.routeMiles != null) state.routeMiles = Number(saved.routeMiles) || 0
    if (saved.profileId) document.querySelector('#profile').value = saved.profileId
  } catch {
    /* keep defaults */
  }
  document.querySelector('#grower-rate').value = state.rates.grower
  document.querySelector('#truck-rate').value = state.rates.truck
  document.querySelector('#chop-rate').value = state.rates.chopping
  document.querySelector('#route-miles').value = state.routeMiles
}

function readRates() {
  state.rates = {
    grower: Number(document.querySelector('#grower-rate').value) || 0,
    truck: Number(document.querySelector('#truck-rate').value) || 0,
    chopping: Number(document.querySelector('#chop-rate').value) || 0,
  }
  saveLocal()
  render()
}

async function loadDemo() {
  if (window.HARVEST_DAY_DEMO) {
    state.lines = window.HARVEST_DAY_DEMO.lines || []
    fileNote.textContent = window.HARVEST_DAY_DEMO.note || 'Badger corn silage download and lab FD64769.'
    render()
    return
  }
  const response = await fetch('./demo-lines.json')
  if (!response.ok) throw new Error('Demo file missing')
  const payload = await response.json()
  state.lines = payload.lines || []
  fileNote.textContent = payload.note || 'Badger corn silage download and lab FD64769.'
  render()
}

async function buildFromPaths(scalePath, labPath) {
  const desktop = window.hmcDesktop
  const built = await desktop.buildHarvestDay({
    scalePath,
    labPath,
    profileId: document.querySelector('#profile').value,
    overrides: state.overrides,
    growerPerTon: state.rates.grower,
    truckPerTon: state.rates.truck,
    choppingPerTon: state.rates.chopping,
  })
  if (!built || !built.ok) {
    fileNote.textContent = built && built.message ? built.message : 'Could not read those files.'
    return
  }
  state.lines = built.lines
  state.paths = { scalePath, labPath }
  fileNote.textContent = `${built.loads} scale loads, ${built.labSamples} lab samples.`
  render()
}

async function reloadFromDesktop() {
  const desktop = window.hmcDesktop
  if (!desktop || !desktop.buildHarvestDay) {
    fileNote.textContent = 'Open this screen from Harvest Manager to pick a new scale workbook and lab CSV.'
    return
  }
  fileNote.textContent = 'Choose the scale workbook, then the lab CSV.'
  const scale = await desktop.pickHarvestFile('scale')
  if (!scale || !scale.ok) return
  const lab = await desktop.pickHarvestFile('lab')
  if (!lab || !lab.ok) return
  await buildFromPaths(scale.path, lab.path)
}

document.querySelector('#filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]')
  if (!button) return
  state.filter = button.dataset.filter
  for (const chip of document.querySelectorAll('#filters .chip')) {
    chip.classList.toggle('is-active', chip === button)
  }
  render()
})

rowsEl.addEventListener('change', (event) => {
  const box = event.target
  if (!box.matches('input[type="checkbox"][data-ticket]')) return
  const ticket = box.dataset.ticket
  if (box.checked) state.overrides[ticket] = true
  else delete state.overrides[ticket]
  saveLocal()
  render()
})

document.querySelector('#search').addEventListener('input', (event) => {
  state.search = event.target.value
  render()
})

for (const id of ['#grower-rate', '#truck-rate', '#chop-rate']) {
  document.querySelector(id).addEventListener('input', readRates)
}

document.querySelector('#route-miles').addEventListener('input', (event) => {
  state.routeMiles = Number(event.target.value) || 0
  saveLocal()
  render()
})

pgcilSettings.addEventListener('input', (event) => {
  const input = event.target
  const cost = input.dataset.cost
  const key = input.dataset.key
  if (!cost || !key) return
  const program = activeProgram()
  program[cost][key] = input.type === 'number' ? Number(input.value) || 0 : input.value
  saveLocal()
  render()
})

pgcilSettings.addEventListener('change', (event) => {
  const input = event.target
  const cost = input.dataset.cost
  const key = input.dataset.key
  if (!cost || !key) return
  const program = activeProgram()
  program[cost][key] = input.type === 'number' ? Number(input.value) || 0 : input.value
  saveLocal()
  render()
})

document.querySelector('#profile').addEventListener('change', () => {
  saveLocal()
  if (state.paths.scalePath && state.paths.labPath) {
    void buildFromPaths(state.paths.scalePath, state.paths.labPath)
  }
})

document.querySelector('#reload').addEventListener('click', () => {
  void reloadFromDesktop()
})

document.querySelector('#clear-overrides').addEventListener('click', () => {
  state.overrides = {}
  saveLocal()
  render()
})

loadLocal()
loadDemo().catch(() => {
  fileNote.textContent = 'No harvest file is loaded yet.'
  render()
})
