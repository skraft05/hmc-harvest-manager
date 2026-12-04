import Layout from './labelLayout.cjs'
import FitLib from './labelFit.cjs'
import LabelPrint from '../../electron/labelPrint.cjs'
import Track from './simpleTrack.cjs'

/**
 * The label preview and field arranger: a window over the app that shows the label exactly as it
 * will print, lets the fields be reordered (drag, or the up and down buttons) and hidden, and says
 * whether it fits on one label. Print is blocked while it does not fit.
 *
 * "Exactly as it will print" means: the same label markup (Track.labelPage / Ship.boxLabelPage),
 * the same page size the print step will use (previewPage), and the same fit routine the print
 * step runs (fitLabelToPage), measured here on the preview frame's own document. The QR code is
 * not a field: it keeps its size and sits at the lower right inside the safe margin.
 *
 * Plain DOM on purpose: the app's React comes from the host, and this window must open from any
 * screen (Harvest Day, Dry Corn, Simple Track) without being mounted in one of them.
 */

const DPI = 96
const STYLE_ID = 'hmc-label-preview-style'
let current = null

const CSS = `
.hmc-lp-overlay{position:fixed;inset:0;z-index:100000;background:rgba(20,24,28,.55);display:flex;align-items:center;justify-content:center;font-family:'DM Sans',Arial,sans-serif;color:#1d2a24}
.hmc-lp-dialog{background:#fff;border-radius:10px;box-shadow:0 18px 60px rgba(0,0,0,.35);max-width:96vw;max-height:94vh;overflow:auto;display:flex;flex-direction:column}
.hmc-lp-head{padding:14px 20px 8px}
.hmc-lp-head h2{margin:0;font-size:18px}
.hmc-lp-sub{margin:4px 0 0;font-size:13px;color:#51615a}
.hmc-lp-body{display:flex;gap:22px;padding:8px 20px 14px;align-items:flex-start;flex-wrap:wrap}
.hmc-lp-stage{display:flex;flex-direction:column;gap:10px}
.hmc-lp-paper{position:relative;background:#fff;box-shadow:0 0 0 1px #9aa8a1,0 6px 18px rgba(0,0,0,.25);overflow:hidden}
.hmc-lp-paper iframe{position:absolute;left:0;top:0;border:0;background:#fff;transform-origin:0 0}
.hmc-lp-guide{position:absolute;pointer-events:none;border-right:1px dashed rgba(190,60,40,.7);border-bottom:1px dashed rgba(190,60,40,.7);box-sizing:border-box}
.hmc-lp-status{font-weight:700;font-size:15px;padding:8px 12px;border-radius:6px}
.hmc-lp-status.ok{background:#e4f4e8;color:#17602d}
.hmc-lp-status.bad{background:#fde6e3;color:#9b1c10}
.hmc-lp-status.wait{background:#eef1f0;color:#51615a}
.hmc-lp-note{font-size:12.5px;color:#7a5200;margin:0}
.hmc-lp-fields{width:300px;max-width:100%}
.hmc-lp-fields h3{margin:0 0 6px;font-size:14px}
.hmc-lp-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.hmc-lp-item{display:flex;align-items:center;gap:6px;border:1px solid #cdd6d1;border-radius:6px;padding:4px 6px;background:#fafcfb}
.hmc-lp-item.off{opacity:.55}
.hmc-lp-item.over{border-color:#2d7a4f;background:#e9f5ee}
.hmc-lp-item.dragging{opacity:.4}
.hmc-lp-handle{cursor:grab;color:#7b8a83;user-select:none;font-size:15px;width:16px;text-align:center}
.hmc-lp-name{flex:1;font-size:14px}
.hmc-lp-item button{border:1px solid #b7c3bd;background:#fff;border-radius:4px;width:26px;height:26px;cursor:pointer;font-size:13px;padding:0}
.hmc-lp-item button:disabled{opacity:.35;cursor:default}
.hmc-lp-fixed{font-size:12.5px;color:#51615a;margin:8px 0 0}
.hmc-lp-foot{display:flex;gap:10px;justify-content:flex-end;align-items:center;padding:12px 20px 16px;border-top:1px solid #e1e7e4;flex-wrap:wrap}
.hmc-lp-foot .grow{flex:1;font-size:12.5px;color:#51615a}
.hmc-lp-btn{border:1px solid #9aa8a1;background:#fff;color:#1d2a24;border-radius:6px;padding:8px 16px;font-size:14px;cursor:pointer;font-family:inherit}
.hmc-lp-btn.primary{background:#1f6b3f;border-color:#1f6b3f;color:#fff;font-weight:700}
.hmc-lp-btn:disabled{opacity:.45;cursor:not-allowed}
.hmc-lp-place{margin:12px 0 0;padding-top:8px;border-top:1px solid #e1e7e4}
.hmc-lp-place h3{margin:0 0 4px;font-size:14px}
.hmc-lp-place p{margin:0 0 6px;font-size:12.5px;color:#51615a}
.hmc-lp-step{display:flex;align-items:center;gap:6px;margin:3px 0;font-size:13px}
.hmc-lp-step .nm{flex:1}
.hmc-lp-step button{border:1px solid #b7c3bd;background:#fff;border-radius:4px;width:28px;height:26px;cursor:pointer;font-size:15px;padding:0}
.hmc-lp-step .val{width:62px;text-align:center;font-variant-numeric:tabular-nums}
.hmc-lp-contents{display:flex;gap:12px;font-size:13px}
`

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}

