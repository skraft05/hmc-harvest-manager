import { D } from './deps.js'
import { getCass, M } from './store.js'
import { fmtTons, fmtWhen } from './ui.jsx'
import Identity from './loadIdentity.cjs'

const mainStore = () => {
  const { loads, growers } = D.useStore.getState()
  return { hmcLoads: loads || [], growers: growers || [] }
}

/** What a ticket number typed on a form can mean: see Identity.typedTicket. */
export const typedTicket = (commodity, ticket) => Identity.typedTicket(getCass(), commodity, ticket, mainStore())

/** One saved load in a line, to tell it from another with its number. */
export function loadLine(load) {
  const place = Identity.locationName(getCass(), load.place)
  return [load.label, place && `at ${place}`, load.customer || load.grower || 'no farm', load.at ? fmtWhen(load.at) : '', load.tons ? `${fmtTons(load.tons)} tons` : 'no weight', load.settled ? 'settled' : load.waiting ? 'waiting' : ''].filter(Boolean).join(' · ')
}

export const freshLine = (item) => `${item.name ? `A different load, from ${item.name}` : 'A different load (scale numbering restarted)'}, saved as ${item.label}`

/** Ask which load a number is for. Resolves the ticket number to save under, or '' to go back. */
function ask(number, choices) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog')
    dialog.className = 'ticket-choice'
    dialog.dataset.ticketChoice = '1'
    const title = document.createElement('h2')
    title.className = 'section-title'
    title.textContent = `Ticket ${number} is already used`
    const lead = document.createElement('p')
    lead.className = 'muted'
    lead.textContent = 'Choose which load this is. Nothing is saved until you choose.'
    dialog.append(title, lead)
    const button = (label, value, kind) => {
      const node = document.createElement('button')
      node.type = 'button'
      node.className = `btn ${kind}`
      node.textContent = label
      node.addEventListener('click', () => dialog.close(value))
      dialog.append(node)
    }
    for (const choice of choices) {
      if (choice.value) button(choice.text, choice.value, 'btn-secondary')
      else {
        const line = document.createElement('p')
        line.textContent = choice.text
        dialog.append(line)
      }
    }
    button('Go back', '', 'btn-secondary')
    dialog.addEventListener('close', () => {
      dialog.remove()
      resolve(dialog.returnValue)
    })
    document.body.append(dialog)
    dialog.showModal()
  })
}

/**
 * The Harvest Day form asks this before it saves. Null when nothing has the
 * number. It does not ask when only a load still waiting for its test does
 * and the grower on the form is not another one. Then it resolves that load's number.
 */
export function whichTicket(commodity, ticket, growerId) {
  const found = typedTicket(commodity, ticket)
  if (!found) return null
  const open = (load) => {
    if (load.kind === 'held') return true
    if (load.kind === 'main') return false
    const row = getCass().harvests[commodity].loads.find((item) => String(item.ticketNumber).trim() === load.label)
    return M.isDryCorn(commodity) && !load.settled && !(Number(row?.moisturePct) > 0)
  }
  const [only] = found.loads
  if (found.loads.length === 1 && open(only) && !(growerId && only.growerId && only.growerId !== growerId)) return Promise.resolve(only.label)
  return ask(ticket, [
    ...found.loads.map((load) => (open(load) ? { text: `This is ${loadLine(load)}`, value: load.label } : { text: `Already saved: ${loadLine(load)}` })),
    ...found.fresh.map((item) => ({ text: freshLine(item), value: item.label })),
  ])
}
