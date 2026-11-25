/** A ticket another screen asked CASS to show. Read once, then cleared. */
let pending = null

export function focusCassTicket(commodity, ticket) {
  pending = { commodity, ticket: String(ticket ?? '') }
}

export function takeCassFocus(commodity) {
  if (!pending || pending.commodity !== commodity) return ''
  const ticket = pending.ticket
  pending = null
  return ticket
}
