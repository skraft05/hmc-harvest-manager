import core from './seasonCore.cjs'
import figuring from '../harvest-day/figuring.cjs'

const { localDay } = figuring

const STYLE_ID = 'hmc-season-style'
const CSS = `
.hmc-season-overlay{position:fixed;inset:0;z-index:9000;background:rgba(21,41,29,.55);display:flex;align-items:flex-start;justify-content:center;padding:4vh 16px;overflow:auto}
.hmc-season-panel{background:var(--panel,#faf7f0);color:var(--ink,#1a1f1c);border:1px solid var(--line-strong,#b8b2a3);border-radius:var(--radius-lg,12px);width:min(820px,100%);box-shadow:0 18px 50px rgba(0,0,0,.35);font-family:var(--font-body,sans-serif)}
.hmc-season-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:18px 22px;border-bottom:1px solid var(--line,#d5d0c4)}
.hmc-season-head h2{margin:0;font-family:var(--font-display,serif);font-size:1.4rem}
.hmc-season-tabs{display:flex;gap:6px;padding:12px 22px 0}
.hmc-season-tab{border:1px solid var(--line-strong,#b8b2a3);border-bottom:0;background:var(--paper-2,#e8e2d4);padding:8px 16px;border-radius:8px 8px 0 0;cursor:pointer;font-weight:600;color:inherit}
.hmc-season-tab.is-active{background:#fff}
.hmc-season-body{padding:18px 22px 22px;display:grid;gap:14px}
.hmc-season-body h3{margin:0 0 4px;font-size:1rem}
.hmc-season-muted{color:var(--muted,#6b746c);font-size:.875rem;margin:0}
.hmc-season-card{border:1px solid var(--line,#d5d0c4);border-radius:var(--radius,6px);background:#fff;padding:12px 14px;display:grid;gap:6px}
.hmc-season-row{display:flex;gap:10px;align-items:flex-start}
.hmc-season-row input[type=checkbox]{margin-top:4px;width:18px;height:18px}
.hmc-season-row label{cursor:pointer}
.hmc-season-field{display:grid;gap:4px}
.hmc-season-field input[type=text]{padding:10px 12px;border:1px solid var(--line-strong,#b8b2a3);border-radius:var(--radius,6px);font:inherit}
.hmc-season-actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.hmc-season-actions .spacer{flex:1}
.hmc-season-item{display:grid;gap:8px;border:1px solid var(--line,#d5d0c4);border-radius:var(--radius,6px);background:#fff;padding:12px 14px}
.hmc-season-item header{display:flex;justify-content:space-between;gap:10px;align-items:baseline;flex-wrap:wrap}
.hmc-season-tag{font-size:.75rem;border:1px solid var(--line-strong,#b8b2a3);border-radius:99px;padding:1px 8px;color:var(--ink-soft,#3d463f)}
.hmc-season-owed{max-height:260px;overflow:auto}
.hmc-season-owed table{width:100%;border-collapse:collapse;font-size:.875rem}
.hmc-season-owed th,.hmc-season-owed td{text-align:left;vertical-align:top;padding:5px 8px 5px 0;border-bottom:1px solid var(--line,#d5d0c4)}
.hmc-season-owed .num{text-align:right;white-space:nowrap}
.hmc-season-nav{margin:0;padding:0;list-style:none}
`

let overlay = null
let ctx = null
let view = null

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}

function h(tag, props, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue
    if (key === 'class') node.className = value
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === 'checked' || key === 'disabled' || key === 'value') node[key] = value
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

const desktop = () => (typeof window !== 'undefined' ? window.hmcDesktop : null)
const cassApi = () => (typeof window !== 'undefined' ? window.HmcCass : null)

function liveStates() {
  const hmc = ctx.store ? ctx.store.getState() : {}
  const api = cassApi()
  const cass = api && api.getCass ? api.getCass() : {}
  return { hmc, cass }
}

function adminLocked() {
  const s = ctx.store ? ctx.store.getState() : null
  return !!(s && s.adminPasswordHash && !s.adminUnlocked)
}

