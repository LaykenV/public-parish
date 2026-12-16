import type { Tracker } from '../../lib/types'

// Use the same short names in the tracker menu, alert settings and pages.
const names: Record<string, string> = {
  'louisiana-utility-bill-hikes': 'Utility bills',
  'louisiana-coastal-drainage-spending': 'Coastal and drainage spending',
  'louisiana-auditor-findings': 'State audits',
  'itep-corporate-tax-breaks': 'Industrial tax breaks',
  'meta-richland-parish-data-center': 'Meta’s Richland data center',
  'spacex-vermilion-parish': 'SpaceX in Vermilion Parish',
}

export function trackerName(tracker: Pick<Tracker, 'slug' | 'title'>) {
  return Object.hasOwn(names, tracker.slug)
    ? names[tracker.slug]
    : tracker.title
}
