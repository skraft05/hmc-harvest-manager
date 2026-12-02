import { setReact } from './react.js'
import { setDeps } from './deps.js'
import { settleExamples, getCass, updateCass, flushCass, blankState, M } from './store.js'
import { pdfToText } from './contractImport.cjs'
import { CassScreen, Facilities } from './cass.jsx'
import { HaulersScreen, ScaleImportScreen } from './haulers.jsx'
import { DashboardScreen } from './dashboard.jsx'
import { PgcilScreen, PricingScreen } from './pgcil.jsx'
import { GrowersScreen } from './growers.jsx'
import { FieldGround } from './fieldGround.jsx'
import { DairyScreen } from './dairy.jsx'
import { ResellScreen } from './resell.jsx'
import { SettlementsScreen } from './settlements.jsx'
import { ExportScreen } from './exportScreen.jsx'
import { AuditAllScreen } from './auditAll.jsx'
import { MathCheckScreen } from './mathCheck.jsx'
import { HarvestDayScreen } from './dryCornDay.jsx'
import Formulas from './mathFormulas.cjs'
import { RfvPricingScreen } from './rfvPricing.jsx'
import { CmeSettingsPanel, bootstrapCmeMarket, cmeApi } from './cmeClient.jsx'
import rfvMath from './rfvMath.cjs'
import CmeSync from './cmeSync.cjs'

let installed = null

/**
 * Called once by the main bundle before it renders.
 * @param {{ React: object, useStore: Function, PageHeader: Function, DocViewer: Function, printHtml: Function, newGrower: Function, calculateLoad?: Function, tranchePrice?: Function }} deps
 */
function install(deps) {
  if (installed) return installed
  setReact(deps.React)
  setDeps(deps)
  settleExamples()
  bootstrapCmeMarket()
  installed = {
    Cass: CassScreen,
    Dashboard: DashboardScreen,
    Haulers: HaulersScreen,
    ScaleImport: ScaleImportScreen,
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
    HarvestDay: HarvestDayScreen,
    Facilities,
    CmeSettings: CmeSettingsPanel,
    cme: cmeApi,
  }
  return installed
}

window.HmcCass = {
  install,
  getCass,
  updateCass,
  flushCass,
  blankState,
  math: M,
  rfvMath,
  cmeSync: CmeSync,
  formulas: Formulas,
  cme: cmeApi,
  pdfToText,
  FieldGround,
}
