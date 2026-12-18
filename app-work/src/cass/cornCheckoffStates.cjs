/**
 * US State Corn Checkoff / First-Handler Assessment Catalog.
 *
 * Covers all 50 US states + DC (plus an explicit "NONE" exempt option).
 * Colorado ("CO") is the default for existing companies so existing Colorado
 * behavior, labels, CARF output, and data stay 100% backward compatible.
 *
 * Pure CommonJS so both Node tests (electron/*.test.cjs) and esbuild-bundled
 * browser code (src/cass/) can require it directly.
 */

'use strict'

const DEFAULT_STATE = 'CO'

/**
 * @typedef {Object} StateCornCheckoff
 * @property {string} code - Two-letter US state code, DC, or 'NONE'
 * @property {string} name - Full state name
 * @property {boolean} hasAssessment - Whether a statutory first-handler corn checkoff applies
 * @property {'per_bushel'|'percent_of_value'|'none'} rateType
 * @property {number} ratePerBu - Dollars per 56-lb bushel (0 for percent_of_value or none)
 * @property {number} ratePct - Decimal fraction of value (e.g. 0.0025 = 0.25%)
 * @property {string} rateLabel - Human-readable rate description
 * @property {number|null} silageRatePerTon - Optional corn silage rate ($/ton), e.g. TX $0.148/ton
 * @property {string} appliesTo - Grain / HMC / silage applicability note
 * @property {string} shortLabel - Compact column/badge label ('CCA' for CO)
 * @property {string} assessmentName - Full assessment title ('Colorado Corn Assessment' for CO)
 * @property {string} formTitle - Printed remittance form heading
 * @property {string} formShortName - Short form identifier ('CARF' for CO)
 * @property {string} councilName - Promotion board / council name
 * @property {string} remitToName - Remittance recipient organization
 * @property {string} payableTo - Check payee name
 * @property {string[]} remitAddress - Mailing address lines
 * @property {string} remitPhone
 * @property {string} remitEmail
 * @property {string} portalUrl
 * @property {'monthly'|'quarterly'|'none'} reportingFrequency
 * @property {string} dueDateDescription
 * @property {number} timelyFilingRebatePct - Optional first-handler admin retention (e.g. 0.02 = 2%)
 * @property {string} exemptions
 * @property {string} notes
 * @property {boolean} needsVerification
 * @property {string} verificationNote
 * @property {string[]} sources
 */

