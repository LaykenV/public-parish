import { parsePlace } from './labels'
import type { JurisdictionSlug } from '../../convex/validators'

export function rememberedPlace() {
  try {
    return parsePlace(localStorage.getItem('pp-parish'))
  } catch {
    return undefined
  }
}

export function rememberPlace(place?: JurisdictionSlug) {
  try {
    if (place) localStorage.setItem('pp-parish', place)
    else localStorage.removeItem('pp-parish')
  } catch {
    /* A parish link still works when storage is disabled. */
  }
}
