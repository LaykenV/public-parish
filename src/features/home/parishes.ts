import type { JurisdictionSlug } from '../../../convex/validators'
import { PLACE_LABELS, PLACES } from '../../lib/labels'

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/saint/g, 'st')
    .replace(/[^a-z]/g, '')
const choices: Array<JurisdictionSlug | undefined> = [undefined, ...PLACES]
export const placeName = (p?: JurisdictionSlug) =>
  p ? PLACE_LABELS[p] : 'All receipts'

export function placeAlias(key: string) {
  if (key === 'louisiana') return 'statewide louisiana'
  return key === 'all' ? 'all louisiana' : ''
}

export function matchingPlaces(query: string) {
  const needle = normalize(query)
  return choices.filter((p) => {
    return (
      normalize(placeName(p)).includes(needle) ||
      normalize(placeAlias(p ?? 'all')).includes(needle)
    )
  })
}

export type GroupedPlaces = {
  top: Array<JurisdictionSlug | undefined>
  covered: Array<JurisdictionSlug>
  uncovered: Array<JurisdictionSlug>
}

// Splits the unfiltered list into statewide shortcuts, parishes with receipts,
// and parishes that only take email alerts so residents find active feeds fast.
export function groupPlacesByCoverage(
  coveredPlaces: ReadonlySet<JurisdictionSlug>,
): GroupedPlaces {
  const covered: Array<JurisdictionSlug> = []
  const uncovered: Array<JurisdictionSlug> = []
  for (const place of PLACES) {
    if (place === 'louisiana') continue
    if (coveredPlaces.has(place)) covered.push(place)
    else uncovered.push(place)
  }
  return {
    top: [undefined, 'louisiana'],
    covered,
    uncovered,
  }
}
