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
}

const rowsEl = document.querySelector('#rows')
const emptyEl = document.querySelector('#empty')
const totalsEl = document.querySelector('#totals')
const fileNote = document.querySelector('#file-note')
const lead = document.querySelector('#lead')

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

function render() {
  const lines = visibleLines()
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
      profileId: document.querySelector('#profile').value,
    }),
  )
}

function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    if (saved.rates) state.rates = { ...state.rates, ...saved.rates }
    if (saved.overrides) state.overrides = saved.overrides
    if (saved.profileId) document.querySelector('#profile').value = saved.profileId
  } catch {
    /* keep defaults */
  }
  document.querySelector('#grower-rate').value = state.rates.grower
  document.querySelector('#truck-rate').value = state.rates.truck
  document.querySelector('#chop-rate').value = state.rates.chopping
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
