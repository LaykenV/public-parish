import type { ReceiptCategory } from '../../../convex/validators'

// The seeded featured trackers, in featuredRank order, from TRACKERS in
// convex/trackerLinks.ts. The home page draws these cards while the live
// list loads, so a phone shows the real illustrated cards at once instead
// of grey boxes. The live list replaces them in place by slug.
export const SEEDED_FEATURED: ReadonlyArray<{
  slug: string
  title: string
  category: ReceiptCategory
}> = [
  {
    slug: 'meta-richland-parish-data-center',
    title: 'Meta Richland Parish Data Center & Power Grid',
    category: 'industry_land',
  },
  {
    slug: 'louisiana-utility-bill-hikes',
    title: 'Louisiana Utility & Electric Bill Hikes (LPSC)',
    category: 'utilities',
  },
  {
    slug: 'itep-corporate-tax-breaks',
    title: 'ITEP Corporate Tax Breaks',
    category: 'tax_breaks',
  },
  {
    slug: 'louisiana-auditor-findings',
    title: 'Louisiana Auditor Waste & Mismanagement Findings (LLA)',
    category: 'audit_waste',
  },
  {
    slug: 'spacex-vermilion-parish',
    title: 'SpaceX in Vermilion Parish',
    category: 'industry_land',
  },
  {
    slug: 'louisiana-coastal-drainage-spending',
    title: 'Louisiana Coastal & Drainage Spending (CPRA)',
    category: 'coastal_infra',
  },
]
