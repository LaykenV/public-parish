import type { Listing } from '../../sources/registry'
import type { ExtraSource } from './types'

type Html = Extract<Listing, { kind: 'html' }>

export function page(
  label: string,
  url: string,
  match: RegExp,
  order?: Html['order'],
): Html {
  return { kind: 'html', label, url, match, ...(order && { order }) }
}

export function html(
  parish: ExtraSource['jurisdictionSlug'],
  slug: string,
  name: string,
  category: ExtraSource['category'],
  listings: Html[],
  otherHosts: string[] = [],
): ExtraSource {
  return {
    slug,
    name,
    jurisdictionSlug: parish,
    category,
    rootUrl: listings[0].url,
    allowedHosts: [
      ...new Set([
        ...listings.map((l) => new URL(l.url).hostname),
        ...otherHosts,
      ]),
    ],
    cadenceHours: category === 'budget' || category === 'audit' ? 24 : 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings,
  }
}
