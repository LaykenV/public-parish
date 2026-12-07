import type { JurisdictionSlug } from '../../../convex/validators'
import { PLACES, PLACE_SHORT } from '../../lib/labels'

// All 64 Louisiana parishes, in alphabetical order.
export const PARISHES = [
  'Acadia',
  'Allen',
  'Ascension',
  'Assumption',
  'Avoyelles',
  'Beauregard',
  'Bienville',
  'Bossier',
  'Caddo',
  'Calcasieu',
  'Caldwell',
  'Cameron',
  'Catahoula',
  'Claiborne',
  'Concordia',
  'De Soto',
  'East Baton Rouge',
  'East Carroll',
  'East Feliciana',
  'Evangeline',
  'Franklin',
  'Grant',
  'Iberia',
  'Iberville',
  'Jackson',
  'Jefferson',
  'Jefferson Davis',
  'Lafayette',
  'Lafourche',
  'LaSalle',
  'Lincoln',
  'Livingston',
  'Madison',
  'Morehouse',
  'Natchitoches',
  'Orleans',
  'Ouachita',
  'Plaquemines',
  'Pointe Coupee',
  'Rapides',
  'Red River',
  'Richland',
  'Sabine',
  'St. Bernard',
  'St. Charles',
  'St. Helena',
  'St. James',
  'St. John the Baptist',
  'St. Landry',
  'St. Martin',
  'St. Mary',
  'St. Tammany',
  'Tangipahoa',
  'Tensas',
  'Terrebonne',
  'Union',
  'Vermilion',
  'Vernon',
  'Washington',
  'Webster',
  'West Baton Rouge',
  'West Carroll',
  'West Feliciana',
  'Winn',
]

// "St. Tammany" becomes "st-tammany-parish", the slug Convex uses.
export const parishSlug = (name: string) =>
  `${name.toLowerCase().replace(/\./g, '').replace(/\s+/g, '-')}-parish`

// The parishes with a source at launch, in the order the home page lists
// them. `louisiana` is the statewide bucket, not a parish.
const LAUNCH_PARISHES: Array<JurisdictionSlug> = PLACES.filter(
  (place) => place !== 'louisiana',
)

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

// `undefined` is All Louisiana.
export type PickerRow = { place: JurisdictionSlug | undefined; name: string }

export const placeName = (place: JurisdictionSlug | undefined) =>
  place ? PLACE_SHORT[place] : 'All Louisiana'

// "st tammany", "St. Tammany" and "sttammany" all match the same parish.
const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

// What the picker lists for a search: the places a reader can open, then
// the parishes with no receipts yet.
export function pickerRows(
  query: string,
  tracked: Array<JurisdictionSlug>,
): { tracked: Array<PickerRow>; soon: Array<string> } {
  const needle = normalize(query).replace(/parish$/, '')
  const hit = (name: string) => !needle || normalize(name).includes(needle)
  const places: Array<JurisdictionSlug | undefined> = [
    undefined,
    'louisiana',
    ...tracked,
  ]
  const live = new Set<string>(tracked)
  return {
    tracked: places
      .map((place) => ({ place, name: placeName(place) }))
      .filter((row) => hit(row.name)),
    soon: PARISHES.filter((name) => !live.has(parishSlug(name)) && hit(name)),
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
