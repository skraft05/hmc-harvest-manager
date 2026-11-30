// Stay on this document when moving between our pages. A full load drops the
// host frame, and Back then reports that the pages are not talking.
const PAGE_NAME = /^(?:index|question|feature|review)\.html$/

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
  const anchor = target.hash ? document.getElementById(decodeURIComponent(target.hash.slice(1))) : null
  if (anchor) anchor.scrollIntoView()
  else window.scrollTo(0, 0)
  tellHost()
}

function tellHost() {
  if (window.parent === window) return
  try {
    window.parent.postMessage({ source: 'cursor-app', href: window.location.href }, '*')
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

document.addEventListener('submit', async (event) => {
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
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