const labels = (ids) => ids.map(core.commodityLabel).join(', ')
const dollars = (value) => Number(value || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const dueText = (iso) => {
  const [year, month, day] = String(iso || '').split('-')
  return day ? `${month}/${day}/${year}` : 'No due date'
}

function when(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString()
}

function defaultLabel() {
  const now = new Date()
  const year = now.getFullYear()
  return `Season ${year} - archived ${localDay(now)}`
}

function freshView(tab, commodities) {
  return {
    tab: tab || 'new',
    commodities: new Set(commodities),
    label: defaultLabel(),
    saveCopy: true,
    step: 'choose',
    typed: '',
    busy: false,
    message: null,
    archives: null,
    selected: null,
    restore: null,
    deleteId: null,
  }
}

function render() {
  if (!overlay) return
  const panel = overlay.querySelector('.hmc-season-panel')
  const scrollTop = overlay.scrollTop
  panel.replaceChildren(...build())
  overlay.scrollTop = scrollTop
}

function setView(patch) {
  Object.assign(view, patch)
  render()
}

function close() {
  if (overlay) overlay.remove()
  overlay = null
  view = null
}

async function refreshArchives() {
  const api = desktop()
  if (!api || !api.seasonArchiveList) {
    view.archives = []
    return
  }
  const res = await api.seasonArchiveList()
  view.archives = res && res.ok ? res.archives : []
}

function say(kind, text) {
  view.message = text ? { kind, text } : null
}

function banner() {
  if (!view.message) return null
  return h('div', { class: `banner ${view.message.kind}` }, view.message.text)
}

function applyPlan(plan) {
  // Closing a season can leave a store with no records, which any other save has to ask about.
  const { allowBlank = (change) => change() } = window.HmcRecords || {}
  const change = () => allowBlank(() => savePlan(plan))
  const kept = (cassApi()?.saveRecord || ((run) => { run(); return { ok: true } }))(change)
  if (!kept.ok) throw new Error(kept.message)
  for (const key of plan.removeKeys || []) localStorage.removeItem(key)
  for (const [key, raw] of Object.entries(plan.setExtras || {})) localStorage.setItem(key, raw)
}

function savePlan(plan) {
  const store = ctx.store
  const api = cassApi()
  if (plan.hmcPatch && Object.keys(plan.hmcPatch).length) store.setState(plan.hmcPatch)
  for (const action of plan.hmcActions || []) {
    const fn = store.getState()[action.name]
    if (typeof fn === 'function') fn(action.arg)
  }
  if (plan.cassPatch && api) {
    const patch = plan.cassPatch
    api.updateCass((draft) => Object.assign(draft, JSON.parse(JSON.stringify(patch))))
    api.flushCass()
  }
}

function finishAndReload(text) {
  say('ok', `${text} Reloading…`)
  view.busy = true
  render()
  setTimeout(() => window.location.reload(), 700)
}

/** Work out each chosen commodity's paid and unpaid money. Changes nothing. */
function closeSeasons(commodities) {
  const { hmc, cass } = liveStates()
  const { closedSeasons } = cassApi()
  return Object.fromEntries(commodities.map((commodity) => [commodity, closedSeasons.closeSeason({ commodity, hmc, cass, connection: ctx.connection, calculateLoad: ctx.calculateLoad, label: view.label })]))
}

function snapshot(commodities, seasons, extra) {
  return core.buildArchive({
    commodities,
    seasons,
    ...liveStates(),
    readExtra: (key) => localStorage.getItem(key),
    appVersion: ctx.version || '',
    ...extra,
  })
}

function closePlan(commodities, seasons) {
  return core.planClose({ commodities, seasons, ...liveStates(), blankCass: cassApi().blankState(), closed: cassApi().closedSeasons })
}

function carriedNote(seasons) {
  const count = Object.values(seasons).reduce((n, item) => n + item.summary.count, 0)
  return count ? ` ${plural(count, 'unpaid payment')} stay${count === 1 ? 's' : ''} on the payment screens.` : ''
}

async function archiveAndReset() {
  const api = desktop()
  if (!api || !api.seasonArchiveCreate) {
    say('bad', 'Archiving needs the desktop app. Nothing was cleared.')
    return render()
  }
  const commodities = [...view.commodities]
  setView({ busy: true, message: { kind: 'warn', text: 'Archiving first…' } })
  try {
    const seasons = closeSeasons(commodities)
    const plan = closePlan(commodities, seasons)
    const saved = await api.seasonArchiveCreate(snapshot(commodities, seasons, { label: view.label, kind: 'season' }))
    if (!saved || !saved.ok) throw new Error((saved && saved.message) || 'The archive could not be saved.')
    let exportNote = ''
    if (view.saveCopy && api.seasonArchiveExport) {
      const out = await api.seasonArchiveExport(saved.manifest.id)
      exportNote = out && out.ok ? ` A copy was saved to ${out.path}.` : ' No copy file was saved (you can save one later from Archives).'
    }
    applyPlan(plan)
    if (plan.scrubDisk && api.seasonClearDisk) await api.seasonClearDisk()
    finishAndReload(`Archived "${saved.manifest.label}" and closed ${labels(commodities)}.${carriedNote(seasons)}${exportNote}`)
  } catch (error) {
    view.busy = false
    say('bad', `Nothing was cleared. ${error instanceof Error ? error.message : String(error)}`)
    render()
  }
}

async function deleteWithoutArchive() {
  const api = desktop()
  const commodities = [...view.commodities]
  setView({ busy: true })
  try {
    const seasons = closeSeasons(commodities)
    const plan = closePlan(commodities, seasons)
    applyPlan(plan)
    if (plan.scrubDisk && api && api.seasonClearDisk) await api.seasonClearDisk()
    finishAndReload(`Deleted ${labels(commodities)} without an archive.${carriedNote(seasons)}`)
  } catch (error) {
    view.busy = false
    say('bad', error instanceof Error ? error.message : String(error))
    render()
  }
}

async function restoreArchive() {
  const api = desktop()
  const sel = view.restore
  setView({ busy: true, message: { kind: 'warn', text: 'Backing up current data, then restoring…' } })
  try {
    const read = await api.seasonArchiveRead(sel.id)
    if (!read || !read.ok) throw new Error((read && read.message) || 'Could not read the archive.')
    const commodities = [...sel.commodities]
    const seasons = closeSeasons(commodities)
    const live = liveStates()
    // The backup and the live season are one season, so they keep one id.
    live.cass = { ...live.cass, seasonIds: { ...live.cass.seasonIds, ...Object.fromEntries(commodities.map((id) => [id, seasons[id].season.id])) } }
    const shared = { ...live, blankCass: cassApi().blankState(), closed: cassApi().closedSeasons }
    const replaced = commodities.filter((id) => core.closesLiveSeason(read, id))
    const closing = replaced.length ? core.planClose({ commodities: replaced, seasons, ...shared }) : { hmcPatch: {}, hmcActions: [], cassPatch: {}, removeKeys: [], scrubDisk: false }
    const plan = core.joinPlans(closing, core.planRestore({ ...shared, ...core.afterPlan(closing, live), archive: read, commodities, pricing: sel.pricing }))
    const saved = await api.seasonArchiveCreate(snapshot(commodities, seasons, { label: `Auto-backup before restoring "${read.manifest.label}"`, kind: 'auto-backup' }))
    if (!saved || !saved.ok) throw new Error((saved && saved.message) || 'The safety backup could not be saved. Nothing was restored.')
    applyPlan(plan)
    if (plan.scrubDisk && api.seasonClearDisk) await api.seasonClearDisk()
    finishAndReload(`Restored "${read.manifest.label}". The data it replaced was saved as an auto-backup in Archives.`)
  } catch (error) {
    view.busy = false
    say('bad', error instanceof Error ? error.message : String(error))
    render()
  }
}

function checkbox(id, checked, onChange, title, hint, disabled) {
  return h(
    'div',
    { class: 'hmc-season-row' },
    h('input', { type: 'checkbox', id, checked, disabled, onChange: (e) => onChange(e.target.checked) }),
    h('label', { for: id }, h('strong', {}, title), hint ? h('div', { class: 'hmc-season-muted' }, hint) : null),
  )
}

const ROLES = { grower: 'Grower', landowner: 'Landowner', hauler: 'Hauler', chopper: 'Chopper', packer: 'Packer' }

/** What closing leaves unpaid for one commodity. */
function owedCard(id, { season, summary }) {
  const { count, total, byDate, notFigured, waiting, chopperHolds = [], paidByOlderRecord, markedPaid } = summary
  const cell = (tag, value, extra) => h(tag, extra || {}, value)
  const payee = (payment) => {
    const details = [ROLES[payment.role], payment.lien ? `lien holder ${payment.lien.name}` : '', payment.role === 'landowner' && payment.growerName ? `for ${payment.growerName}` : '']
    return h('td', {}, payment.payeeName, h('div', { class: 'hmc-season-muted' }, details.filter(Boolean).join(', ')))
  }
  const payments = [...season.payments].sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'))
  return h(
    'div',
    { class: 'hmc-season-card', 'data-season-owed': id },
    h('h3', {}, count ? `${core.commodityLabel(id)}: ${plural(count, 'payment')} still unpaid, ${dollars(total)}` : `${core.commodityLabel(id)}: nothing left unpaid`),
    count ? h('p', { class: 'hmc-season-muted' }, `Due ${byDate.map((row) => `${dueText(row.dueDate)} (${row.count}, ${dollars(row.total)})`).join('; ')}. You can still close. These stay on the payout calendar and QuickBooks screens until they are paid, apart from the new season.`) : null,
    count
      ? h(
          'div',
          { class: 'hmc-season-owed' },
          h(
            'table',
            {},
            h('thead', {}, h('tr', {}, cell('th', 'Due'), cell('th', 'Pay to'), cell('th', 'Tickets'), cell('th', 'Amount', { class: 'num' }))),
            h('tbody', {}, ...payments.map((payment) => h('tr', {}, cell('td', dueText(payment.dueDate)), payee(payment), cell('td', payment.tickets.join(', ')), cell('td', dollars(payment.net), { class: 'num' })))),
          ),
        )
      : null,
    notFigured.length ? h('div', { class: 'banner warn' }, `${plural(notFigured.length, 'load')} with no payment figured (no grower, contract or price, or over the contracted bushels): ticket ${notFigured.join(', ')}. Closing takes them off the live screens, so fix them first if they should be paid.`) : null,
    waiting.length ? h('div', { class: 'banner warn' }, `${plural(waiting.length, 'ticket')} still waiting and not counted: ${waiting.join(', ')}. Post them first if they should be paid.`) : null,
    chopperHolds.length ? h('div', { class: 'banner warn', 'data-season-chopper-holds': id }, `Choppers are not payable yet on ${chopperHolds.length === 1 ? 'this field' : `these ${chopperHolds.length} fields`}: ${chopperHolds.map((hold) => `${hold.label} (${hold.message})`).join('; ')}. Closing takes them off the live screens without carrying their chopper pay, so fix them first if they should be paid.`) : null,
    paidByOlderRecord.length ? h('div', { class: 'banner warn' }, `Counted as paid from an older QuickBooks record: ticket ${paidByOlderRecord.join(', ')}. Check these if a ticket number was used again.`) : null,
    markedPaid.count ? h('p', { class: 'hmc-season-muted' }, `Counted as paid because someone marked them paid: ${plural(markedPaid.count, 'load')}, ${dollars(markedPaid.total)}.`) : null,
  )
}

function newSeasonTab(locked) {
  const { hmc, cass } = liveStates()
  const counts = core.liveCounts(hmc, cass)
  const chosen = core.COMMODITIES.map((item) => item.id).filter((id) => view.commodities.has(id))
  const seasons = closeSeasons(chosen)
  const nodes = []

  if (locked) {
    nodes.push(h('div', { class: 'banner warn' }, 'Unlock admin in the sidebar first. Starting a new season or deleting data needs the administrator password.'))
  }
  nodes.push(
    h(
      'p',
      { class: 'hmc-season-muted' },
      'Archive saves a restorable copy in the app, then clears the loads and contracts of the commodities you pick so their next season starts empty. Other commodities, growers, lien holders, haulers, trucks, prices and settings stay as they are.',
    ),
  )

  const all = chosen.length === core.COMMODITIES.length
  nodes.push(
    h(
      'div',
      { class: 'hmc-season-card' },
      h('h3', {}, 'Which commodity is finished'),
      ...core.COMMODITIES.map((item) =>
        checkbox(
          `hmc-season-m-${item.id}`,
          view.commodities.has(item.id),
          (on) => {
            const next = new Set(view.commodities)
            on ? next.add(item.id) : next.delete(item.id)
            setView({ commodities: next })
          },
          item.label,
          `On file now: ${core.describeCounts(counts[item.id])}.`,
          view.busy,
        ),
      ),
      checkbox('hmc-season-all', all, (on) => setView({ commodities: new Set(on ? core.COMMODITIES.map((item) => item.id) : []) }), 'All commodities at once', null, view.busy),
    ),
    ...chosen.map((id) => owedCard(id, seasons[id])),
  )

  const none = !chosen.length
  if (view.step === 'choose') {
    nodes.push(
      h(
        'div',
        { class: 'hmc-season-card' },
        h('label', { class: 'hmc-season-field' }, h('strong', {}, 'Archive name'), h('input', { type: 'text', value: view.label, onInput: (e) => { view.label = e.target.value } })),
        checkbox('hmc-season-copy', view.saveCopy, (on) => setView({ saveCopy: on }), 'Also save a copy file you can keep', 'You will be asked where to save it right after the archive is made.', view.busy),
      ),
    )
    nodes.push(
      h(
        'div',
        { class: 'hmc-season-actions' },
        h('button', { class: 'btn btn-primary', type: 'button', disabled: locked || none || view.busy, onClick: () => setView({ step: 'confirm-archive', message: null }) }, 'Archive and start new season…'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-danger btn-sm', type: 'button', disabled: locked || none || view.busy, onClick: () => setView({ step: 'confirm-delete', typed: '', message: null }) }, 'Delete without archive…'),
      ),
    )
  } else if (view.step === 'confirm-archive') {
    nodes.push(
      h(
        'div',
        { class: 'hmc-season-card' },
        h('h3', {}, 'Confirm: archive, then clear'),
        h('p', { class: 'hmc-season-muted' }, `First "${view.label}" is saved in the app${view.saveCopy ? ' and as a copy file you choose' : ''}. Only after it is saved and verified is this cleared: ${labels(chosen)}.${carriedNote(seasons)} If archiving fails, nothing is cleared.`),
        h(
          'div',
          { class: 'hmc-season-actions' },
          h('button', { class: 'btn btn-primary', type: 'button', disabled: view.busy, onClick: archiveAndReset }, 'Yes, archive and clear now'),
          h('button', { class: 'btn btn-secondary', type: 'button', disabled: view.busy, onClick: () => setView({ step: 'choose' }) }, 'Go back'),
        ),
      ),
    )
  } else if (view.step === 'confirm-delete') {
    const ok = view.typed.trim() === 'DELETE'
    nodes.push(
      h(
        'div',
        { class: 'hmc-season-card', style: 'border-color:var(--bad,#8b3a2a)' },
        h('h3', { style: 'color:var(--bad,#8b3a2a)' }, 'Delete without archive'),
        h('p', { class: 'hmc-season-muted' }, `This permanently deletes the loads and contracts of ${labels(chosen)}. No archive is made and it cannot be undone.${carriedNote(seasons)} The record of what was already paid is kept. Consider "Archive and start new season" instead.`),
        h('label', { class: 'hmc-season-field' }, h('strong', {}, 'Type DELETE to confirm'), h('input', { type: 'text', value: view.typed, autocomplete: 'off', onInput: (e) => { view.typed = e.target.value; const btn = overlay.querySelector('#hmc-season-delete-go'); if (btn) btn.disabled = view.typed.trim() !== 'DELETE' } })),
        h(
          'div',
          { class: 'hmc-season-actions' },
          h('button', { class: 'btn btn-danger-solid', id: 'hmc-season-delete-go', type: 'button', disabled: !ok || view.busy, onClick: deleteWithoutArchive }, 'Permanently delete'),
          h('button', { class: 'btn btn-secondary', type: 'button', disabled: view.busy, onClick: () => setView({ step: 'choose', typed: '' }) }, 'Go back'),
        ),
      ),
    )
  }
  return nodes
}

const OLDER_PARTS = { cass: 'CASS', hmc: 'HMC Harvest', audit: 'Load Audit' }

function archiveSummary(m) {
  if (!m.commodities) return `From an older version: ${(m.modules || []).map((id) => OLDER_PARTS[id] || id).join(', ')}`
  return m.commodities.map((id) => `${core.commodityLabel(id)}: ${core.describeCounts((m.counts || {})[id])}`).join(' | ')
}

function restoreCard(manifest) {
  const sel = view.restore
  const chosen = [...sel.commodities]
  const newPrices = core.pricingDiffers(sel.archive, chosen, liveStates())
  return h(
    'div',
    { class: 'hmc-season-card' },
    h('h3', {}, `Restore "${manifest.label}"`),
    h('p', { class: 'hmc-season-muted' }, 'Restoring replaces the loads and contracts of the commodities you pick. What it replaces is saved first as an auto-backup, and its unpaid payments stay on the payment screens. Payments made since this archive was saved are kept.'),
    ...core.archiveCommodities(sel.archive).map((item) =>
      checkbox(
        `hmc-season-r-${item.id}`,
        sel.commodities.has(item.id),
        (on) => {
          const next = new Set(sel.commodities)
          on ? next.add(item.id) : next.delete(item.id)
          setView({ restore: { ...sel, commodities: next } })
        },
        item.label,
        core.describeCounts(item.counts),
        view.busy,
      ),
    ),
    newPrices
      ? checkbox('hmc-season-r-pricing', sel.pricing, (on) => setView({ restore: { ...sel, pricing: on } }), 'Also bring back the prices and rules from this archive', 'They differ from the ones in use now. Left unticked, the restored loads are figured with the current ones.', view.busy)
      : null,
    h(
      'div',
      { class: 'hmc-season-actions' },
      h('button', { class: 'btn btn-primary', type: 'button', disabled: view.busy || !chosen.length, onClick: restoreArchive }, 'Back up current data, then restore'),
      h('button', { class: 'btn btn-secondary', type: 'button', disabled: view.busy, onClick: () => setView({ restore: null }) }, 'Cancel'),
    ),
  )
}

async function startRestore(manifest) {
  const api = desktop()
  setView({ busy: true, message: null })
  try {
    const read = await api.seasonArchiveRead(manifest.id)
    if (!read || !read.ok) throw new Error((read && read.message) || 'Could not read the archive.')
    const commodities = new Set(core.archiveCommodities(read).map((item) => item.id))
    view.busy = false
    setView({ restore: { id: manifest.id, archive: read, commodities, pricing: Boolean(manifest.cleared?.pgcil) } })
  } catch (error) {
    view.busy = false
    say('bad', error instanceof Error ? error.message : String(error))
    render()
  }
}

async function exportArchive(id) {
  const api = desktop()
  setView({ busy: true })
  try {
    const out = await api.seasonArchiveExport(id)
    view.busy = false
    if (out && out.ok) say('ok', `Saved a copy to ${out.path}.`)
    else if (!out || !out.canceled) say('bad', (out && out.message) || 'Could not save the copy.')
    else say('warn', 'Save cancelled.')
  } catch (error) {
    view.busy = false
    say('bad', error instanceof Error ? error.message : String(error))
  }
  render()
}

async function importArchive() {
  const api = desktop()
  setView({ busy: true })
  try {
    const out = await api.seasonArchiveImport()
    if (out && out.ok) {
      await refreshArchives()
      say('ok', `Imported "${out.manifest.label}".`)
    } else if (out && out.canceled) say('warn', 'Import cancelled.')
    else say('bad', (out && out.message) || 'Could not import that file.')
  } catch (error) {
    say('bad', error instanceof Error ? error.message : String(error))
  }
  view.busy = false
  render()
}

async function deleteArchive(id) {
  const api = desktop()
  setView({ busy: true })
  try {
    const out = await api.seasonArchiveDelete(id)
    if (!out || !out.ok) throw new Error((out && out.message) || 'Could not delete the archive.')
    await refreshArchives()
    view.deleteId = null
    view.typed = ''
    say('ok', 'Archive deleted.')
  } catch (error) {
    say('bad', error instanceof Error ? error.message : String(error))
  }
  view.busy = false
  render()
}

function archivesTab(locked) {
  const nodes = []
  const api = desktop()
  if (!api || !api.seasonArchiveList) {
    return [h('div', { class: 'banner warn' }, 'Archives are stored by the desktop app. Open this in the installed app.')]
  }
  if (view.archives == null) {
    refreshArchives().then(render)
    return [h('p', { class: 'hmc-season-muted' }, 'Loading archives…')]
  }
  if (locked) nodes.push(h('div', { class: 'banner warn' }, 'Unlock admin in the sidebar to restore or delete archives. You can still save copies.'))
  if (view.restore) {
    const m = view.archives.find((a) => a.id === view.restore.id)
    if (m) nodes.push(restoreCard(m))
  }
  nodes.push(
    h(
      'div',
      { class: 'hmc-season-actions' },
      h('span', { class: 'hmc-season-muted' }, `${view.archives.length} archive${view.archives.length === 1 ? '' : 's'} saved in the app.`),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: view.busy || locked, onClick: importArchive }, 'Import archive file…'),
    ),
  )
  if (!view.archives.length) nodes.push(h('p', { class: 'hmc-season-muted' }, 'No archives yet. Use Start new season to make one.'))
  for (const m of view.archives) {
    const confirming = view.deleteId === m.id
    nodes.push(
      h(
        'div',
        { class: 'hmc-season-item' },
        h('header', {}, h('strong', {}, m.label), h('span', { class: 'hmc-season-muted' }, when(m.createdAt))),
        h('div', { class: 'hmc-season-muted' }, archiveSummary(m)),
        h('div', {}, h('span', { class: 'hmc-season-tag' }, m.kind === 'auto-backup' ? 'Auto-backup' : m.kind === 'season' ? 'Season archive' : m.kind || 'Archive'), ' ', h('span', { class: 'hmc-season-muted' }, `${Math.round((m.bytes || 0) / 1024)} KB${m.appVersion ? ` · app ${m.appVersion}` : ''}`)),
        confirming
          ? h(
              'div',
              { class: 'hmc-season-card', style: 'border-color:var(--bad,#8b3a2a)' },
              h('label', { class: 'hmc-season-field' }, h('strong', {}, 'Type DELETE to remove this archive for good'), h('input', { type: 'text', value: view.typed, autocomplete: 'off', onInput: (e) => { view.typed = e.target.value; const btn = overlay.querySelector('#hmc-season-del-archive-go'); if (btn) btn.disabled = view.typed.trim() !== 'DELETE' } })),
              h(
                'div',
                { class: 'hmc-season-actions' },
                h('button', { class: 'btn btn-danger-solid btn-sm', id: 'hmc-season-del-archive-go', type: 'button', disabled: view.typed.trim() !== 'DELETE' || view.busy, onClick: () => deleteArchive(m.id) }, 'Delete archive'),
                h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onClick: () => setView({ deleteId: null, typed: '' }) }, 'Cancel'),
              ),
            )
          : h(
              'div',
              { class: 'hmc-season-actions' },
              h('button', { class: 'btn btn-primary btn-sm', type: 'button', disabled: view.busy || locked, onClick: () => startRestore(m) }, 'Restore…'),
              h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: view.busy, onClick: () => exportArchive(m.id) }, 'Save a copy…'),
              h('span', { class: 'spacer' }),
              h('button', { class: 'btn btn-danger btn-sm', type: 'button', disabled: view.busy || locked, onClick: () => setView({ deleteId: m.id, typed: '', message: null }) }, 'Delete archive…'),
            ),
      ),
    )
  }
  return nodes
}

