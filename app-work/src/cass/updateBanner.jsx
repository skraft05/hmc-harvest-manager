import { R, h } from './react.js'

function shortNotes(raw) {
  const first = String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*#\s]+/, '').trim())
    .find(Boolean) || ''
  if (!first) return ''
  return first.length > 140 ? `${first.slice(0, 137).trimEnd()}…` : first
}

export function UpdateBanner({ demo }) {
  const [update, setUpdate] = R.useState(null)
  const [dismissedVersion, setDismissedVersion] = R.useState('')
  const [busy, setBusy] = R.useState(false)
  const [statusMsg, setStatusMsg] = R.useState('')
  const [statusError, setStatusError] = R.useState(false)

  R.useEffect(() => {
    const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (!desk || typeof desk.onUpdateAvailable !== 'function') return
    const offAvail = desk.onUpdateAvailable((data) => {
      if (!data || !data.version) return
      setUpdate(data)
      setStatusMsg('')
      setStatusError(false)
    })
    const offProg = typeof desk.onUpdateProgress === 'function'
      ? desk.onUpdateProgress((p) => {
          if (p && p.message) setStatusMsg(String(p.message))
        })
      : null
    return () => {
      if (typeof offAvail === 'function') offAvail()
      if (typeof offProg === 'function') offProg()
    }
  }, [])

  if (!update || !update.version || dismissedVersion === update.version) return null

  const unlocked = Boolean(demo && typeof demo.unlocked === 'boolean' ? demo.unlocked : update.unlocked)
  const summary = shortNotes(update.notes)

  async function onUpdateClick() {
    const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (!desk) return
    setBusy(true)
    setStatusError(false)
    try {
      if (!unlocked) {
        if (typeof desk.openTrialPage === 'function') {
          const res = await desk.openTrialPage()
          if (res && res.ok === false) {
            setStatusError(true)
            setStatusMsg(res.message || 'Could not open simpleharvestmanager.com/trial.html.')
          } else {
            setStatusMsg('Opened simpleharvestmanager.com/trial.html — updates require an active Simple Harvest subscription.')
          }
        } else if (typeof desk.downloadUpdate === 'function') {
          const res = await desk.downloadUpdate({ url: update.url, sha256: update.sha256 })
          setStatusError(!res || res.ok === false)
          setStatusMsg((res && res.message) || 'Updates require an active Simple Harvest subscription.')
        }
        return
      }
      setStatusMsg('Downloading update…')
      const res = await desk.downloadUpdate({ url: update.url, sha256: update.sha256 })
      if (res && res.cancelled) {
        setStatusMsg('')
        return
      }
      if (!res || res.ok === false) {
        setStatusError(true)
        setStatusMsg((res && res.message) || 'Update failed. Try again from Help → Updates.')
      } else if (res.message) {
        setStatusMsg(res.message)
      }
    } catch (e) {
      setStatusError(true)
      setStatusMsg(e instanceof Error ? e.message : 'Update failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sh-update-banner" role="status" aria-live="polite" data-update-banner={update.version}>
      <div className="sh-update-banner-copy">
        <div className="sh-update-banner-title">
          <strong>Update v{update.version} available</strong>
          {summary ? <span className="sh-update-banner-notes"> — {summary}</span> : null}
        </div>
        {!unlocked ? (
          <p className="sh-update-banner-sub">
            Updates require an active Simple Harvest subscription.
          </p>
        ) : null}
        {statusMsg ? (
          <p className={`sh-update-banner-status${statusError ? ' is-error' : ''}`}>
            {statusMsg}
          </p>
        ) : null}
      </div>
      <div className="sh-update-banner-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy}
          onClick={onUpdateClick}
          data-update-action={unlocked ? 'install' : 'subscribe'}
        >
          {busy ? 'Working…' : unlocked ? 'Update' : 'Subscribe to update'}
        </button>
        <button
          type="button"
          className="sh-update-banner-dismiss"
          aria-label="Dismiss update notification"
          onClick={() => setDismissedVersion(update.version)}
          data-update-dismiss="1"
        >
          ×
        </button>
      </div>
    </div>
  )
}
