/**
 * Sample label settings: the commodity choices and the move from the old names.
 *
 * `migrateLabelSettings` is self-contained on purpose: scripts/patch-main-label-fixes.mjs
 * writes its source text into the main bundle, so the saved-settings loader there runs the
 * very same code the tests run here.
 */

const COMMODITIES = ['High Moisture Corn', 'Dry Corn', 'Corn Silage', 'Alfalfa Haylage', 'Sorghum Silage', 'Small Grains Silage', 'Other']

/** merged = { ...base, ...saved } with the commodity names moved from the old list to the new one. */
function migrateLabelSettings(saved, base) {
  const fresh = ['High Moisture Corn', 'Dry Corn', 'Corn Silage', 'Alfalfa Haylage', 'Sorghum Silage', 'Small Grains Silage', 'Other']
  const renames = {
    'high moisture corn': 'High Moisture Corn',
    'high-moisture corn': 'High Moisture Corn',
    'dry corn': 'Dry Corn',
    'corn silage': 'Corn Silage',
    'alfalfa hay': 'Alfalfa Haylage',
    'alfalfa haylage': 'Alfalfa Haylage',
    'sorghum silage': 'Sorghum Silage',
    wheat: 'Small Grains Silage',
    'small grains silage': 'Small Grains Silage',
    other: 'Other',
  }
  const rename = (value) => {
    const text = String(value == null ? '' : value).trim()
    return renames[text.toLowerCase()] || text
  }
  const own = saved && typeof saved === 'object' ? saved : {}
  const merged = { ...base, ...own }
  const list = Array.isArray(own.commodities) ? own.commodities.map((item) => String(item == null ? '' : item).trim()).filter(Boolean) : null
  const oldDefault = ['high moisture corn', 'corn silage', 'alfalfa hay', 'wheat', 'other']
  if (!list || !list.length) {
    merged.commodities = fresh.slice()
  } else if (list.length === oldDefault.length && list.every((item, index) => item.toLowerCase() === oldDefault[index])) {
    merged.commodities = fresh.slice()
  } else {
    const seen = {}
    merged.commodities = list.map(rename).filter((item) => {
      const key = item.toLowerCase()
      if (seen[key]) return false
      seen[key] = true
      return true
    })
  }
  const wanted = rename(own.defaultCommodity || merged.defaultCommodity)
  merged.defaultCommodity = merged.commodities.includes(wanted) ? wanted : merged.commodities[0]
  return merged
}

module.exports = { COMMODITIES, migrateLabelSettings }
