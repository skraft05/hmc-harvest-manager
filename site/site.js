// Stay on this document when moving between our pages. A full load drops the
// host frame, and Back then reports that the pages are not talking.
const PAGE_NAME = /^(?:index|question|feature|review|trial|privacy)\.html$/

function sameSitePath(href) {
  let url
  try {
    url = new URL(href, window.location.href)
  } catch {
    return null
  }
  if (url.origin !== window.location.origin) return null
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length > 1) return null
  if (parts.length === 1 && !PAGE_NAME.test(parts[0])) return null
  if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return null
  return `${url.pathname}${url.search}${url.hash}`
}

let visitToken = 0

async function visit(path, push) {
  const target = new URL(path, window.location.origin)
  const page = `${target.pathname}${target.search}`
  const token = ++visitToken
  let response
  try {
    response = await fetch(page, { headers: { Accept: 'text/html' } })
  } catch {
    window.location.assign(path)
    return
  }
  if (!response.ok || !(response.headers.get('content-type') || '').includes('text/html')) {
    window.location.assign(path)
    return
  }
  const html = await response.text()
  if (token !== visitToken) return
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  if (!parsed.body) {
    window.location.assign(path)
    return
  }
  document.title = parsed.title
  const nextDesc = parsed.querySelector('meta[name="description"]')
  const desc = document.querySelector('meta[name="description"]')
  if (nextDesc && desc) desc.setAttribute('content', nextDesc.getAttribute('content') || '')
  document.body.replaceWith(document.adoptNode(parsed.body))
  settlePlayers(document)
  const shown = `${page}${target.hash}`
  if (push) history.pushState({ path: page }, '', shown)
  initTrialPage(document)
  const anchor = target.hash ? document.getElementById(decodeURIComponent(target.hash.slice(1))) : null
  if (anchor) anchor.scrollIntoView()
  else window.scrollTo(0, 0)
  tellHost()
}

function tellHost() {
  if (window.parent === window) return
  try {
    const safeHref = `${window.location.origin}${window.location.pathname}`
    window.parent.postMessage({ source: 'cursor-app', href: safeHref }, window.location.origin)
  } catch {
    // The host frame is gone. This page still works on its own.
  }
}

