import './recordGate.js'
import { setReact, h, Fragment } from './react.js'
import { D, setDeps } from './deps.js'
import { settleExamples, getCass, updateCass, flushCass, blankState, newId, recordGacLabel, M, Track, QbOnline, Closed } from './store.js'
import { pdfToText } from './contractImport.cjs'
import { printTestLabel, printCalibrationLabel } from './trackDevice.js'
import LabelSettings from './labelSettings.cjs'
import { labelLedger } from './labelLedger.js'
import { labelFlow } from './labelFlow.js'
import { whichTicket } from './ticketChoice.js'
import Identity from './loadIdentity.cjs'
import LabelLayout from './labelLayout.cjs'
import { CassScreen, Facilities } from './cass.jsx'
import { HaulersScreen, ScaleImportScreen } from './haulers.jsx'
import { LabImport } from './labImport.jsx'
import { DashboardScreen } from './dashboard.jsx'
import { PgcilScreen, PricingScreen } from './pgcil.jsx'
import { GrowersScreen } from './growers.jsx'
import { FieldGround } from './fieldGround.jsx'
import { SignedNumber } from './signedNumber.jsx'
import { fillBuyerMarkup } from './contractBuyer.cjs'
import { LabelCommoditySetup } from './labelCommoditySetup.jsx'
import LabelCommodity from './labelCommodity.cjs'
import { DairyScreen } from './dairy.jsx'
import { ResellScreen } from './resell.jsx'
import { SettlementsScreen } from './settlements.jsx'
import { ExportScreen } from './exportScreen.jsx'
import { AuditAllScreen } from './auditAll.jsx'
import { MathCheckScreen } from './mathCheck.jsx'
import { SimpleTrackScreen } from './simpleTrack.jsx'
import { HarvestDayScreen } from './dryCornDay.jsx'
import { HmcWaiting } from './heldLoads.jsx'
import { HmcImportReview } from './hmcImportReview.jsx'
import Entry from './harvestDayEntry.cjs'
import { useHarvestDayEntry, useHarvestGrower } from './harvestDayEntry.jsx'
import { moistureProblem } from './moistureLimits.cjs'
import Arrival from './arrival.cjs'
import { RfvPricingScreen } from './rfvPricing.jsx'
import { CmeSettingsPanel, bootstrapCmeMarket, cmeApi } from './cmeClient.jsx'
import { installPriceLocks } from './priceLockStore.js'
import { UpdateBanner } from './updateBanner.jsx'
import { FormulaNotice } from './formulaNotice.jsx'
import { startRecordSync } from './recordSync.js'
import { SyncNotice } from './syncNotice.jsx'
import { SaveNotice } from './saveNotice.jsx'
import { saveRecord } from './saveRecord.js'
import rfvMath from './rfvMath.cjs'
import CmeSync from './cmeSync.cjs'
import { CompanyStateSelector } from './companyStateSelector.jsx'
import CheckoffStates from './cornCheckoffStates.cjs'
import CheckoffReport from './cornCheckoffReport.cjs'
import AssessmentRules from './assessmentRules.cjs'

const checkoffApi = {
  ...CheckoffStates,
  ...CheckoffReport,
  /** The state's entry at the rate this company is charged. */
  getActiveConfig: AssessmentRules.companyConfig,
  /** The assessment on High Moisture Corn loads (negative), each at its own rule. */
  hmcAssessment: AssessmentRules.hmcAssessment,
  buildReports(growers, contracts, loads, opts = {}) {
    const cass = opts.cass !== undefined ? opts.cass : getCass()
    const { dairySettings: settings, truckUnits, truckingCompanies } = D.useStore.getState()
    return CheckoffReport.buildReports(growers, contracts, loads, { settings, truckUnits, truckingCompanies, ...opts, cass })
  },
}

/** An HMC load typed for a ticket the scale already brought in takes what the form left blank from that ticket. */
function carryScale(ticket) {
  const store = D.useStore.getState()
  const entry = M.Held.heldList(getCass().harvests.hmc).find((item) => String(item.ticketNumber).trim() === ticket)
  const load = store.loads.find((item) => String(item.ticketNumber).trim() === ticket)
  const patch = entry?.fromScale && load ? M.Held.scaleBlanks(entry, load) : {}
  const { deliveredTons, tonsConvertedFromLb, ...rest } = patch
  if (Object.keys(rest).length) D.useStore.setState({ loads: store.loads.map((item) => (item === load ? { ...item, ...rest } : item)) })
  if (deliveredTons) store.applyScaleTons([{ ticketNumber: load.ticketNumber, deliveredTons, tonsConvertedFromLb }])
  const { scaleRows, scalePlace, deliveredTons: scaleTons } = (entry?.fromScale && entry.load) || {}
  if (!load || !(scaleRows || scalePlace)) return
  updateCass((draft) => {
    const harvest = draft.harvests.hmc
    harvest.assign = { ...harvest.assign, [Identity.hmcKey(ticket)]: { loadId: load.id, scaleTons, scaleRows, scalePlace } }
  })
}

/** The main window puts this above every screen. Nothing about saved data shows while the app is locked. */
function TopBanners({ demo }) {
  return (
    <Fragment>
      <SaveNotice />
      <UpdateBanner demo={demo} />
      {demo?.pending || demo?.locked ? null : <SyncNotice />}
      {demo?.pending || demo?.locked ? null : <FormulaNotice />}
    </Fragment>
  )
}