/** @type {StateCornCheckoff[]} */
const CHECKOFF_STATES = [
  {
    code: 'AL',
    name: 'Alabama',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn (dry and HMC sold by the bushel; 56 lb/bu)',
    shortLabel: 'AL Checkoff',
    assessmentName: 'Alabama Corn Assessment',
    formTitle: 'ALABAMA WHEAT & FEED GRAINS REMITTANCE REPORT',
    formShortName: 'AL Checkoff Report',
    councilName: 'Alabama Wheat & Feed Grains Research and Market Development Program',
    remitToName: 'Alabama Dept. of Agriculture & Industries — Ag Compliance',
    payableTo: 'Alabama Department of Agriculture & Industries',
    remitAddress: ['1445 Federal Drive', 'Montgomery, AL 36107'],
    remitPhone: '(334) 240-7184',
    remitEmail: '',
    portalUrl: 'https://agi.alabama.gov',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 10th of the following month',
    timelyFilingRebatePct: 0,
    exemptions: 'Voluntary/refundable checkoff on commercial grain sales.',
    notes: 'Covers wheat, corn, grain sorghum, and oats at $0.01/bu.',
    needsVerification: false,
    verificationNote: '',
    sources: ['https://agi.alabama.gov/agcompliance/wp-content/uploads/sites/7/2023/03/Wheat.And_.Grain_.Form_.pdf'],
  },
  {
    code: 'AR',
    name: 'Arkansas',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn (dry and HMC) grown in Arkansas for market',
    shortLabel: 'AR Checkoff',
    assessmentName: 'Arkansas Corn Assessment',
    formTitle: 'ARKANSAS CORN ASSESSMENT REMITTANCE REPORT',
    formShortName: 'AR Checkoff Report',
    councilName: 'Arkansas Corn and Grain Sorghum Board',
    remitToName: 'Arkansas Dept. of Finance & Administration — Miscellaneous Tax Section',
    payableTo: 'Arkansas Department of Finance & Administration',
    remitAddress: ['P.O. Box 896', 'Little Rock, AR 72203'],
    remitPhone: '(501) 682-7187',
    remitEmail: '',
    portalUrl: 'https://arcornsorghumboard.org/about/',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 15th of the following month',
    timelyFilingRebatePct: 0,
    exemptions: 'Applies to corn grown in Arkansas for market at first point of sale.',
    notes: 'Established under Act 271 of 1997; reported monthly to AR DFA Miscellaneous Tax Section.',
    needsVerification: false,
    verificationNote: '',
    sources: ['https://arcornsorghumboard.org/about/'],
  },
  {
    code: 'CO',
    name: 'Colorado',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn (HMC and dry corn; 1 bu = 56 lbs)',
    shortLabel: 'CCA',
    assessmentName: 'Colorado Corn Assessment',
    formTitle: 'CORN ASSESSMENT REPORTING FORM (CARF)',
    formShortName: 'CARF',
    councilName: 'Colorado Corn Promotion Council',
    remitToName: 'Colorado Corn Promotion Council',
    payableTo: 'Colorado Corn Promotion Council',
    remitAddress: ['9085 E Mineral Circle', 'Ste 240', 'Centennial, CO 80112'],
    remitPhone: '(970) 351-8201',
    remitEmail: '1stHandlers@coloradocorn.com',
    portalUrl: 'https://www.coloradocorn.com',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly (quarterly by arrangement with CCPC)',
    timelyFilingRebatePct: 0,
    exemptions: 'Do not collect if producer provides a Multiple-Sale Tracking Receipt (MSTR). Refunds handled by CCPC.',
    notes: 'Official Colorado Corn Assessment Reporting Form (CARF), Revised October 2021.',
    needsVerification: false,
    verificationNote: '',
    sources: ['https://www.coloradocorn.com'],
  },
  {
    code: 'GA',
    name: 'Georgia',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Corn produced for grain (yellow/white dent and specialty starch, excluding sweet/fresh)',
    shortLabel: 'GA Checkoff',
    assessmentName: 'Georgia Corn Assessment',
    formTitle: 'GEORGIA CORN ASSESSMENT REMITTANCE REPORT',
    formShortName: 'GA Checkoff Report',
    councilName: 'Georgia Agricultural Commodity Commission for Corn',
    remitToName: 'Georgia Corn Commission',
    payableTo: 'Commodity Commission for Corn',
    remitAddress: ['19 MLK Jr. Drive S.W., Room 324', 'Atlanta, GA 30334'],
    remitPhone: '(404) 656-3680',
    remitEmail: '',
    portalUrl: 'https://agr.georgia.gov/georgia-corn-commission',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, at the end of each month purchases are made',
    timelyFilingRebatePct: 0,
    exemptions: 'Excludes sweet/fresh corn; applies to commercial grain sales including dairy/livestock feeding operations.',
    notes: 'Authorized under Ga. Comp. R. & Regs. ch. 124-1.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://rules.sos.ga.gov/gac/124-1',
      'https://agr.ga.gov/sites/default/files/documents/agribusiness-resources/corn-assessment-form.pdf',
    ],
  },
  {
    code: 'IA',
    name: 'Iowa',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn marketed in Iowa (dry and HMC)',
    shortLabel: 'IA Checkoff',
    assessmentName: 'Iowa Corn Assessment',
    formTitle: 'IOWA CORN ASSESSMENT REMITTANCE REPORT',
    formShortName: 'IA Checkoff Report',
    councilName: 'Iowa Corn Promotion Board',
    remitToName: 'Iowa Corn Promotion Board',
    payableTo: 'Iowa Corn Promotion Board',
    remitAddress: ['5505 NW 88th Street', 'Johnston, IA 50131'],
    remitPhone: '(515) 225-9242',
    remitEmail: '',
    portalUrl: 'https://www.iowacorn.org',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Per Iowa Corn Promotion Board schedule (typically quarterly; verify with ICPB)',
    timelyFilingRebatePct: 0,
    exemptions: 'Iowa Code § 185C.1(8) excludes purchases solely to feed the purchaser’s own livestock. Refundable within 60 days.',
    notes: 'Iowa Code ch. 185C; state assessment must be shown on the purchase invoice.',
    needsVerification: true,
    verificationNote: 'Iowa Code § 185C.23 delegates remittance intervals to ICPB rules; confirm your exact filing cadence and due date with ICPB.',
    sources: [
      'https://www.legis.iowa.gov/docs/code/185C.pdf',
      'https://www.legis.iowa.gov/docs/publications/FRB/1294224.pdf',
    ],
  },
  {
    code: 'IL',
    name: 'Illinois',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.00875,
    ratePct: 0,
    rateLabel: '$0.00875 / bu (7/8¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn grown in Illinois and sold to a first purchaser (excludes popcorn & sweet corn)',
    shortLabel: 'IL Checkoff',
    assessmentName: 'Illinois Corn Assessment',
    formTitle: 'ILLINOIS QUARTERLY CORN ASSESSMENT REMITTANCE',
    formShortName: 'IL Checkoff Report',
    councilName: 'Illinois Corn Marketing Board',
    remitToName: 'Illinois Corn Marketing Board',
    payableTo: 'Illinois Corn Marketing Board',
    remitAddress: ['P.O. Box 487', 'Bloomington, IL 61702-0487'],
    remitPhone: '(309) 827-0912',
    remitEmail: '',
    portalUrl: 'https://elevators.ilcorn.org/quarterly-corn-assessment-remittance',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly, due by the 15th of the month following each quarter (Apr 15, Jul 15, Oct 15, Jan 15)',
    timelyFilingRebatePct: 0.02,
    exemptions: 'Excludes popcorn and sweet corn. First purchasers remitting by the 15th may retain 2% of remittance due.',
    notes: 'Rate of 7/8¢ ($0.00875) per bushel effective Oct. 1, 2022 under 505 ILCS 40.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://www.ilcorn.org/about-il-corn-marketing-board',
      'https://www.law.cornell.edu/regulations/illinois/Ill-Admin-Code-tit-2-700G-app-B',
      'https://elevators.ilcorn.org/quarterly-corn-assessment-remittance',
    ],
  },
  {
    code: 'IN',
    name: 'Indiana',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.005,
    ratePct: 0,
    rateLabel: '$0.005 / bu (1/2¢)',
    silageRatePerTon: null,
    appliesTo: 'All grain corn sold in Indiana regardless of state of origin (at final settlement)',
    shortLabel: 'IN Checkoff',
    assessmentName: 'Indiana Corn Assessment',
    formTitle: 'INDIANA QUARTERLY CORN CHECKOFF REMITTANCE',
    formShortName: 'IN Checkoff Report',
    councilName: 'Indiana Corn Marketing Council',
    remitToName: 'Indiana Corn Marketing Council',
    payableTo: 'Indiana Corn Marketing Council',
    remitAddress: ['P.O. Box 6069, Dept #222', 'Indianapolis, IN 46206-6069'],
    remitPhone: '(800) 735-0195',
    remitEmail: '',
    portalUrl: 'https://incornandsoy.org/about-us/indiana-corn-marketing-council/corn-first-purchaser-info/',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly, due by the 30th day of the month following each quarter (Apr 30, Jul 30, Oct 30, Jan 30)',
    timelyFilingRebatePct: 0.03,
    exemptions: 'First purchasers remitting within 30 days may retain 3% as an administrative fee. Refunds available to producers.',
    notes: 'IC 15-15-12; settlement sheet must show checkoff deduction. Zero reports required.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://incornandsoy.org/about-us/indiana-corn-marketing-council/corn-first-purchaser-info/',
      'https://incornandsoy.org/wp-content/uploads/2025/03/CornTechSheets6-09.pdf',
    ],
  },
  {
    code: 'KS',
    name: 'Kansas',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'All grain corn marketed through commercial channels in Kansas regardless of origin',
    shortLabel: 'KS Checkoff',
    assessmentName: 'Kansas Corn Assessment',
    formTitle: 'KANSAS CORN FIRST PURCHASER ASSESSMENT REPORT',
    formShortName: 'KS Checkoff Report',
    councilName: 'Kansas Corn Commission',
    remitToName: 'Kansas Department of Agriculture',
    payableTo: 'Kansas Department of Agriculture',
    remitAddress: ['1320 Research Park Dr.', 'Manhattan, KS 66502'],
    remitPhone: '(785) 564-6700',
    remitEmail: '',
    portalUrl: 'https://www.agriculture.ks.gov/kansas-agriculture/kansas-grain-commodity-commissions/kansas-grain-commodity-first-purchaser-assessment',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 20th day of the following month',
    timelyFilingRebatePct: 0,
    exemptions: 'Applies to all commercial corn purchases in Kansas including feedlots and ethanol plants; refundable to producers.',
    notes: 'Must appear as a deduction on the grower settlement sheet.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://www.agriculture.ks.gov/kansas-agriculture/kansas-grain-commodity-commissions/kansas-grain-commodity-first-purchaser-assessment',
      'https://kscorn.com/kcc/',
    ],
  },
  {
    code: 'KY',
    name: 'Kentucky',
    hasAssessment: true,
    rateType: 'percent_of_value',
    ratePerBu: 0,
    ratePct: 0.0025,
    rateLabel: '0.25% of gross marketed price',
    silageRatePerTon: null,
    appliesTo: 'Grain corn sold at first point of sale in Kentucky regardless of state of origin',
    shortLabel: 'KY Checkoff',
    assessmentName: 'Kentucky Corn Assessment',
    formTitle: 'KENTUCKY CORN ASSESSMENT REMITTANCE REPORT',
    formShortName: 'KY Checkoff Report',
    councilName: 'Kentucky Corn Promotion Council',
    remitToName: 'Kentucky Corn Promotion Council',
    payableTo: 'Kentucky Corn Promotion Council',
    remitAddress: ['P.O. Box 90', 'Eastwood, KY 40018'],
    remitPhone: '(502) 333-2983',
    remitEmail: '',
    portalUrl: 'https://kycorn.org/whoweare-kycheckoff/',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 15th day of the following month',
    timelyFilingRebatePct: 0,
    exemptions: '0.25% of gross marketed price (after normal moisture/test-weight/FM discounts, before storage/marketing charges).',
    notes: 'Established under KRS 247.6001–247.6035; deducted at time of payment to producer.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://kycorn.org/whoweare-kycheckoff/',
      'https://law.justia.com/codes/kentucky/2023/chapter-247/section-247-6025/',
    ],
  },
  {
    code: 'LA',
    name: 'Louisiana',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.005,
    ratePct: 0,
    rateLabel: '$0.005 / bu (1/2¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn grown within Louisiana at first point of sale',
    shortLabel: 'LA Checkoff',
    assessmentName: 'Louisiana Corn Assessment',
    formTitle: 'LOUISIANA GRAIN ASSESSMENT REMITTANCE REPORT',
    formShortName: 'LA Checkoff Report',
    councilName: 'Louisiana Soybean and Grain Research and Promotion Board',
    remitToName: 'Louisiana Dept. of Agriculture & Forestry — Office of Agro-Consumer Services',
    payableTo: 'Louisiana Department of Agriculture & Forestry',
    remitAddress: ['5825 Florida Blvd, Suite 5000', 'Baton Rouge, LA 70806'],
    remitPhone: '(225) 925-3780',
    remitEmail: '',
    portalUrl: 'https://www.ldaf.la.gov/business/warehousing-distribution',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 15th of the following month (zero report required; separate check for promotion assessments)',
    timelyFilingRebatePct: 0,
    exemptions: 'Producer refund available within 30 days of sale upon written application to Commissioner.',
    notes: 'La. R.S. 3:3553 levies 1/2¢ per bushel on wheat, corn, and grain sorghum. Submit promotion assessments on a separate check from GCIF.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://legis.la.gov/Legis/Law.aspx?d=86651',
      'https://www.ldaf.la.gov/about/organization/acs',
      'https://www.ldaf.la.gov/business/warehousing-distribution',
    ],
  },
  {
    code: 'MD',
    name: 'Maryland',
    hasAssessment: true,
    rateType: 'percent_of_value',
    ratePerBu: 0,
    ratePct: 0.005,
    rateLabel: '0.50% of net market value',
    silageRatePerTon: null,
    appliesTo: 'Grain corn (plus wheat, barley, sorghum, canola) grown and sold in Maryland',
    shortLabel: 'MD Checkoff',
    assessmentName: 'Maryland Grain Assessment',
    formTitle: 'MARYLAND GRAIN CHECKOFF REMITTANCE REPORT',
    formShortName: 'MD Checkoff Report',
    councilName: 'Maryland Grain Producers Utilization Board',
    remitToName: 'Maryland Grain Producers Utilization Board',
    payableTo: 'Maryland Grain Producers Utilization Board',
    remitAddress: ['118 Dundee Ave', 'Chester, MD 21619'],
    remitPhone: '(443) 262-8491',
    remitEmail: '',
    portalUrl: 'https://marylandgrain.org/checkoff-grant/',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Confirm filing frequency & due date with Maryland Grain Producers Utilization Board',
    timelyFilingRebatePct: 0,
    exemptions: 'Voluntary/refundable state grain checkoff program (0.5% of net market value).',
    notes: 'Renewed every 5 years by Maryland grain producers.',
    needsVerification: true,
    verificationNote: 'Filing frequency and due date could not be verified from an official remittance form; confirm with MGPUB at (443) 262-8491 or marylandgrain.org.',
    sources: [
      'https://marylandgrain.org/',
      'https://marylandgrain.org/checkoff-grant/',
      'https://marylandgrain.org/about/',
    ],
  },
  {
    code: 'MI',
    name: 'Michigan',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn grown in Michigan and sold (1 bu = 56 lbs)',
    shortLabel: 'MI Checkoff',
    assessmentName: 'Michigan Corn Assessment',
    formTitle: 'CORN MARKETING PROGRAM OF MICHIGAN — ASSESSMENT REPORT',
    formShortName: 'MI Checkoff Report',
    councilName: 'Corn Marketing Program of Michigan',
    remitToName: 'Corn Marketing Program of Michigan',
    payableTo: 'Corn Marketing Program of Michigan',
    remitAddress: ['13750 S. Sedona Parkway, Suite 5', 'Lansing, MI 48906'],
    remitPhone: '(888) 323-6601',
    remitEmail: 'corninfo@micorn.org',
    portalUrl: 'https://www.micorn.org',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 30th of the following month (zero report required)',
    timelyFilingRebatePct: 0.01,
    exemptions: 'Optional 1% rebate for timely monthly filing. Established under Michigan P.A. 232 of 1965.',
    notes: 'Zero report must be submitted even if no corn was purchased.',
    needsVerification: false,
    verificationNote: '',
    sources: ['https://micorn.org/file/13/AssessmentForm.pdf', 'https://micorn.org/cmpm/about-cmpm'],
  },
  {
    code: 'MN',
    name: 'Minnesota',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn sold at first point of sale in Minnesota',
    shortLabel: 'MN Checkoff',
    assessmentName: 'Minnesota Corn Assessment',
    formTitle: 'MINNESOTA CORN PROMOTION REMITTANCE REPORT',
    formShortName: 'MN Checkoff Report',
    councilName: 'Minnesota Corn Research & Promotion Council',
    remitToName: 'Minnesota Corn Research & Promotion Council',
    payableTo: 'Minnesota Corn Research & Promotion Council',
    remitAddress: ['P.O. Box 236', 'Blue Earth, MN 56013-9987'],
    remitPhone: '',
    remitEmail: '',
    portalUrl: 'https://mncorn.org/your-corn-check-off',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 10th of the following month (zero report required)',
    timelyFilingRebatePct: 0,
    exemptions: 'Refundable to producers upon request through MCR&PC.',
    notes: 'Rate of $0.01/bu since 2009 referendum; return form even if no remittance is due.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://mncorn.org/your-corn-check-off',
      'https://www.mncorn.org/wp-content/uploads/2016/10/Elevator-Blank-Remittance-Form.pdf',
    ],
  },
  {
    code: 'MO',
    name: 'Missouri',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'All corn marketed in Missouri regardless of where produced',
    shortLabel: 'MO Checkoff',
    assessmentName: 'Missouri Corn Assessment',
    formTitle: 'MISSOURI MONTHLY CORN ASSESSMENT REPORT',
    formShortName: 'MO Checkoff Report',
    councilName: 'Missouri Corn Merchandising Council',
    remitToName: 'Missouri Department of Agriculture — Grain Commodity Fund',
    payableTo: 'Grain Commodity Fund',
    remitAddress: ['P.O. Box 630', 'Jefferson City, MO 65102'],
    remitPhone: '(573) 751-5633',
    remitEmail: 'grain@mda.mo.gov',
    portalUrl: 'https://agriculture.mo.gov/grains/commodity-services/',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 15th of the month following purchase (zero report required)',
    timelyFilingRebatePct: 0,
    exemptions: 'Refundable via Missouri Department of Agriculture Corn Assessment Refund form. 1%/month late penalty.',
    notes: 'Established under RSMo 275.300–275.370.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://www.agriculture.mo.gov/grains/pdf/corn-assessment-form.pdf',
      'https://agriculture.mo.gov/grains/commodity-services/',
    ],
  },
  {
    code: 'MS',
    name: 'Mississippi',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'All grain corn grown in Mississippi at first point of sale (inside or outside MS)',
    shortLabel: 'MS Checkoff',
    assessmentName: 'Mississippi Corn Assessment',
    formTitle: 'MISSISSIPPI CORN PROMOTION BOARD REMITTANCE REPORT',
    formShortName: 'MS Checkoff Report',
    councilName: 'Mississippi Corn Promotion Board',
    remitToName: 'MS Department of Agriculture & Commerce',
    payableTo: 'MS Department of Agriculture & Commerce',
    remitAddress: ['P.O. Box 1609', 'Jackson, MS 39215-1609'],
    remitPhone: '(601) 359-1128',
    remitEmail: '',
    portalUrl: 'https://mscorn.org',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, due by the 20th of the following month (zero report required)',
    timelyFilingRebatePct: 0,
    exemptions: 'Miss. Code § 69-44-5; purchaser must give producer a signed sales slip showing bushels and deduction.',
    notes: 'Late filing incurs 5% penalty + 1%/month delay.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://law.justia.com/codes/mississippi/title-69/chapter-44/section-69-44-5/',
      'https://agnet.mdac.ms.gov/agManage/uploads/2077.pdf',
    ],
  },
  {
    code: 'NC',
    name: 'North Carolina',
    hasAssessment: true,
    rateType: 'percent_of_value',
    ratePerBu: 0,
    ratePct: 0.003,
    rateLabel: '0.30% of settlement value',
    silageRatePerTon: null,
    appliesTo: '#2 yellow dent corn intended for livestock feed marketed in North Carolina',
    shortLabel: 'NC Checkoff',
    assessmentName: 'North Carolina Corn Assessment',
    formTitle: 'NORTH CAROLINA CORN ASSESSMENT REMITTANCE REPORT',
    formShortName: 'NC Checkoff Report',
    councilName: 'Corn Growers Association of North Carolina',
    remitToName: 'NC Department of Agriculture & Consumer Services / Corn Growers Assoc. of NC',
    payableTo: 'North Carolina Department of Agriculture & Consumer Services',
    remitAddress: [],
    remitPhone: '(919) 803-4778',
    remitEmail: '',
    portalUrl: 'https://www.nccorngrowers.com',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Per agency rules (or annually by June 1 under N.C.G.S. § 106-564.1; confirm schedule)',
    timelyFilingRebatePct: 0,
    exemptions: 'March 14, 2023 referendum passed, setting the voluntary assessment at 0.30% of settlement value (replacing 1.25¢/bu).',
    notes: 'Rate of 0.30% confirmed via NCDA&CS Ag Review (Dec 2023); Association office is 302 Jefferson St, Suite 170, Raleigh, NC 27605.',
    needsVerification: true,
    verificationNote: 'Confirm exact first-purchaser remittance mailing address (NCDA&CS vs. Corn Growers Association of NC) and filing due date before sending.',
    sources: [
      'https://www.ncagr.gov/divisions/public-affairs/ag-review/public-affairs-ag-review-feature-stories-2023',
      'https://www.nccorngrowers.com/contact.php',
      'https://www.ncleg.gov/EnactedLegislation/Statutes/HTML/ByArticle/Chapter_106/Article_50.html',
    ],
  },
  {
    code: 'ND',
    name: 'North Dakota',
    hasAssessment: true,
    rateType: 'percent_of_value',
    ratePerBu: 0,
    ratePct: 0.0025,
    rateLabel: '0.25% of bushel value',
    silageRatePerTon: null,
    appliesTo: 'Grain corn marketed to a first purchaser in North Dakota',
    shortLabel: 'ND Checkoff',
    assessmentName: 'North Dakota Corn Assessment',
    formTitle: 'NORTH DAKOTA CORN UTILIZATION COUNCIL REMITTANCE',
    formShortName: 'ND Checkoff Report',
    councilName: 'North Dakota Corn Utilization Council',
    remitToName: 'North Dakota Corn Utilization Council',
    payableTo: 'North Dakota Corn Utilization Council',
    remitAddress: ['4870 Rocking Horse Cir S.', 'Fargo, ND 58104'],
    remitPhone: '',
    remitEmail: '',
    portalUrl: 'https://ndcorncouncil.org/checkoff-programs/',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly, due no later than 30 days after the end of each calendar quarter',
    timelyFilingRebatePct: 0,
    exemptions: 'N.D.C.C. § 4.1-07-14; late submission subject to 10% penalty + 12% annual interest.',
    notes: 'Assessed at 0.25% (0.0025) of the value of each bushel of corn.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://ndcorncouncil.org/checkoff-programs/',
      'https://codes.findlaw.com/nd/title-4-1-agriculture/nd-cent-code-sect-4-1-07-14/',
    ],
  },
  {
    code: 'NE',
    name: 'Nebraska',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'All grain corn sold to a first purchaser in Nebraska (including elevators, ethanol plants, livestock producers)',
    shortLabel: 'NE Checkoff',
    assessmentName: 'Nebraska Corn Assessment',
    formTitle: 'NEBRASKA CORN CHECKOFF QUARTERLY REMITTANCE',
    formShortName: 'NE Checkoff Report',
    councilName: 'Nebraska Corn Board',
    remitToName: 'Nebraska Department of Agriculture — Fee Collection Program',
    payableTo: 'Nebraska Corn Board / Nebraska Department of Agriculture',
    remitAddress: ['P.O. Box 94947', 'Lincoln, NE 68509-4947'],
    remitPhone: '(402) 471-6819',
    remitEmail: 'agr.commodityfees@nebraska.gov',
    portalUrl: 'https://nda.nebraska.gov/online/online_fee_collection_check',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly, due last day of Jan, Apr, Jul, and Oct (Jan 31, Apr 30, Jul 31, Oct 31)',
    timelyFilingRebatePct: 0,
    exemptions: 'Mandatory under Neb. Rev. Stat. § 2-3631; settlement form must show grower name/address, date, bushels, and fee.',
    notes: 'Rate increased from $0.005/bu to $0.01/bu effective October 1, 2024.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://nebraskacorn.gov/about-us/checkoff/',
      'https://nda.nebraska.gov/online/online_fee_collection_check',
      'https://nebraskalegislature.gov/laws/statutes.php?print=true&statute=2-3631',
    ],
  },
  {
    code: 'OH',
    name: 'Ohio',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.0075,
    ratePct: 0,
    rateLabel: '$0.0075 / bu (3/4¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn sold/marketed by Ohio producers at first point of sale (1 bu = 56 lbs)',
    shortLabel: 'OH Checkoff',
    assessmentName: 'Ohio Corn Assessment',
    formTitle: 'OHIO CORN MARKETING PROGRAM QUARTERLY REMITTANCE',
    formShortName: 'OH Checkoff Report',
    councilName: 'Ohio Corn Marketing Program',
    remitToName: 'Ohio Corn Marketing Program',
    payableTo: 'Ohio Corn Marketing Program',
    remitAddress: ['59 Greif Parkway, Suite 101', 'Delaware, OH 43015'],
    remitPhone: '(740) 201-8088',
    remitEmail: '',
    portalUrl: 'https://www.ohiocornandwheat.org',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly, due by the 15th day following each quarter (Apr 15, Jul 15, Oct 15, Jan 15)',
    timelyFilingRebatePct: 0,
    exemptions: 'CCC loan corn not assessed until marketed; DP contracts assessed when priced. Refundable within 30 days.',
    notes: 'Rate of 3/4¢ ($0.0075) per bushel under ORC § 924.09.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://agri.ohio.gov/wps/wcm/connect/gov/036a7666-8394-45f9-8ce5-21a63a797932/Corn+Amendments_for+web.pdf?MOD=AJPERES',
    ],
  },
  {
    code: 'SC',
    name: 'South Carolina',
    hasAssessment: true,
    rateType: 'percent_of_value',
    ratePerBu: 0,
    ratePct: 0.005,
    rateLabel: '0.50% of net market price',
    silageRatePerTon: null,
    appliesTo: 'All corn grown and/or sold in South Carolina regardless of origin (effective July 1, 2024)',
    shortLabel: 'SC Checkoff',
    assessmentName: 'South Carolina Corn Assessment',
    formTitle: 'SOUTH CAROLINA CORN BOARD QUARTERLY REMITTANCE',
    formShortName: 'SC Checkoff Report',
    councilName: 'South Carolina Corn Board',
    remitToName: 'South Carolina Corn Board, c/o Agriculture Commission of South Carolina',
    payableTo: 'South Carolina Corn Board',
    remitAddress: ['P.O. Box 11280', 'Columbia, SC 29211'],
    remitPhone: '(803) 422-7889',
    remitEmail: 'exec@sccornandsoy.org',
    portalUrl: 'https://www.sccornandsoy.org/cornboard',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly, postmarked by the last day of the month following each quarter (Apr 30, Jul 31, Oct 31, Jan 31)',
    timelyFilingRebatePct: 0,
    exemptions: 'Exempt: on-farm own-use feed/seed, charitable donations, roadside stands, producers with ≤$1,000 annual corn sales. Fully refundable.',
    notes: 'Marketing Order #14 effective July 1, 2024; 2%/month compounded late fee on first purchaser.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://agriculture.sc.gov/wp-content/uploads/2024/04/Marketing-Order-14-for-South-Carolina-Corn_FINAL_04-12-24.pdf',
      'https://agriculture.sc.gov/wp-content/uploads/2024/04/Corn_14_Marketing-Order_Memo-Summary_Ag-Commission_04-12-24.pdf',
    ],
  },
  {
    code: 'SD',
    name: 'South Dakota',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'All grain corn marketed to a first purchaser in South Dakota (excludes sweet corn, popcorn, seed corn)',
    shortLabel: 'SD Checkoff',
    assessmentName: 'South Dakota Corn Assessment',
    formTitle: 'SOUTH DAKOTA UNIFIED CHECKOFF REMITTANCE (CORN)',
    formShortName: 'SD Checkoff Report',
    councilName: 'South Dakota Corn Utilization Council',
    remitToName: 'SD Department of Agriculture and Natural Resources',
    payableTo: 'South Dakota State Treasurer',
    remitAddress: ['523 East Capitol Ave.', 'Pierre, SD 57501'],
    remitPhone: '(605) 773-5425',
    remitEmail: '',
    portalUrl: 'https://www.sdcorn.org',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly, due 30 days after the end of each quarter',
    timelyFilingRebatePct: 0,
    exemptions: 'SDCL ch. 38-32 excludes sweet corn, popcorn, seed corn, and sales between growers not for resale.',
    notes: 'Remitted on SD Unified Checkoff form payable to "South Dakota State Treasurer".',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://sdlegislature.gov/Statutes/38-32',
      'https://danr.sd.gov/AboutDANR/docs/Unified%20Checkoff%20Remittance%20form%20UPDATED%204.16.21.pdf',
    ],
  },
  {
    code: 'TN',
    name: 'Tennessee',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn sold at first point of sale in Tennessee regardless of origin',
    shortLabel: 'TN Checkoff',
    assessmentName: 'Tennessee Corn Assessment',
    formTitle: 'TENNESSEE CORN PROMOTION BOARD REMITTANCE REPORT',
    formShortName: 'TN Checkoff Report',
    councilName: 'Tennessee Corn Promotion Board',
    remitToName: 'Tennessee Corn Promotion Board',
    payableTo: 'Tennessee Corn Promotion Board',
    remitAddress: ['810 Morrow Street, P.O. Box 108', 'Dresden, TN 38225'],
    remitPhone: '(731) 819-7111',
    remitEmail: 'amcneil@tncornpb.org',
    portalUrl: 'https://www.tncorn.org/about',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly (verify exact day-of-month due date with TN Corn Promotion Board)',
    timelyFilingRebatePct: 0,
    exemptions: 'T.C.A. § 43-29-101; producers may request a refund within 90 days of sale.',
    notes: 'Rate of $0.01/bu effective March 1, 2019.',
    needsVerification: true,
    verificationNote: 'Confirm exact day-of-month remittance due date with Tennessee Corn Promotion Board.',
    sources: ['https://www.tncorn.org/about'],
  },
  {
    code: 'TX',
    name: 'Texas',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.02,
    ratePct: 0,
    rateLabel: '$0.02 / bu (2¢)',
    silageRatePerTon: 0.148,
    appliesTo: 'All corn produced in Texas ($0.02/bu grain/HMC at 56 lb/bu; $0.148/ton corn silage)',
    shortLabel: 'TX Checkoff',
    assessmentName: 'Texas Corn Assessment',
    formTitle: 'TEXAS CORN PRODUCERS BOARD ASSESSMENT REPORT',
    formShortName: 'TX Checkoff Report',
    councilName: 'Texas Corn Producers Board',
    remitToName: 'Texas Corn Producers Board',
    payableTo: 'Texas Corn Producers Board',
    remitAddress: ['P.O. Box 16190', 'Lubbock, TX 79490'],
    remitPhone: '(806) 763-2676',
    remitEmail: 'TCPB@TexasCorn.org',
    portalUrl: 'https://texascorn.org/your-checkoff/',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly deposits to Texas Corn Producers Board',
    timelyFilingRebatePct: 0,
    exemptions: 'No exemptions for producers or first handlers (elevators, feedyards, dairies, mills, etc.).',
    notes: 'Effective June 1, 2024: $0.02/bu on grain corn and $0.148/ton on corn silage.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://texascorn.org/your-checkoff/',
      'https://texascorn.org/wp-content/uploads/2026/04/AssessmentNotice_2026web.pdf',
    ],
  },
  {
    code: 'VA',
    name: 'Virginia',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.01,
    ratePct: 0,
    rateLabel: '$0.01 / bu (1¢)',
    silageRatePerTon: null,
    appliesTo: 'Grain corn grown for market in Virginia (cash-basis sales; excludes on-farm livestock feed)',
    shortLabel: 'VA Checkoff',
    assessmentName: 'Virginia Corn Assessment',
    formTitle: 'VIRGINIA CORN ASSESSMENT REPORT (FORM CO-1)',
    formShortName: 'Form CO-1',
    councilName: 'Virginia Corn Board',
    remitToName: 'Virginia Department of Taxation — Virginia Corn Assessment',
    payableTo: 'Virginia Department of Taxation',
    remitAddress: ['P.O. Box 2185', 'Richmond, VA 23218-2185'],
    remitPhone: '(804) 786-2450',
    remitEmail: '',
    portalUrl: 'https://www.tax.virginia.gov/miscellaneous-taxes',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Quarterly via Form CO-1, due last day of month following each quarter (Apr 30, Jul 31, Oct 31, Jan 31)',
    timelyFilingRebatePct: 0,
    exemptions: 'Code of Virginia §§ 3.2-1400–1414; livestock producers feeding own corn on-farm are exempt. Zero return required.',
    notes: 'Collected by Virginia Department of Taxation (Form CO-1) and transferred to the Virginia Corn Board Fund.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://www.tax.virginia.gov/sites/default/files/taxforms/miscellaneous/any/co-1-any.pdf',
      'https://www.tax.virginia.gov/miscellaneous-taxes',
      'https://www.vdacs.virginia.gov/pdf/cornannualreport.pdf',
    ],
  },
  {
    code: 'WI',
    name: 'Wisconsin',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.005,
    ratePct: 0,
    rateLabel: '$0.005 / bu (1/2¢)',
    silageRatePerTon: null,
    appliesTo: 'Corn grown in Wisconsin and sold into commercial channels',
    shortLabel: 'WI Checkoff',
    assessmentName: 'Wisconsin Corn Assessment',
    formTitle: 'WISCONSIN CORN PROMOTION BOARD ASSESSMENT REPORT',
    formShortName: 'WI Checkoff Report',
    councilName: 'Wisconsin Corn Promotion Board',
    remitToName: 'Wisconsin Corn Promotion Board',
    payableTo: 'Wisconsin Corn Promotion Board',
    remitAddress: ['672 Johnson St.', 'Watertown, WI 53094'],
    remitPhone: '(262) 372-3289',
    remitEmail: 'brenda@wicorn.org',
    portalUrl: 'https://wicorn.org/about/wcpb/',
    reportingFrequency: 'monthly',
    dueDateDescription: 'Monthly, payable within 15 days after the end of each month',
    timelyFilingRebatePct: 0,
    exemptions: 'Wis. Admin. Code ATCP 143.05(2) excludes seed corn, own-livestock feed, and direct producer-to-producer livestock feed sales. Refundable within 90 days.',
    notes: 'Wis. Stat. ch. 96 & ATCP 143; current board assessment is $0.005/bu.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://wicorn.org/about/wcpb/',
      'https://wicorn.org/about-us/',
      'https://datcp.wi.gov/Pages/AgDevelopment/WisconsinCornPromotionBoard.aspx',
    ],
  },
]

