import { h, Fragment, R } from './react.js'
import { D } from './deps.js'
import { saveStep, UndoButton } from './undo.jsx'
import { moistureProblem } from './moistureLimits.cjs'
import { useCass, updateCass, programFor, newId, M, F } from './store.js'
import { CommodityPicker, CommodityBar, Results, Header, fmtMoney, fmtTons, fmtPct, fmtWhen, Num, Text, Select, Empty, NoteLine } from './ui.jsx'
import { ProfileFlags } from './haulers.jsx'
import { HandLoad } from './handLoad.jsx'
import Entry from './harvestDayEntry.cjs'
import { printDryCornLabel } from './dryCornSamples.jsx'
import { HeldLoads, useHeldCount } from './heldLoads.jsx'
import { InhouseMoisture } from './inhouseMoisture.jsx'
import { takeCassFocus } from './auditFocus.js'
import Checkoff from './cornCheckoffStates.cjs'
import Scale from './scaleImport.cjs'
import Identity from './loadIdentity.cjs'
import Haulers from './scaleHaulers.cjs'
import { createScaleProfiles, truckOf } from './scaleHaulers.jsx'
import Info from './missingInfo.cjs'
import { ChopperHoldNote } from './chopperShares.jsx'
import { openMissingInfo, scrollToList, takeLoadsFocus } from './openLoads.js'

export function useHarvestLines(commodity) {
  const s = useCass()
  const growers = D.useStore((st) => st.growers)
  const truckUnits = D.useStore((st) => st.truckUnits)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  return R.useMemo(() => {
    if (!M.isCass(commodity)) return { lines: [], program: programFor(s, commodity), pricing: {} }
    const ctx = {
      commodity,
      harvest: s.harvests[commodity],
      program: programFor(s, commodity),
      pricing: s.pricing[commodity],
      contracts: s.contracts,
      growers,
      fields: s.fields,
      truckUnits,
      truckingCompanies,
      choppers: s.choppers,
      pileScales: s.pileScales,
      homeLocation: s.homeLocation,
    }
    return { ...M.presentHarvest(ctx), ctx }
  }, [s, commodity, growers, truckUnits, truckingCompanies])
}

function placeLabel(place) {
  const kind = place?.kind === 'pit' ? 'pit' : 'scale'
  return `${place?.name || 'Unnamed'} (${kind})`
}

function statusLabel(line, dry) {
  if (line.holdGrower && line.overCap) return 'Stop · held'
  if (line.holdGrower) return 'Held'
  if (line.overCap) return 'Stop'
  if (line.contractStatus === 'accepted') return 'Paid'
  if (line.contractStatus === 'unmatched') return dry ? 'No moisture' : 'Moisture needed'
  return 'No moisture'
}

function ruleNote(commodity, pricing) {
  if (M.isDryCorn(commodity)) {
    const dc = pricing.dryCorn
    const price = dc.defaultPricePerBu > 0 ? `${fmtMoney(dc.defaultPricePerBu)} / bu unless the contract says otherwise` : 'grower price comes from each contract'
    return `Dry Corn pays on bushels corrected to ${dc.baseMoisturePct}% moisture (${dc.shrinkPctPerPoint}% shrink per point), plus a moisture premium or discount per bushel${dc.assessment.enabled ? ` and the ${Checkoff.getActiveConfig().assessmentName}` : ''}. ${price}. Moisture comes from a GAC reading or is typed on each load.`
  }
  const basis = pricing.payTargetDmPct === 88 ? 'hay at 12% moisture (88% DM)' : `${pricing.payTargetDmPct}% dry matter`
  const price = pricing.growerPerPayTon > 0 ? `${fmtMoney(pricing.growerPerPayTon)} / pay ton unless the contract says otherwise` : 'grower price comes from each contract'
  const hauling = M.F.contractRule(commodity)?.haulTargetDmPct ? ' Truckers and choppers are paid at 30% moisture.' : ''
  return `${M.commodityLabel(commodity)} pays on ${basis}.${hauling} Harvest stop over ${pricing.maxMoisturePct}% moisture; the load is still paid. ${price}.`
}

/**
 * `harvestDay`: the Dry Corn load list under the Harvest Day load form. That
 * form (shared with HMC) already has the new load entry, the GAC equipment and
 * the Needs grower / field list, so they are not repeated here.
 */