let installed = null

/**
 * Called once by the main bundle before it renders.
 * @param {{ React: object, useStore: Function, PageHeader: Function, DocViewer: Function, printHtml: Function, newGrower: Function, calculateLoad?: Function, tranchePrice?: Function }} deps
 */
function install(deps) {
  if (installed) return installed
  setReact(deps.React)
  setDeps(deps)
  if (deps.useStore && typeof deps.useStore.getState === 'function') {
    CheckoffStates.bindStateGetter(() => deps.useStore.getState()?.companyProfile?.state)
    AssessmentRules.bindContext(() => {
      const { companyProfile: profile, loads } = deps.useStore.getState() || {}
      return { profile, loads, cass: getCass() }
    })
  }
  if (deps.useStore && typeof deps.useStore.setState === 'function') {
    deps.useStore.setState({
      allocateResellInvoiceNumber: (commodity = 'hmc') => QbOnline.allocateResellInvoiceNumber(deps.useStore, commodity),
    })
  }
  settleExamples()
  installPriceLocks()
  bootstrapCmeMarket()
  startRecordSync(deps.useStore)
  installed = {
    Cass: CassScreen,
    Dashboard: DashboardScreen,
    Haulers: HaulersScreen,
    ScaleImport: ScaleImportScreen,
    LabImport,
    Pgcil: PgcilScreen,
    Pricing: PricingScreen,
    RfvPricing: RfvPricingScreen,
    Growers: GrowersScreen,
    Dairy: DairyScreen,
    Resell: ResellScreen,
    Settlements: SettlementsScreen,
    Export: ExportScreen,
    AuditAll: AuditAllScreen,
    MathCheck: MathCheckScreen,
    SimpleTrack: SimpleTrackScreen,
    HarvestDay: HarvestDayScreen,
    HmcWaiting,
    Facilities,
    CmeSettings: CmeSettingsPanel,
    CompanyStateSelector,
    UpdateBanner: TopBanners,
    cme: cmeApi,
    checkoff: checkoffApi,
  }
  return installed
}

window.HmcCass = {
  install,
  UpdateBanner: TopBanners,
  CompanyStateSelector,
  checkoff: checkoffApi,
  getCass,
  updateCass,
  flushCass,
  blankState,
  math: M,
  closedSeasons: Closed,
  rfvMath,
  cmeSync: CmeSync,
  cme: cmeApi,
  pdfToText,
  /** The High Moisture Corn contract takes the buyer's details from Company & Access through this. */
  fillBuyerMarkup,
  FieldGround,
  /** The main bundle's number boxes that take negatives: basis, moisture discounts, labour hours adjust. */
  SignedNumber,
  /** The HMC contract import shows this before anything is saved. */
  HmcImportReview,
  /** Deleting a grower asks this for Dry Corn loads already finalized or paid. */
  settledForGrower: (growerId) => Entry.settledForGrower(getCass(), growerId),
  /** Label settings: the label setup per commodity (fields, order, margins, shift). */
  LabelCommoditySetup,
  labelCommodity: LabelCommodity,
  /** The sample label the HMC Harvest Day label function prints, and the catalog hook for it. */
  trackLabelHtml: Track.labelHtml,
  trackLabelPageFor: Track.labelPageFor,
  trackPrintPayload: Track.printPayload,
  trackTestLabelPrint: printTestLabel,
  trackCalibrationLabelPrint: printCalibrationLabel,
  migrateLabelSettings: LabelSettings.migrateLabelSettings,
  /** One automatic label per sample: Apply and Save both ask this before they print. */
  labelOnce: {
    claim: (source, sampleId) => labelLedger.claim(source, sampleId, getCass().track),
    done: labelLedger.done,
    decline: labelLedger.decline,
    release: labelLedger.release,
    state: labelLedger.state,
  },
  /** Every label goes through this: the preview in confirm mode, straight away in automatic mode. */
  labelFlow,
  labelLayout: LabelLayout,
  recordGacLabel,
  /** The Harvest Day load form (the HMC screen) reads Dry Corn through this hook; null for HMC. */
  useHarvestDayEntry,
  useHarvestGrower,
  /** Why a typed moisture cannot be right, or ''. The Harvest Day form and the Load audit editor ask before they save. */
  moistureProblem,
  /** The form's date and time boxes: empty means now. */
  arrival: Arrival,
  localDay: M.F.localDay,
  /** The Harvest Day form and the Load audit editor save through this, so "Saved" means on the disk. */
  saveRecord,
  /** The HMC entry form parks a load that has no grower or contract yet. */
  holdHmcLoad(load) {
    const impossible = moistureProblem(load.testedMoisture, 'hmc')
    if (impossible) return { ok: false, message: impossible }
    let result = { ok: false, message: 'Could not save the load.' }
    updateCass((draft) => {
      result = M.Held.holdTyped(draft.harvests.hmc, load, newId)
    })
    return { ok: result.ok, message: result.message }
  },
  dropHeldTicket(commodity, ticket) {
    const want = String(ticket || '').trim()
    if (commodity === 'hmc') carryScale(want)
    updateCass((draft) => {
      const harvest = draft.harvests[commodity]
      if (harvest) harvest.held = (harvest.held || []).filter((item) => String(item.ticketNumber).trim() !== want)
    })
  },
  whichTicket,
  heldHasTicket(commodity, ticket) {
    return M.Held.hasTicket(getCass().harvests[commodity], ticket)
  },
}