const NO_CHECKOFF_STATES_LIST = [
  ['AK', 'Alaska'],
  ['AZ', 'Arizona'],
  ['CA', 'California'],
  ['CT', 'Connecticut'],
  ['DC', 'District of Columbia'],
  ['DE', 'Delaware'],
  ['FL', 'Florida'],
  ['HI', 'Hawaii'],
  ['ID', 'Idaho'],
  ['MA', 'Massachusetts'],
  ['ME', 'Maine'],
  ['MT', 'Montana'],
  ['NH', 'New Hampshire'],
  ['NJ', 'New Jersey'],
  ['NM', 'New Mexico'],
  ['NV', 'Nevada'],
  ['NY', 'New York'],
  ['OK', 'Oklahoma'],
  ['OR', 'Oregon'],
  ['PA', 'Pennsylvania'],
  ['RI', 'Rhode Island'],
  ['UT', 'Utah'],
  ['VT', 'Vermont'],
  ['WA', 'Washington'],
  ['WV', 'West Virginia'],
  ['WY', 'Wyoming'],
]

function makeNoCheckoffState(code, name) {
  return {
    code,
    name,
    hasAssessment: false,
    rateType: 'none',
    ratePerBu: 0,
    ratePct: 0,
    rateLabel: 'No state corn assessment',
    silageRatePerTon: null,
    appliesTo: 'None',
    shortLabel: 'Checkoff',
    assessmentName: 'State Corn Assessment',
    formTitle: 'STATE CORN ASSESSMENT REPORT',
    formShortName: 'No Remittance Required',
    councilName: '',
    remitToName: '',
    payableTo: '',
    remitAddress: [],
    remitPhone: '',
    remitEmail: '',
    portalUrl: '',
    reportingFrequency: 'none',
    dueDateDescription: 'No state corn checkoff remittance required',
    timelyFilingRebatePct: 0,
    exemptions: '',
    notes: `${name} does not have a statutory first-handler state corn checkoff assessment.`,
    needsVerification: false,
    verificationNote: '',
    sources: ['https://ncga.com/about-ncga/who-we-are/state-affiliates'],
  }
}

