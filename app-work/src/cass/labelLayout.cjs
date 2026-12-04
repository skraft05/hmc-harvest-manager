/**
 * Which fields a label shows and in what order, per label type, and how each label type is
 * printed (confirm each label in the preview, or print automatically).
 *
 * The four label types: `hmc` (Harvest Day HMC sample label), `dryCorn` (Dry Corn sample
 * label), `track` (Simple Track sample label) and `box` (Simple Track box label). The three
 * sample types use the same fields. The QR code is not a field: it is always the same size,
 * at the lower right, inside the safe margin.
 *
 * A layout is { order: [field keys], hidden: [field keys] }. It is saved in the label settings
 * (`labelLayouts[type]`); a type with nothing saved uses the default, which is the label as it
 * was before the arranger existed.
 */

const SAMPLE_FIELDS = [
  { key: 'company', label: 'Company name' },
  { key: 'sampleId', label: 'Sample ID' },
  { key: 'grower', label: 'Grower' },
  { key: 'commodity', label: 'Commodity' },
  { key: 'moisture', label: 'Moisture' },
  { key: 'testWeight', label: 'Test weight' },
  { key: 'temp', label: 'Temp' },
  { key: 'date', label: 'Date', hiddenByDefault: true },
  { key: 'time', label: 'Time', hiddenByDefault: true },
]

const BOX_FIELDS = [
  { key: 'company', label: 'Company name' },
  { key: 'boxNumber', label: 'Box number (Box N of M)' },
  { key: 'datePacked', label: 'Date packed' },
]

const LABEL_TYPES = {
  hmc: { name: 'Harvest Day HMC sample label', fields: SAMPLE_FIELDS },
  dryCorn: { name: 'Dry Corn sample label', fields: SAMPLE_FIELDS },
  track: { name: 'Simple Track sample label', fields: SAMPLE_FIELDS },
  box: { name: 'Simple Track box label', fields: BOX_FIELDS },
}

const PRINT_MODES = { confirm: 'Confirm each label before printing', automatic: 'Print automatically' }
const DEFAULT_PRINT_MODE = 'confirm'

function fieldsFor(type) {
  return (LABEL_TYPES[type] || LABEL_TYPES.hmc).fields
}

function defaultLayout(type) {
  const fields = fieldsFor(type)
  return { order: fields.map((field) => field.key), hidden: fields.filter((field) => field.hiddenByDefault).map((field) => field.key) }
}

/** A saved layout made safe: every known field once, in the saved order, unknown fields dropped. */
function normalizeLayout(type, saved) {
  const base = defaultLayout(type)
  const known = new Set(base.order)
  const order = []
  const wanted = saved && Array.isArray(saved.order) ? saved.order : []
  for (const key of wanted) {
    if (known.has(key) && !order.includes(key)) order.push(key)
  }
  for (const key of base.order) {
    if (!order.includes(key)) order.push(key)
  }
  const hasSavedHidden = saved && Array.isArray(saved.hidden)
  const hidden = hasSavedHidden ? [...new Set(saved.hidden.filter((key) => known.has(key)))] : base.hidden
  if (!hasSavedHidden) return { order, hidden }
  // A field added later (hidden by default) stays hidden for a layout saved before it existed.
  for (const key of base.hidden) {
    if (!wanted.includes(key) && !hidden.includes(key)) hidden.push(key)
  }
  return { order, hidden }
}

function layoutFor(settings, type) {
  const saved = settings && settings.labelLayouts && typeof settings.labelLayouts === 'object' ? settings.labelLayouts[type] : null
  return normalizeLayout(type, saved)
}

function isDefaultLayout(type, layout) {
  const base = defaultLayout(type)
  const now = normalizeLayout(type, layout)
  return now.order.join('|') === base.order.join('|') && [...now.hidden].sort().join('|') === [...base.hidden].sort().join('|')
}

/** The keys to draw, in order. */
function visibleKeys(type, layout) {
  const now = normalizeLayout(type, layout)
  return now.order.filter((key) => !now.hidden.includes(key))
}

function moveField(type, layout, key, delta) {
  const now = normalizeLayout(type, layout)
  const from = now.order.indexOf(key)
  const to = from + delta
  if (from < 0 || to < 0 || to >= now.order.length) return now
  const order = [...now.order]
  order.splice(from, 1)
  order.splice(to, 0, key)
  return { order, hidden: now.hidden }
}

/** Moves `key` to the place of `target` (drag and drop). */
function moveFieldTo(type, layout, key, target) {
  const now = normalizeLayout(type, layout)
  const from = now.order.indexOf(key)
  const to = now.order.indexOf(target)
  if (from < 0 || to < 0 || from === to) return now
  const order = [...now.order]
  order.splice(from, 1)
  order.splice(to, 0, key)
  return { order, hidden: now.hidden }
}

function setFieldShown(type, layout, key, shown) {
  const now = normalizeLayout(type, layout)
  if (!now.order.includes(key)) return now
  const hidden = shown ? now.hidden.filter((item) => item !== key) : [...new Set([...now.hidden, key])]
  return { order: now.order, hidden }
}

function printModeFor(settings, type) {
  const saved = settings && settings.printModes && typeof settings.printModes === 'object' ? settings.printModes[type] : null
  return saved === 'automatic' ? 'automatic' : DEFAULT_PRINT_MODE
}

/** The settings patch that saves one type's layout (the settings merge is shallow, so the whole map goes). */
function layoutsPatch(settings, type, layout) {
  const saved = settings && settings.labelLayouts && typeof settings.labelLayouts === 'object' ? settings.labelLayouts : {}
  const next = { ...saved }
  if (isDefaultLayout(type, layout)) delete next[type]
  else next[type] = normalizeLayout(type, layout)
  return { labelLayouts: next }
}

function printModesPatch(settings, type, mode) {
  const saved = settings && settings.printModes && typeof settings.printModes === 'object' ? settings.printModes : {}
  return { printModes: { ...saved, [type]: mode === 'automatic' ? 'automatic' : 'confirm' } }
}

module.exports = {
  LABEL_TYPES,
  PRINT_MODES,
  DEFAULT_PRINT_MODE,
  SAMPLE_FIELDS,
  BOX_FIELDS,
  fieldsFor,
  defaultLayout,
  normalizeLayout,
  layoutFor,
  isDefaultLayout,
  visibleKeys,
  moveField,
  moveFieldTo,
  setFieldShown,
  printModeFor,
  layoutsPatch,
  printModesPatch,
}
