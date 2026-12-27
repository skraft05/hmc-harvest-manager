/**
 * Which account, item, vendor and customer choices belong to the connected
 * QuickBooks company.
 *
 * QuickBooks numbers its accounts separately in each company, so a choice made
 * in one company means something else in another. The choices saved at the top of
 * `quickbooksOnline`, and the names typed for QuickBooks Desktop, belong to one
 * company (`ownerRealmId`). Every other company keeps its own under
 * `companies[realmId]` and starts empty.
 *
 * Pure functions.
 */
'use strict'

const QbIif = require('./quickbooksIif.cjs')
const QbOnline = require('./quickbooksOnline.cjs')

const ID_AND_NAME = [
  ['bankAccountId', 'bankAccountName', 'accounts'],
  ['apAccountId', 'apAccountName', 'accounts'],
  ['resellPaymentDepositAccountId', 'resellPaymentDepositAccountName', 'accounts'],
  ['resellProductItemId', 'resellProductItemName', 'items'],
  ['resellFreightItemId', 'resellFreightItemName', 'items'],
]

/** The company of the newest payment, leaving out companies that have choices of their own. */
function lastPaidRealm(state) {
  const records = [...Object.values(state.posted), ...Object.values(state.postedInvoices)]
    .filter((record) => record.realmId && !state.companies[record.realmId])
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
  return records[0]?.realmId || ''
}

/**
 * Choices saved before they were kept per company do not say whose they are. One
 * is kept only when this company has that same account or item under the same
 * number and name.
 */
function checkSavedChoices(state, { accounts = [], items = [] }) {
  const lists = { accounts, items }
  const mapping = QbOnline.normalizeMapping(state)
  let dropped = 0
  const isHere = (kind, id, name) => lists[kind].some((row) => String(row.Id) === id && name && [row.FullyQualifiedName, row.Name].includes(name))
  for (const [idKey, nameKey, kind] of ID_AND_NAME) {
    if (!mapping[idKey] || isHere(kind, mapping[idKey], mapping[nameKey])) continue
    dropped += 1
    mapping[idKey] = ''
    mapping[nameKey] = ''
  }
  for (const key of Object.keys(mapping.accounts)) {
    if (!mapping.accounts[key] || isHere('accounts', mapping.accounts[key], mapping.accountNames[key])) continue
    dropped += 1
    mapping.accounts[key] = ''
    mapping.accountNames[key] = ''
  }
  return { mapping, dropped }
}

/**
 * The settings to use while `realmId` is connected: `qboConfig` and `iifConfig`
 * in their usual shape, holding only this company's choices. `isOwner` is true
 * for the company the top-level choices and the Desktop names belong to.
 */
function forCompany(quickbooksOnline, quickbooksIif, realmId, lists = {}) {
  const state = QbOnline.normalizeQbOnlineState(quickbooksOnline)
  const iifConfig = QbIif.normalizeQbIifState(quickbooksIif)
  if (!realmId || state.ownerRealmId === realmId) return { qboConfig: state, iifConfig, isOwner: true }

  if (!state.ownerRealmId && !state.companies[realmId]) {
    const last = lastPaidRealm(state)
    const { mapping, dropped } = checkSavedChoices(state, lists)
    if (last === realmId || (!last && !dropped)) return { qboConfig: { ...state, ...mapping }, iifConfig, isOwner: true }
  }

  const own = state.companies[realmId] || QbOnline.normalizeCompany({})
  const { vendors, customers, ...mapping } = own
  return {
    qboConfig: { ...state, ...mapping },
    iifConfig: { ...QbIif.defaultQbIifState(), vendors, customers },
    isOwner: false,
  }
}

function hasChoices(mapping, iif) {
  const filled = (map) => Object.values(map || {}).some(Boolean)
  return ID_AND_NAME.some(([idKey]) => mapping[idKey]) || filled(mapping.accounts) || filled(mapping.resellCustomerOverrides)
    || Boolean(iif.bankAccount || iif.resellProductItem || iif.resellFreightItem) || filled(iif.accounts) || filled(iif.vendors) || filled(iif.customers)
}

/** Say whose the saved choices are, once that can be told. Returns the same state when nothing changes. */
function claimChoices(quickbooksOnline, quickbooksIif, realmId, lists) {
  if (!realmId || quickbooksOnline?.ownerRealmId) return quickbooksOnline
  const { qboConfig, iifConfig, isOwner } = forCompany(quickbooksOnline, quickbooksIif, realmId, lists)
  return isOwner && hasChoices(qboConfig, iifConfig) ? { ...qboConfig, ownerRealmId: realmId } : quickbooksOnline
}

/** Change the connected company's choices only. `mutate` gets the usual flat shape, plus `vendors` and `customers`. */
function changeChoices(quickbooksOnline, quickbooksIif, realmId, lists, mutate) {
  const { qboConfig, isOwner } = forCompany(quickbooksOnline, quickbooksIif, realmId, lists)
  if (isOwner) {
    const next = structuredClone({ ...qboConfig, ownerRealmId: qboConfig.ownerRealmId || realmId })
    mutate(next)
    return next
  }
  const state = QbOnline.normalizeQbOnlineState(quickbooksOnline)
  const own = structuredClone(state.companies[realmId] || QbOnline.normalizeCompany({}))
  mutate(own)
  return { ...state, companies: { ...state.companies, [realmId]: QbOnline.normalizeCompany(own) } }
}

module.exports = { forCompany, claimChoices, changeChoices }
