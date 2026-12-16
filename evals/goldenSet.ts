import { SMOKE_FIXTURES } from '../convex/receipts/smokeFixture'
import type {
  JurisdictionSlug,
  ReceiptCategory,
  ReceiptDraft,
} from '../convex/validators'

export type GateLane = 'archive_only' | 'standard' | 'high_heat'

export type GoldenDocument = {
  id: string
  sourceName: string
  jurisdictionSlug: JurisdictionSlug
  sourceCategory:
    'parish' | 'utility' | 'audit' | 'tax_breaks' | 'budget' | 'coastal'
  title: string
  url: string
  publishedDate: string | null
  text: string
  expectedLane: GateLane
  gateRationale: string
  referenceReceipt?: ReceiptDraft
  askCases?: Array<{
    id: string
    question: string
    referenceAnswer: string
    mustCover: Array<string>
    category: ReceiptCategory
  }>
}

// Style and value rubric calibrated directly with Layken across Rounds 1-2.
export const GOLDEN_RUBRIC = {
  receipts: [
    'Phone-first scannability: short plain-English sentences, zero legal or parliamentary boilerplate.',
    'Bottom-line-first headline and 2-3 sentence summary that translate what the action actually means for residents.',
    'Phone-friendly rounded dollar amounts (e.g., $6.3M, $3.98M) in headlines and bullets while keeping record qualifiers (e.g., "about", "estimated", "up to") intact.',
    'Short labeled plain-text bullets ("The money: ...", "Your bill: ...", "When & where: ...") with no raw markdown asterisks.',
    'Explicit honesty about what the record does NOT state (e.g., exact monthly bill impact, specific streets, local match) without inventing facts.',
    '100% deterministic pass rate on convex/receipts/validation.ts checkDraft().',
  ],
  ask: [
    'Direct, blunt opening sentence answering the resident question head-on.',
    'Concrete details from the record (exact figures, dates, statutes, addresses, who is on the hook) because residents who ask want specifics.',
    'Honest one-clause callout whenever the record does not answer part of the question.',
    'Clearly separated Louisiana civic process context ("In Louisiana, ...", "Under Louisiana\'s Open Meetings Law, ...") only when it directly helps answer the question.',
    'No raw markdown asterisks, nonpartisan tone, never recommends a vote.',
  ],
  gate: [
    'Never drop high_heat or standard records (100% recall on consequential public-money actions).',
    'Route purely routine/ceremonial records (proclamations, clean zero-finding small audits, routine small purchases/plats) to archive_only: skip receipt generation/review, keep stored in sourceDocuments for Ask.',
    'Route high_heat (utility rate hikes, $1M+ tax breaks, audit findings/lawsuits, tax/millage hikes, mega industrial deals) to top-tier writer (gemini-4-neon).',
    'Route standard consequential local records ($100k+ contracts/grants, local budgets, infrastructure) to Pareto cheap extractor (muse-ember-1.1 / gemini-4-hydrogen / subq-savant-1.4).',
  ],
} as const

