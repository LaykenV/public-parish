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

export function matchingPlaces(query: string) {
  const needle = normalize(query)
  return choices.filter((p) => {
    const alias =
      p === 'louisiana' ? 'statewide louisiana' : !p ? 'all louisiana' : ''
    return (
      normalize(placeName(p)).includes(needle) ||
      normalize(alias).includes(needle)
    )
  })
}
