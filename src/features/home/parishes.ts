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
