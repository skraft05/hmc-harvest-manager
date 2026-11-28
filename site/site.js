const form = document.querySelector('form')
if (form) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const button = form.querySelector('button[type="submit"]')
    button.disabled = true
    clearError()
    const body = {
      name: form.elements.name.value,
      text: form.elements.text.value,
      website: form.elements.website.value,
    }
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        showError(data.error || 'Could not save that. Try again.')
        button.disabled = false
        return
      }
      const next = new URL(form.action, window.location.href)
      next.search = 'saved=1'
      window.location.assign(next.pathname + next.search)
    } catch {
      showError('Could not save that. Try again.')
      button.disabled = false
    }
  })
}

function showError(message) {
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
