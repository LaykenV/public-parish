import type { JurisdictionSlug } from '../../../convex/validators'
import { PLACES, PLACE_SHORT } from '../../lib/labels'

// `louisiana` is the statewide bucket, not a parish.
const PARISH_SLUGS = PLACES.filter((slug) => slug !== 'louisiana')

// All 64 Louisiana parishes, in alphabetical order.
export const PARISHES = PARISH_SLUGS.map((slug) => PLACE_SHORT[slug])

// "St. Tammany" becomes "st-tammany-parish", the slug Convex uses.
export const parishSlug = (name: string) =>
  `${name.toLowerCase().replace(/\./g, '').replace(/\s+/g, '-')}-parish`

// The parishes with a source at launch, in the order the home page lists
// them.
const LAUNCH_PARISHES: Array<JurisdictionSlug> = [
  'lafayette-parish',
  'rapides-parish',
  'east-baton-rouge-parish',
]

// Parishes with published receipts: launch parishes first, then A to Z.
// The launch list stands in until the live overview loads.
export function trackedParishes(
  live: Array<JurisdictionSlug> | undefined,
): Array<JurisdictionSlug> {
  const parishes = live?.filter((slug) => slug !== 'louisiana') ?? []
  const slugs = parishes.length > 0 ? parishes : LAUNCH_PARISHES
  const rank = (slug: JurisdictionSlug) => {
    const at = LAUNCH_PARISHES.indexOf(slug)
    return at === -1 ? LAUNCH_PARISHES.length : at
  }
  return [...new Set(slugs)].sort(
    (a, b) => rank(a) - rank(b) || PLACE_SHORT[a].localeCompare(PLACE_SHORT[b]),
  )
}

// What the home page shows under the hero for the picked place: its
// receipts, or the signup for a parish with none yet. Until the live
// overview loads, only the launch parishes are known to have receipts, so
// any other parish waits. It never asks for a feed it may not have, and it
// never says "no records" about a parish that has some.
export function placeView(
  place: JurisdictionSlug | undefined,
  live: Array<JurisdictionSlug> | undefined,
): 'feed' | 'waiting' | 'soon' {
  if (place === undefined || place === 'louisiana') return 'feed'
  if (trackedParishes(live).includes(place)) return 'feed'
  return live === undefined ? 'waiting' : 'soon'
}

// `undefined` is All Louisiana.
export type PickerRow = { place: JurisdictionSlug | undefined; name: string }
// A parish with no receipts yet. Picking it shows the alert signup.
export type SoonRow = { place: JurisdictionSlug; name: string }

export const placeName = (place: JurisdictionSlug | undefined) =>
  place ? PLACE_SHORT[place] : 'All Louisiana'

// "st tammany", "St. Tammany" and "sttammany" all match the same parish.
const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

// What the picker lists for a search: the places a reader can open, then
// the parishes with no receipts yet.
export function pickerRows(
  query: string,
  tracked: Array<JurisdictionSlug>,
): { tracked: Array<PickerRow>; soon: Array<SoonRow> } {
  const needle = normalize(query).replace(/parish$/, '')
  const hit = (name: string) => !needle || normalize(name).includes(needle)
  const places: Array<JurisdictionSlug | undefined> = [
    undefined,
    'louisiana',
    ...tracked,
  ]
  const live = new Set<JurisdictionSlug>(tracked)
  return {
    tracked: places
      .map((place) => ({ place, name: placeName(place) }))
      .filter((row) => hit(row.name)),
    soon: PARISH_SLUGS.filter((place) => !live.has(place))
      .map((place) => ({ place, name: PLACE_SHORT[place] }))
      .filter((row) => hit(row.name)),
  }
}

// Splits a name around the typed text, so the picker can mark the match.
export function splitMatch(
  name: string,
  query: string,
): [string, string, string] {
  const typed = query.trim()
  const at = typed ? name.toLowerCase().indexOf(typed.toLowerCase()) : -1
  if (at < 0) return [name, '', '']
  const end = at + typed.length
  return [name.slice(0, at), name.slice(at, end), name.slice(end)]
}