function build() {
  const locked = adminLocked()
  const tabButton = (id, label) =>
    h('button', { class: `hmc-season-tab${view.tab === id ? ' is-active' : ''}`, type: 'button', disabled: view.busy, onClick: () => setView({ tab: id, message: null, step: 'choose', restore: null, deleteId: null }) }, label)
  return [
    h('div', { class: 'hmc-season-head' }, h('h2', {}, 'Start new season'), h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: view.busy, onClick: close }, 'Close')),
    h('div', { class: 'hmc-season-tabs' }, tabButton('new', 'Archive and reset'), tabButton('archives', 'Past archives')),
    h('div', { class: 'hmc-season-body' }, banner(), ...(view.tab === 'archives' ? archivesTab(locked) : newSeasonTab(locked))),
  ]
}

export function openSeason(context, opts) {
  ctx = context
  ensureStyle()
  if (overlay) overlay.remove()
  const requested = opts && opts.commodity
  const commodities = requested === 'all' ? core.COMMODITIES.map((item) => item.id) : requested ? [requested] : []
  view = freshView(opts && opts.tab, commodities)
  overlay = h('div', { class: 'hmc-season-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Start new season' }, h('div', { class: 'hmc-season-panel' }))
  document.body.appendChild(overlay)
  render()
  // Paid records count for the connected QuickBooks company.
  const api = desktop()
  if (api && api.qboStatus) {
    Promise.resolve(api.qboStatus())
      .then((status) => {
        ctx.connection = status
        render()
      })
      .catch(() => {})
  }
}