export function CassScreen({ fixedCommodity, openSection, harvestDay = false }) {
  const s = useCass()
  const commodity = fixedCommodity || (M.CASS_SCREEN_IDS.includes(s.commodity) ? s.commodity : 'corn_silage')
  const harvest = s.harvests[commodity]
  const pricing = M.normalizePricing(commodity, s.pricing[commodity])
  const { lines, program, moisture } = useHarvestLines(commodity)
  const growers = D.useStore((st) => st.growers)
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const truckUnits = D.useStore((st) => st.truckUnits)
  const setScreen = D.useStore((st) => st.setScreen)
  const [filter, setFilter] = R.useState('all')
  const [search, setSearch] = R.useState(() => takeCassFocus(commodity))
  const searchBox = R.useRef(null)
  const openedOnTicket = R.useRef(search !== '')
  const listPanel = R.useRef(null)
  R.useEffect(() => {
    if (openedOnTicket.current) searchBox.current?.scrollIntoView({ block: 'center' })
    if (takeLoadsFocus(commodity)) scrollToList(listPanel.current)
  }, [])
  const [busy, setBusy] = R.useState('')
  const [picked, setPicked] = R.useState(() => new Set())
  const [placeId, setPlaceId] = R.useState('')
  const [contractPick, setContractPick] = R.useState('')
  const [placeNote, setPlaceNote] = R.useState('')
  const [sampleNote, setSampleNote] = R.useState('')
  const [editLoad, setEditLoad] = R.useState(null)
  const [importUndo, setImportUndo] = R.useState(null)
  const totals = M.summarize(lines)
  const heldCount = useHeldCount(commodity)
  const alfalfa = commodity === 'alfalfa_silage'
  const dry = M.isDryCorn(commodity)
  const showOther = (program.extras || []).some((row) => row.name || row.rate || row.perMile)
  const contracts = s.contracts.filter((c) => c.commodity === commodity)
  const growerName = (id) => growers.find((g) => g.id === id)?.name || '—'
  const fullList = dry ? Entry.fullGrowers(s, growers) : []

  const missing = R.useMemo(() => {
    const find = Info.lookup({ growers, companies: truckingCompanies, units: truckUnits, fields: s.fields, contracts: s.contracts, pricing: s.pricing })
    const words = { hauler: 'hauler', grower: 'grower', field: 'field', truck: 'truck' }
    return new Map(
      Info.savedRows(s, commodity).flatMap((row) => {
        const parts = Object.entries(find.missing(row)).filter(([, isMissing]) => isMissing).map(([key]) => words[key])
        return parts.length ? [[row.ticketNumber, parts]] : []
      }),
    )
  }, [s, commodity, growers, truckingCompanies, truckUnits])

  const visible = lines.filter((line) => {
    const q = search.trim().toLowerCase()
    if (q && !`${line.customer} ${line.ticketNumber} ${line.truckNumber} ${line.haulerName}`.toLowerCase().includes(q)) return false
    if (filter === 'refused') return line.overCap
    if (filter === 'held') return line.holdGrower
    if (filter === 'accepted') return line.contractStatus === 'accepted' && !line.holdGrower
    if (filter === 'unmatched') return line.contractStatus === 'unmatched'
    if (filter === 'missing') return missing.has(String(line.ticketNumber))
    if (filter === 'nocontract') return !line.contractId
    if (filter === 'unsure') return !line.fieldId || !line.destinationId
    return true
  })

  function setCommodity(id) {
    updateCass((d) => {
      d.commodity = id
    })
  }

  function setAssign(ticket, key, value) {
    const source = lines.find((line) => line.ticketNumber === ticket)
    const truck = key === 'truckingCompanyId' ? source?.truckNumber || '' : ''
    const sameTruck = truck ? M.truckKey(truck) : ''
    if (key === 'contractId' && source?.settled) {
      setPlaceNote(`Ticket ${ticket} is settled, so its contract cannot be changed here. Unsettle it in Settlements first.`)
      return
    }
    updateCass((d) => {
      const hv = d.harvests[commodity]
      const tickets = sameTruck
        ? hv.loads.filter((load) => M.truckKey(load.truckNumber) === sameTruck).map((load) => String(load.ticketNumber))
        : [ticket]
      for (const id of tickets.length ? tickets : [ticket]) {
        const next = { ...(hv.assign[id] || {}) }
        if (key === 'contractId') {
          delete next.split
          delete next.auto
          delete next.provisional
        }
        if (key === 'contractId' && value === '__auto__') delete next.contractId
        else if (key === 'contractId') next.contractId = value || 'none'
        else if ((key === 'truckingCompanyId' || key === 'cutting') && !value) delete next[key]
        else next[key] = value
        hv.assign[id] = next
      }
    })
    if (key === 'truckingCompanyId' && value && truck && typeof D.useStore.getState === 'function') {
      const store = D.useStore.getState()
      if (store.addTruckUnit) truckOf(value, String(truck).trim())
    }
  }

  function togglePicked(ticket, on) {
    setPicked((current) => {
      const next = new Set(current)
      if (on) next.add(ticket)
      else next.delete(ticket)
      return next
    })
  }

  function toggleShown(on) {
    setPicked((current) => {
      const next = new Set(current)
      for (const line of visible) {
        if (on) next.add(line.ticketNumber)
        else next.delete(line.ticketNumber)
      }
      return next
    })
  }

  async function assignPlaces(tickets, destinationId) {
    const ids = [...new Set(tickets.map((ticket) => String(ticket)).filter(Boolean))]
    if (!ids.length) {
      setPlaceNote('Select at least one load.')
      return
    }
    const place = destinationId ? s.pileScales.find((item) => item.id === destinationId) : null
    const milesByTicket = {}
    let routed = 0
    let missed = 0
    if (place) {
      for (const ticket of ids) {
        const line = lines.find((item) => item.ticketNumber === ticket)
        const field = s.fields.find((item) => item.id === line?.fieldId)
        if (field?.lat == null || field?.lng == null || place.lat == null || place.lng == null) {
          missed += 1
          continue
        }
        try {
          milesByTicket[ticket] = Math.round((await routeMiles(field, place)) * 100) / 100
          routed += 1
        } catch {
          missed += 1
        }
      }
    }
    updateCass((d) => {
      const hv = d.harvests[commodity]
      if (!hv.assign) hv.assign = {}
      for (const ticket of ids) {
        const next = { ...(hv.assign[ticket] || {}) }
        if (!destinationId) {
          delete next.destinationId
          delete next.destinationMiles
        } else {
          next.destinationId = destinationId
          if (milesByTicket[ticket] != null) next.destinationMiles = milesByTicket[ticket]
          else delete next.destinationMiles
        }
        hv.assign[ticket] = next
      }
    })
    if (!destinationId) setPlaceNote(`Cleared the delivery location on ${ids.length} load${ids.length === 1 ? '' : 's'}.`)
    else if (!routed && missed) setPlaceNote(`Assigned ${placeLabel(place)} to ${ids.length} load${ids.length === 1 ? '' : 's'}. Road miles need the field entrance and a pin on that location.`)
    else setPlaceNote(`Assigned ${placeLabel(place)} to ${ids.length} load${ids.length === 1 ? '' : 's'}${routed ? `, with road miles on ${routed}` : ''}${missed ? `. ${missed} still need an entrance and a pin` : ''}.`)
  }

  function assignContracts(tickets, contractId) {
    let ids = [...new Set(tickets.map((ticket) => String(ticket)).filter(Boolean))]
    if (!ids.length) {
      setPlaceNote('Select at least one load.')
      return
    }
    if (!contractId) {
      setPlaceNote('Choose a grower contract first.')
      return
    }
    const settledIds = ids.filter((ticket) => lines.find((line) => line.ticketNumber === ticket)?.settled)
    if (settledIds.length) ids = ids.filter((ticket) => !settledIds.includes(ticket))
    updateCass((d) => {
      const hv = d.harvests[commodity]
      if (!hv.assign) hv.assign = {}
      for (const ticket of ids) {
        const next = { ...(hv.assign[ticket] || {}), contractId }
        delete next.split
        delete next.auto
        delete next.provisional
        hv.assign[ticket] = next
      }
    })
    const label = growerOptions.find(([id]) => id === contractId)?.[1] || 'that contract'
    setPlaceNote(`Assigned ${label} to ${ids.length} load${ids.length === 1 ? '' : 's'}.${settledIds.length ? ` ${settledIds.length} settled load${settledIds.length === 1 ? ' was' : 's were'} not changed.` : ''}`)
  }

  function assignByPriority() {
    let result = { placed: 0, split: 0, overfilled: 0 }
    updateCass((d) => {
      result = Entry.placeByPriority(d, { growers })
    })
    if (!result.placed) setPlaceNote('No loads were waiting. Loads with a grower and moisture, and no contract chosen, are placed by contract date; loads with no tons yet stay provisional until tons are entered.')
    else setPlaceNote(`Placed ${result.placed} load${result.placed === 1 ? '' : 's'} by contract date${result.moved ? ` (${result.moved} moved from another contract)` : ''}${result.split ? `, ${result.split} split across two contracts at the contract amount` : ''}${result.overfilled ? `. ${result.overfilled} went past the last contract's amount` : ''}. Loads you set by hand, settled loads and loads already placed with tons were not touched.`)
  }

  async function routeAssigned(tickets) {
    const ids = tickets.filter((ticket) => lines.some((line) => line.ticketNumber === ticket && line.destinationId))
    if (!ids.length) {
      setPlaceNote('Choose a delivery location on the loads first.')
      return
    }
    const groups = new Map()
    for (const ticket of ids) {
      const line = lines.find((item) => item.ticketNumber === ticket)
      const key = line?.destinationId || ''
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(ticket)
    }
    for (const [destinationId, group] of groups) await assignPlaces(group, destinationId)
  }

  function chooseMoisture(line, choice) {
    if (choice !== 'auto') {
      const alt = line.moistureAlternatives || {}
      const target = choice === 'lab' ? alt.lab : alt.truck || alt.range
      const now = line.moistureNeeded ? 'no moisture' : `${line.moistureSourceLabel} ${fmtPct(line.moisturePct)}`
      const message = target
        ? `Ticket ${line.ticketNumber} now uses ${now}. Use ${target.label} ${fmtPct(target.moisturePct)} instead? Pay tons and grower pay for this load will be recalculated.`
        : `Ticket ${line.ticketNumber} has no ${choice === 'lab' ? 'lab import' : 'in-house'} value. It will show Moisture needed until one exists. Continue?`
      if (!window.confirm(message)) return
    }
    updateCass((d) => {
      M.Moist.setMoistureChoice(d.harvests[commodity], line.ticketNumber, choice)
    })
  }

  function setLoadMoisture(ticket, text) {
    const value = String(text).trim()
    const parsed = Number(value)
    const line = lines.find((item) => String(item.ticketNumber).trim() === String(ticket).trim())
    const problem = parsed === Number(line?.moisturePct) ? '' : moistureProblem(value, commodity)
    setPlaceNote(problem && `Ticket ${ticket}: ${problem} The moisture was not saved.`)
    if (problem) return false
    updateCass((d) => {
      const hv = d.harvests[commodity]
      hv.loads = (hv.loads || []).map((load) => {
        if (String(load.ticketNumber).trim() !== String(ticket).trim()) return load
        if (value !== '' && Number.isFinite(parsed) && parsed > 0 && parsed === Number(load.moisturePct)) return load
        if (value === '' && load.moisturePct == null) return load
        return M.DS.typeMoisture(load, value)
      })
    })
    return true
  }

  function setHold(ticket, on) {
    updateCass((d) => {
      if (on) d.harvests[commodity].holds[ticket] = true
      else delete d.harvests[commodity].holds[ticket]
    })
  }

  function mergeImported(existing, incoming, keyOf) {
    const keyed = new Map()
    const unkeyed = []
    for (const row of existing || []) {
      const key = keyOf(row)
      if (key) keyed.set(key, row)
      else unkeyed.push(row)
    }
    for (const row of incoming || []) {
      const key = keyOf(row)
      if (key) keyed.set(key, row)
      else unkeyed.push(row)
    }
    return [...keyed.values(), ...unkeyed]
  }

  function applyImportedHarvest(draft, id, built, merged, paths, extraNote = '') {
    const hv = draft.harvests[id]
    const forOneTicket = (hv.samples || []).filter((sample) => sample.ticketNumber)
    hv.samples = [
      ...mergeImported(
        (hv.samples || []).filter((sample) => !sample.ticketNumber),
        built.samples || [],
        (sample) => String(sample.sampleId || sample.labNumber || '').trim(),
      ),
      ...forOneTicket,
    ]
    hv.paths = paths
    const truckCount = new Set(hv.loads.map((load) => load.truckNumber).filter(Boolean)).size
    const haulerCount = new Set(hv.loads.map((load) => load.haulerName).filter(Boolean)).size
    hv.fileNote = `${merged.added + merged.updated} imported or updated;${merged.settled ? ` ${merged.settled} settled and not changed;` : ''}${merged.stopped ? ` ${merged.stopped} not saved, because another load has the ticket number (open this file in Scale Import to compare them);` : ''} ${hv.loads.length} scale loads, ${hv.samples.length} lab samples, ${built.matchedLoads || 0} newly lab-matched, ${built.unmatchedLoads || 0} needing a sample, ${truckCount} truck numbers${haulerCount ? `, ${haulerCount} haulers` : ''} for ${M.commodityLabel(id)}.${extraNote ? ` ${extraNote}` : ''}`
  }

  async function importFiles(withLab, mixed = false) {
    const desk = window.hmcDesktop
    if (!desk || !desk.buildHarvestDay || (mixed && !desk.buildMixedHarvestDays)) {
      updateCass((d) => {
        d.harvests[commodity].fileNote = 'Scale and lab files can be picked in the desktop app.'
      })
      return
    }
    const scale = await desk.pickHarvestFile('scale')
    if (!scale || !scale.ok) return
    let labPath = null
    if (withLab) {
      const lab = await desk.pickHarvestFile('lab')
      if (!lab || !lab.ok) return
      labPath = lab.path
    }
    setBusy('Reading files…')
    try {
      const built = mixed
        ? await desk.buildMixedHarvestDays({
            scalePath: scale.path,
            labPath,
            scaleOnly: !withLab,
            genericSilageProfileId: commodity,
          })
        : await desk.buildHarvestDay({ scalePath: scale.path, labPath, scaleOnly: !withLab, profileId: commodity })
      if (!built || !built.ok) throw new Error(built?.message || 'Could not read those files.')
      const paths = { scalePath: scale.path, labPath }
      const warnings = [...(built.warnings || []), ...(mixed ? Object.entries(built.commodities || {}) : [[commodity, built]]).flatMap(([id, result]) => dropImpossible(result, id))]
      const hmc = (mixed && built.hmcTickets) || []
      const store = D.useStore.getState()
      const lists = mixed ? Object.entries(built.commodities || {}).map(([id, result]) => [id, result.loads]) : [[commodity, built.loads]]
      const byCommodity = Object.fromEntries([['hmc', hmc], ...lists].filter(([, loads]) => loads?.length).map(([id, loads]) => [id, loads.map((load, rowNo) => ({ ...load, tons: load.tons ?? load.wetTons, commodity: id, rowNo }))]))
      let out = null
      const kept = saveStep(() => {
        updateCass((d) => {
          const known = { hmcLoads: store.loads, growers: store.growers }
          const place = Identity.locationOfFile(d, Object.values(byCommodity).flat(), known)
          out = Scale.saveTickets(d, byCommodity, { ...known, newId, place, whenText: fmtWhen })
          const hmcNote = out.results.hmc ? ` ${Scale.hmcText(out.results.hmc)}` : ''
          const merged = (id) => out.results[id] || { added: 0, updated: 0 }
          if (mixed) {
            for (const [id, result] of Object.entries(built.commodities || {})) {
              applyImportedHarvest(d, id, result, merged(id), paths)
            }
            const loaded = Object.keys(built.commodities || {})
            const review = warnings.length ? ` ${warnings.length} row${warnings.length === 1 ? '' : 's'} left out for review.` : ''
            d.harvests[commodity].fileNote = loaded.length
              ? `Mixed import updated ${loaded.map((id) => M.commodityLabel(id)).join(', ')}. Other commodities already in progress were kept.${loaded.some((id) => merged(id).stopped) ? ' Some loads were not saved, because another load has the ticket number. Open this file in Scale Import to compare them.' : ''}${hmcNote}${review}`
              : `No CASS commodity loads were found.${hmcNote}${review}`
          } else {
            applyImportedHarvest(d, commodity, built, merged(commodity), paths, warnings.length ? `${warnings.length} other-commodity row${warnings.length === 1 ? '' : 's'} were kept out. Use Scale import to bring in every commodity.` : '')
          }
          if (d.harvests.dry_corn) Entry.settleProvisional(d, { growers })
        })
        if (out.fill.length) store.applyScaleTons(out.fill)
        const profiles = Haulers.createdText(createScaleProfiles(out.saved, out.hmcTickets))
        if (profiles) updateCass((d) => { d.harvests[commodity].fileNote += ` ${profiles}` })
      })
      if (!kept.ok) {
        setPlaceNote(kept.message)
        return
      }
      setImportUndo(() => kept.undo)
      const voided = built.voided ? `${built.voided} VOID ticket${built.voided === 1 ? '' : 's'} skipped.` : ''
      setPlaceNote([Scale.mismatchText(out.results), voided, ...warnings].filter(Boolean).join(' '))
    } catch (error) {
      updateCass((d) => {
        d.harvests[commodity].fileNote = error.message
      })
    } finally {
      setBusy('')
    }
  }

  const growerOptions = contracts.map((c) => [c.id, `${growerName(c.growerId)} — ${c.name || 'Contract'}${!dry && c.harvestYear ? ` (${c.harvestYear})` : ''}`])
  const toChoose = lines.filter((line) => line.contractProblem === 'choose').length
  const noPrice = lines.filter((line) => line.contractProblem === 'price').length
  const wrongYear = lines.filter((line) => line.contractProblem === 'year').length
  const haulerOptions = truckingCompanies.filter((t) => t.active !== false).map((t) => [t.id, t.name])
  const chopperOptions = s.choppers.filter((c) => c.active !== false).map((c) => [c.id, c.name])

  return (
    <div className="page cass-page">
      <Header
        kicker={fixedCommodity ? 'Harvest Day' : 'Corn · Alfalfa · Sorghum · Small grains'}
        title={harvestDay ? `${M.commodityLabel(fixedCommodity)} load list` : fixedCommodity ? M.commodityLabel(fixedCommodity) : 'CASS'}
        lead={dry ? 'Dry corn harvest. Every load with a moisture is paid from its corrected bushels, with the moisture premium or discount shown on each load. The base moisture, shrink, and premium table are under Pricing rules on this screen.' : 'Silage harvest by commodity. Every load with a moisture, from the lab file or an in-house reading for its own field, is paid from its adjusted tons. A moisture reading over the cap is a harvest stop, not a hold on the check.'}
      />
      <CommodityBar note={ruleNote(commodity, pricing)}>
        {fixedCommodity ? null : <CommodityPicker value={commodity} onChange={setCommodity} include={M.CASS_SCREEN_IDS} label="Working commodity" />}
      </CommodityBar>
      <ProfileFlags />
      {harvestDay ? null : <HandLoad key={commodity} commodity={commodity} lines={lines} edit={editLoad?.commodity === commodity ? editLoad : null} />}
      {harvestDay ? null : <HeldLoads commodity={commodity} />}

      <section className="panel panel-pad">
        <div className="btn-row" style={{ marginTop: 0 }}>
          {dry ? (
            <button type="button" className="btn btn-primary" disabled={Boolean(busy)} onClick={() => void importFiles(false)}>
              Import scale file
            </button>
          ) : (
            <Fragment>
              <button type="button" className="btn btn-primary" disabled={Boolean(busy)} onClick={() => void importFiles(true)}>
                Import this commodity
              </button>
              <button type="button" className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => void importFiles(false)}>
                Import this commodity — scale only
              </button>
              <button type="button" className="btn btn-primary" disabled={Boolean(busy)} onClick={() => void importFiles(true, true)}>
                Import mixed scale + lab
              </button>
            </Fragment>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() =>
              updateCass((d) => {
                d.harvests[commodity].holds = {}
              })
            }
          >
            Clear holds
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => (openSection ? openSection('pricing') : setScreen('pricing'))}>
            Pricing rules
          </button>
          {dry ? null : (
            <button type="button" className="btn btn-secondary" onClick={() => setScreen('pgcil')}>
              PGCIL math
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => (openSection ? openSection('settlements') : setScreen('settlements'))}>
            Settlements
          </button>
        </div>
        <p className="muted" style={{ marginBottom: 0 }}>{busy || harvest.fileNote || 'No scale file loaded for this commodity yet.'}</p>
        <UndoButton
          undo={importUndo}
          label="Undo this import"
          doneText="Import undone. The loads are as they were before it."
          onDone={(text) => {
            setImportUndo(null)
            setPlaceNote(text)
          }}
        />
        {dry ? (
          <p className="muted" style={{ marginBottom: 0 }}>
            A scale file brings in the tickets and weights. Moisture comes from a GAC reading with the same Sample ID as the ticket, or type it on the load in the table (or when you add a load by hand). Scale rows whose product reads “Dry Corn” are sorted here.
          </p>
        ) : (
        <p className="muted" style={{ marginBottom: 0 }}>
          A mixed import sorts only rows with an explicit commodity/product or lab feedstuff. HMC tickets fill tons on their Harvest Day loads, or wait on Harvest Day for moisture and bushel weight. “Silage” rows use the commodity selected above. It updates only commodities found in that import and leaves other commodities already in progress alone. A lab sample must match one scale customer inside the same commodity; ambiguous or unidentified rows are left out for review instead of guessed.
        </p>
        )}
      </section>

      {dry ? null : <LabSamples commodity={commodity} />}

      {dry ? null : <InhouseMoisture commodity={commodity} lines={lines} moisture={moisture} />}

      <Results
        cells={[
          ['Loads', String(totals.loads)],
          ...(dry ? [] : [['Over cap', String(totals.overCap), totals.overCap ? 'is-warn' : '']]),
          ['Moisture needed', String(totals.moistureNeeded), totals.moistureNeeded ? 'is-warn' : ''],
          ...(heldCount ? [['Needs grower / field', String(heldCount), 'is-warn']] : []),
          ...(dry ? [['Corrected bushels', fmtTons(totals.correctedBushels, 0)]] : [['Pay tons', fmtTons(totals.payTons)]]),
          ...(dry ? [['Corn value', fmtMoney(totals.cornValue)], ['Moisture premium / discount', fmtMoney(totals.moistureAdjust)], ...(totals.fmDock ? [['Foreign material dock', fmtMoney(totals.fmDock)]] : []), [Checkoff.getActiveConfig().hasAssessment ? Checkoff.getActiveConfig().assessmentName : 'State Corn Assessment (None)', fmtMoney(totals.assessment)]] : []),
          ['Grower on check', fmtMoney(totals.growerOnCheck), 'is-good'],
          ['Held off check', fmtMoney(totals.growerHeld), totals.held ? 'is-warn' : ''],
          ...(dry ? [] : [['Chopping', fmtMoney(totals.chopping), totals.chopperHeld ? 'is-warn' : '']]),
          ...(alfalfa
            ? [
                ['Swathing', fmtMoney(totals.swathing)],
                ['Merging', fmtMoney(totals.merging)],
              ]
            : []),
          ...(showOther ? [['Other', fmtMoney(totals.other)]] : []),
          ...(dry ? [] : [['Trucking + fuel', fmtMoney(totals.trucking + totals.fuelSurcharge)], ['PGCIL total', fmtMoney(totals.pgcil)]]),
        ]}
      />

      <ChopperHoldNote holds={M.chopperHolds(lines)}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
          updateCass((d) => {
            d.views = { ...(d.views || {}), settlements: commodity, settlementsKind: 'chopper' }
          })
          setScreen('settlements')
        }}>
          Fix it on Settlements
        </button>
      </ChopperHoldNote>

      <section ref={listPanel} className="panel panel-pad cass-table-panel" data-loads-list={commodity}>
        <div className="cass-toolbar">
          <div className="btn-row" style={{ marginTop: 0 }}>
            {[
              ['all', 'All'],
              ...(dry ? [] : [['refused', 'Over cap']]),
              ['held', 'Held'],
              ['accepted', 'Paid'],
              ['unmatched', dry ? 'No moisture' : 'Moisture needed'],
              ...(missing.size ? [['missing', `Missing info (${missing.size.toLocaleString('en-US')})`]] : []),
              ['nocontract', 'Unsure contract'],
              ['unsure', 'Unsure field / delivery'],
            ].map(([id, text]) => (
              <button key={id} type="button" className={`chip${filter === id ? ' is-active' : ''}`} onClick={() => setFilter(id)}>
                {text}
              </button>
            ))}
          </div>
          <div className="field" style={{ minWidth: 240 }}>
            <label>Customer, ticket, or truck</label>
            <input ref={searchBox} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter" />
          </div>
          <div className="field" style={{ minWidth: 220 }}>
            <label>Delivery location</label>
            <select value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
              <option value="">Choose a scale or pit</option>
              {s.pileScales.filter((place) => place.active !== false).map((place) => (
                <option key={place.id} value={place.id}>{placeLabel(place)}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ minWidth: 260 }}>
            <label>Grower contract</label>
            <select value={contractPick} onChange={(e) => setContractPick(e.target.value)}>
              <option value="">Choose a grower contract</option>
              {growerOptions.map(([id, text]) => (
                <option key={id} value={id}>{text}</option>
              ))}
            </select>
          </div>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => assignContracts([...picked], contractPick)}>Assign contract</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => assignContracts(visible.filter((line) => !line.contractId).map((line) => line.ticketNumber), contractPick)}>Assign unsure contracts</button>
            {dry ? <button type="button" className="btn btn-secondary btn-sm" data-assign-priority="1" onClick={assignByPriority}>Place waiting loads by contract date</button> : null}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { if (!placeId) { setPlaceNote('Choose a scale or pit first.'); return } void assignPlaces([...picked], placeId) }}>Assign selected</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { if (!placeId) { setPlaceNote('Choose a scale or pit first.'); return } void assignPlaces(visible.map((line) => line.ticketNumber), placeId) }}>Assign all shown</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { if (!placeId) { setPlaceNote('Choose a scale or pit first.'); return } void assignPlaces(visible.filter((line) => !line.destinationId).map((line) => line.ticketNumber), placeId) }}>Assign unsure shown</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void routeAssigned([...picked].length ? [...picked] : visible.map((line) => line.ticketNumber))}>Road miles</button>
          </div>
        </div>
        {fullList.map((item) => <div key={item.growerId} className="banner warn" style={{ marginTop: 8 }} data-contracts-full={item.growerId}>{item.message}</div>)}
        {toChoose || wrongYear || noPrice ? (
          <div className="banner warn missing-strip" data-contract-strip="1">
            <span>
              {toChoose ? `${toChoose.toLocaleString('en-US')} load${toChoose === 1 ? ' fits' : 's fit'} more than one contract, and the field does not settle it. Choose the contract on each load, or list the field on its contract. ` : ''}
              {noPrice ? `${noPrice.toLocaleString('en-US')} load${noPrice === 1 ? ' is' : 's are'} from a field whose contract has no price. Type the price on the contract. ` : ''}
              {wrongYear ? `${wrongYear.toLocaleString('en-US')} load${wrongYear === 1 ? ' has' : 's have'} no contract for the year ${wrongYear === 1 ? 'it was' : 'they were'} delivered. ` : ''}
              These loads are not priced until they have a contract.
            </span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setFilter('nocontract')}>Show them</button>
          </div>
        ) : null}
        {missing.size ? (
          <div className="banner warn missing-strip" data-missing-strip="1">
            <span>{missing.size.toLocaleString('en-US')} load{missing.size === 1 ? '' : 's'} from the scale {missing.size === 1 ? 'is' : 'are'} missing a grower, hauler, field, or truck the app knows.</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={openMissingInfo}>Fill in missing information</button>
          </div>
        ) : null}
        {placeNote ? <NoteLine text={placeNote} style={{ margin: '8px 0 0' }} /> : null}
        {sampleNote ? <div className="banner ok" style={{ marginTop: 8 }} data-label-note="1">{sampleNote}</div> : null}
        <div className="dairy-table-scroll cass-scroll">
          <table className="data-table cass-loads">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Select shown loads"
                    checked={visible.length > 0 && visible.every((line) => picked.has(line.ticketNumber))}
                    onChange={(e) => toggleShown(e.target.checked)}
                  />
                </th>
                <th>Ticket</th>
                <th>When</th>
                <th>Scale customer</th>
                <th>Truck</th>
                <th>Contract</th>
                {alfalfa ? <th>Cutting</th> : null}
                {dry ? null : <th>Hauler</th>}
                {dry ? null : <th>Chopper</th>}
                <th>Wet tons</th>
                <th>Moisture</th>
                {dry ? <th>Corrected bu</th> : <th>Pay tons</th>}
                {dry ? <th>Moisture range</th> : null}
                {dry ? <th>Premium / discount</th> : null}
                {dry ? <th>{Checkoff.getActiveConfig().shortLabel}</th> : null}
                {dry ? null : <th>Miles</th>}
                {dry ? null : <th>Delivered to</th>}
                <th>Status</th>
                <th>Hold</th>
                <th>Grower</th>
                {dry ? null : <th>Chopping</th>}
                {alfalfa ? <th>Swathing</th> : null}
                {alfalfa ? <th>Merging</th> : null}
                {showOther && !dry ? <th>Other</th> : null}
                {dry ? null : <th>Trucking</th>}
                {dry ? null : <th>PGCIL</th>}
                {dry ? null : <th>Sample</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((line) => (
                <tr key={line.ticketNumber} className={line.holdGrower ? 'cass-row-held' : line.overCap || line.moistureNeeded ? 'cass-row-over' : ''}>
                  <td>
                    <input type="checkbox" aria-label={`Select ticket ${line.ticketNumber}`} checked={picked.has(line.ticketNumber)} onChange={(e) => togglePicked(line.ticketNumber, e.target.checked)} />
                  </td>
                  <td>
                    {line.ticketNumber}
                    <div><button type="button" className="btn btn-secondary btn-sm" data-edit-load={line.ticketNumber} aria-label={`Edit ticket ${line.ticketNumber}`} onClick={() => setEditLoad({ ticket: line.ticketNumber, commodity })}>Edit</button></div>
                    {missing.has(String(line.ticketNumber)) ? <div><span className="flag flag-warn" data-missing-flag={line.ticketNumber}>Needs {missing.get(String(line.ticketNumber)).join(', ')}</span></div> : null}
                  </td>
                  <td>{fmtWhen(line.arrivedAt, line.arrivedWall)}</td>
                  <td>
                    <div>{line.customer}</div>
                    {line.growerId ? <div className="muted">{growerName(line.growerId)}</div> : null}
                  </td>
                  <td>
                    <div>{line.truckNumber || '—'}</div>
                    {line.haulerName ? <div className="muted">{line.haulerName}</div> : null}
                  </td>
                  <td>
                    <select value={line.contractId || (line.contractPinned ? '' : '__auto__')} disabled={Boolean(dry && line.settled)} onChange={(e) => setAssign(line.ticketNumber, 'contractId', e.target.value)}>
                      <option value="__auto__">Match grower name</option>
                      <option value="">No contract</option>
                      {growerOptions.map(([id, text]) => (
                        <option key={id} value={id}>
                          {text}
                        </option>
                      ))}
                    </select>
                    {!line.contractPinned && line.contractId ? <div className="muted">{line.contractField ? `Matched by field: ${line.contractField}` : 'Matched from the scale name'}</div> : null}
                    {line.contractProblem === 'choose' ? (
                      <div className="contract-ask" data-contract-ask={line.ticketNumber}>
                        <strong>{line.contractCandidates.length} contracts fit. Which one?</strong>
                        <span className="muted">{line.contractWhy}</span>
                        {line.contractCandidates.map((id) => {
                          const contract = contracts.find((item) => item.id === id)
                          return (
                            <button key={id} type="button" className="btn btn-secondary btn-sm" onClick={() => setAssign(line.ticketNumber, 'contractId', id)}>
                              {contract?.name || 'Contract'}{contract?.pricePerPayTon > 0 ? `, ${fmtMoney(contract.pricePerPayTon)}` : ''}
                            </button>
                          )
                        })}
                      </div>
                    ) : line.contractProblem ? (
                      <div><span className="flag flag-warn" data-contract-year={line.ticketNumber}>{M.contractProblemText(line)}</span></div>
                    ) : null}
                    {dry && line.settled ? <div className="muted" data-settled-load={line.ticketNumber}><span className="flag">Settled</span> {line.settledAs === 'paid' ? 'Paid' : 'Finalized'}{line.settledAt ? ` ${String(line.settledAt).slice(0, 10)}` : ''}. It does not move. Unsettle it in Settlements to change it.</div> : null}
                    {dry && line.contractProvisional ? <div className="muted" data-provisional-load={line.ticketNumber}>Provisional: no tons yet. Placed again by contract date when tons are entered.</div> : null}
                    {dry && line.contractAuto && !line.contractProvisional && (line.portions || []).length <= 1 ? <div className="muted">By contract date</div> : null}
                    {dry && (line.portions || []).length > 1 ? (
                      <div className="muted" data-split-load={line.ticketNumber}>
                        Split by contract amount: {line.portions.map((part) => `${growerOptions.find(([id]) => id === part.contractId)?.[1]?.split(' — ')[1] || 'Contract'} ${fmtTons(part.correctedBushels, 1)} bu`).join(' + ')}
                      </div>
                    ) : null}
                  </td>
                  {alfalfa ? (
                    <td>
                      <select value={line.cutting || ''} onChange={(e) => setAssign(line.ticketNumber, 'cutting', e.target.value)}>
                        <option value="">—</option>
                        {M.CUTTINGS.map((cutting) => (
                          <option key={cutting.id} value={cutting.id}>
                            {cutting.label}
                          </option>
                        ))}
                      </select>
                    </td>
                  ) : null}
                  {dry ? null : (
                    <td>
                      <select value={line.truckingCompanyId} onChange={(e) => setAssign(line.ticketNumber, 'truckingCompanyId', e.target.value)}>
                        <option value="">—</option>
                        {haulerOptions.map(([id, text]) => (
                          <option key={id} value={id}>
                            {text}
                          </option>
                        ))}
                      </select>
                    </td>
                  )}
                  {dry ? null : (
                    <td>
                      <select value={line.chopperId} onChange={(e) => setAssign(line.ticketNumber, 'chopperId', e.target.value)}>
                        <option value="">—</option>
                        {chopperOptions.map(([id, text]) => (
                          <option key={id} value={id}>
                            {text}
                          </option>
                        ))}
                      </select>
                      {line.chopperParts ? <div className="muted">Field split by percentage</div> : null}
                    </td>
                  )}
                  <td>
                    <div>{fmtTons(line.wetTons)}</div>
                    {line.netLb ? <div className="muted">{Number(line.netLb).toLocaleString()} lb net</div> : null}
                  </td>
                  {dry ? (
                    <td>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        className="cass-moisture-input"
                        aria-label={`Moisture percent for ticket ${line.ticketNumber}`}
                        data-dry-moisture={line.ticketNumber}
                        defaultValue={line.moisturePct ?? ''}
                        key={`${line.ticketNumber}-${line.moisturePct ?? ''}`}
                        onBlur={(e) => {
                          if (!setLoadMoisture(line.ticketNumber, e.target.value)) e.target.value = line.moisturePct ?? ''
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur()
                        }}
                      />
                      <div className="muted" data-moisture-source={line.moistureSource} data-dry-moisture-source={line.ticketNumber}>
                        {line.moistureNeeded ? line.moistureSourceLabel : `${line.moistureSourceLabel}${line.testWeightLbsBu ? ` · ${line.testWeightLbsBu} lb/bu` : ''}`}
                      </div>
                      {line.moisturePct != null ? (
                        <button type="button" className="btn btn-secondary btn-sm" data-print-label={line.ticketNumber} onClick={() => printDryCornLabel(line, growerName(line.growerId)).then(setSampleNote)}>
                          Print label
                        </button>
                      ) : null}
                    </td>
                  ) : (
                    <td>
                      {line.moistureNeeded ? <span className="flag flag-warn" title={line.moistureNote} data-moisture-needed-flag="1">Moisture needed</span> : <div>{fmtPct(line.moisturePct)}</div>}
                      <div className="muted" data-moisture-source={line.moistureSource}>{line.moistureNeeded ? line.moistureFieldLabel || 'No field' : line.moistureSourceLabel}{line.moistureOverridden ? ' (chosen)' : ''}</div>
                      {line.moistureAlternatives && ((line.moistureAlternatives.lab && (line.moistureAlternatives.truck || line.moistureAlternatives.range)) || line.moistureOverridden) ? (
                        <select aria-label={`Moisture source for ticket ${line.ticketNumber}`} value={line.moistureChoice || 'auto'} onChange={(e) => chooseMoisture(line, e.target.value)}>
                          <option value="auto">Standard rule</option>
                          <option value="lab">Lab import</option>
                          <option value="inhouse">In-house</option>
                        </select>
                      ) : null}
                      {line.moistureConflict ? <div className="muted">Sources differ</div> : null}
                      {line.matched && line.moistureSource === 'lab' && (line.sampleId || line.labNumber) && (harvest.samples || []).length ? (
                        <button type="button" className="btn btn-secondary btn-sm" data-drop-test={line.sampleId || line.labNumber} onClick={() => dropLabTest(commodity, line.sampleId || line.labNumber)}>
                          Drop test
                        </button>
                      ) : null}
                    </td>
                  )}
                  {dry ? (
                    <td>
                      <div>{line.dryCorn ? `${fmtTons(line.dryCorn.correctedBushels, 1)} bu` : '—'}</div>
                      {line.dryCorn ? <div className="muted">{fmtTons(line.dryCorn.correctedTons, 3)} t</div> : null}
                    </td>
                  ) : (
                    <td>{fmtTons(line.payTons)}</td>
                  )}
                  {dry ? <td>{line.dryCorn ? `${line.dryCorn.bandRange || 'No range'}` : '—'}</td> : null}
                  {dry ? <td>{line.dryCorn ? <div>{fmtMoney(line.dryCorn.premium)}<div className="muted">{M.DC.perBuLabel(line.dryCorn.moisturePerBu)}{line.dryCorn.overnightApplied ? ' · overnight' : ''}</div>{line.dryCorn.fmDock ? <div className="muted">FM dock {fmtMoney(line.dryCorn.fmDock)}</div> : null}</div> : '—'}</td> : null}
                  {dry ? <td>{line.dryCorn ? fmtMoney(line.dryCorn.assessment) : '—'}</td> : null}
                  {dry ? null : <td>{line.miles == null ? '—' : fmtTons(line.miles)}</td>}
                  {dry ? null : (
                    <td>
                      <select value={line.destinationId || ''} onChange={(e) => void assignPlaces([line.ticketNumber], e.target.value)}>
                        <option value="">—</option>
                        {s.pileScales.filter((place) => place.active !== false || place.id === line.destinationId).map((place) => (
                          <option key={place.id} value={place.id}>{placeLabel(place)}</option>
                        ))}
                      </select>
                      {line.destinationId && line.miles == null ? <div className="muted">Needs the field entrance and a pin</div> : null}
                    </td>
                  )}
                  <td>
                    <span className={`flag ${line.holdGrower || line.overCap || line.contractStatus !== 'accepted' ? 'flag-warn' : ''}`}>{statusLabel(line, dry)}</span>
                  </td>
                  <td>
                    <input type="checkbox" checked={line.holdGrower} onChange={(e) => setHold(line.ticketNumber, e.target.checked)} aria-label="Hold grower" />
                  </td>
                  <td>{line.holdGrower ? <span className="cass-held">{fmtMoney(line.growerHeld)} held</span> : fmtMoney(line.growerOnCheck)}</td>
                  {dry ? null : <td>{line.chopperHold ? <span className="cass-held">Not payable yet</span> : fmtMoney(line.pgcil.chopping)}</td>}
                  {alfalfa ? <td>{fmtMoney(line.pgcil.swathing)}</td> : null}
                  {alfalfa ? <td>{fmtMoney(line.pgcil.merging)}</td> : null}
                  {showOther && !dry ? <td>{fmtMoney(line.pgcil.other)}</td> : null}
                  {dry ? null : <td>{fmtMoney(line.pgcil.trucking + line.pgcil.fuelSurcharge)}</td>}
                  {dry ? null : <td>{fmtMoney(line.pgcil.total)}</td>}
                  {dry ? null : <td>{line.sampleId || line.labNumber || (line.moistureSource === 'inhouse-truck' || line.moistureSource === 'inhouse-range' ? 'In-house' : '—')}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length ? <Empty>No loads on this filter.</Empty> : null}
        </div>
        <p className="muted cass-hint">
          {dry ? `Moisture comes from the GAC unit or is typed per load; a typed value is saved when you leave the box. The moisture range, premium or discount, and the ${Checkoff.getActiveConfig().assessmentName} are figured from Pricing rules. ` : null}
          Truck numbers come from the scale file. A hauler fills in from a Hauler column on that file, or from the trucking company that owns the truck number. Choosing a hauler on one load sets it for every load on that truck. A scale customer that contains a grower’s name is matched to that grower, and the load goes on that grower’s contract when only one contract fits. Extra words on the scale customer are the field.
          {alfalfa ? ' On alfalfa, the cutting picks that cutting’s price and acres. If the contract has only one cutting selected, loads use it until you choose another.' : ''}
        </p>
      </section>

      {harvestDay ? (
        <HandLoad
          commodity={commodity}
          lines={lines}
          edit={editLoad?.commodity === commodity ? editLoad : null}
          title="Change or remove a load by weight"
          intro="For a ticket already on this list: press Edit on its row, or type its ticket here, to change the gross, tare, net, date and time, or to remove the ticket. Enter new loads with the New load form at the top of Harvest Day."
        />
      ) : null}

      <FieldsPanel />
    </div>
  )
}

/** How many saved loads, in every commodity, have this field or location assigned. */
function loadsUsing(cass, key, id) {
  return Object.values(cass.harvests).reduce((sum, harvest) => sum + Object.values(harvest.assign || {}).filter((item) => item?.[key] === id).length, 0)
}

function confirmRemoval(name, used) {
  return window.confirm(`Remove ${name}? ${used ? `${used} saved load${used === 1 ? ' is' : 's are'} assigned to it and will lose it. ` : 'No saved loads are assigned to it. '}This cannot be undone.`)
}

/** Take lab samples whose moisture cannot be right out of a file that was read; returns what to say about them. */
function dropImpossible(built, commodity) {
  const wrong = (built.samples || []).map((sample) => [sample, moistureProblem(sample.moisturePct, commodity)]).filter(([, problem]) => problem)
  if (!wrong.length) return []
  const out = new Set(wrong.map(([sample]) => sample))
  built.samples = built.samples.filter((sample) => !out.has(sample))
  return wrong.map(([sample, problem]) => `Lab sample ${sample.sampleId || sample.labNumber || ''} was left out. ${problem}`)
}

function sampleKey(sample) {
  return String(sample?.sampleId || sample?.labNumber || '').trim()
}

function sampleIsAside(sample, excluded) {
  const id = sampleKey(sample)
  if (id && excluded[id]) return true
  const lab = String(sample?.labNumber || '').trim()
  return Boolean(lab && excluded[lab])
}

function dropLabTest(commodity, id) {
  const key = String(id || '').trim()
  if (!key) return
  updateCass((d) => {
    if (!d.harvests[commodity].excluded) d.harvests[commodity].excluded = {}
    d.harvests[commodity].excluded[key] = true
  })
}

function restoreLabTest(commodity, id) {
  updateCass((d) => {
    delete d.harvests[commodity].excluded[id]
  })
}

function LabSamples({ commodity }) {
  const s = useCass()
  const harvest = s.harvests[commodity]
  const excluded = harvest.excluded || {}
  const samples = (harvest.samples || []).filter((sample) => sampleKey(sample))
  const active = samples.filter((sample) => !sampleIsAside(sample, excluded))
  const aside = samples.filter((sample) => sampleIsAside(sample, excluded))
  return (
    <section className="panel panel-pad cass-section" data-lab-samples="1">
      <h2 className="section-title">Lab samples</h2>
      <p className="muted">Drop a moisture or dry-matter test after it has been matched. The other samples for that scale customer cover those loads. Restore puts the test back.</p>
      {active.length ? (
        <div className="dairy-table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Test</th>
                <th>Scale customer</th>
                <th>When</th>
                <th>Moisture</th>
                <th>Dry matter</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {active.map((sample) => {
                const id = sampleKey(sample)
                return (
                  <tr key={`${id}|${sample.ticketNumber || ''}`}>
                    <td>{id}</td>
                    <td>{sample.customer || (sample.ticketNumber ? `Ticket ${sample.ticketNumber}` : '—')}</td>
                    <td>{fmtWhen(sample.sampledAt)}</td>
                    <td>{fmtPct(sample.moisturePct)}</td>
                    <td>{fmtPct(sample.dryMatterPct)}</td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" data-drop-test={id} onClick={() => dropLabTest(commodity, id)}>
                        Drop test
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{samples.length ? 'Every lab test for this commodity is set aside.' : 'No lab file is loaded for this commodity yet. Import the lab file above, and each matched test is listed here.'}</p>
      )}
      {aside.length ? (
        <div className="btn-row">
          {aside.map((sample) => {
            const id = sampleKey(sample)
            return (
              <button key={`${id}|${sample.ticketNumber || ''}`} type="button" className="chip" onClick={() => restoreLabTest(commodity, id)}>
                Restore {id}
              </button>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}

async function routeMiles(field, pile) {
  const from = { lat: Number(field.lat), lng: Number(field.lng) }
  const to = { lat: Number(pile.lat), lng: Number(pile.lng) }
  if (window.hmcDesktop && window.hmcDesktop.routeMiles) {
    const result = await window.hmcDesktop.routeMiles(from, to)
    if (!result || !result.ok) throw new Error((result && result.message) || 'No driving route')
    return result.miles
  }
  const response = await fetch(F.osrmRouteUrl(from, to))
  if (!response.ok) throw new Error(`Route HTTP ${response.status}`)
  const miles = F.milesFromOsrm(await response.json())
  if (miles == null) throw new Error('No driving route')
  return miles
}

function FieldsPanel() {
  const s = useCass()
  const truckingCompanies = D.useStore((st) => st.truckingCompanies)
  const growers = D.useStore((st) => st.growers)
  const [note, setNote] = R.useState('')
  const [scouting, setScouting] = R.useState('')
  const setField = (id, key, value) =>
    updateCass((d) => {
      const field = d.fields.find((f) => f.id === id)
      if (field) field[key] = value
    })
  const coord = (text) => (String(text).trim() === '' ? null : Number(text))

  async function routeOne(field) {
    const pile = s.pileScales.find((p) => p.id === field.pileScaleId)
    if (field.lat == null || field.lng == null || !pile || pile.lat == null || pile.lng == null) {
      setNote('Each route needs the field entrance and the pile scale latitude and longitude.')
      return
    }
    try {
      const miles = await routeMiles(field, pile)
      setField(field.id, 'routeMiles', miles)
      setNote(`${field.name || 'Field'} to ${pile.name || 'pile scale'}: ${miles.toFixed(2)} miles by road.`)
    } catch (error) {
      setNote(`Could not calculate the road miles for ${field.name || 'that field'}. Type the mileage. ${error.message || ''}`)
    }
  }

  async function routeHome(field) {
    const home = s.homeLocation || {}
    if (field.lat == null || field.lng == null || home.lat == null || home.lng == null) {
      setNote('The distance from home needs the field entrance and the home location latitude and longitude.')
      return
    }
    try {
      const miles = await routeMiles(field, home)
      setField(field.id, 'homeMiles', miles)
      setNote(`${field.name || 'Field'} to ${home.name || 'home'}: ${miles.toFixed(2)} miles by road.`)
    } catch (error) {
      setNote(`Could not calculate the road miles from home for ${field.name || 'that field'}. Type the distance. ${error.message || ''}`)
    }
  }

  return (
    <section className="panel panel-pad cass-section">
      <h2 className="section-title">Fields and loaded miles</h2>
      <p className="muted">
        Miles start at the field entrance and follow the driving route to the pile scale. A typed mileage is what gets paid. Field names match the scale customer. Set the default hauler and chopper for each field.
      </p>
      <p className="muted">
        Scales and pits are named under Company &amp; access. A field’s pile is the usual delivery point. A load can be sent to a different scale or pit from the CASS list.
        <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 8 }} onClick={() => D.useStore.getState().setScreen('admin')}>
          Scales and pits
        </button>
      </p>
      <h3 className="cass-subhead">Home location</h3>
      <p className="muted">
        The extra-mile deduct on corn silage applies only to a field more than the included miles (80) from home. At or under that distance there is no deduct. Enter the home location, then use Home route on each field, or type the distance.
      </p>
      <div className="field-grid cols-3" style={{ marginBottom: 12 }}>
        <div className="field">
          <label htmlFor="homeName">Home location name</label>
          <input id="homeName" value={s.homeLocation?.name || ''} onChange={(e) => updateCass((d) => { d.homeLocation = { ...(d.homeLocation || {}), name: e.target.value } })} />
        </div>
        <div className="field">
          <label htmlFor="homeLat">Home latitude</label>
          <input id="homeLat" type="number" step="0.000001" value={s.homeLocation?.lat ?? ''} onChange={(e) => updateCass((d) => { d.homeLocation = { ...(d.homeLocation || {}), lat: coord(e.target.value) }; for (const f of d.fields) f.homeMiles = null })} />
        </div>
        <div className="field">
          <label htmlFor="homeLng">Home longitude</label>
          <input id="homeLng" type="number" step="0.000001" value={s.homeLocation?.lng ?? ''} onChange={(e) => updateCass((d) => { d.homeLocation = { ...(d.homeLocation || {}), lng: coord(e.target.value) }; for (const f of d.fields) f.homeMiles = null })} />
        </div>
      </div>
      <h3 className="cass-subhead">Fields</h3>
      <div className="dairy-table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Field / scale name</th>
              <th>Grower</th>
              <th>Landowner</th>
              <th>Acres</th>
              <th>Year</th>
              <th>Entrance lat</th>
              <th>Entrance long</th>
              <th>Pile scale</th>
              <th>Road miles</th>
              <th>Manual miles</th>
              <th>Home road miles</th>
              <th>Home miles (typed)</th>
              <th>Hauler</th>
              <th>Chopper</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {s.fields.map((field) => (
              <tr key={field.id}>
                <td><input value={field.name || ''} onChange={(e) => setField(field.id, 'name', e.target.value)} /></td>
                <td>
                  <select value={field.growerId || ''} onChange={(e) => setField(field.id, 'growerId', e.target.value)}>
                    <option value="">—</option>
                    {growers.map((grower) => (
                      <option key={grower.id} value={grower.id}>{grower.name}</option>
                    ))}
                  </select>
                </td>
                <td><input value={field.landownerName || ''} onChange={(e) => setField(field.id, 'landownerName', e.target.value)} /></td>
                <td><input type="number" min="0" step="0.1" value={field.acres ?? 0} onChange={(e) => setField(field.id, 'acres', Number(e.target.value) || 0)} style={{ width: 80 }} /></td>
                <td><input value={field.year || ''} onChange={(e) => setField(field.id, 'year', e.target.value)} style={{ width: 70 }} /></td>
                <td><input type="number" step="0.000001" value={field.lat ?? ''} onChange={(e) => setField(field.id, 'lat', coord(e.target.value))} /></td>
                <td><input type="number" step="0.000001" value={field.lng ?? ''} onChange={(e) => setField(field.id, 'lng', coord(e.target.value))} /></td>
                <td>
                  <select value={field.pileScaleId || ''} onChange={(e) => updateCass((d) => { const f = d.fields.find((x) => x.id === field.id); f.pileScaleId = e.target.value; f.routeMiles = null })}>
                    <option value="">Choose location</option>
                    {s.pileScales.filter((place) => place.active !== false).map((p) => (
                      <option key={p.id} value={p.id}>{placeLabel(p)}</option>
                    ))}
                  </select>
                </td>
                <td>{field.routeMiles == null ? '—' : Number(field.routeMiles).toFixed(2)}</td>
                <td>
                  <input type="number" min="0" step="0.01" placeholder="Manual" value={field.milesManual === '' || field.milesManual == null ? '' : field.milesManual} onChange={(e) => setField(field.id, 'milesManual', e.target.value === '' ? '' : Number(e.target.value))} style={{ width: 90 }} />
                </td>
                <td>{field.homeMiles == null ? '—' : Number(field.homeMiles).toFixed(2)}</td>
                <td>
                  <input type="number" min="0" step="0.01" placeholder="Typed" aria-label={`Typed miles from home for ${field.name || 'field'}`} value={field.homeMilesManual === '' || field.homeMilesManual == null ? '' : field.homeMilesManual} onChange={(e) => setField(field.id, 'homeMilesManual', e.target.value === '' ? '' : Number(e.target.value))} style={{ width: 90 }} />
                </td>
                <td>
                  <select value={field.truckingCompanyId || ''} onChange={(e) => setField(field.id, 'truckingCompanyId', e.target.value)}>
                    <option value="">—</option>
                    {truckingCompanies.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <select value={field.chopperId || ''} onChange={(e) => setField(field.id, 'chopperId', e.target.value)}>
                    <option value="">—</option>
                    {s.choppers.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void routeOne(field)}>Route</button>{' '}
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void routeHome(field)}>Home route</button>{' '}
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => { if (confirmRemoval(field.name || 'this field', loadsUsing(s, 'fieldId', field.id))) updateCass((d) => { d.fields = d.fields.filter((f) => f.id !== field.id) }) }}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!s.fields.length ? <Empty>No fields yet. Add one, or paste this year’s scouting points.</Empty> : null}
      </div>
      <div className="btn-row">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() =>
            updateCass((d) => {
              d.fields.push({ id: newId('field'), name: '', acres: 0, year: String(new Date().getFullYear()), lat: null, lng: null, pileScaleId: d.pileScales[0]?.id || '', routeMiles: null, milesManual: '', homeMiles: null, homeMilesManual: '', active: true, truckingCompanyId: '', chopperId: '' })
            })
          }
        >
          Add field
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={async () => {
            for (const field of s.fields) {
              if (field.milesManual !== '' && field.milesManual != null) continue
              await routeOne(field)
            }
          }}
        >
          Calculate routes
        </button>
      </div>
      <div className="field" style={{ marginTop: 16 }}>
        <label>Scouting points for the year</label>
        <textarea rows={3} value={scouting} placeholder="field, acres, lat, lng, year" onChange={(e) => setScouting(e.target.value)} />
      </div>
      <div className="btn-row">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            const rows = F.parseScoutingTable(scouting)
            if (!rows.length) {
              setNote('Paste field, acres, latitude, longitude, and year. A header row is optional.')
              return
            }
            updateCass((d) => {
              for (const row of rows) {
                const pile = d.pileScales.find((p) => row.pileName && F.namesMatch(p.name, row.pileName))
                d.fields.push({ id: newId('field'), name: row.name, acres: row.acres, year: row.year || String(new Date().getFullYear()), lat: row.lat, lng: row.lng, pileScaleId: pile ? pile.id : d.pileScales[0]?.id || '', routeMiles: null, milesManual: '', active: true, truckingCompanyId: '', chopperId: '' })
              }
            })
            setScouting('')
            setNote(`Added ${rows.length} field${rows.length === 1 ? '' : 's'} from scouting points.`)
          }}
        >
          Add scouting points
        </button>
      </div>
      {note ? <p className="muted">{note}</p> : null}
    </section>
  )
}

export function Facilities() {
  const s = useCass()
  const MapView = D.FieldMap
  function update(id, partial) {
    updateCass((d) => {
      const place = d.pileScales.find((item) => item.id === id)
      if (place) Object.assign(place, partial)
    })
  }
  function add(kind) {
    updateCass((d) => {
      d.pileScales.push({
        id: newId('place'),
        name: '',
        kind,
        yard: '',
        address: '',
        crossroads: '',
        lat: null,
        lng: null,
        active: true,
      })
    })
  }
  return (
    <section className="panel panel-pad" style={{ marginTop: 16 }}>
      <h2 className="section-title">Scales and pits</h2>
      <p className="muted">
        Name each scale and each pit, then pin it on the map or type the address. Harvest loads can be assigned to these places one at a time or as a group, and the miles are the drive from the field entrance to that facility.
      </p>
      {s.pileScales.map((place) => (
        <div key={place.id} style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--line, #d4cdc0)' }}>
          <div className="field-grid cols-4">
            <Text label="Location name" value={place.name || ''} onChange={(value) => update(place.id, { name: value })} />
            <div className="field">
              <label>Kind</label>
              <select value={place.kind === 'pit' ? 'pit' : 'scale'} onChange={(event) => update(place.id, { kind: event.target.value })}>
                <option value="scale">Scale</option>
                <option value="pit">Pit</option>
              </select>
            </div>
            <Text label="Yard" value={place.yard || ''} onChange={(value) => update(place.id, { yard: value })} />
            <label className="check-row">
              <input type="checkbox" checked={place.active !== false} onChange={(event) => update(place.id, { active: event.target.checked })} />
              Active
            </label>
          </div>
          {MapView ? (
            <MapView
              title={place.name || (place.kind === 'pit' ? 'Pit' : 'Scale')}
              value={{ label: place.name || '', address: place.address || '', crossroads: place.crossroads || '', latitude: place.lat ?? null, longitude: place.lng ?? null }}
              onChange={(value) =>
                update(place.id, {
                  name: value.label || place.name,
                  address: value.address || '',
                  crossroads: value.crossroads || '',
                  lat: value.latitude ?? null,
                  lng: value.longitude ?? null,
                })
              }
            />
          ) : (
            <div className="field-grid cols-4" style={{ marginTop: 8 }}>
              <Text label="Address" value={place.address || ''} onChange={(value) => update(place.id, { address: value })} />
              <Text label="Crossroads" value={place.crossroads || ''} onChange={(value) => update(place.id, { crossroads: value })} />
              <Num label="Latitude" step="0.000001" min="-90" value={place.lat ?? ''} onChange={(value) => update(place.id, { lat: value === '' || value == null ? null : Number(value) })} />
              <Num label="Longitude" step="0.000001" min="-180" value={place.lng ?? ''} onChange={(value) => update(place.id, { lng: value === '' || value == null ? null : Number(value) })} />
            </div>
          )}
          <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => { if (confirmRemoval(place.name || 'this location', loadsUsing(s, 'destinationId', place.id))) updateCass((d) => { d.pileScales = d.pileScales.filter((item) => item.id !== place.id) }) }}>
            Remove location
          </button>
        </div>
      ))}
      {!s.pileScales.length ? <p className="muted">No scales or pits yet.</p> : null}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={() => add('scale')}>Add scale</button>
        <button type="button" className="btn btn-secondary" onClick={() => add('pit')}>Add pit</button>
      </div>
    </section>
  )
}

export { Num, Select, Fragment, h }
