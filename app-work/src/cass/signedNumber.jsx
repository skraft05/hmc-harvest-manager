import { h, R } from './react.js'
import { toNumber, shownText } from './signedNumber.cjs'

/** A number box for amounts that can be negative, such as a basis or a moisture discount. */
export function SignedNumber({ value, onNumber, zero = '', ...input }) {
  const [draft, setDraft] = R.useState(null)
  return (
    <input
      {...input}
      type="number"
      value={shownText(draft, value, zero)}
      onChange={(event) => {
        setDraft(event.target.value)
        onNumber(toNumber(event.target.value))
      }}
      onBlur={(event) => {
        // React leaves "-" and "-0" on the screen, because they read as empty and as 0.
        event.target.value = shownText(null, value, zero)
        setDraft(null)
      }}
    />
  )
}
