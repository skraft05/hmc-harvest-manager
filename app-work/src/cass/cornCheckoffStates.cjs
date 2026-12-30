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
 * @property {number} [unansweredRatePerBu] - Rate held until the company says what it does with the corn
 * @property {string} [unansweredRateLabel]
 * @property {OwnFeedRule} [ownFeed] - What the law says about a buyer that feeds the corn to its own livestock
 * @property {SilageAssessment[]} [silage] - Charges on silage by the ton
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
 * @property {Array<{citation: string, title: string, url: string, source: 'official'|'mirror'|'secondary', covers: string[], quote: string}>} governingStatutes
 * @property {'sourced'|'partial'|'none'} statuteSourcing
 * @property {string} statuteNotes
 * @property {'official'|'not_confirmed'} [sourceStatus] - No-assessment states only: whether an official source is stored
 */

/**
 * @typedef {Object} OwnFeedRule
 * @property {'exempt'|'ask'} effect - 'exempt' holds $0; 'ask' changes no rate and asks the company to call the board
 * @property {number} [allowanceBu] - Bushels a calendar year before the assessment starts
 * @property {boolean} [growerPays] - The grower sends the assessment himself
 * @property {string} citation
 * @property {string} url
 * @property {string} note
 */

/**
 * @typedef {Object} SilageAssessment
 * @property {string} commodity - CASS commodity id
 * @property {number} ratePerTon - Dollars per delivered (scale) ton
 * @property {string} since - First delivery day it applies to
 */

/**
 * Governing statute and regulation citations per checkoff state. Quotes are
 * verbatim operative language from the cited text; `source` is 'official' for a
 * state government site, 'mirror' for a third-party copy of the official text,
 * and 'secondary' for a board or association document.
 * `sourcing`: 'sourced' (statute/rule text covers rate, collection, and remittance),
 * 'partial' (one or more elements not confirmed from official text).
 */