document.addEventListener('click', (event) => {
  const origin = event.target instanceof Element ? event.target : event.target?.parentElement
  if (!origin) return
  const play = origin.closest('[data-play]')
  if (play) {
    startDemo(play)
    return
  }
  if (event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const link = origin.closest('a[href]')
  if (!link) return
  if (link.target && link.target !== '_self') return
  if (link.hasAttribute('download')) return
  const path = sameSitePath(link.href)
  if (!path) return
  event.preventDefault()
  visit(path, true)
})

window.addEventListener('popstate', () => {
  visit(`${window.location.pathname}${window.location.search}${window.location.hash}`, false)
})

window.addEventListener('pageshow', () => {
  tellHost()
})

function settlePlayers(root) {
  const scope = root && root.querySelectorAll ? root : document
  scope.querySelectorAll('.demo-player video').forEach((video) => {
    const player = video.closest('.demo-player')
    if (!player || player.classList.contains('is-playing')) return
    video.controls = false
  })
}

function startDemo(play) {
  const player = play.closest('.demo-player')
  const video = player?.querySelector('video')
  if (!(video instanceof HTMLVideoElement)) return
  video.controls = true
  const pending = video.play()
  if (pending && typeof pending.catch === 'function') {
    pending.catch(() => player.classList.add('is-playing'))
  }
}

document.addEventListener('play', (event) => {
  if (!(event.target instanceof HTMLVideoElement)) return
  event.target.controls = true
  event.target.closest('.demo-player')?.classList.add('is-playing')
}, true)

document.addEventListener('ended', (event) => {
  if (!(event.target instanceof HTMLVideoElement)) return
  const player = event.target.closest('.demo-player')
  if (!player) return
  player.classList.remove('is-playing')
  event.target.pause()
  event.target.currentTime = 0
  event.target.controls = false
}, true)

settlePlayers(document)
initTrialPage(document)

document.addEventListener('submit', async (event) => {
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  if (form.id === 'trial-form') {
    event.preventDefault()
    await submitTrialForm(form)
    return
  }
  if (!form.elements.text) return
  event.preventDefault()
  const button = form.querySelector('button[type="submit"]')
  if (button) button.disabled = true
  clearError()
  const body = {
    name: form.elements.name ? form.elements.name.value : '',
    text: form.elements.text.value,
    website: form.elements.website ? form.elements.website.value : '',
  }
  try {
    const response = await fetch(submitTarget(form), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      showError(form, data.error || 'Could not save that. Try again.')
      if (button) button.disabled = false
      return
    }
    const next = new URL(form.action, window.location.href)
    next.search = data.mailed === false ? 'saved=nomail' : 'saved=1'
    await visit(`${next.pathname}${next.search}`, true)
  } catch {
    showError(form, 'Could not save that. Try again.')
    if (button) button.disabled = false
  }
})

function submitTarget(form) {
  const action = new URL(form.action, window.location.href)
  const page = action.pathname.split('/').filter(Boolean).pop() || ''
  if (page === 'question.html') return new URL('/api/question', window.location.origin)
  if (page === 'feature.html') return new URL('/api/feature', window.location.origin)
  if (page === 'review.html') return new URL('/api/review', window.location.origin)
  return action
}

function showError(form, message) {
  let box = document.querySelector('#error-note')
  if (!box) {
    box = document.createElement('p')
    box.id = 'error-note'
    box.className = 'note error'
    box.setAttribute('role', 'alert')
    form.before(box)
  }
  box.textContent = message
}

function clearError() {
  document.querySelector('#error-note')?.remove()
}

function initTrialPage(root) {
  const scope = root && root.querySelector ? root : document
  const form = scope.querySelector('#trial-form')
  const signupPanel = scope.querySelector('#trial-signup-panel')
  const statusPanel = scope.querySelector('#trial-status-panel')
  if (!form || !signupPanel || !statusPanel) return

  const params = new URLSearchParams(window.location.search)
  const requestedPlatform = (params.get('platform') || '').trim().toLowerCase()
  if (requestedPlatform === 'mac' || requestedPlatform === 'windows') {
    const radio = form.querySelector(`input[name="platform"][value="${requestedPlatform}"]`)
    if (radio instanceof HTMLInputElement) radio.checked = true
  }

  const submitBtn = form.querySelector('#trial-submit-btn')
  const updateSubmitLabel = () => {
    if (!submitBtn) return
    const skip = form.querySelector('input[name="skipTrial"]:checked')
    const immediate = skip instanceof HTMLInputElement && skip.value === '1'
    submitBtn.textContent = immediate ? 'Continue to paid checkout' : 'Continue to $0 trial checkout'
  }
  form.querySelectorAll('input[name="skipTrial"]').forEach((input) => {
    input.addEventListener('change', updateSubmitLabel)
  })
  updateSubmitLabel()

  const notice = scope.querySelector('#trial-notice')
  if (notice && params.get('canceled') === '1') {
    notice.innerHTML = ''
    const note = document.createElement('p')
    note.className = 'note'
    note.textContent = 'Checkout was canceled. Your card was not charged. You can start your 30-day trial below whenever you are ready.'
    notice.appendChild(note)
  }

  const sessionId = (params.get('session_id') || '').trim()
  if (!sessionId) return

  signupPanel.hidden = true
  statusPanel.hidden = false
  verifyTrialSession(scope, sessionId)
}

async function submitTrialForm(form) {
  const button = form.querySelector('button[type="submit"]')
  const consentInput = form.querySelector('input[name="consentAccepted"]')
  clearError()
  if (!(consentInput instanceof HTMLInputElement) || !consentInput.checked) {
    showError(form, 'Please agree to the Privacy Notice and Terms before starting checkout.')
    consentInput?.focus()
    return
  }
  if (button) button.disabled = true
  const data = new FormData(form)
  const body = {
    fullName: String(data.get('fullName') || ''),
    companyName: String(data.get('companyName') || ''),
    address: String(data.get('address') || ''),
    email: String(data.get('email') || ''),
    phone: String(data.get('phone') || ''),
    platform: String(data.get('platform') || ''),
    plan: String(data.get('plan') || ''),
    skipTrial: String(data.get('skipTrial') || '') === '1',
    consentAccepted: true,
  }
  try {
    const response = await fetch('/api/trial/checkout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok || typeof result.url !== 'string' || !result.url) {
      showError(form, result.error || 'Could not start trial checkout. Try again.')
      if (button) button.disabled = false
      return
    }
    window.location.assign(result.url)
  } catch {
    showError(form, 'Could not start trial checkout. Try again.')
    if (button) button.disabled = false
  }
}

async function verifyTrialSession(scope, sessionId) {
  const heading = scope.querySelector('#trial-status-heading')
  const message = scope.querySelector('#trial-status-message')
  const actions = scope.querySelector('#trial-download-actions')
  const retry = scope.querySelector('#trial-status-retry')
  try {
    const response = await fetch(`/api/trial/status?session_id=${encodeURIComponent(sessionId)}`, {
      headers: { Accept: 'application/json' },
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      if (heading) heading.textContent = 'Could not verify your trial'
      if (message) message.textContent = result.error || 'We could not find that checkout session. Try again or contact us.'
      if (retry) retry.hidden = false
      return
    }
    if (!result.verified || !result.download_token) {
      if (heading) heading.textContent = 'Waiting for Stripe confirmation'
      if (message) message.textContent = 'Your checkout is still processing. Reload this page in a few seconds to unlock your download.'
      if (retry) retry.hidden = false
      return
    }
    if (heading) {
      heading.textContent = result.skip_trial
        ? 'Your Simple Harvest subscription is ready'
        : 'Your 30-day free trial is ready'
    }
    if (message) {
      message.textContent = result.skip_trial
        ? 'Download Simple Harvest below. We also emailed your company license key and owner reset token.'
        : 'Download Simple Harvest below. Unzip and open the app to start your 30-day trial, and check your email for your company license key.'
    }
    if (actions) {
      actions.innerHTML = ''
      const chosen = result.platform === 'windows' ? 'windows' : 'mac'
      const order = chosen === 'windows' ? ['windows', 'mac'] : ['mac', 'windows']
      for (const plat of order) {
        const link = document.createElement('a')
        link.className = plat === chosen ? 'ask' : 'ask ask-ghost'
        link.href = `/api/download?token=${encodeURIComponent(result.download_token)}&platform=${plat}`
        link.textContent = plat === 'mac' ? 'Mac download' : 'Windows download'
        actions.appendChild(link)
      }
      actions.hidden = false
    }
  } catch {
    if (heading) heading.textContent = 'Could not verify your trial'
    if (message) message.textContent = 'Network error while checking your trial. Reload this page to try again.'
    if (retry) retry.hidden = false
  }
}