function el(tag, props, children) {
  const node = document.createElement(tag)
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (key === 'text') node.textContent = value
      else if (key === 'class') node.className = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value)
      else if (value === true) node.setAttribute(key, '')
      else if (value !== false && value != null) node.setAttribute(key, String(value))
    }
  }
  for (const child of children || []) node.appendChild(child)
  return node
}

function fieldName(type, key) {
  if (key === 'qr') return 'QR code'
  if (key === 'label') return 'the label'
  const found = Layout.fieldsFor(type).find((field) => field.key === key)
  return found ? found.label : key
}

/**
 * req: { type, title, settings, layout, pageFor(layout) -> { page, bodyHtml }, onSave(layout),
 *        mode: 'print' | 'arrange', isWindows, contents: [{ id, label, pageFor }] }
 * Resolves { action: 'print' | 'cancel', layout } (or { action: 'cancel', busy: true } when one is already open).
 */
export function showLabelPreview(req) {
  if (current) return Promise.resolve({ action: 'cancel', busy: true })
  ensureStyle()
  const type = req.type
  const arrange = req.mode === 'arrange'
  const contents = req.contents && req.contents.length ? req.contents : [{ id: 'sample', label: 'Sample', pageFor: req.pageFor }]
  let content = contents[0]
  let layout = Layout.normalizeLayout(type, req.layout)
  let savedLayout = layout
  let fit = null
  let drag = ''
  const PLACE_KEYS = ['labelSafeMarginIn', 'labelBottomMarginIn', 'labelOffsetXIn', 'labelOffsetYIn']
  const placeOf = (settings) => {
    const p = Track.placementIn(settings)
    return { labelSafeMarginIn: p.rightIn, labelBottomMarginIn: p.bottomIn, labelOffsetXIn: p.offsetXIn, labelOffsetYIn: p.offsetYIn }
  }
  const startPlace = placeOf(req.settings || {})
  let place = { ...startPlace }
  let savedPlace = { ...startPlace }
  const curSettings = () => ({ ...(req.settings || {}), ...place })
  const samePlace = (a, b) => PLACE_KEYS.every((key) => a[key] === b[key])
  const defaultPlace = placeOf({})
  let measureToken = 0

  return new Promise((resolve) => {
    const active = { close: () => finish({ action: 'cancel' }) }
    current = active
    const overlay = el('div', { class: 'hmc-lp-overlay', 'data-label-preview': type })
    const dialog = el('div', { class: 'hmc-lp-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': req.title || 'Label preview', tabindex: '-1' })
    overlay.appendChild(dialog)

    const heading = el('h2', { text: req.title || 'Label preview' })
    const sub = el('p', { class: 'hmc-lp-sub', 'data-label-size': '1' })
    const commodityText = req.commodity
      ? `Commodity: ${req.commodity}. ${req.ownSetup ? 'This commodity has its own label setup.' : 'Uses the shared default until you save a change here.'} Changes here apply to ${req.commodity} labels only.`
      : type === 'box' ? '' : 'Shared default: used by every commodity that has no label setup of its own.'
    const commodityLine = el('p', { class: 'hmc-lp-sub', 'data-label-commodity': req.commodity || '', text: commodityText })
    const paper = el('div', { class: 'hmc-lp-paper', 'data-label-paper': '1' })
    const frame = el('iframe', { title: 'Label preview', sandbox: 'allow-same-origin', scrolling: 'no', 'data-label-frame': '1' })
    const guide = el('div', { class: 'hmc-lp-guide' })
    paper.appendChild(frame)
    paper.appendChild(guide)
    const status = el('div', { class: 'hmc-lp-status wait', 'data-label-fit': 'checking', role: 'status', text: 'Checking the fit…' })
    const shortNote = el('p', { class: 'hmc-lp-note', 'data-label-shortened': '1' })
    const contentRow = el('div', { class: 'hmc-lp-contents' })
    const list = el('ul', { class: 'hmc-lp-list', 'data-label-fields': '1' })
    const saveNote = el('span', { class: 'grow', 'data-label-saved': '1' })
    const saveButton = el('button', { type: 'button', class: 'hmc-lp-btn', 'data-label-save': '1', text: 'Save arrangement', onClick: save })
    const resetButton = el('button', { type: 'button', class: 'hmc-lp-btn', 'data-label-reset': '1', text: 'Reset to default', onClick: reset })
    const cancelButton = el('button', { type: 'button', class: 'hmc-lp-btn', 'data-label-cancel': '1', text: arrange ? 'Close' : 'Cancel', onClick: () => finish({ action: 'cancel' }) })
    const printButton = el('button', { type: 'button', class: 'hmc-lp-btn primary', 'data-label-print': '1', text: 'Print', onClick: () => finish({ action: 'print', layout, placement: samePlace(place, startPlace) ? null : { ...place } }) })

    const stage = el('div', { class: 'hmc-lp-stage' }, [paper, status, shortNote])
    if (contents.length > 1) {
      contents.forEach((item, index) => {
        const radio = el('input', { type: 'radio', name: 'hmc-lp-content', value: item.id, checked: index === 0, 'data-label-content': item.id, onChange: () => { content = item; render() } })
        contentRow.appendChild(el('label', null, [radio, document.createTextNode(` ${item.label}`)]))
      })
      stage.insertBefore(contentRow, paper)
    }
    const placePanel = el('div', { class: 'hmc-lp-place', 'data-label-place': '1' })
    const fieldsPanel = el('div', { class: 'hmc-lp-fields' }, [
      el('h3', { text: 'Fields on the label' }),
      list,
      el('p', { class: 'hmc-lp-fixed', text: 'The QR code keeps its size and stays at the lower right, inside the margin. The last three lines sit beside it. Drag a field, or use the arrows, to move it. Untick a field to leave it off.' }),
      placePanel,
    ])
    dialog.appendChild(el('div', { class: 'hmc-lp-head' }, commodityText ? [heading, commodityLine, sub] : [heading, sub]))
    dialog.appendChild(el('div', { class: 'hmc-lp-body' }, [stage, fieldsPanel]))
    dialog.appendChild(el('div', { class: 'hmc-lp-foot' }, arrange ? [saveNote, resetButton, saveButton, cancelButton] : [saveNote, resetButton, saveButton, cancelButton, printButton]))

    function finish(result) {
      document.removeEventListener('keydown', onKey, true)
      overlay.remove()
      current = null
      resolve(result)
    }
    function onKey(event) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        finish({ action: 'cancel' })
      }
    }

    function isDirty() {
      return !FlowSame(type, layout, savedLayout) || !samePlace(place, savedPlace)
    }
    function save() {
      if (typeof req.onSave === 'function') req.onSave(layout)
      if (!samePlace(place, savedPlace) && typeof req.onSavePlacement === 'function') req.onSavePlacement({ ...place })
      savedPlace = { ...place }
      savedLayout = layout
      refreshButtons()
      saveNote.textContent = req.commodity ? `Saved for ${req.commodity} labels only.` : 'Arrangement saved. It is used for every label of this type.'
    }
    function reset() {
      layout = Layout.defaultLayout(type)
      place = { ...defaultPlace }
      render()
    }
    function setLayout(next) {
      layout = Layout.normalizeLayout(type, next)
      saveNote.textContent = ''
      render()
    }

    function refreshButtons() {
      saveButton.disabled = !isDirty()
      resetButton.disabled = Layout.isDefaultLayout(type, layout) && samePlace(place, defaultPlace)
      printButton.disabled = !(fit && fit.checked !== false && fit.fits)
      printButton.title = printButton.disabled ? (fit ? 'This label does not fit, so it cannot be printed. Hide a field or move it, then print.' : 'Checking the fit…') : ''
      if (isDirty() && !saveNote.textContent) saveNote.textContent = arrange ? 'Not saved yet.' : 'Printing saves this arrangement. Cancel drops it.'
    }

    function renderList() {
      list.replaceChildren()
      layout.order.forEach((key, index) => {
        const shown = !layout.hidden.includes(key)
        const item = el('li', { class: `hmc-lp-item${shown ? '' : ' off'}`, draggable: 'true', 'data-field-key': key })
        item.addEventListener('dragstart', (event) => {
          drag = key
          item.classList.add('dragging')
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', key)
          }
        })
        item.addEventListener('dragend', () => {
          drag = ''
          item.classList.remove('dragging')
        })
        item.addEventListener('dragover', (event) => {
          event.preventDefault()
          item.classList.add('over')
        })
        item.addEventListener('dragleave', () => item.classList.remove('over'))
        item.addEventListener('drop', (event) => {
          event.preventDefault()
          item.classList.remove('over')
          const from = drag || (event.dataTransfer && event.dataTransfer.getData('text/plain'))
          if (from && from !== key) setLayout(Layout.moveFieldTo(type, layout, from, key))
        })
        const name = fieldName(type, key)
        item.appendChild(el('span', { class: 'hmc-lp-handle', 'aria-hidden': 'true', text: '⠿' }))
        item.appendChild(el('input', { type: 'checkbox', checked: shown, 'aria-label': `Show ${name}`, 'data-field-show': key, onChange: (event) => setLayout(Layout.setFieldShown(type, layout, key, event.target.checked)) }))
        item.appendChild(el('span', { class: 'hmc-lp-name', text: name }))
        item.appendChild(el('button', { type: 'button', 'aria-label': `Move ${name} up`, 'data-field-up': key, disabled: index === 0, text: '↑', onClick: () => setLayout(Layout.moveField(type, layout, key, -1)) }))
        item.appendChild(el('button', { type: 'button', 'aria-label': `Move ${name} down`, 'data-field-down': key, disabled: index === layout.order.length - 1, text: '↓', onClick: () => setLayout(Layout.moveField(type, layout, key, 1)) }))
        list.appendChild(item)
      })
    }

    function nudge(key, delta) {
      const next = Math.round((place[key] + delta) * 100) / 100
      place = placeOf({ ...curSettings(), [key]: next })
      saveNote.textContent = ''
      render()
    }
    function renderPlace() {
      placePanel.replaceChildren()
      placePanel.appendChild(el('h3', { text: 'Position on the label' }))
      placePanel.appendChild(el('p', { text: 'If the printer cuts off an edge, raise the bottom margin or shift the label. This preview and the print use the same numbers.' }))
      const rows = [
        ['labelBottomMarginIn', 'Bottom margin (QR sits above it)'],
        ['labelSafeMarginIn', 'Right margin'],
        ['labelOffsetXIn', 'Shift right (+) or left (−)'],
        ['labelOffsetYIn', 'Shift down (+) or up (−)'],
      ]
      for (const [key, name] of rows) {
        const value = place[key]
        placePanel.appendChild(el('div', { class: 'hmc-lp-step', 'data-place-row': key }, [
          el('span', { class: 'nm', text: name }),
          el('button', { type: 'button', 'aria-label': `${name}: less`, 'data-place-minus': key, onClick: () => nudge(key, -0.05), text: '−' }),
          el('span', { class: 'val', 'data-place-value': key, text: `${value.toFixed(2)} in` }),
          el('button', { type: 'button', 'aria-label': `${name}: more`, 'data-place-plus': key, onClick: () => nudge(key, 0.05), text: '+' }),
        ]))
      }
    }

    function render() {
      renderList()
      renderPlace()
      fit = null
      status.className = 'hmc-lp-status wait'
      status.setAttribute('data-label-fit', 'checking')
      status.textContent = 'Checking the fit…'
      shortNote.textContent = ''
      const { page } = content.pageFor(layout, curSettings())
      const sized = LabelPrint.previewPage(page.html, page.widthIn, page.heightIn, Boolean(req.isWindows))
      const zoom = Math.max(1, Math.min(2, (Math.min(window.innerWidth || 1100, 1100) - 400) / (sized.widthIn * DPI)))
      const widthPx = sized.widthIn * DPI
      const heightPx = sized.heightIn * DPI
      paper.style.width = `${widthPx * zoom}px`
      paper.style.height = `${heightPx * zoom}px`
      frame.style.width = `${widthPx}px`
      frame.style.height = `${heightPx}px`
      frame.style.transform = `scale(${zoom})`
      const here = Track.placementIn(curSettings())
      guide.style.right = '0'
      guide.style.bottom = '0'
      guide.style.width = `${widthPx * zoom - here.rightIn * DPI * zoom}px`
      guide.style.height = `${heightPx * zoom - here.bottomIn * DPI * zoom}px`
      guide.style.left = '0'
      guide.style.top = '0'
      sub.textContent = `Exactly what will print: ${page.widthIn} x ${page.heightIn} in label${sized.media ? `, sent to the printer as ${sized.media}` : ''}. Dashed line: the right and bottom margins; the QR code sits inside it.`
      refreshButtons()
      const token = (measureToken += 1)
      frame.onload = () => {
        window.setTimeout(() => {
          if (token !== measureToken || !frame.contentDocument) return
          measure(frame.contentDocument)
        }, 0)
      }
      frame.srcdoc = sized.html
    }

    function measure(doc) {
      const result = FitLib.fitLabelToPage(FitLib.MIN_SCALE, doc)
      fit = result
      if (!result.checked) {
        status.className = 'hmc-lp-status bad'
        status.setAttribute('data-label-fit', 'unknown')
        status.textContent = 'Could not check the label.'
        fit = { checked: false, fits: false }
      } else if (result.fits) {
        status.className = 'hmc-lp-status ok'
        status.setAttribute('data-label-fit', 'fits')
        status.textContent = result.scale < 1 ? `Fits on one label (shrunk to ${Math.round(result.scale * 100)}% to fit)` : 'Fits on one label'
      } else {
        const count = result.cutOff.length
        status.className = 'hmc-lp-status bad'
        status.setAttribute('data-label-fit', 'no')
        status.textContent = `Does not fit: ${count} field${count === 1 ? '' : 's'} cut off (${result.cutOff.map((key) => fieldName(type, key)).join(', ')})`
      }
      shortNote.textContent = result.shortened && result.shortened.length ? `Long text is shortened with … : ${result.shortened.map((key) => fieldName(type, key)).join(', ')}.` : ''
      refreshButtons()
    }

    document.addEventListener('keydown', onKey, true)
    document.body.appendChild(overlay)
    render()
    dialog.focus()
  })
}

function FlowSame(type, a, b) {
  const left = Layout.normalizeLayout(type, a)
  const right = Layout.normalizeLayout(type, b)
  return left.order.join('|') === right.order.join('|') && [...left.hidden].sort().join('|') === [...right.hidden].sort().join('|')
}

/** Closes an open preview as cancelled (used when the app is torn down). */
export function closeLabelPreview() {
  if (current) current.close()
}
