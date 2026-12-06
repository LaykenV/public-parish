import type { JurisdictionSlug } from '../../../convex/validators'
import { PLACES } from '../../lib/labels'
import type { FollowTarget } from '../../lib/types'

export const PLACE_PILLS: Array<{
  label: string
  place: JurisdictionSlug | undefined
}> = [
  { label: 'All Louisiana', place: undefined },
  { label: 'Statewide Money', place: 'louisiana' },
  { label: 'Lafayette', place: 'lafayette-parish' },
  { label: 'Rapides', place: 'rapides-parish' },
  { label: 'East Baton Rouge', place: 'east-baton-rouge-parish' },
]

export function parsePlace(value: unknown): JurisdictionSlug | undefined {
  return (PLACES as Array<unknown>).includes(value)
    ? (value as JurisdictionSlug)
    : undefined
}

// All Louisiana follows every place.
export function placeTargets(
  place: JurisdictionSlug | undefined,
): Array<FollowTarget> {
  return (place ? [place] : PLACES).map((slug) => ({
    targetType: 'jurisdiction',
    targetKey: slug,
  }))
}
