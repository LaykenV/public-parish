// Smoke fixtures for the receipt pipeline on the dev deployment. Each one is
// a verbatim excerpt of a real public record, with its official URL.

import type { JurisdictionSlug } from '../validators'

type SmokeFixture = {
  source: {
    slug: string
    name: string
    jurisdictionSlug: JurisdictionSlug
    category:
      'parish' | 'utility' | 'audit' | 'tax_breaks' | 'budget' | 'coastal'
    rootUrl: string
    allowedHosts: string[]
  }
  url: string
  title: string
  publishedDate: string
  text: string
}

// The East Baton Rouge Parish Sheriff's Annual Report of the Tax Collector
// for June 30, 2026, published by the Louisiana Legislative Auditor on
// November 25, 2026.
const LLA_EBR_TAX = {
  url: 'https://lla.la.gov/publicreports.nsf/0/faa2d781dd0de46786258eb80048885a/$file/0000c2c8.pdf',
  title:
    'East Baton Rouge Parish Sheriff, Annual Report of the Tax Collector, June 30, 2026 (excerpt)',
  publishedDate: '2026-11-25',
  text: `EAST BATON ROUGE PARISH SHERIFF (As Ex-officio Parish Tax Collector)
ANNUAL REPORT OF THE TAX COLLECTOR
JUNE 30, 2026

INDEPENDENT ACCOUNTANTS' EXAMINATION REPORT

In our opinion, the Annual Report of the Tax Collector for the year ended June 30, 2026 is presented in accordance with the presentation format agreed upon by the City-Parish and the Sheriff, as set forth in Note A of the Notes to the Annual Report of the Tax Collector, in all material respects.

EISNERAMPER LLP Baton Rouge, Louisiana November 9, 2026

SUMMARY OF CASH AVAILABLE FOR SETTLEMENTS

June 30, 2026

(See Independent Accountants' Examination Report)

Cash held for protested taxes $ 2,859,000
Cash held in escrow-overpaid taxes 343,996
Cash available for disbursement to taxing bodies 4,039,203
Total cash available for settlements $ 7,242,199

NOTES TO ANNUAL REPORT OF THE TAX COLLECTOR

B. LITIGATION In accordance with Louisiana R.S. 11:82, a portion of ad valorem taxes collected are withheld by the Sheriff and remitted to retirement systems as listed in the statute. The Baton Rouge Recreation and Park Commission (BREC), a taxing district in East Baton Rouge Parish, whose net settled current tax collections totaled 84,926,286.69 reflected in the accompanying Schedule of the 2025 Tax roll and Settlements to Taxing Bodies, filed suit in the 19th Judicial District Court on November 7, 2022. The lawsuit asserted that the statute is unconstitutional or is being unconstitutionally applied as these deductions include amounts taken from dedicated taxes. Of the taxes collected in the year ended June 30, 2023 for the 2022 tax roll, the Sheriff deducted $2,052,240.28 from distributions to BREC and placed that balance into the registry of the court pending final judgement. In addition, the Sheriff filed suit against the City-Parish, another taxing district in East Baton Rouge Parish, which brought a concursus proceeding asserting that if BREC prevails then the statutorily required remittance to the retirement systems should be withheld from non-dedicated taxes such as the City Parish general taxes. Of the taxes collected in the year ended June 30, 2023 for the 2022 tax roll, the Sheriff deducted $2,052,240.28 from distributions to City Parish and placed that balance into the registry of the court pending final judgement. Of the taxes collected in the year ended June 30, 2024 for the 2023 tax roll, the Sheriff deducted $2,195,296.67 from distributions from BREC’s settlement only, depositing the funds into the registry of the court on January 4, 2024. No distribution was withheld from the City-Parish for the 2023 tax roll. On June 30, 2024, deposits with the registry of the court totaled $6,299,776. During the fiscal year ending June 30, 2025, the Sheriff was notified by the 19th Judicial District Court that BREC’s judgment and injunction were denied on December 23, 2024. Consequently, pension amounts calculated for the 2024 Tax Roll were withheld from BREC’s December settlement and remitted to the appropriate pension funds. In February 2025, the 19th Judicial District Court issued a ruling in favor of the Sheriff, ordering the release of all amounts previously submitted to the registry of court. However, in March 2025, BREC filed an appeal with the First Circuit Court of Appeal which as of 8/12/2026 is still in appeal. As a result, the previously remitted funds totaling $6,299,776 remain held by the registry of court. As of June 30, 2026, deposits in the court registry totaled $6,299,776. The final outcome of this litigation may impact future tax settlements, potentially altering the current distribution process and the amounts allocated to taxing districts. Settlements on the Schedule of the 2025 Tax roll and Settlements to Taxing Bodies are not affected by these amounts deposited in the registry of the court or remittances to the retirement systems. The settlements include the amounts remitted to the retirement systems in accordance with Louisiana R.S. 11:82.
`,
}

