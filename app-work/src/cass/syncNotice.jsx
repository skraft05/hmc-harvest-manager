import { h, R } from './react.js'
import { getSyncStatus, subscribeSync } from './recordSync.js'

const SHOWN = 4

const SETTINGS = {
  'hmc:dairy_settings': 'High Moisture Corn settings',
  'hmc:resell_settings': 'Resell settings',
  'hmc:company_profile': 'Company details',
  'hmc:carf_purchaser': 'Purchaser details',
  'hmc:label_settings_shared': 'Label settings',
  'hmc:shared_extras': 'Company settings',
  'cass:programs': 'PGCIL settings',
  'cass:pricing': 'Silage pricing',
  'cass:home_location': 'Home location',
  'cass:rfv': 'RFV pricing',
  'pay:settings': 'QuickBooks settings',
}

const PAUSED = {
  seat_revoked: 'This computer was removed from the company, so its records are no longer shared.',
  auth_rejected: 'The company’s server did not accept this computer, so its records are not being shared. Check the license under Help.',
  other_company: 'This computer holds another company’s records, so nothing is shared with the company it is now activated for. Export them, then clear them, to join it.',
}

function nameOf(item) {
  if (item.collection !== 'company_settings' || item.entityId.startsWith('pay:post')) return item.title || 'A record'
  if (item.entityId.startsWith('cass:harvest_meta:')) return `${words(item.entityId.split(':')[2])} loads`
  return SETTINGS[item.entityId] || 'Company settings'
}

function words(key) {
  const text = String(key).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const fieldOf = (path) => path.filter((part) => !/^(?:#|field:|contract:)/.test(part)).map((part) => (part === 'tranches' ? 'Pricing options' : words(part))).join(', ')

/** A contract's pricing rows, such as "60% at $4.50, 40% at $4.80". */
function pricingText(rows) {
  return rows.map((row) => {
    const set = Number(row.setPricePerBu) || 0
    const price = set || (Number(row.cmePrice) || 0) + (Number(row.basis) || 0)
    return `${Math.round((Number(row.percentOfTons) || 0) * 10000) / 100}% at ${price ? `$${price.toFixed(4).replace(/0{1,2}$/, '')}` : 'no price'}`
  }).join(', ')
}

function valueText(value) {
  if (value === null || value === '') return 'nothing'
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (Array.isArray(value) && value.some((row) => row?.percentOfTons !== undefined)) return pricingText(value)
  if (Array.isArray(value) && value.some((row) => row?.percent !== undefined)) return value.map((row) => `${Number(row.percent) || 0}%`).join(' / ')
  if (typeof value === 'object') return Array.isArray(value) ? `a list of ${value.length}` : 'other details'
  if (typeof value === 'number') return value.toLocaleString('en-US', { maximumFractionDigits: 4 })
  const text = String(value)
  return text.length > 60 ? `${text.slice(0, 57)}…` : text
}

/** One entry per record: its fields belong together, such as acres and the tons worked out from them. */
function byRecord(conflicts) {
  const groups = new Map()
  for (const item of conflicts) {
    const key = item.kind === 'field' ? `${item.collection}/${item.entityId}` : item.id
    groups.set(key, [...(groups.get(key) || []), item])
  }
  return [...groups.values()]
}

function Item({ items, onAnswer }) {
  const item = items[0]
  const name = <strong>{nameOf(item)}</strong>
  const answer = (choice) => onAnswer(items, choice)
  if (item.kind === 'field') {
    const one = items.length === 1 && (typeof item.mine !== 'object' || item.mine === null)
    return (
      <li>
        {name}:{' '}
        {items.map((field, n) => (
          <span key={field.id}>
            {n ? '; ' : ''}{fieldOf(field.path)} <strong>{valueText(field.theirs)}</strong> from another computer, <strong>{valueText(field.mine)}</strong> from this one
          </span>
        ))}
        . The other computer’s {items.length === 1 ? 'is' : 'are'} in use.{' '}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => answer('theirs')}>
          Keep {one ? valueText(item.theirs) : 'the other computer’s'}
        </button>{' '}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => answer('mine')}>
          Use {one ? valueText(item.mine) : 'this computer’s'}
        </button>
      </li>
    )
  }
  const text = {
    kept: <span>{name} was deleted on one computer and changed on another, so it was kept.</span>,
    kept_old: <span>{name} was deleted on a computer with an older version of the app, so it was kept. Update that computer, then delete it again if it should go.</span>,
    renamed: <span>Two different loads came in as ticket {item.ticket}. The one from this computer is now <strong>{item.newTicket}</strong>.</span>,
    same_ticket: <span>Two High Moisture Corn loads were saved with ticket <strong>{item.ticket}</strong> on different computers. Both were kept. Delete one if it is the same load.</span>,
  }[item.kind]
  return (
    <li>
      {text}{' '}
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => answer('theirs')}>OK</button>
    </li>
  )
}

/** Says, on every screen, what needs a look because several computers share these records. */
export function SyncNotice() {
  const status = R.useSyncExternalStore(subscribeSync, getSyncStatus)
  if (!status || !(status.enabled || status.pausedReason)) return null
  const { conflicts = [], notShared = [] } = status
  const groups = byRecord(conflicts)
  const answer = async (items, choice) => {
    try {
      for (const item of items) await window.hmcDesktop.syncResolve(item.id, choice)
    } catch (error) {
      console.error('[sync]', error)
    }
  }
  const paused = PAUSED[status.pausedReason]
  return (
    <div data-sync-notice="1">
      {paused ? <section className="banner warn" role="status" style={{ marginBottom: 16 }}>{paused}</section> : null}
      {!paused && status.downloading ? (
        <section className="banner" role="status" style={{ marginBottom: 16 }}>
          Getting the company’s records from its other computers. Nothing from this computer is shared until that is done.
          {status.lastError ? ' The server can’t be reached right now; the app keeps trying.' : ''}
        </section>
      ) : null}
      {notShared.length ? (
        <section className="banner warn" role="status" style={{ marginBottom: 16 }}>
          Too large to share with the other computers, and saved only here: {notShared.map((item) => item.title || 'a record').join(', ')}.
        </section>
      ) : null}
      {conflicts.length ? (
        <section className="banner warn" role="status" style={{ marginBottom: 16 }}>
          <strong>Changed on two computers at once</strong>
          <ul style={{ margin: '6px 0', paddingLeft: 20, lineHeight: 2 }}>
            {groups.slice(0, SHOWN).map((items) => <Item key={items[0].id} items={items} onAnswer={answer} />)}
          </ul>
          {groups.length > SHOWN ? (
            <span>
              {groups.length - SHOWN} more.{' '}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => answer(conflicts, 'theirs')}>
                Keep what is in use for all {groups.length}
              </button>
            </span>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