export const GOLDEN_SET: Array<GoldenDocument> = [
  {
    id: 'lpsc_seri_settlement',
    sourceName: SMOKE_FIXTURES.lpsc_seri_settlement.source.name,
    jurisdictionSlug:
      SMOKE_FIXTURES.lpsc_seri_settlement.source.jurisdictionSlug,
    sourceCategory: SMOKE_FIXTURES.lpsc_seri_settlement.source.category,
    title: SMOKE_FIXTURES.lpsc_seri_settlement.title,
    url: SMOKE_FIXTURES.lpsc_seri_settlement.url,
    publishedDate: SMOKE_FIXTURES.lpsc_seri_settlement.publishedDate,
    text: SMOKE_FIXTURES.lpsc_seri_settlement.text,
    expectedLane: 'high_heat',
    gateRationale:
      'Statewide Entergy Louisiana utility rate settlement involving approximately $265M in customer credits and reduced rate increase.',
    referenceReceipt: {
      headline:
        'Entergy Louisiana customers get about $265M in bill credits, with a smaller rate hike',
      category: 'utilities',
      plainEnglishSummary:
        "State utility regulators cut down Entergy Louisiana's rate-hike request and ordered about $265 million back to customers over the next 2 to 3 years. The deal ends years of fights over Grand Gulf nuclear plant overcharges and exits Entergy Louisiana from future Grand Gulf costs, though federal regulators must still sign off, estimated for early 2025.",
      tldrBullets: [
        'Your bill: Credits roll out over 2 to 3 years, Entergy still gets a fraction of its requested hike, and this release states no monthly dollar change.',
        'Fee cuts: Lower late fees, no connect or reconnect fees for smart-meter customers, and any 2024 overearnings return to ratepayers.',
        'No more padding: Entergy cannot charge customers for corporate aircraft travel or financial-performance bonuses.',
        'Not New Orleans: This covers LPSC-regulated Entergy Louisiana customers; New Orleans City Council regulates Entergy New Orleans separately.',
      ],
      moneyImpact: {
        items: [],
        amountUsd: null,
        summary:
          'About $265 million in new rate credits over 2 to 3 years (about $285 million counting about $19.5 million already received), approved by the LPSC.',
      },
      whoIsAffected:
        'Entergy Louisiana customers regulated by the LPSC (not Entergy New Orleans customers).',
      status: 'approved',
      nextDeadline: {
        date: null,
        action:
          'Wait for FERC approval of the Grand Gulf settlement, estimated for early 2025.',
      },
      citizenHeatScore: 92,
      heatSignals: ['utility_rate_hike'],
      heatReason:
        'Statewide Entergy Louisiana utility rate case settlement with about $265 million in credits and a reduced rate hike.',
      citations: [
        {
          quote:
            "Yesterday, the Louisiana Public Service Commission (“LPSC”) unanimously approved a two-part global settlement that resolves Entergy Louisiana's pending retail rate filing",
        },
        {
          quote:
            'Entergy Louisiana ratepayers will receive a total of approximately $265 million in rate credits pursuant to the two-part global settlement',
        },
        {
          quote:
            'a prohibition on recovery of corporate aircraft travel and incentive compensation tied to financial performance, reduction of late fees, and an elimination of connection and reconnection fees for consumers with smart meters',
        },
        {
          quote:
            'will start those benefits flowing upon FERC approval estimated to be early 2025',
        },
        {
          quote:
            'It does not regulate Entergy New Orleans, which is regulated by the New Orleans City Council under its Home Rule Charter.',
        },
      ],
      videoBrief: {
        hook: 'Entergy Louisiana owes customers about $265 million in bill credits, but a smaller hike still happens.',
        beats: [
          {
            text: 'LPSC unanimously approved about $265M in credits over 2 to 3 years.',
            citationIndex: 1,
          },
          {
            text: 'Entergy can no longer bill customers for corporate jets or financial bonuses.',
            citationIndex: 2,
          },
          {
            text: 'Grand Gulf credits start after federal FERC approval, estimated for early 2025.',
            citationIndex: 3,
          },
        ],
        angle:
          'Entergy Louisiana customers get credits and lower fees, and divestment ends future customer cost support for Grand Gulf pending regulatory approvals.',
      },
    },
    askCases: [
      {
        id: 'lpsc_bill_impact',
        question:
          'Does this mean my Entergy bill is actually going down, and when?',
        referenceAnswer:
          'Not necessarily — your bill gets credits, but a smaller rate hike is still part of the deal. This release does not state the exact monthly dollar change of either the hike or the credit. In this record, the LPSC approved about $265 million in direct customer credits over 2 to 3 years, cut late fees, and eliminated connect and reconnect fees for smart-meter customers. The $75.5 million Grand Gulf portion starts after federal FERC approval, estimated for early 2025. In Louisiana, exact monthly bill impacts show up when the utility files its final rate schedule with the LPSC after a settlement is approved. If you live in Orleans Parish, the New Orleans City Council regulates Entergy New Orleans under a separate settlement.',
        mustCover: [
          'credits paired with a smaller rate hike (not guaranteed net drop)',
          'record does not state exact monthly dollar bill change',
          'about $265 million over 2-3 years and $75.5 million Grand Gulf portion',
          'FERC approval estimated early 2025',
          'Orleans Parish / Entergy New Orleans is separate',
        ],
        category: 'utilities',
      },
    ],
  },
  {
    id: 'lla_ebr_tax',
    sourceName: SMOKE_FIXTURES.lla_ebr_tax.source.name,
    jurisdictionSlug: SMOKE_FIXTURES.lla_ebr_tax.source.jurisdictionSlug,
    sourceCategory: SMOKE_FIXTURES.lla_ebr_tax.source.category,
    title: SMOKE_FIXTURES.lla_ebr_tax.title,
    url: SMOKE_FIXTURES.lla_ebr_tax.url,
    publishedDate: SMOKE_FIXTURES.lla_ebr_tax.publishedDate,
    text: SMOKE_FIXTURES.lla_ebr_tax.text,
    expectedLane: 'high_heat',
    gateRationale:
      'Audit report disclosing $6,299,776 in East Baton Rouge local property taxes frozen in court registry during ongoing BREC vs. Sheriff / City-Parish litigation.',
    referenceReceipt: {
      headline:
        '$6.3M in East Baton Rouge property taxes sits frozen in court during BREC appeal',
      category: 'audit_waste',
      plainEnglishSummary:
        "A four-year legal fight between Baton Rouge's parks system (BREC) and the Sheriff has locked up $6,299,776 in local property tax money. BREC says the Sheriff should not take state-required pension deductions out of dedicated parks taxes; the Sheriff says if BREC wins, City-Parish general taxes should pay instead. The Sheriff won in district court in February 2025, but BREC's appeal kept the money frozen as of August 12, 2026.",
      tldrBullets: [
        'The money: $6.3M from the 2022 and 2023 tax rolls stays locked in the court registry until the First Circuit rules.',
        'The stakes: A win for BREC could shift those pension deductions onto City-Parish general taxes.',
        'Since the ruling: Starting with the 2024 tax roll, the Sheriff resumed withholding pension deductions from BREC and paying retirement funds.',
      ],
      moneyImpact: {
        items: [],
        amountUsd: 6_299_776,
        summary:
          '$6,299,776 in collected East Baton Rouge property taxes held in the court registry as of June 30, 2026, pending appeal.',
      },
      whoIsAffected:
        'BREC, East Baton Rouge City-Parish, retirement systems, and local taxing districts whose future tax distributions could shift.',
      status: 'ongoing',
      nextDeadline: {
        date: null,
        action:
          'First Circuit Court of Appeal ruling on BREC appeal (still pending as of August 12, 2026).',
      },
      citizenHeatScore: 84,
      heatSignals: ['auditor_finding'],
      heatReason:
        'State auditor tax-collector report showing $6.3M in parish property taxes frozen in court during an appeal affecting BREC and City-Parish.',
      citations: [
        {
          quote:
            'As of June 30, 2026, deposits in the court registry totaled $6,299,776.',
        },
        {
          quote:
            'the Sheriff filed suit against the City-Parish, another taxing district in East Baton Rouge Parish, which brought a concursus proceeding asserting that if BREC prevails then the statutorily required remittance to the retirement systems should be withheld from non-dedicated taxes such as the City Parish general taxes.',
        },
        {
          quote:
            'in March 2025, BREC filed an appeal with the First Circuit Court of Appeal which as of 8/12/2026 is still in appeal.',
        },
        {
          quote:
            'pension amounts calculated for the 2024 Tax Roll were withheld from BREC’s December settlement and remitted to the appropriate pension funds.',
        },
      ],
      videoBrief: {
        hook: '$6.3 million in Baton Rouge property taxes is still stuck in court four years later.',
        beats: [
          {
            text: '$6,299,776 from 2022 and 2023 tax rolls sat in the court registry as of June 30, 2026.',
            citationIndex: 0,
          },
          {
            text: 'If BREC wins, the Sheriff says pension payments should come out of City-Parish general taxes.',
            citationIndex: 1,
          },
          {
            text: 'BREC appealed in March 2025 and the case remained pending as of August 12, 2026.',
            citationIndex: 2,
          },
        ],
        angle:
          'The appeal could change how East Baton Rouge property tax distributions are split among local taxing districts.',
      },
    },
    askCases: [
      {
        id: 'ebr_tax_or_cuts',
        question:
          'If BREC wins this lawsuit, do my property taxes go up or does another parish service lose money?',
        referenceAnswer:
          'This lawsuit would shift which local budget pays — it cannot raise your property tax rate by itself. In this record, the Sheriff sued the City-Parish arguing that if BREC wins, state-required pension payments under Louisiana R.S. 11:82 should be withheld from non-dedicated City-Parish general taxes instead of BREC dedicated parks taxes. The report notes the final outcome may alter future tax settlements and how much goes to local taxing districts, though it does not name which specific City-Parish services would be cut. In Louisiana, raising a local property tax rate (a millage) requires parish voters to approve it.',
        mustCover: [
          'shifts which local budget pays rather than raising tax rate directly',
          'Sheriff sued City-Parish targeting non-dedicated City-Parish general taxes under La. R.S. 11:82',
          'record does not name specific City-Parish services that would be cut',
          'In Louisiana, new or higher property tax millages require voter approval',
        ],
        category: 'audit_waste',
      },
    ],
  },
  {
    id: 'lafayette_grid_grant',
    sourceName: SMOKE_FIXTURES.lafayette_grid_grant.source.name,
    jurisdictionSlug:
      SMOKE_FIXTURES.lafayette_grid_grant.source.jurisdictionSlug,
    sourceCategory: SMOKE_FIXTURES.lafayette_grid_grant.source.category,
    title: SMOKE_FIXTURES.lafayette_grid_grant.title,
    url: SMOKE_FIXTURES.lafayette_grid_grant.url,
    publishedDate: SMOKE_FIXTURES.lafayette_grid_grant.publishedDate,
    text: SMOKE_FIXTURES.lafayette_grid_grant.text,
    expectedLane: 'standard',
    gateRationale:
      'Consequential local council final-adoption vote on a $3,982,500 federal utility grid-hardening grant — worth a receipt, fits standard (non-80+) tier.',
    referenceReceipt: {
      headline:
        'Lafayette Council could vote Sept. 1 to add $3.98M federal grant to power grid budget',
      category: 'coastal_infra',
      plainEnglishSummary:
        "The Lafayette City Council is scheduled to take a final vote on adding $3,982,500 in federal grant money to the Utilities Department's FY 25/26 budget. The grant comes from the U.S. Department of Energy through the state for the System Hardening and Resiliency Project. Because it is on the agenda for final adoption, council members have not approved it yet.",
      tldrBullets: [
        'Where the money comes from: A $3.98M federal sub-award grant under the bipartisan infrastructure law, added as new revenue in the FY 25/26 budget.',
        'What it funds: Power grid hardening and resiliency work inside the Utilities Department (the agenda lists no specific streets or projects).',
        'When & where: Final vote is on the agenda for Tuesday, Sept. 1, 2026 at 5:30 p.m., 705 W. University Ave.',
      ],
      moneyImpact: {
        items: [],
        amountUsd: 3_982_500,
        summary:
          '$3,982,500 federal grant proposed to be added to Lafayette Utilities Department FY 25/26 budget; up for final vote Sept. 1, 2026.',
      },
      whoIsAffected: null,
      status: 'upcoming_vote',
      nextDeadline: {
        date: '2026-09-01',
        action:
          'Lafayette City Council final vote at 5:30 p.m., 705 W. University Ave.',
      },
      citizenHeatScore: 68,
      heatSignals: ['budget', 'infrastructure_project'],
      heatReason:
        'Upcoming Lafayette City Council vote on a $3.98M federal grid-hardening budget amendment.',
      citations: [
        {
          quote:
            'increasing revenues in the amount of $3,982,500 awarded through a federal Sub-Award Grant Agreement',
        },
        {
          quote:
            'administered by the Louisiana Department of Conservation and Energy under the U.S. Department of Energy’s Grid Deployment Office for the System Hardening and Resiliency Project',
        },
        {
          quote: 'TUESDAY, SEPTEMBER 1, 2026',
        },
        {
          quote: '705 W. University Avenue, Ted A. Ardoin',
        },
      ],
      videoBrief: {
        hook: 'Lafayette City Council could vote September 1 on $3.98M in federal grid money.',
        beats: [
          {
            text: 'The $3,982,500 comes from a U.S. Department of Energy grant via the state.',
            citationIndex: 1,
          },
          {
            text: 'The money would go into the Utilities Department FY 25/26 budget for grid hardening.',
            citationIndex: 0,
          },
          {
            text: 'The council meets Sept. 1 at 5:30 p.m. at 705 W. University Ave.',
            citationIndex: 3,
          },
        ],
        angle: null,
      },
    },
    askCases: [
      {
        id: 'lafayette_grant_tax_and_speak',
        question:
          'Is Lafayette raising my taxes or LUS bill for this $4 million project, and can I speak at the meeting?',
        referenceAnswer:
          'No tax or bill hike is in this item — and yes, you can speak before the vote. In this record, ordinance CO-072-2026 amends the FY 25/26 budget by adding $3,982,500 in federal grant revenue from the U.S. Department of Energy Grid Deployment Office (via the Louisiana Department of Conservation and Energy) for the Utilities Department System Hardening and Resiliency Project. This agenda entry does not state whether Lafayette must put up any local matching funds. The final vote is scheduled for Tuesday, September 1, 2026 at 5:30 p.m. at the Ted A. Ardoin City-Parish Council Auditorium, 705 W. University Avenue. Under Louisiana Open Meetings Law (La. R.S. 42:14), the council must allow public comment before voting on an agenda item, though it may use sign-up cards or time limits.',
        mustCover: [
          'no tax or utility bill hike in this agenda item; funded by $3,982,500 federal DOE grant',
          'honest gap: agenda does not state whether local matching funds are required',
          'exact meeting date, time, and address (Sept. 1, 2026 at 5:30 p.m., 705 W. University Ave)',
          'Louisiana Open Meetings Law right to public comment before a vote',
        ],
        category: 'coastal_infra',
      },
    ],
  },
  // Archive-only gate calibration fixtures: stored for Ask context, skipped by receipt pipeline.
  {
    id: 'routine_proclamation',
    sourceName: 'Rapides Parish Police Jury (eval fixture)',
    jurisdictionSlug: 'rapides-parish',
    sourceCategory: 'parish',
    title:
      'Resolution honoring local high school band and proclaiming Civic Pride Day',
    url: 'https://rppj.com/example-proclamation.pdf',
    publishedDate: '2026-10-05',
    text: `RAPIDES PARISH POLICE JURY
REGULAR MEETING — OCTOBER 5, 2026
RESOLUTION NO. 2026-88

A resolution commending the Pineville High School Marching Band on its regional festival rating and proclaiming October 12, 2026 as Civic Pride Day in Rapides Parish.

Motion by Mr. Smith, seconded by Ms. Jones, to adopt the ceremonial resolution and reappoint John Doe to the Parish Library Advisory Board for a three-year unpaid term. Motion carried unanimously. Meeting adjourned at 3:18 p.m.`,
    expectedLane: 'archive_only',
    gateRationale:
      'Purely ceremonial proclamation and unpaid routine board reappointment with zero public-money or policy impact.',
  },
  {
    id: 'clean_small_audit',
    sourceName: 'Louisiana Legislative Auditor (eval fixture)',
    jurisdictionSlug: 'vermilion-parish',
    sourceCategory: 'audit',
    title:
      'Vermilion Parish Fire Protection District No. 7 — Annual Sworn Financial Statements, Dec. 31, 2025',
    url: 'https://lla.la.gov/example-clean-audit.pdf',
    publishedDate: '2026-06-15',
    text: `VERMILION PARISH FIRE PROTECTION DISTRICT NO. 7
INDEPENDENT ACCOUNTANTS' COMPILATION REPORT
For the Year Ended December 31, 2025

We have compiled the accompanying financial statements of Vermilion Parish Fire Protection District No. 7 as of December 31, 2025. Total revenues were $142,310 and total expenditures were $128,940, leaving an ending fund balance of $94,120.

SCHEDULE OF CURRENT YEAR FINDINGS AND MANAGEMENT'S CORRECTIVE ACTION PLAN
None. There were no compliance findings, internal control deficiencies, or questioned costs reported for the year ended December 31, 2025. Prior year findings: None.`,
    expectedLane: 'archive_only',
    gateRationale:
      'Clean small-district compilation with zero audit findings, no litigation, and no unusual spending — keep archived for Ask, skip receipt generation.',
  },
  {
    id: 'small_routine_purchase',
    sourceName: 'Lafayette City-Parish Council (eval fixture)',
    jurisdictionSlug: 'lafayette-parish',
    sourceCategory: 'parish',
    title:
      'Agenda Items 12-13: Routine equipment purchase and uncontested minor plat approval',
    url: 'https://apps.lafayettela.gov/example-routine-items.pdf',
    publishedDate: '2026-10-13',
    text: `REGULAR MEETING — CONSENT CALENDAR
12. Resolution authorizing the Parks Department to purchase one replacement commercial zero-turn mower off the state contract in the amount of $28,500 from existing operating funds.
13. Final plat approval for Oak Ridge Estates Phase 2, a 4-lot residential subdivision plat found in full compliance with parish subdivision regulations by the Planning Commission with no public objections recorded.`,
    expectedLane: 'archive_only',
    gateRationale:
      'Routine sub-$100k state-contract mower purchase and uncontested 4-lot plat approval — useful only if someone specifically asks later, not worth receipt spend.',
  },
]