// Lafayette City Council regular meeting agenda for September 1, 2026, item
// 6 only: a budget amendment for a federal grid-hardening grant.
const LAFAYETTE_GRID_GRANT = {
  url: 'https://apps.lafayettela.gov/obcouncil/api/Document/2581071/',
  title:
    'Lafayette City Council, Regular Meeting Agenda, September 1, 2026 (excerpt, item 6)',
  publishedDate: '2026-09-01',
  text: `REGULAR MEETING LAFAYETTE CITY COUNCIL
705 W. University Avenue, Ted A. Ardoin
City-Parish Council Auditorium
TUESDAY, SEPTEMBER 1, 2026
5:30 p.m.
AGENDA
ORDINANCES FOR FINAL ADOPTION
6. CO-072-2026 An ordinance of the Lafayette City Council amending the FY 25/26 operating and capital budget of the Lafayette City-Parish Consolidated Government by increasing revenues in the amount of $3,982,500 awarded through a federal Sub-Award Grant Agreement administered by the Louisiana Department of Conservation and Energy under the U.S. Department of Energy’s Grid Deployment Office for the System Hardening and Resiliency Project under Section 40101(D) of the bipartisan infrastructure law and appropriating within the Utilities Department. (Utilities)
`,
}

// Louisiana Public Service Commission media release of August 15, 2024 on
// the Entergy Louisiana rate case and Grand Gulf (SERI) settlement.
const LPSC_SERI_SETTLEMENT = {
  url: 'https://www.lpsc.louisiana.gov/docs/news/LPSC-SERI-Settlement-PR.pdf',
  title:
    'LPSC Takes Action to Resolve Multi-Year SERI Litigation and Rate Filing (media release)',
  publishedDate: '2024-08-15',
  text: `MEDIA RELEASE

August 15, 2024

LPSC Takes Action to Resolve Multi-Year SERI Litigation and Rate Filing

Baton Rouge – Yesterday, the Louisiana Public Service Commission (“LPSC”) unanimously approved a two-part global settlement that resolves Entergy Louisiana's pending retail rate filing and brings to a close years of litigation at the Federal Energy Regulatory Commission (“FERC”) with System Energy Resources, Inc (“SERI”) and Entergy Louisiana over Entergy Corporation’s Grand Gulf nuclear plant. The rate filing sought a substantial rate increase, but the settlement reduces that increase to a fraction of Entergy's request and provides direct customer credits over the next 2-3 years for unresolved accounting and tax issues identified in the current and prior rate filings, and separately for Grand Gulf claims at the FERC.

The retail rate case settlement requires an immediate return of any overearnings in calendar year 2024 to ratepayers, a prohibition on recovery of corporate aircraft travel and incentive compensation tied to financial performance, reduction of late fees, and an elimination of connection and reconnection fees for consumers with smart meters, among other provisions. One such provision is the establishment of a Low-Income Affordability Working Group to investigate and consider affordability and arrearage concerns impacting low-income customers.

The SERI global settlement resolves approximately 20 FERC dockets challenging various accounting and ratemaking practices and substandard operations at Entergy's Grand Gulf nuclear plant in Port Gibson, Mississippi, one of the largest nuclear units in the country. Throughout the years, Grand Gulf has been plagued with high costs and operational difficulties that have been the focus of intense disagreement between Entergy and its regulators related to ratemaking practices. The settlement provides Louisiana ratepayers with substantial recompense for Grand Gulf overcharges, and will start those benefits flowing upon FERC approval estimated to be early 2025, instead of an indeterminate time in the future. The Settlement also divests Entergy Louisiana of its

Grand Gulf shares, subject to regulatory approvals, so neither Entergy Louisiana nor its customers will be required to provide cost support for Grand Gulf in the future.

Entergy Louisiana ratepayers will receive a total of approximately $265 million in rate credits pursuant to the two-part global settlement, $75.5 million of which is explicitly tied to a SERI global settlement that has previously been approved by the FERC for Entergy's other retail regulators, including the New Orleans City Council. Entergy Louisiana's ratepayers had already received approximately $19.5 million for the SERI settlement, making the total credits for Entergy Louisiana's customers for its global retail and SERI settlements about $285 million. The New Orleans City Council previously approved its share of the SERI Global Settlement, approximately $116 million, based on its slightly higher percentage share of Grand Gulf, which was reduced to $98 million to account for amounts already received by the City. The City Council simultaneously approved a retail settlement for $138 million, related to a tax audit resolution.

"The settlement we approved today will provide substantial benefits to Louisiana consumers – rate savings, reduced late fees and disconnect penalties, and reliability requirements," said LPSC Chairman Mike Francis. "It also brings generating resource jurisdiction back to Louisiana, instead of vesting it in the FERC, where we can provide more effective and economic oversight of utility generating resources and rates."

"I am very pleased with the settlement provisions that help to assist our lower income ratepayers in particular and look forward to continued progress in this area," said Vice Chairman Davante Lewis. "The settlement establishes a low income affordability working group that can contribute valuable insight into how to best assist low income communities with affordable energy," he said.

The LPSC is a constitutionally created independent regulatory agency dedicated to serving the public interest by assuring safe, reliable, and reasonably priced services from public utilities and motor carriers. The LPSC, reaffirmed in Article IV, Section 21 of the 1974 Constitution of the State of Louisiana, consists of five elected Commissioners who serve overlapping terms of six years. The Commission has jurisdiction over certain publicly-owned utilities providing electric, water, wastewater, natural gas, and telecommunication services, as well as all the electric cooperatives in Louisiana. It does not regulate Entergy New Orleans, which is regulated by the New Orleans City Council under its Home Rule Charter.
`,
}