const GOVERNING_STATUTES = {
  AL: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Ala. Code § 2-8-241',
        title: 'Collection of assessments; deductions by first purchaser; remittance',
        url: 'https://alaleg.gov/code-of-alabama?section=2-8-241',
        source: 'official',
        covers: ['collection', 'remittance', 'deadline'],
        quote: 'On or before the tenth day of each calendar month all assessments so deducted by the first purchaser shall be remitted to the Commissioner of Agriculture and Industries.',
      },
    ],
    notes: 'The $0.01/bu rate and monthly form are from the Alabama Dept. of Agriculture & Industries Wheat & Feed Grains remittance form (agi.alabama.gov).',
  },
  AR: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Ark. Code Ann. § 2-20-805(b)(1)',
        title: 'Corn and grain sorghum assessment',
        url: 'https://law.justia.com/codes/arkansas/title-2/subtitle-2/chapter-20/subchapter-8/section-2-20-805/',
        source: 'mirror',
        covers: ['assessment'],
        quote: 'There is imposed and levied an assessment at the rate of one cent (1¢) per bushel on all corn and grain sorghum grown within the state.',
      },
      {
        citation: 'Ark. Code Ann. § 2-20-805(c)(1)',
        title: 'Collection by Department of Finance and Administration',
        url: 'https://law.justia.com/codes/arkansas/title-2/subtitle-2/chapter-20/subchapter-8/section-2-20-805/',
        source: 'mirror',
        covers: ['collection'],
        quote: 'The assessment imposed and levied by this section shall be collected by the Secretary of the Department of Finance and Administration from the buyer of corn or grain sorghum at the first point of sale or when the corn or grain sorghum enters the United States Department of Agriculture loan program.',
      },
    ],
    notes: 'Monthly reports due by the 15th of the following month per the DFA Miscellaneous Tax Section (dfa.arkansas.gov); the statute requires buyer reports “at such time or times as the secretary may require” (§ 2-20-805(d)(4)).',
  },
  CO: {
    sourcing: 'partial',
    citations: [
      {
        citation: 'C.R.S. § 35-28-113(2)',
        title: 'Budgeting and collection of fees (Marketing Act of 1939)',
        url: 'https://law.justia.com/codes/colorado/2024/title-35/marketing-and-sales/article-28/section-35-28-113/',
        source: 'mirror',
        covers: ['collection', 'remittance'],
        quote: 'Every person engaged in the production, processing, distributing, or handling of any marketable agricultural product … shall pay, or collect and pay, to the commissioner at such time and in such manner as prescribed by the order as adopted an assessment …',
      },
      {
        citation: 'Colorado Corn marketing order, § IV(b)',
        title: 'Marketing Order Regulating the Handling of Corn Produced for Grain in Colorado — assessment',
        url: 'https://coloradocorn.com/wp-content/uploads/2023/08/2023-Corn-Amended-MO.pdf',
        source: 'official',
        covers: ['assessment'],
        quote: 'No assessments covering the budgets established by the Committee under this Order shall exceed one (1) cent per bushel for corn produced in any one fiscal year in Colorado.',
      },
      {
        citation: 'Colorado Corn marketing order, § IV(c)(1)',
        title: 'Marketing Order — collection of assessments',
        url: 'https://coloradocorn.com/wp-content/uploads/2023/08/2023-Corn-Amended-MO.pdf',
        source: 'official',
        covers: ['collection', 'remittance'],
        quote: 'Such assessments shall be collected from the producers by the first handler thereof, warehouse, or elevator operator, and such handler shall remit to the Commissioner upon demand all assessments so collected.',
      },
    ],
    notes: 'The 2023 Amended Corn Marketing Order (approved by the Commissioner of Agriculture July 6, 2023) sets remittance “upon demand”; a downloadable CARF remittance form and monthly due date could not be confirmed online and remain flagged.',
  },
  GA: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Ga. Comp. R. & Regs. r. 124-1-.09',
        title: 'Marketing Order for Corn — method of finance',
        url: 'https://rules.sos.ga.gov/gac/124-1',
        source: 'official',
        covers: ['assessment'],
        quote: 'an annual levy and assessment of one cent (1¢) per bushel on all corn that will be commercially sold for grain is hereby made.',
      },
      {
        citation: 'Ga. Comp. R. & Regs. r. 124-1-.10(1)',
        title: 'Marketing Order for Corn — method of collection',
        url: 'https://rules.sos.ga.gov/gac/124-1',
        source: 'official',
        covers: ['collection', 'remittance'],
        quote: 'handlers, sales agents, packers and processors shall deduct the amount of such levy and assessment from each payment made to the producer and they shall remit the same to the Commissioner of Agriculture for the account of the producer.',
      },
    ],
    notes: 'Enabling authority is O.C.G.A. § 2-8-23 (cited in rules 124-1-.06 and 124-1-.07); the statute text itself was not retrieved. The rules set no remittance deadline; the commission’s corn assessment form asks handlers to remit at the end of each month that purchases are made.',
  },
  IA: {
    sourcing: 'partial',
    citations: [
      {
        citation: 'Iowa Code § 185C.1(8)',
        title: 'Definitions — first purchaser',
        url: 'https://www.legis.iowa.gov/docs/code/185C.pdf',
        source: 'official',
        covers: ['collection'],
        quote: '“First purchaser” means a person … who purchases corn from a producer for the first time for any purpose except to feed it to the purchaser’s livestock or to manufacture a product from the corn purchased for the purchaser’s personal consumption.',
      },
      {
        citation: 'Iowa Code § 185C.21(1)–(2)',
        title: 'State assessment',
        url: 'https://www.legis.iowa.gov/docs/code/185C.pdf',
        source: 'official',
        covers: ['assessment'],
        quote: '… a state assessment shall not exceed one-quarter of one cent per bushel …',
      },
      {
        citation: 'Iowa Code § 185C.23',
        title: 'Deduction of state assessment',
        url: 'https://www.legis.iowa.gov/docs/code/185C.pdf',
        source: 'official',
        covers: ['collection', 'remittance', 'deadline'],
        quote: '… forwarded to the board by the first purchaser in the manner and at intervals determined by the board.',
      },
    ],
    notes: 'The $0.01/bu rate is the board-set rate reported by the Iowa Legislative Services Agency. Because it is above the one-quarter-cent base cap in § 185C.21(1), it depends on a § 185C.21(2) special referendum; that referendum record was not retrieved. Remittance intervals are set by the board, so the due date stays flagged.',
  },
  IL: {
    sourcing: 'sourced',
    citations: [
      {
        citation: '505 ILCS 40/15',
        title: 'Illinois Corn Marketing Act — assessments; first purchaser',
        url: 'https://www.ilga.gov/Documents/legislation/ilcs/documents/050500400K15.htm',
        source: 'official',
        covers: ['assessment', 'collection'],
        quote: 'The total assessment levied on the commodity of any affected producer shall be 1/4 cent per bushel … The corn marketing board shall require the first purchaser of corn to withhold and remit …',
      },
      {
        citation: '505 ILCS 40/17',
        title: 'Remittance of assessments',
        url: 'https://www.ilga.gov/Documents/legislation/ilcs/documents/050500400K17.htm',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'Such assessment is due and payable to the corn marketing board not more frequently than quarterly or when stipulated in the corn marketing program and called for by the corn marketing board.',
      },
      {
        citation: 'Illinois Corn Marketing Program (2022 Referendum Amendment)',
        title: 'Corn marketing program — assessment rate',
        url: 'https://www.ilcorn.org/about-il-corn-marketing-board',
        source: 'official',
        covers: ['assessment'],
        quote: 'The rate is 7/8 of a cent per bushel, in effect since Oct. 1, 2022.',
      },
    ],
    notes: 'The March 29, 2022 producer referendum under 505 ILCS 40/21 raised the assessment by 2/8¢ from 5/8¢ to 7/8¢ ($0.00875/bu) effective Oct. 1, 2022. Quarterly remittance is due by the 15th of the month following each quarter, with a 2% timely filing retention.',
  },
  IN: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Ind. Code § 15-15-12-8(b)',
        title: 'First purchaser — buyers for their own feed',
        url: 'https://law.justia.com/codes/indiana/title-15/article-15/chapter-12/section-15-15-12-8/',
        source: 'mirror',
        covers: ['collection'],
        quote: 'The term does not include a buyer of corn who buys less than one hundred thousand (100,000) bushels of corn annually for the buyer’s own use as seed or feed.',
      },
      {
        citation: 'Ind. Code § 15-15-12-32(e)',
        title: 'Exemption form',
        url: 'https://law.justia.com/codes/indiana/title-15/article-15/chapter-12/section-15-15-12-32/',
        source: 'mirror',
        covers: ['collection'],
        quote: 'A first purchaser who is not subject to the assessment under this section shall sign and date an exemption form. The council shall prepare the exemption form.',
      },
      {
        citation: 'Ind. Code § 15-15-12-32(a)',
        title: 'Corn assessment — rate and collection',
        url: 'https://codes.findlaw.com/in/title-15-agriculture-and-animals/in-code-sect-15-15-12-32/',
        source: 'mirror',
        covers: ['assessment', 'collection'],
        quote: 'An assessment of one-half cent ($0.005) per bushel must be collected on all corn sold in Indiana. … A buyer of corn who purchases more than one hundred thousand (100,000) bushels annually for the buyer’s own use as seed or feed is responsible only for collecting checkoff assessments on corn purchases made after the buyer exceeds the one hundred thousand (100,000) bushel threshold and becomes a first purchaser.',
      },
      {
        citation: 'Ind. Code § 15-15-12-32(c)',
        title: 'Remittance period and handling fee',
        url: 'https://codes.findlaw.com/in/title-15-agriculture-and-animals/in-code-sect-15-15-12-32/',
        source: 'mirror',
        covers: ['remittance', 'deadline'],
        quote: '… remit to the council all assessments collected during the period within thirty (30) days after the end of the period … three percent (3%) … as a handling fee.',
      },
    ],
    notes: 'Quotes are from third-party copies of the Indiana Code; re-check against iga.in.gov before filing. The statute sets quarterly reporting periods under § 15-15-12-32(b).',
  },
  KS: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'K.S.A. 2-3007(a)',
        title: 'Assessments; corn',
        url: 'https://www.ksrevisor.gov/statutes/chapters/ch02/002_030_0007.html',
        source: 'official',
        covers: ['assessment', 'collection'],
        quote: 'There is hereby levied an assessment upon corn marketed through commercial channels in the state of Kansas. The corn commission shall set the assessment at a rate of not more than 10 mills per bushel. … Such assessment shall be levied and assessed to the grower at the time of sale, and shall be shown as a deduction by the first purchaser from the price paid in settlement to the grower.',
      },
      {
        citation: 'K.S.A. 2-3007(d)',
        title: 'Suspension while a national checkoff is in effect',
        url: 'https://www.ksrevisor.gov/statutes/chapters/ch02/002_030_0007.html',
        source: 'official',
        covers: ['assessment'],
        quote: 'No assessments for any commodity shall be collected pursuant to subsection (a) while a national checkoff program for that commodity remains in effect.',
      },
      {
        citation: 'K.S.A. 2-3008(a)',
        title: 'Assessments; payment to the secretary',
        url: 'https://www.kslegislature.gov/b2025_26/laws/002_000_0000_chapter/002_030_0000_article/002_030_0008_section/002_030_0008_k/',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'The assessment imposed pursuant to this act shall on or before the 20th day of the calendar month following the date of settlement be paid by the purchaser to the secretary.',
      },
    ],
    notes: 'The 1¢ corn rate is set by the Kansas Corn Commission within the 10-mill cap; the commission’s rate order was not retrieved. Verify before filing whether the K.S.A. 2-3007(d) national-checkoff suspension currently applies to corn.',
  },
  KY: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'KRS 247.6017',
        title: 'Matters determined before referendum; rate cap',
        url: 'https://apps.legislature.ky.gov/law/statutes/statute.aspx?id=11737',
        source: 'official',
        covers: ['assessment'],
        quote: '… 0.25% of the net marketed price per bushel …',
      },
      {
        citation: 'KRS 247.6025',
        title: 'Deduction of assessment from producer’s payment; remittance',
        url: 'https://apps.legislature.ky.gov/law/statutes/statute.aspx?id=11741',
        source: 'official',
        covers: ['collection', 'remittance', 'deadline'],
        quote: '… on or before the fifteenth day of the month following the end of the month in which the corn is sold … remitted by the purchaser to the duly certified association …',
      },
    ],
    notes: 'KRS 247.6017 and 247.6025 state the basis as “net marketed price”. This app applies the rate to the value of the corn after its moisture and quality adjustments and before the pad and pull-out fees. Confirm the basis before filing.',
  },
  LA: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'La. R.S. 3:3553(B)(1)',
        title: 'Levy of assessment — wheat, corn, grain sorghum',
        url: 'https://legis.la.gov/Legis/Law.aspx?d=86651',
        source: 'official',
        covers: ['assessment'],
        quote: 'There is imposed and levied an assessment at the rate of one-half cent per bushel on all wheat, corn, and grain sorghum grown within the state.',
      },
      {
        citation: 'La. R.S. 3:3553(C)',
        title: 'Collection; buyer records and reports',
        url: 'https://legis.la.gov/Legis/Law.aspx?d=86651',
        source: 'official',
        covers: ['collection', 'deadline'],
        quote: 'The assessments imposed and levied by this Chapter shall be collected by the commissioner of agriculture from the buyer of soybeans or the wheat, corn, or grain sorghum at the first point of sale. … Every buyer, at such time or times as the commissioner may require, shall submit reports …',
      },
      {
        citation: 'La. R.S. 3:3553(D)',
        title: 'Quarterly settlement to the Board',
        url: 'https://legis.la.gov/Legis/Law.aspx?d=86651',
        source: 'official',
        covers: ['remittance'],
        quote: 'The quarterly settlement to the Louisiana Soybean and Grain Research and Promotion Board shall be made on or before the fifteenth day of the succeeding quarter …',
      },
    ],
    notes: 'The monthly buyer report due by the 15th is LDAF office guidance (ldaf.la.gov), not statute text. The statute’s quarterly settlement is made by the commissioner, not the buyer.',
  },
  MD: {
    sourcing: 'partial',
    citations: [
      {
        citation: 'Md. Code Ann., Agric. § 10-111(b)(1)',
        title: 'Remittance to certified agency',
        url: 'https://mgaleg.maryland.gov/2025RS/Statute_Web/gag/gag.pdf',
        source: 'official',
        covers: ['remittance'],
        quote: 'The deducted assessment shall be remitted by the purchaser to the certified agency as directed by the Secretary.',
      },
    ],
    notes: 'The statute does not state the rate or a filing schedule. The 0.5% rate is from Maryland Grain Producers Utilization Board materials (secondary). Filing frequency, due date, and remittance address remain unverified and are flagged.',
  },
  MI: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'MCL 290.655(c)',
        title: 'Agricultural Commodities Marketing Act — collection by handlers',
        url: 'https://www.legislature.mi.gov/Laws/MCL?objectName=mcl-290-655',
        source: 'official',
        covers: ['collection', 'remittance'],
        quote: 'the processors, distributors, or handlers dealing with the producer shall collect the assessment from the producer by deducting the assessment from the gross amount owing to the producer and shall remit the assessment and data to the committee within a reasonable time period as established by the committee.',
      },
      {
        citation: 'MCL 290.655(e)',
        title: 'Trust funds; remittance frequency',
        url: 'https://www.legislature.mi.gov/Laws/MCL?objectName=mcl-290-655',
        source: 'official',
        covers: ['deadline'],
        quote: 'All assessments collected or deducted shall be considered trust funds and be remitted quarterly or more frequently if required by the marketing program to the appropriate committee.',
      },
      {
        citation: 'Corn Marketing Program of Michigan — Corn Assessment Report Form',
        title: 'Assessment rate, monthly due date, and timely filing rebate',
        url: 'https://micorn.org/file/13/AssessmentForm.pdf',
        source: 'official',
        covers: ['assessment', 'remittance', 'deadline'],
        quote: 'Remittance is due by the 30th of the following month. This notice is to be returned even if no remittance is due.',
      },
    ],
    notes: 'MDARD confirmed the 5-year renewal (March 1, 2023 – Feb. 28, 2028) at $0.01/bu. The official CMPM Corn Assessment Report Form sets monthly remittance due by the 30th of the following month with an optional 1% timely filing rebate.',
  },
  MN: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Minn. Stat. § 17.53, subd. 8(b)',
        title: 'Definitions — first purchaser (wheat, barley, corn)',
        url: 'https://www.revisor.mn.gov/statutes/cite/17.53',
        source: 'official',
        covers: ['collection'],
        quote: 'For wheat, barley, corn, and cultivated wild rice, “first purchaser” means a person who buys, receives delivery of, or provides storage for the agricultural commodity from a producer for movement into commercial channels …',
      },
      {
        citation: 'Minn. Stat. § 17.59, subd. 2',
        title: 'Payment of checkoff fees',
        url: 'https://www.revisor.mn.gov/statutes/cite/17.59',
        source: 'official',
        covers: ['collection', 'remittance', 'deadline'],
        quote: 'The checkoff fee shall be deducted by the first purchaser at the time of sale. The first purchaser shall submit to the council any checkoff fees so deducted once every 30 days in accordance with the commissioner’s rules.',
      },
      {
        citation: 'MCR&PC Promotion Order, § IV',
        title: 'Minnesota Corn Research and Promotion Council Promotion Order — fee and remittance',
        url: 'https://www.mncorn.org/wp-content/uploads/2016/09/MCRPC-Promotion-Order.pdf',
        source: 'official',
        covers: ['assessment', 'remittance', 'deadline'],
        quote: 'All fees collected shall be remitted to the Council on or before the 10th day of the month following the collection of the fee or as prescribed by the Council.',
      },
    ],
    notes: 'The MCR&PC Promotion Order (authorized under Minn. Stat. §§ 17.51–17.69) and the Elevator Blank Remittance Form confirm the $0.01/bu rate, monthly remittance due by the 10th of the following month, and Blue Earth, MN remittance address.',
  },
  MO: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'RSMo § 275.350.1',
        title: 'Fees — collection by commodity council',
        url: 'https://revisor.mo.gov/main/OneSection.aspx?section=275.350',
        source: 'official',
        covers: ['collection'],
        quote: 'Any fee imposed under the commodity merchandising program shall be collected by the appropriate commodity council whether directly from the producers or indirectly from the handlers or processors as stipulated by the provision of the commodity merchandising program.',
      },
      {
        citation: 'RSMo § 275.350.2',
        title: 'Penalty on unpaid fees',
        url: 'https://revisor.mo.gov/main/OneSection.aspx?section=275.350',
        source: 'official',
        covers: ['deadline'],
        quote: 'If any merchandising fee is unpaid on the date on which the fee was due and payable, a penalty of one percent per month shall apply from and after that date until payment plus the penalty is received by the director.',
      },
      {
        citation: 'Missouri Dept. of Agriculture — Monthly Corn Assessment Report',
        title: 'Regulations and procedures for collection of the assessment fee',
        url: 'https://agriculture.mo.gov/grains/pdf/corn-assessment-form.pdf',
        source: 'official',
        covers: ['assessment', 'remittance', 'deadline'],
        quote: 'Remittance should be made by check payable to the Grain Commodity Fund and mailed with this form no later than the 15th of the month following purchase.',
      },
    ],
    notes: 'The official Missouri Dept. of Agriculture Monthly Corn Assessment Report confirms the $0.01/bu rate, Grain Commodity Fund payee, Jefferson City address, and 15th-of-the-following-month due date under RSMo §§ 275.300–275.370.',
  },
  MS: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Miss. Code Ann. § 69-44-5(1)',
        title: 'Assessment on corn grown in state',
        url: 'https://law.justia.com/codes/mississippi/title-69/chapter-44/section-69-44-5/',
        source: 'mirror',
        covers: ['assessment'],
        quote: 'there is imposed and levied an assessment at the rate of One Cent (1¢) per bushel on all corn grown within the State of Mississippi, and the assessment shall be deducted by the purchaser from the amount paid the producer at the first point of sale, whether within or without the state.',
      },
      {
        citation: 'Miss. Code Ann. § 69-44-5(2)',
        title: 'Collection by department',
        url: 'https://law.justia.com/codes/mississippi/title-69/chapter-44/section-69-44-5/',
        source: 'mirror',
        covers: ['collection', 'remittance'],
        quote: 'The assessment imposed and levied by this section shall be payable to and collected by the department from the purchaser of the corn at the first point of sale …',
      },
      {
        citation: 'Miss. Code Ann. § 69-44-5(4)',
        title: 'Records and sales slips',
        url: 'https://law.justia.com/codes/mississippi/title-69/chapter-44/section-69-44-5/',
        source: 'mirror',
        covers: ['remittance'],
        quote: 'Each purchaser or the Commodity Credit Corporation shall keep a complete and accurate record of all corn handled by him and shall furnish each producer with a signed sales slip showing the number of bushels purchased from him and the amount deducted by him for the Mississippi Corn Promotion Fund.',
      },
      {
        citation: 'Miss. Code Ann. § 69-44-7(1), (4)',
        title: 'Penalties; 1,000-bushel exemption',
        url: 'https://law.justia.com/codes/mississippi/title-69/chapter-44/section-69-44-7/',
        source: 'mirror',
        covers: ['deadline'],
        quote: 'a penalty of five percent (5%) of the assessment determined to be due, plus one percent (1%) of the amount for each month of delay … The provisions of this chapter shall not apply to any person who purchases one thousand (1,000) or fewer bushels of corn in any calendar year, provided he is not regularly engaged in the purchase of corn.',
      },
    ],
    notes: 'The 20th-of-the-following-month report date is from the Mississippi Dept. of Agriculture & Commerce corn remittance form (official agency). Statute quotes are from third-party copies; re-check against the Mississippi Legislature site.',
  },
  NC: {
    sourcing: 'partial',
    citations: [
      {
        citation: 'N.C. Gen. Stat. § 106-564.1',
        title: 'Alternate method for collection of assessments',
        url: 'https://www.ncleg.gov/EnactedLegislation/Statutes/HTML/BySection/Chapter_106/GS_106-564.1.html',
        source: 'official',
        covers: ['collection', 'remittance', 'deadline'],
        quote: 'The assessment so deducted, shall, on or before the first day of June of each year following such deduction or at regular intervals during the year following such deductions, be remitted by such purchaser to the Commissioner of Agriculture of North Carolina …',
      },
      {
        citation: 'N.C. Gen. Stat. § 106-564',
        title: 'Collection of assessments; custody and use of funds',
        url: 'https://www.ncleg.gov/EnactedLegislation/Statutes/HTML/ByArticle/Chapter_106/Article_50.html',
        source: 'official',
        covers: ['assessment'],
        quote: 'In the event two thirds or more of the farmers eligible for participation in such referendum and voting therein shall vote in favor of such assessment …',
      },
    ],
    notes: 'The statute does not state a rate. NCDA&CS’s Ag Review (Dec. 2023) reports the March 14, 2023 referendum set the assessment at 0.30% of settlement. The purchaser remits to the Commissioner of Agriculture, but the exact remittance address and schedule remain unverified and flagged.',
  },
  ND: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'N.D.C.C. § 4.1-04-01(4)',
        title: 'Definitions — designated handler',
        url: 'https://ndlegis.gov/cencode/t04-1c04.pdf',
        source: 'official',
        covers: ['collection'],
        quote: 'Any public warehouse, licensed grain buyer, roving grain buyer, processing plant, merchandising company, or ethanol plant that purchases corn from a producer',
      },
      {
        citation: 'N.D.C.C. § 4.1-04-12',
        title: 'Corn sold to a person that is not a designated handler',
        url: 'https://ndlegis.gov/cencode/t04-1c04.pdf',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'If a producer sells corn to a person that is not a designated handler, the producer shall forward the assessment to the council within thirty days after the end of each calendar quarter.',
      },
      {
        citation: 'N.D.C.C. § 4.1-04-10',
        title: 'Corn Utilization Council — assessment',
        url: 'https://ndlegis.gov/cencode/t04-1c04.pdf',
        source: 'official',
        covers: ['assessment'],
        quote: 'Until the commissioner certifies that a national corn checkoff is in effect, an assessment at the rate of one-quarter of one percent of the value of a bushel must be imposed upon all corn purchased by the first designated handler in this state.',
      },
      {
        citation: 'N.D.C.C. § 4.1-04-15(1)',
        title: 'Submission of assessments to the council',
        url: 'https://ndlegis.gov/cencode/t04-1c04.pdf',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'Each designated handler shall forward to the council all assessments collected by the designated handler within thirty days after the end of each calendar quarter.',
      },
    ],
    notes: '§ 4.1-04-10 applies the assessment only “until the commissioner certifies that a national corn checkoff is in effect.” Verify that certification status before filing.',
  },
  NE: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Neb. Rev. Stat. § 2-3623(1)(b)',
        title: 'Sale of corn; fee',
        url: 'https://nebraskalegislature.gov/laws/statutes.php?statute=2-3623',
        source: 'official',
        covers: ['assessment'],
        quote: 'The following corn fee is levied upon all corn sold through commercial channels in Nebraska or delivered in Nebraska: … (b) Beginning October 1, 2024, one cent per bushel.',
      },
      {
        citation: 'Neb. Rev. Stat. § 2-3623(2)',
        title: 'Sale of corn; fee; when paid',
        url: 'https://nebraskalegislature.gov/laws/statutes.php?statute=2-3623',
        source: 'official',
        covers: ['collection'],
        quote: 'The fee shall be paid by the grower at the time of sale or delivery and shall be collected by the first purchaser.',
      },
      {
        citation: 'Neb. Rev. Stat. § 2-3631(1)(a)',
        title: 'First purchaser to deduct fee; records',
        url: 'https://nebraskalegislature.gov/laws/statutes.php?statute=2-3631',
        source: 'official',
        covers: ['collection'],
        quote: 'The first purchaser, at the time of settlement, shall deduct the corn fee and shall maintain the necessary record of the fee for each purchase of corn …',
      },
      {
        citation: 'Neb. Rev. Stat. § 2-3631(2)',
        title: 'Quarterly statement and remittance',
        url: 'https://nebraskalegislature.gov/laws/statutes.php?statute=2-3631',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'The first purchaser shall render and have on file with the board by the last day of each January, April, July, and October … a statement of the number of bushels of corn purchased in Nebraska. At the time the statement is filed, the first purchaser shall pay and remit to the board the fee …',
      },
    ],
    notes: 'Quarterly statement and payment are due by the last day of January, April, July, and October (§ 2-3631(2)).',
  },
  OH: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Ohio Rev. Code § 924.09(C)',
        title: 'Levying assessments — withholding and remittance',
        url: 'https://codes.ohio.gov/ohio-revised-code/section-924.09',
        source: 'official',
        covers: ['collection', 'remittance'],
        quote: 'The director may require a producer, processor, distributor, or handler of an agricultural commodity for which a marketing program has been established … to withhold assessments from any amounts that the producer, processor, distributor, or handler owes to producers of the commodity … and … to remit them to the operating committee.',
      },
      {
        citation: 'Ohio Rev. Code § 924.09(B)(2)',
        title: 'Levying assessments — cap',
        url: 'https://codes.ohio.gov/ohio-revised-code/section-924.09',
        source: 'official',
        covers: ['assessment'],
        quote: 'No operating committee shall levy any assessment: … That exceeds two cents per bushel of corn …',
      },
      {
        citation: 'Ohio Corn Marketing Program, Art. V (ODA)',
        title: 'Funding, collection agent, and quarterly collection periods',
        url: 'https://agri.ohio.gov/wps/wcm/connect/gov/036a7666-8394-45f9-8ce5-21a63a797932/Corn+Amendments_for+web.pdf?MOD=AJPERES',
        source: 'official',
        covers: ['assessment', 'remittance', 'deadline'],
        quote: 'An assessment of 3/4 cent per bushel of corn sold/marketed by Ohio producers shall be collected at the first point of sale. … The collection agent shall remit the assessment and prescribed assessment records no later than the fifteenth (15th) day following the last day of each quarter.',
      },
    ],
    notes: 'Both the existing Article V and proposed Article 4 in the Ohio Dept. of Agriculture Corn Marketing Program document confirm the 3/4¢ ($0.0075/bu) rate and quarterly 15th-day remittance schedule (Apr 15, Jul 15, Oct 15, Jan 15).',
  },
  SC: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'S.C. Code Ann. § 46-17-310',
        title: 'Levy of assessments',
        url: 'https://www.scstatehouse.gov/code/t46c017.php',
        source: 'official',
        covers: ['assessment'],
        quote: 'There is hereby levied, and the Commission shall collect, upon each affected unit of any agricultural commodity specified in any marketing agreement or order an annual assessment which shall be paid by the producer upon each unit sold or marketed by him.',
      },
      {
        citation: 'S.C. Code Ann. § 46-17-330',
        title: 'Payment and collection of assessments',
        url: 'https://www.scstatehouse.gov/code/t46c017.php',
        source: 'official',
        covers: ['collection', 'deadline'],
        quote: 'Each marketing order and agreement shall prescribe the time, place, and method for payment and collection of assessments …',
      },
      {
        citation: 'Marketing Order #14 for South Carolina Corn, § IV(I)',
        title: 'Assessments levied',
        url: 'https://agriculture.sc.gov/wp-content/uploads/2024/04/Marketing-Order-14-for-South-Carolina-Corn_FINAL_04-12-24.pdf',
        source: 'official',
        covers: ['assessment'],
        quote: '… an annual assessment of one-half of one percent of the net market price of corn at the first point of sale …',
      },
      {
        citation: 'Marketing Order #14 for South Carolina Corn, § III(c)',
        title: 'Remittance of assessments by first purchaser',
        url: 'https://agriculture.sc.gov/wp-content/uploads/2024/04/Marketing-Order-14-for-South-Carolina-Corn_FINAL_04-12-24.pdf',
        source: 'official',
        covers: ['collection', 'remittance', 'deadline'],
        quote: '… remit the Commission all assessments collected during the period within thirty (30) days after the end of the period …',
      },
    ],
    notes: 'The Marketing Order sets the first purchaser’s quarterly accumulation (§ III(b)). The corn assessment form lists due dates of Apr 30, Jul 31, Oct 31, and Jan 31.',
  },
  SD: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'SDCL § 38-32-15',
        title: 'Assessment on corn marketed to first purchaser',
        url: 'https://sdlegislature.gov/Statutes/38-32',
        source: 'official',
        covers: ['assessment'],
        quote: 'An assessment of one cent per bushel is imposed by the council upon all corn marketed to a first purchaser within the state.',
      },
      {
        citation: 'SDCL § 38-32-16',
        title: 'Deduction of assessment from purchase price',
        url: 'https://sdlegislature.gov/Statutes/38-32',
        source: 'official',
        covers: ['collection'],
        quote: 'Every first purchaser of corn shall collect the assessment imposed by this chapter by deducting the assessment from the purchase price of all corn subject to the assessment and purchased by the first purchaser.',
      },
      {
        citation: 'SDCL § 38-32-18',
        title: 'Report and remittance',
        url: 'https://sdlegislature.gov/Statutes/38-32',
        source: 'official',
        covers: ['remittance'],
        quote: 'The report and remittance of the assessment shall be made at the times and in the manner prescribed by the council pursuant to administrative rules promulgated pursuant to chapter 1-26.',
      },
      {
        citation: 'ARSD 12:19:02:01',
        title: 'Quarterly reports and remittance',
        url: 'https://sdlegislature.gov/Rules/Administrative/12:19:02:01',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'Each first purchaser shall submit a quarterly report to the council within 30 days after the end of each calendar quarter … All checkoff fees collected or owed … shall be remitted',
      },
    ],
    notes: 'Corn excludes sweet corn, popcorn, and seed corn under SDCL 38-32-1(2). The council’s form is payable to “South Dakota State Treasurer.” Refunds to growers are under SDCL 38-32-20.',
  },
  TN: {
    sourcing: 'partial',
    citations: [
      {
        citation: 'Tenn. Code Ann. § 43-29-108(b)(2)',
        title: 'Corn referendum question — assessment rate',
        url: 'https://law.justia.com/codes/tennessee/2024/title-43/chapter-29/section-43-29-108/',
        source: 'mirror',
        covers: ['assessment'],
        quote: 'Shall the producers of corn assess themselves at the rate of one cent ($0.01) per bushel of corn sold, … and paid over to the Tennessee corn promotion board to finance a program of research, education, market development, marketing, advertising, and other methods designed to promote the increased production, consumption, use, and sale of corn products?',
      },
      {
        citation: 'Tenn. Code Ann. § 43-29-109',
        title: 'Withholding and transfer of funds',
        url: 'https://law.justia.com/codes/tennessee/2024/title-43/chapter-29/section-43-29-109/',
        source: 'mirror',
        covers: ['collection', 'remittance', 'deadline'],
        quote: 'The assessed rate as approved by referendum shall be deducted by the purchaser from the amount paid to the producer at the first point of sale. Each purchaser shall submit to the department … the total amount of funds withheld from producers on or before a date specified by the commissioner. … On or before the twentieth day of January, April, July and October of each year, the commissioner shall pay to the promotion board …',
      },
    ],
    notes: 'The statute sets the purchaser’s due date at a date specified by the commissioner, not a monthly date. Confirm the filing date with the Tennessee Department of Agriculture. Under § 43-29-109 the commissioner pays the board on the 20th of January, April, July, and October.',
  },
  TX: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Tex. Agric. Code § 41.081(a)',
        title: 'Collection of assessment by processor',
        url: 'https://statutes.capitol.texas.gov/Docs/AG/htm/AG.41.htm',
        source: 'official',
        covers: ['collection'],
        quote: 'The processor at a commodity process point determined by the board shall collect the assessment. … the processor at that point shall collect the assessment by deducting the appropriate amount from the purchase price of the commodity …',
      },
      {
        citation: 'Tex. Agric. Code § 41.081(e)',
        title: 'Monthly remittance',
        url: 'https://statutes.capitol.texas.gov/Docs/AG/htm/AG.41.htm',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'Unless otherwise provided by the original referendum, no later than the 10th day of each month the processor shall remit the amount collected during the previous month to the secretary-treasurer of the board.',
      },
      {
        citation: 'Texas Corn Producers Board, Assessment Notice (2026)',
        title: 'Referendum result — corn and corn silage assessment',
        url: 'https://texascorn.org/wp-content/uploads/2026/04/AssessmentNotice_2026web.pdf',
        source: 'secondary',
        covers: ['assessment'],
        quote: 'established the statewide checkoff assessment-collection of two cents ($0.02) per bushel on all corn and $.148 per ton on all corn silage produced in Texas, effective June 1, 2024.',
      },
    ],
    notes: 'Tex. Agric. Code § 41.206 (quarterly grain buyer remittance) belongs to the Texas Grain Producer Indemnity Board and is not the corn checkoff, so it is not cited. The rate is from the Texas Corn Producers Board notice (secondary).',
  },
  VA: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Va. Code § 3.2-1400',
        title: 'Corn Board — definitions (handler)',
        url: 'https://law.lis.virginia.gov/vacode/3.2-1400/',
        source: 'official',
        covers: ['collection'],
        quote: '“Handler” means any processor, dealer, shipper, country buyer, exporter, or any other business entity that purchases corn from a producer …',
      },
      {
        citation: 'Va. Code § 3.2-1412(A)',
        title: 'Collection and disposition of assessment by handler',
        url: 'https://law.lis.virginia.gov/vacode/3.2-1412/',
        source: 'official',
        covers: ['collection', 'remittance'],
        quote: 'Every handler shall deduct from payments for corn made to a producer the amount of the assessment levied thereon, and shall remit such assessment to the Tax Commissioner pursuant to this chapter.',
      },
      {
        citation: 'Va. Code § 3.2-1412(B)',
        title: 'Reports and due date',
        url: 'https://law.lis.virginia.gov/vacode/3.2-1412/',
        source: 'official',
        covers: ['deadline'],
        quote: 'The Tax Commissioner shall set forth the filing date or dates for reports and assessments … The assessment levied on corn shall be due and payable by the handler on the same day as the report is due.',
      },
      {
        citation: 'Virginia Dept. of Taxation Form CO-1',
        title: 'Virginia Corn Assessment Return and Instructions',
        url: 'https://www.tax.virginia.gov/sites/default/files/taxforms/miscellaneous/any/co-1-any.pdf',
        source: 'official',
        covers: ['assessment', 'remittance', 'deadline'],
        quote: 'Handlers must file the Corn Assessment and the tax paid by the handler with the Virginia Department of Taxation on or before the last day of the month following the end of each quarter. … The assessment is 1 cent per bushel.',
      },
    ],
    notes: 'Virginia Department of Taxation Form CO-1 confirms the 1¢/bu rate, P.O. Box 2185 Richmond address, and quarterly due dates (Apr 30, Jul 31, Oct 31, Jan 31).',
  },
  WI: {
    sourcing: 'sourced',
    citations: [
      {
        citation: 'Wis. Stat. § 96.11(3)(a)1.',
        title: 'Additional corn assessment (created by 2007 Wisconsin Act 26)',
        url: 'https://docs.legis.wisconsin.gov/document/statutes/96.11',
        source: 'official',
        covers: ['assessment', 'collection'],
        quote: 'Except as provided under par. (c), a corn producer who sells corn that is subject to the assessment levied under sub. (1) under the marketing order for corn shall pay an additional assessment of 0.4 cents per bushel, to be collected and remitted to the marketing board in the manner provided in the marketing order for the assessment under sub. (1).',
      },
      {
        citation: 'Wis. Admin. Code ATCP 143.06(1)',
        title: 'Corn marketing order — assessment',
        url: 'https://docs.legis.wisconsin.gov/code/admin_code/atcp/140/143/06',
        source: 'official',
        covers: ['assessment'],
        quote: 'Affected producers shall be liable for an assessment of one-tenth of one cent per bushel on all corn grown in this state and sold into commercial channels.',
      },
      {
        citation: 'Wis. Admin. Code ATCP 143.05(1)–(2)',
        title: 'Applicability of order; exclusions',
        url: 'https://docs.legis.wisconsin.gov/code/admin_code/atcp/140/143/05',
        source: 'official',
        covers: ['assessment'],
        quote: 'This marketing order is applicable to all corn produced in the state and sold into commercial channels. … This marketing order does not include: … (b) Corn produced for the purpose of feeding the producer’s own livestock. (c) Corn produced and sold directly to a producer of agricultural commodities for the purpose of feeding that producer’s own livestock.',
      },
      {
        citation: 'Wis. Admin. Code ATCP 143.06(2)',
        title: 'Collection by handlers',
        url: 'https://docs.legis.wisconsin.gov/code/admin_code/atcp/140/143/06',
        source: 'official',
        covers: ['collection'],
        quote: 'Assessments shall be collected by handlers or deducted from amounts due affected producers and shall become due to the marketing board at the time title to the corn is transferred from affected producers to handlers.',
      },
      {
        citation: 'Wis. Admin. Code ATCP 143.06(5)',
        title: 'Payment deadline',
        url: 'https://docs.legis.wisconsin.gov/code/admin_code/atcp/140/143/06',
        source: 'official',
        covers: ['remittance', 'deadline'],
        quote: 'Assessments shall be payable to the marketing board within 15 days from the end of the month in which assessments became due in accordance with procedures specified by the marketing board.',
      },
    ],
    notes: 'The two assessments add up to one-half cent ($0.005) per bushel: one-tenth of one cent under ATCP 143.06(1) and four-tenths of one cent under Wis. Stat. § 96.11(3)(a)1. Corn the order does not include pays neither.',
  },
}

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
    ownFeed: {
      effect: 'ask',
      citation: 'Colorado Corn Marketing Order',
      url: 'https://coloradocorn.com/wp-content/uploads/2023/08/2023-Corn-Amended-MO.pdf',
      note: 'The order does not say whether a buyer that feeds the corn itself must collect.',
    },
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
    needsVerification: true,
    verificationNote: 'The 2023 Amended Corn Marketing Order sets remittance "upon demand"; a downloadable CARF form confirming the monthly due date could not be located online. Confirm schedule with CCPC at (970) 351-8201.',
    sources: [
      'https://coloradocorn.com/wp-content/uploads/2023/08/2023-Corn-Amended-MO.pdf',
      'https://coloradocorn.com/colorado-corn-assessment-info/',
    ],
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
    ownFeed: {
      effect: 'exempt',
      citation: 'Iowa Code § 185C.1(8)',
      url: 'https://www.legis.iowa.gov/docs/code/185C.pdf',
      note: 'A buyer that feeds the corn to its own livestock is not a first purchaser, so nothing is held.',
    },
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
    remitEmail: 'corninfo@iowacorn.org',
    portalUrl: 'https://www.iowacorn.org',
    reportingFrequency: 'quarterly',
    dueDateDescription: 'Per Iowa Corn Promotion Board schedule (typically quarterly; verify with ICPB)',
    timelyFilingRebatePct: 0,
    exemptions: 'Iowa Code § 185C.1(8) excludes purchases solely to feed the purchaser’s own livestock. Refundable within 60 days.',
    notes: 'Iowa Code ch. 185C; state assessment must be shown on the purchase invoice.',
    needsVerification: true,
    verificationNote: 'Iowa Code § 185C.23 delegates remittance intervals to ICPB rules and no public downloadable remittance form was found on iowacorn.org; confirm your exact filing cadence and due date with ICPB at (515) 225-9242.',
    sources: [
      'https://www.legis.iowa.gov/docs/code/2026/185C.pdf',
      'https://www.legis.iowa.gov/docs/publications/ADRPT/1522618.pdf',
      'https://www.iowacorn.org/contact/',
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
    ownFeed: {
      effect: 'ask',
      citation: '505 ILCS 40/3',
      url: 'https://www.ilga.gov/Documents/legislation/ilcs/documents/050500400K3.htm',
      note: 'The Act describes a first purchaser as one who resells the corn or a product made from it.',
    },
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
    ownFeed: {
      effect: 'exempt',
      allowanceBu: 100000,
      citation: 'Ind. Code §§ 15-15-12-8(b), 15-15-12-32(a) and (e)',
      url: 'https://law.justia.com/codes/indiana/title-15/article-15/chapter-12/section-15-15-12-8/',
      note: 'Nothing is held on the first 100,000 bushels a calendar year bought for your own feed, High Moisture Corn and Dry Corn together. The assessment is held on the bushels after that. Sign and date the Indiana Corn Marketing Council exemption form.',
    },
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
    rateLabel: '0.25% of net marketed price',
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
    exemptions: '0.25% of net marketed price (after normal moisture/test-weight/FM discounts, before storage/marketing charges).',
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
    appliesTo: 'Grain corn (plus wheat, barley, canola; excludes soybeans and sorghum under national checkoffs) grown and sold in Maryland',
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
    ownFeed: {
      effect: 'ask',
      citation: 'Corn Marketing Program of Michigan',
      url: 'https://micorn.org/cmpm/about-cmpm',
      note: 'The program does not say whether a buyer that feeds the corn itself must collect.',
    },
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
    ownFeed: {
      effect: 'ask',
      citation: 'Minnesota Corn Promotion Order',
      url: 'https://www.mncorn.org/wp-content/uploads/2016/09/MCRPC-Promotion-Order.pdf',
      note: 'The order exempts occasional sales between farmers for livestock feed.',
    },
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
    ownFeed: {
      effect: 'exempt',
      growerPays: true,
      citation: 'N.D.C.C. §§ 4.1-04-01(4), 4.1-04-10 and 4.1-04-12',
      url: 'https://ndlegis.gov/cencode/t04-1c04.pdf',
      note: 'A buyer that is not a designated handler holds nothing. Tell the grower: he must send the assessment to the North Dakota Corn Utilization Council himself, within 30 days after the end of each calendar quarter.',
    },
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
    exemptions: 'N.D.C.C. ch. 4.1-04 (§§ 4.1-04-10, 4.1-04-11, 4.1-04-15); late submission subject to 10% penalty + 12% annual interest.',
    notes: 'Assessed at 0.25% (0.0025) of the value of each bushel of corn. Assessment applies only until the commissioner certifies a national corn checkoff is in effect (N.D.C.C. § 4.1-04-10).',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://ndcorncouncil.org/checkoff-programs/',
      'https://ndlegis.gov/cencode/t04-1c04.pdf',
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
    remitEmail: 'info@ohiocornandwheat.org',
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
    ownFeed: {
      effect: 'ask',
      citation: 'SDCL § 38-32-1(4)',
      url: 'https://sdlegislature.gov/Statutes/38-32',
      note: 'The law leaves out sales between growers that are not for resale.',
    },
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
    verificationNote: 'Confirm exact day-of-month remittance due date and mailing address with Tennessee Corn Promotion Board at (731) 819-7111; T.C.A. § 43-29-109 delegates the purchaser due date to the Commissioner and no public corn checkoff remittance form was found online.',
    sources: [
      'https://www.tncorn.org/about',
      'https://www.capitol.tn.gov/Archives/Joint/committees/gov-opps/com/TN%20Corn%20Promotion%20Board_QA_%202022.pdf',
    ],
  },
  {
    code: 'TX',
    name: 'Texas',
    hasAssessment: true,
    rateType: 'per_bushel',
    ratePerBu: 0.02,
    ratePct: 0,
    rateLabel: '$0.02 / bu (2¢)',
    silage: [
      {
        commodity: 'corn_silage',
        ratePerTon: 0.148,
        since: '2024-06-01',
        rateLabel: '$0.148 / ton of corn silage',
        assessmentName: 'Texas Corn Silage Assessment',
        shortLabel: 'TX Corn Silage',
        citation: 'Tex. Agric. Code ch. 41; Texas Corn Producers Board 2026 notice',
        url: 'https://texascorn.org/wp-content/uploads/2026/04/AssessmentNotice_2026web.pdf',
        report: {
          formTitle: 'TEXAS CORN SILAGE ASSESSMENT REPORT',
          formShortName: 'TX Corn Silage Report',
          exemptions: 'No exemptions for producers or first handlers, dairies and feedyards included.',
          notes: 'The assessment is on all corn silage produced in Texas since June 1, 2024. The app figures it on delivered (scale) tons.',
        },
      },
      {
        commodity: 'small_grains_silage',
        ratePerTon: 0.16,
        since: '2026-04-01',
        /** The board assesses wheat. Whether other species pay is not confirmed. */
        wheatOnly: true,
        rateLabel: '$0.16 / ton of small grain silage',
        assessmentName: 'Texas Wheat Silage Assessment',
        shortLabel: 'TX Wheat Silage',
        citation: 'Texas Wheat Producers Board 2026 notice',
        url: 'https://texaswheat.org/wp-content/uploads/2026/03/2026-02-One-Pager-Assessment-Notice.pdf',
        report: {
          formTitle: 'TEXAS WHEAT PRODUCERS BOARD SILAGE ASSESSMENT REPORT',
          formShortName: 'TX Wheat Silage Report',
          councilName: 'Texas Wheat Producers Board',
          remitToName: 'Texas Wheat Producers Board',
          payableTo: 'Texas Wheat Producers Board',
          remitAddress: ['5405 West I-40', 'Amarillo, TX 79106'],
          remitPhone: '(806) 352-2191',
          remitEmail: 'info@texaswheat.org',
          portalUrl: 'https://texaswheat.org/about-us/',
          dueDateDescription: 'Monthly deposits to Texas Wheat Producers Board',
          exemptions: 'No exemptions. A producer can ask the board for a refund within 60 days.',
          notes: 'The assessment is on small grain silage sold in Texas since April 1, 2026. The app holds it on wheat only and figures it on delivered (scale) tons.',
        },
      },
    ],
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
    unansweredRatePerBu: 0.001,
    unansweredRateLabel: '$0.001 / bu (1/10¢)',
    ownFeed: {
      effect: 'exempt',
      citation: 'Wis. Admin. Code ATCP 143.05(2)(c)',
      url: 'https://docs.legis.wisconsin.gov/code/admin_code/atcp/140/143/05',
      note: 'Corn sold directly to a producer to feed that producer’s own livestock is not in the marketing order, so nothing is held.',
    },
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
    notes: 'One-half cent ($0.005) per bushel: 1/10¢ under ATCP 143.06(1) plus 4/10¢ under Wis. Stat. § 96.11(3)(a)1.',
    needsVerification: false,
    verificationNote: '',
    sources: [
      'https://wicorn.org/about/wcpb/',
      'https://wicorn.org/about-us/',
      'https://datcp.wi.gov/Pages/AgDevelopment/WisconsinCornPromotionBoard.aspx',
    ],
  },
]