const NONE_OPTION = {
  code: 'NONE',
  name: 'None / No state assessment (Exempt)',
  hasAssessment: false,
  rateType: 'none',
  ratePerBu: 0,
  ratePct: 0,
  rateLabel: 'No state corn assessment ($0.00)',
  silageRatePerTon: null,
  appliesTo: 'None',
  shortLabel: 'Checkoff',
  assessmentName: 'State Corn Assessment',
  formTitle: 'STATE CORN ASSESSMENT REPORT',
  formShortName: 'No Remittance Required',
  councilName: '',
  remitToName: '',
  payableTo: '',
  remitAddress: [],
  remitPhone: '',
  remitEmail: '',
  portalUrl: '',
  reportingFrequency: 'none',
  dueDateDescription: 'No state corn checkoff remittance required',
  timelyFilingRebatePct: 0,
  exemptions: 'Manual override — no state corn assessment withheld.',
  notes: 'Use when your operation is exempt from state corn checkoff withholding (for example, direct livestock feed exemptions in IA or WI).',
  needsVerification: false,
  verificationNote: '',
  sources: [],
}

/** @type {Record<string, StateCornCheckoff>} */
const BY_CODE = {}
for (const entry of CHECKOFF_STATES) BY_CODE[entry.code] = Object.freeze(entry)
for (const [code, name] of NO_CHECKOFF_STATES_LIST) {
  BY_CODE[code] = Object.freeze(makeNoCheckoffState(code, name))
}
BY_CODE.NONE = Object.freeze(NONE_OPTION)

