import { R, h } from './react.js'

const PRIVACY_URL = 'https://simpleharvestmanager.com/privacy.html'

export function ConsentGate({ demo, setDemo }) {
  const [liveStatus, setLiveStatus] = R.useState(demo || null)
  const [checked, setChecked] = R.useState(false)
  const [busy, setBusy] = R.useState(false)
  const [errorMsg, setErrorMsg] = R.useState('')
  const checkedServerRef = R.useRef(false)

  R.useEffect(() => {
    if (demo) setLiveStatus(demo)
  }, [demo])

  R.useEffect(() => {
    const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (!desk || typeof desk.onLicenseUpdated !== 'function') return
    return desk.onLicenseUpdated((nextStatus) => {
      if (!nextStatus) return
      setLiveStatus(nextStatus)
      if (typeof setDemo === 'function') setDemo(nextStatus)
    })
  }, [setDemo])

  R.useEffect(() => {
    const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
    const current = liveStatus || demo
    if (!desk || typeof desk.demoLicenseRefresh !== 'function') return
    if (!current || !current.unlocked || current.plan !== 'company') return
    if (!current.consentNeedsCheck && !current.consentRequired) return
    if (checkedServerRef.current) return
    checkedServerRef.current = true
    desk.demoLicenseRefresh(true)
      .then((res) => {
        if (res && res.status) {
          setLiveStatus(res.status)
          if (typeof setDemo === 'function') setDemo(res.status)
        }
      })
      .catch(() => {})
  }, [liveStatus, demo, setDemo])

  const status = liveStatus || demo
  const visible = Boolean(status && status.unlocked && status.consentRequired)

  R.useEffect(() => {
    if (!visible) return
    const blockEscape = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', blockEscape, true)
    return () => window.removeEventListener('keydown', blockEscape, true)
  }, [visible])

  if (!visible) return null

  async function onOpenPrivacy(event) {
    event.preventDefault()
    const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (desk && typeof desk.openPrivacyPage === 'function') {
      const res = await desk.openPrivacyPage()
      if (res && res.ok === false) {
        setErrorMsg(res.message || `Open ${PRIVACY_URL} in your browser.`)
      }
      return
    }
    window.open(PRIVACY_URL, '_blank', 'noopener,noreferrer')
  }

  async function onAgree(event) {
    event.preventDefault()
    if (!checked || busy) return
    const desk = typeof window !== 'undefined' ? window.hmcDesktop : null
    if (!desk || typeof desk.demoLicenseAcceptConsent !== 'function') {
      setErrorMsg('Could not reach the desktop license bridge. Restart Simple Harvest and try again.')
      return
    }
    setBusy(true)
    setErrorMsg('')
    try {
      const res = await desk.demoLicenseAcceptConsent()
      if (res && res.ok && res.status) {
        setLiveStatus(res.status)
        if (typeof setDemo === 'function') setDemo(res.status)
        return
      }
      setErrorMsg((res && res.message) || 'Could not record your agreement. Check your internet connection and try again.')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not record your agreement. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="sh-consent-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sh-consent-title"
      data-consent-gate={status.consentVersion || '2026-12-16-draft'}
    >
      <div className="sh-consent-modal">
        <p className="sh-consent-kicker">Updated Privacy Notice &amp; Terms</p>
        <h2 id="sh-consent-title" className="sh-consent-title">
          Please review and agree to continue
        </h2>
        <p className="sh-consent-lead">
          Before continuing to use Simple Harvest{status.companyName ? ` for ${status.companyName}` : ''}, please review and accept our Privacy Notice and Terms of Use on behalf of your company.
        </p>

        <ul className="sh-consent-points">
          <li>
            <strong>Company records &amp; syncing:</strong> Records your team enters (sales, purchases, scale and lab data, and customer/grower details) are stored locally and synced across your company&apos;s licensed seats through Simple Harvest&apos;s servers.
          </li>
          <li>
            <strong>Read-only owner viewing with audit logging:</strong> The Simple Harvest owner may view your company&apos;s synced records through a strictly read-only overview for support, troubleshooting, and service reliability. The owner cannot edit or delete your records, and every owner read is recorded in an audit log (who read, which company, which view, and when) without logging record contents.
          </li>
          <li>
            <strong>Billing, privacy &amp; deletion:</strong> Payments are processed by Stripe (card details are not stored on Simple Harvest servers). We never sell your company&apos;s data, and you may request deletion of your company&apos;s synced records at any time.
          </li>
        </ul>

        <p className="sh-consent-link-row">
          Read the full notice and terms:{' '}
          <a
            href={PRIVACY_URL}
            onClick={onOpenPrivacy}
            className="sh-consent-link"
            data-consent-privacy-link="1"
          >
            {PRIVACY_URL}
          </a>
        </p>

        <form onSubmit={onAgree}>
          <label className="sh-consent-check">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              disabled={busy}
              required
              data-consent-checkbox="1"
            />
            <span>
              I have read and agree to the Simple Harvest Privacy Notice &amp; Terms (including read-only owner viewing with audit logging) on behalf of my company.
            </span>
          </label>

          {errorMsg ? (
            <p className="sh-consent-error" role="alert">
              {errorMsg}
            </p>
          ) : null}

          <div className="sh-consent-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!checked || busy}
              data-consent-submit="1"
            >
              {busy ? 'Saving agreement…' : 'I Agree & Continue'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