for (const entry of CHECKOFF_STATES) {
  const statutes = GOVERNING_STATUTES[entry.code]
  entry.governingStatutes = statutes ? statutes.citations : []
  entry.statuteSourcing = statutes ? statutes.sourcing : 'none'
  entry.statuteNotes = statutes ? statutes.notes : ''
}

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

/** Official pages that support "no corn assessment". Every other state in the list is marked not confirmed. */
const NO_CHECKOFF_SOURCES = {
  AZ: 'https://www.azleg.gov/ars/3/00581.htm',
  CA: 'https://www.cdfa.ca.gov/mkt/mkt/mktbrds.html',
  DE: 'https://delcode.delaware.gov/title3/c007/index.html',
}

/** The national association's list of state affiliates. It names no checkoff for these states, but it is not an official source. */
const NCGA_LIST = 'https://ncga.com/about-ncga/who-we-are/state-affiliates'

function makeNoCheckoffState(code, name) {
  const official = NO_CHECKOFF_SOURCES[code]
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
    notes: official
      ? `${name} does not have a statutory first-handler state corn checkoff assessment.`
      : `No state corn checkoff assessment was found for ${name}. Not confirmed by an official source.`,
    needsVerification: !official,
    verificationNote: official ? '' : `No official source is stored for ${name}. Ask the state department of agriculture before you rely on this.`,
    sourceStatus: official ? 'official' : 'not_confirmed',
    sources: official ? [official, NCGA_LIST] : [NCGA_LIST],
    governingStatutes: [],
    statuteSourcing: 'none',
    statuteNotes: '',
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
  notes: 'Use when your operation is exempt from state corn checkoff withholding for a reason of its own. If you feed the corn to your own livestock, choose your state and answer that question instead.',
  needsVerification: false,
  verificationNote: '',
  sources: [],
  governingStatutes: [],
  statuteSourcing: 'none',
  statuteNotes: '',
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
    // The state's entry with the rate this company is charged, from assessmentRules.cjs.
    if (codeOrConfig.isCompanyRate) return codeOrConfig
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

/** A per-bushel rate the way the printed forms say it: 'one cent per bushel'. */
function centsPerBushelText(rate) {
  const cents = Math.round((Number(rate) || 0) * 1e5) / 1e3
  return `${cents === 1 ? 'one cent' : `${cents} cents`} per bushel`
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
  if (cfg.isNotHeld) return 'Not held: own feed'
  if (cfg.freeBushels) return `Own feed: $0 on the first ${cfg.freeBushels.toLocaleString('en-US')} bu a year`
  if (cfg.rateType === 'percent_of_value') return `−${formatPct(cfg.ratePct)} of value`
  return `−${formatPerBu(cfg.ratePerBu)} / corrected bu`
}

/**
 * Settlement sheet total line label.
 * Returns exact `'Colorado Corn Assessment $0.01/Bushel total'` for Colorado.
 */
function settlementLineLabel(codeOrConfig) {
  const cfg = getStateConfig(codeOrConfig)
  if (!cfg.hasAssessment || cfg.rateType === 'none') return 'State Corn Assessment (None)'
  if (cfg.hasMixedRates) return `${cfg.assessmentName} total`
  if (cfg.isNotHeld) return `${cfg.assessmentName} (not held) total`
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

const ASSESSMENT_DISCLAIMER = "Disclaimer: Each company is responsible for verifying its state's corn checkoff and assessment laws, rates, filing requirements, and remittance details before filing or paying. Simple Harvest provides this information as a convenience and does not guarantee it is current or complete. If any information or forms need to be updated, please contact Simple Harvest at contact.simpleharvestmanager@gmail.com." // pragma: allowlist secret

/**
 * Statute citations to show for the selected state. Empty for NONE and for
 * states without an assessment, so the UI renders nothing extra.
 */
function getGoverningStatutes(codeOrConfig) {
  const cfg = getStateConfig(codeOrConfig)
  return cfg.hasAssessment ? cfg.governingStatutes || [] : []
}

module.exports = {
  ASSESSMENT_DISCLAIMER,
  getGoverningStatutes,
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
  centsPerBushelText,
  bindStateGetter,
  setActiveState,
  getActiveState,
  getActiveConfig,
}