const ALL_STATES_SORTED = Object.freeze([
  ...Object.values(BY_CODE)
    .filter((s) => s.code !== 'NONE')
    .sort((a, b) => a.name.localeCompare(b.name)),
  BY_CODE.NONE,
])

function normalizeStateCode(code) {
  const raw = String(code || '').trim().toUpperCase()
  if (raw && Object.prototype.hasOwnProperty.call(BY_CODE, raw)) return raw
  return DEFAULT_STATE
}

/**
 * Look up a state corn checkoff configuration.
 * Defaults to Colorado ('CO') when code is missing or unrecognized, preserving
 * 100% backward compatibility for existing company profiles.
 * @param {string|StateCornCheckoff|null|undefined} codeOrConfig
 * @returns {StateCornCheckoff}
 */
function getStateConfig(codeOrConfig) {
  if (codeOrConfig && typeof codeOrConfig === 'object' && codeOrConfig.code && BY_CODE[codeOrConfig.code]) {
    return BY_CODE[codeOrConfig.code]
  }
  return BY_CODE[normalizeStateCode(codeOrConfig)]
}

function listStates() {
  return ALL_STATES_SORTED
}

function listCheckoffStates() {
  return CHECKOFF_STATES.slice()
}

function formatPerBu(rate) {
  const n = Number(rate) || 0
  if (n === 0) return '$0.00'
  const fixed2 = n.toFixed(2)
  if (Math.abs(Number(fixed2) - n) < 1e-9) return `$${fixed2}`
  const trimmed = n.toFixed(5).replace(/0+$/, '')
  return `$${trimmed}`
}

