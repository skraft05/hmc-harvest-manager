import core from './seasonCore.cjs'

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

function moduleLabel(id) {
  return core.MODULES.find((m) => m.id === id)?.label || id
}

function when(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString()
}

function defaultLabel() {
  const now = new Date()
  const year = now.getFullYear()
  return `Season ${year} - archived ${now.toISOString().slice(0, 10)}`
}

function freshView(tab, modules) {
  return {
    tab: tab || 'new',
    modules: new Set(modules && modules.length ? modules : []),
    cpht: false,
    pgcil: false,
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

function moduleCounts(id, counts) {
  return core.describeCounts(id, counts[id])
}

function applyPlan(plan) {
  // Closing a season can leave a store with no records, which any other save has to ask about.
  const { allowBlank = (change) => change() } = window.HmcRecords || {}
  allowBlank(() => savePlan(plan))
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
  for (const key of plan.removeKeys || []) localStorage.removeItem(key)
  for (const [key, raw] of Object.entries(plan.setExtras || {})) localStorage.setItem(key, raw)
}

function finishAndReload(text) {
  say('ok', `${text} Reloading…`)
  view.busy = true
  render()
  setTimeout(() => window.location.reload(), 700)
}

function snapshot(modules, extra) {
  const { hmc, cass } = liveStates()
  return core.buildArchive({
    modules,
    hmc,
    cass,
    readExtra: (key) => localStorage.getItem(key),
    appVersion: ctx.version || '',
    ...extra,
  })
}

async function archiveAndReset() {
  const api = desktop()
  if (!api || !api.seasonArchiveCreate) {
    say('bad', 'Archiving needs the desktop app. Nothing was cleared.')
    return render()
  }
  const modules = [...view.modules]
  const options = { cpht: view.cpht, pgcil: view.pgcil }
  setView({ busy: true, message: { kind: 'warn', text: 'Archiving first…' } })
  try {
    const { hmc, cass } = liveStates()
    const { manifest, data } = snapshot(modules, { label: view.label, kind: 'season', cleared: options })
    const saved = await api.seasonArchiveCreate({ manifest, data })
    if (!saved || !saved.ok) throw new Error((saved && saved.message) || 'The archive could not be saved.')
    let exportNote = ''
    if (view.saveCopy && api.seasonArchiveExport) {
      const out = await api.seasonArchiveExport(saved.manifest.id)
      exportNote = out && out.ok ? ` A copy was saved to ${out.path}.` : ' No copy file was saved (you can save one later from Archives).'
    }
    const plan = core.planClear({ modules, options, hmc, cass, blankCass: cassApi().blankState() })
    applyPlan(plan)
    if (plan.scrubDisk && api.seasonClearDisk) await api.seasonClearDisk()
    finishAndReload(`Archived "${saved.manifest.label}" and cleared ${modules.map(moduleLabel).join(', ')}.${exportNote}`)
  } catch (error) {
    view.busy = false
    say('bad', `Nothing was cleared. ${error instanceof Error ? error.message : String(error)}`)
    render()
  }
}

async function deleteWithoutArchive() {
  const api = desktop()
  const modules = [...view.modules]
  const options = { cpht: view.cpht, pgcil: view.pgcil }
  setView({ busy: true })
  try {
    const { hmc, cass } = liveStates()
    const plan = core.planClear({ modules, options, hmc, cass, blankCass: cassApi().blankState() })
    applyPlan(plan)
    if (plan.scrubDisk && api && api.seasonClearDisk) await api.seasonClearDisk()
    finishAndReload(`Deleted ${modules.map(moduleLabel).join(', ')} without an archive.`)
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
    const modules = [...sel.modules]
    const backup = snapshot(modules, {
      label: `Auto-backup before restoring "${read.manifest.label}"`,
      kind: 'auto-backup',
    })
    const saved = await api.seasonArchiveCreate(backup)
    if (!saved || !saved.ok) throw new Error((saved && saved.message) || 'The safety backup could not be saved. Nothing was restored.')
    const plan = core.planRestore({
      archive: read,
      selection: { modules, season: sel.season, cpht: sel.cpht, pgcil: sel.pgcil },
      blankCass: cassApi().blankState(),
      cass: liveStates().cass,
    })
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

function newSeasonTab(locked) {
  const { hmc, cass } = liveStates()
  const counts = core.liveCounts(hmc, cass)
  const chosen = [...view.modules]
  const nodes = []

  if (locked) {
    nodes.push(h('div', { class: 'banner warn' }, 'Unlock admin in the sidebar first. Starting a new season or deleting data needs the administrator password.'))
  }
  nodes.push(
    h(
      'p',
      { class: 'hmc-season-muted' },
      'Archive saves a restorable copy in the app, then clears the live data so a new season starts empty. Company profile, passwords, update settings and the GitHub token are never touched.',
    ),
  )

  const all = core.MODULES.every((m) => view.modules.has(m.id))
  nodes.push(
    h(
      'div',
      { class: 'hmc-season-card' },
      h('h3', {}, 'What to clear'),
      checkbox('hmc-season-all', all, (on) => setView({ modules: new Set(on ? core.MODULES.map((m) => m.id) : []) }), 'All modules at once', 'CASS, HMC Harvest and Load Audit together.', view.busy),
      ...core.MODULES.map((m) =>
        checkbox(
          `hmc-season-m-${m.id}`,
          view.modules.has(m.id),
          (on) => {
            const next = new Set(view.modules)
            on ? next.add(m.id) : next.delete(m.id)
            setView({ modules: next })
          },
          m.label,
          `On file now: ${moduleCounts(m.id, counts)}.${m.id === 'audit' ? ' Load Audit is a view of the HMC Harvest loads; clearing it removes the loads but keeps growers and contracts.' : ''}${m.id === 'hmc' ? ' Includes the Load Audit loads.' : ''}`,
          view.busy,
        ),
      ),
    ),
  )
  nodes.push(
    h(
      'div',
      { class: 'hmc-season-card' },
      h('h3', {}, 'Setup that normally carries into the next season'),
      checkbox('hmc-season-cpht', view.cpht, (on) => setView({ cpht: on }), 'Also clear CPHT', `Chopper, packer, trucking companies, trucks, drivers, scales and pits (${counts.cass.cpht + counts.hmc.cpht} on file).`, view.busy),
      checkbox('hmc-season-pgcil', view.pgcil, (on) => setView({ pgcil: on }), 'Also reset PGCIL and pricing rules to defaults', 'PGCIL math, fees, moisture bands, pricing rules and programs.', view.busy),
      h('p', { class: 'hmc-season-muted' }, 'Left unchecked, these stay as they are. The archive always includes them either way.'),
    ),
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
        h('p', { class: 'hmc-season-muted' }, `First "${view.label}" is saved in the app${view.saveCopy ? ' and as a copy file you choose' : ''}. Only after it is saved and verified is this cleared: ${chosen.map(moduleLabel).join(', ')}${view.cpht ? ', CPHT' : ''}${view.pgcil ? ', PGCIL and pricing rules' : ''}. If archiving fails, nothing is cleared.`),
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
        h('p', { class: 'hmc-season-muted' }, `This permanently deletes ${chosen.map(moduleLabel).join(', ')}${view.cpht ? ', CPHT' : ''}${view.pgcil ? ', PGCIL and pricing rules' : ''}. No archive is made and it cannot be undone. Consider "Archive and start new season" instead.`),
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

function archiveSummary(m) {
  return (m.modules || []).map((id) => `${moduleLabel(id)}: ${core.describeCounts(id, (m.counts || {})[id])}`).join(' | ')
}

function restoreCard(manifest) {
  const sel = view.restore
  const parts = core.archiveParts(sel.archive)
  const modules = core.MODULES.filter((m) => (m.id === 'audit' ? parts.audit : parts[m.id]))
  const hasCpht = parts.cpht.cass || parts.cpht.hmc
  const hasPgcil = parts.pgcil.cass || parts.pgcil.hmc
  return h(
    'div',
    { class: 'hmc-season-card' },
    h('h3', {}, `Restore "${manifest.label}"`),
    h('p', { class: 'hmc-season-muted' }, 'Restoring replaces the chosen live data with what is in this archive. The data it replaces is saved first as an auto-backup, so you can undo this from the Archives list.'),
    ...modules.map((m) =>
      checkbox(
        `hmc-season-r-${m.id}`,
        sel.modules.has(m.id),
        (on) => {
          const next = new Set(sel.modules)
          on ? next.add(m.id) : next.delete(m.id)
          setView({ restore: { ...sel, modules: next } })
        },
        m.label,
        core.describeCounts(m.id, (manifest.counts || {})[m.id]),
        view.busy,
      ),
    ),
    checkbox('hmc-season-r-season', sel.season, (on) => setView({ restore: { ...sel, season: on } }), 'Season data', 'Growers, contracts, loads, fields, sales and the rest of the season.', view.busy),
    hasCpht ? checkbox('hmc-season-r-cpht', sel.cpht, (on) => setView({ restore: { ...sel, cpht: on } }), 'CPHT companies, trucks and drivers', null, view.busy) : null,
    hasPgcil ? checkbox('hmc-season-r-pgcil', sel.pgcil, (on) => setView({ restore: { ...sel, pgcil: on } }), 'PGCIL and pricing rules', null, view.busy) : null,
    h(
      'div',
      { class: 'hmc-season-actions' },
      h('button', { class: 'btn btn-primary', type: 'button', disabled: view.busy || !sel.modules.size, onClick: restoreArchive }, 'Back up current data, then restore'),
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
    const parts = core.archiveParts(read)
    const modules = new Set(core.MODULES.filter((m) => (m.id === 'audit' ? parts.audit && !parts.hmc : parts[m.id])).map((m) => m.id))
    const cleared = manifest.cleared || {}
    view.busy = false
    setView({ restore: { id: manifest.id, archive: read, modules, season: true, cpht: !!cleared.cpht, pgcil: !!cleared.pgcil } })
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
  const requested = opts && opts.module
  const modules = requested === 'all' ? core.MODULES.map((m) => m.id) : requested ? [requested] : []
  view = freshView(opts && opts.tab, modules)
  overlay = h('div', { class: 'hmc-season-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Start new season' }, h('div', { class: 'hmc-season-panel' }))
  document.body.appendChild(overlay)
  render()
}
