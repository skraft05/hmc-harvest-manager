/**
 * A label setup per commodity: which fields, their order, the bottom and right margins and the
 * shift. Arranging one commodity never changes another.
 *
 * Saved in the label settings as `labelCommoditySetups[commodity]`:
 *   { layout?: { order, hidden }, labelSafeMarginIn?, labelBottomMarginIn?, labelOffsetXIn?, labelOffsetYIn? }
 * Anything a commodity has not set comes from the shared default: the per-label-type layout
 * (`labelLayouts[type]`) and the shared margins and shift, which is how every label printed before
 * this existed. So old saved settings keep working, and a commodity with nothing saved starts
 * from the current default.
 *
 * The label stock size and the printer stay shared. Box labels are not commodity based.
 * `effectiveSettings` turns the settings and a commodity into plain label settings, so the page
 * builder, the preview, the fit check, the test label and the calibration label need no change.
 */

const Layout = require('./labelLayout.cjs')
const { COMMODITIES } = require('./labelSettings.cjs')

const PLACEMENT_KEYS = ['labelSafeMarginIn', 'labelBottomMarginIn', 'labelOffsetXIn', 'labelOffsetYIn']
const SAMPLE_TYPES = ['hmc', 'dryCorn', 'track']

function text(value) {
  return String(value == null ? '' : value).trim()
}

function commodityList(settings) {
  const own = settings && Array.isArray(settings.commodities) ? settings.commodities.map(text).filter(Boolean) : []
  return own.length ? own : COMMODITIES.slice()
}

/** The commodity a label belongs to, as it is named in the commodity list; '' when it is none of them. */
function commodityKey(settings, commodity) {
  const name = text(commodity)
  if (!name) return ''
  const list = commodityList(settings)
  const found = list.find((item) => item.toLowerCase() === name.toLowerCase())
  if (found) return found
  const other = list.find((item) => item.toLowerCase() === 'other')
  return other && /^other\b/i.test(name) ? other : ''
}

/** Which commodity a label print is for. Dry Corn labels are always Dry Corn; box labels have none. */
function commodityFor(type, settings, model, explicit) {
  if (type === 'box') return ''
  if (type === 'dryCorn') return commodityKey(settings, 'Dry Corn')
  return commodityKey(settings, explicit != null && explicit !== '' ? explicit : model && model.commodity)
}

function allSetups(settings) {
  const saved = settings && settings.labelCommoditySetups
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
}

function setupFor(settings, commodity) {
  const key = commodityKey(settings, commodity)
  if (!key) return null
  const setup = allSetups(settings)[key]
  return setup && typeof setup === 'object' ? setup : null
}

function hasOwnSetup(settings, commodity) {
  const setup = setupFor(settings, commodity)
  return Boolean(setup && (setup.layout || PLACEMENT_KEYS.some((key) => setup[key] != null)))
}

/** Plain label settings for one commodity and label type. */
function effectiveSettings(settings, commodity, type = 'hmc') {
  const base = settings || {}
  const key = type === 'box' ? '' : commodityKey(base, commodity)
  if (!key) return { ...base, labelCommodity: '' }
  const setup = setupFor(base, key) || {}
  const next = { ...base, labelCommodity: key }
  for (const name of PLACEMENT_KEYS) {
    if (setup[name] != null && Number.isFinite(Number(setup[name]))) next[name] = Number(setup[name])
  }
  if (setup.layout) {
    const layouts = { ...(base.labelLayouts && typeof base.labelLayouts === 'object' ? base.labelLayouts : {}) }
    for (const sample of SAMPLE_TYPES) layouts[sample] = Layout.normalizeLayout(sample, setup.layout)
    next.labelLayouts = layouts
  }
  return next
}

/** What one commodity's label looks like now: its layout and its four position numbers. */
function resolvedSetup(settings, commodity, type = 'hmc') {
  const sampleType = type === 'box' ? 'hmc' : type
  const effective = effectiveSettings(settings, commodity, sampleType)
  const out = { layout: Layout.layoutFor(effective, sampleType) }
  for (const name of PLACEMENT_KEYS) if (effective[name] != null) out[name] = effective[name]
  return out
}

/** The settings patch that changes one commodity's setup (or the shared default when there is no commodity). */
function setupPatch(settings, commodity, patch, type = 'hmc') {
  const key = type === 'box' ? '' : commodityKey(settings, commodity)
  const change = patch || {}
  if (!key) {
    const out = {}
    for (const name of PLACEMENT_KEYS) if (change[name] !== undefined) out[name] = change[name]
    if (change.layout) Object.assign(out, Layout.layoutsPatch(settings, type, change.layout))
    return out
  }
  const setups = { ...allSetups(settings) }
  const current = { ...(setups[key] || {}) }
  for (const name of PLACEMENT_KEYS) if (change[name] !== undefined) current[name] = change[name]
  if (change.layout) current.layout = Layout.normalizeLayout('hmc', change.layout)
  setups[key] = current
  return { labelCommoditySetups: setups }
}

/** Copies another commodity's whole setup (as it looks now) onto one commodity. Only on request. */
function copySetupPatch(settings, from, to) {
  const target = commodityKey(settings, to)
  if (!target) return {}
  const source = resolvedSetup(settings, from || '', 'hmc')
  const setups = { ...allSetups(settings) }
  setups[target] = { ...source, layout: Layout.normalizeLayout('hmc', source.layout) }
  return { labelCommoditySetups: setups }
}

/** Drops one commodity's own setup, so it goes back to the shared default. */
function resetSetupPatch(settings, commodity) {
  const key = commodityKey(settings, commodity)
  const setups = { ...allSetups(settings) }
  if (key) delete setups[key]
  return { labelCommoditySetups: setups }
}

module.exports = {
  PLACEMENT_KEYS,
  commodityList,
  commodityKey,
  commodityFor,
  setupFor,
  hasOwnSetup,
  effectiveSettings,
  resolvedSetup,
  setupPatch,
  copySetupPatch,
  resetSetupPatch,
}