function formatPct(ratePct) {
  const pct = (Number(ratePct) || 0) * 100
  const trimmed = pct.toFixed(4).replace(/\.?0+$/, '')
  return `${trimmed}%`
}

/**
 * Compact hint shown under the assessment box on Harvest Day.
 * Returns exact `'−$0.01 / corrected bu'` for Colorado to preserve existing behavior.
 */
function rateHint(codeOrConfig) {
  const cfg = getStateConfig(codeOrConfig)
  if (!cfg.hasAssessment || cfg.rateType === 'none') return 'No state assessment'
  if (cfg.rateType === 'percent_of_value') return `−${formatPct(cfg.ratePct)} of value`
  return `−${formatPerBu(cfg.ratePerBu)} / corrected bu`
}

/**
 * Settlement sheet total line label.
 * Returns exact `'Colorado Corn Assessment $0.01/Bushel total'` for Colorado.
 */
function settlementLineLabel(codeOrConfig) {
  const cfg = getStateConfig(codeOrConfig)
  if (cfg.code === 'CO') return 'Colorado Corn Assessment $0.01/Bushel total'
  if (!cfg.hasAssessment || cfg.rateType === 'none') return 'State Corn Assessment (None)'
  if (cfg.rateType === 'percent_of_value') return `${cfg.assessmentName} (${formatPct(cfg.ratePct)} of value) total`
  return `${cfg.assessmentName} ${formatPerBu(cfg.ratePerBu)}/Bushel total`
}