export const SMOKE_FIXTURES = {
  lla_ebr_tax: {
    source: {
      slug: 'smoke-lla-ebr-tax-collector',
      name: 'Louisiana Legislative Auditor (smoke fixture)',
      jurisdictionSlug: 'east-baton-rouge-parish',
      category: 'audit',
      rootUrl: 'https://lla.la.gov',
      allowedHosts: ['lla.la.gov', 'app.lla.la.gov'],
    },
    ...LLA_EBR_TAX,
  },
  lafayette_grid_grant: {
    source: {
      slug: 'smoke-lafayette-city-council',
      name: 'Lafayette City Council (smoke fixture)',
      jurisdictionSlug: 'lafayette-parish',
      category: 'parish',
      rootUrl: 'https://apps.lafayettela.gov',
      allowedHosts: ['apps.lafayettela.gov', 'lafayettela.gov'],
    },
    ...LAFAYETTE_GRID_GRANT,
  },
  lpsc_seri_settlement: {
    source: {
      slug: 'smoke-lpsc-press',
      name: 'Louisiana Public Service Commission (smoke fixture)',
      jurisdictionSlug: 'louisiana',
      category: 'utility',
      rootUrl: 'https://www.lpsc.louisiana.gov',
      allowedHosts: ['www.lpsc.louisiana.gov', 'lpsc.louisiana.gov'],
    },
    ...LPSC_SERI_SETTLEMENT,
  },
} as const satisfies Record<string, SmokeFixture>

export type SmokeFixtureKey = keyof typeof SMOKE_FIXTURES
export const SMOKE_FIXTURE_KEYS = Object.keys(SMOKE_FIXTURES) as [
  SmokeFixtureKey,
  ...SmokeFixtureKey[],
]
