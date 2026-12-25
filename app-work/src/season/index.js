import core from './seasonCore.cjs'
import { openSeason } from './ui.js'

/**
 * Start new season / archive and reset.
 *
 * Loaded as its own script (dist/assets/season.js) after cass.js. It borrows the
 * HMC Harvest store from the deps the main bundle hands to HmcCass.install, so
 * it needs no change to the main bundle's own screens.
 */
const ctx = { store: null, version: '' }

function captureStore() {
  const cass = window.HmcCass
  if (!cass || typeof cass.install !== 'function') return
  const install = cass.install
  cass.install = function patchedInstall(deps) {
    if (deps && deps.useStore) Object.assign(ctx, { store: deps.useStore, calculateLoad: deps.calculateLoad })
    return install.call(this, deps)
  }
}

function open(opts) {
  if (!ctx.store) {
    window.alert('The app is still starting. Try again in a moment.')
    return
  }
  openSeason(ctx, opts || {})
}

function mountNavEntry() {
  const ensure = () => {
    const list = document.querySelector('.side-nav .nav-list')
    if (!list || list.querySelector('[data-hmc-season-nav]')) return
    const item = document.createElement('li')
    item.setAttribute('data-hmc-season-nav', '')
    item.className = 'hmc-season-nav'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'nav-btn'
    button.textContent = 'Start new season'
    button.title = 'Close one commodity and start its next season, or restore a past archive'
    button.addEventListener('click', () => open({ tab: 'new' }))
    item.appendChild(button)
    list.appendChild(item)
  }
  new MutationObserver(ensure).observe(document.documentElement, { childList: true, subtree: true })
  ensure()
}

window.HmcSeason = { open, core }

captureStore()

if (window.hmcDesktop) {
  if (window.hmcDesktop.getVersion) {
    Promise.resolve(window.hmcDesktop.getVersion())
      .then((v) => {
        ctx.version = typeof v === 'string' ? v : (v && v.version) || ''
      })
      .catch(() => {})
  }
  if (window.hmcDesktop.onSeasonOpen) window.hmcDesktop.onSeasonOpen((payload) => open(payload))
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountNavEntry)
else mountNavEntry()