/**
 * Compute signed grower deduction (negative number, or 0 for no-assessment states).
 * @param {string|StateCornCheckoff} codeOrConfig
 * @param {{ correctedBushels?: number, grossValue?: number }} input
 * @returns {number}
 */
function computeAssessment(codeOrConfig, input) {
  const cfg = getStateConfig(codeOrConfig)
  if (!cfg.hasAssessment || cfg.rateType === 'none') return 0
  const bu = Number(input?.correctedBushels) || 0
  if (cfg.rateType === 'per_bushel') {
    if (bu <= 0 || cfg.ratePerBu <= 0) return 0
    return -bu * cfg.ratePerBu
  }
  if (cfg.rateType === 'percent_of_value') {
    const gross = Number(input?.grossValue) || 0
    if (gross <= 0 || cfg.ratePct <= 0) return 0
    return -gross * cfg.ratePct
  }
  return 0
}

/**
 * Default Dry Corn assessment settings matching a state's checkoff configuration.
 */
function dryCornAssessmentDefaults(codeOrConfig) {
  const cfg = getStateConfig(codeOrConfig)
  if (!cfg.hasAssessment || cfg.rateType === 'none') {
    return { enabled: false, perBu: 0, rateType: 'none', ratePct: 0 }
  }
  if (cfg.rateType === 'percent_of_value') {
    return { enabled: true, perBu: 0, rateType: 'percent_of_value', ratePct: cfg.ratePct }
  }
  return { enabled: true, perBu: cfg.ratePerBu, rateType: 'per_bushel', ratePct: 0 }
}

/* ---------- Active state bridge (shared with main bundle / jsx-runtime) ---------- */

let activeStateCode = DEFAULT_STATE
let stateGetter = null

function bindStateGetter(fn) {
  stateGetter = typeof fn === 'function' ? fn : null
}

function setActiveState(code) {
  activeStateCode = normalizeStateCode(code)
  return BY_CODE[activeStateCode]
}

function getActiveState() {
  if (stateGetter) {
    try {
      const fromStore = stateGetter()
      if (fromStore) return normalizeStateCode(fromStore)
    } catch {
      // fall back to activeStateCode
    }
  }
  return activeStateCode
}

function getActiveConfig() {
  return BY_CODE[getActiveState()]
}

module.exports = {
  DEFAULT_STATE,
  BY_CODE,
  CHECKOFF_STATES,
  normalizeStateCode,
  getStateConfig,
  listStates,
  listCheckoffStates,
  formatPerBu,
  formatPct,
  rateHint,
  settlementLineLabel,
  computeAssessment,
  dryCornAssessmentDefaults,
  bindStateGetter,
  setActiveState,
  getActiveState,
  getActiveConfig,
}
