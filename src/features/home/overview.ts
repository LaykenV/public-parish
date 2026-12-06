import type { FunctionReturnType } from 'convex/server'

import type { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { CATEGORY_ORDER } from '../../lib/labels'

export type Overview = FunctionReturnType<typeof api.receipts.public.overview>

export type CategoryTotal = {
  category: ReceiptCategory
  receipts: number
  routine: number
  dollars: number
}

export type Summary = {
  receipts: number
  routine: number
  dollars: number
  sources: number
  capped: boolean
  // Categories with at least one receipt, biggest first: by dollars, then
  // by receipts, then in the fixed order.
  categories: Array<CategoryTotal>
}

// The overview narrowed to one place, or all of them.
export function summarize(
  overview: Overview,
  place: JurisdictionSlug | undefined,
): Summary {
  const totals = new Map<ReceiptCategory, CategoryTotal>()
  for (const cell of overview.cells) {
    if (place && cell.jurisdictionSlug !== place) continue
    const total = totals.get(cell.category) ?? {
      category: cell.category,
      receipts: 0,
      routine: 0,
      dollars: 0,
    }
    total.receipts += cell.receipts
    total.routine += cell.routine
    total.dollars += cell.dollars
    totals.set(cell.category, total)
  }
  const categories = CATEGORY_ORDER.flatMap((category) => {
    const total = totals.get(category)
    return total ? [total] : []
  }).sort((a, b) => b.dollars - a.dollars || b.receipts - a.receipts)
  const sum = (pick: (total: CategoryTotal) => number) =>
    categories.reduce((running, total) => running + pick(total), 0)
  return {
    receipts: sum((total) => total.receipts),
    routine: sum((total) => total.routine),
    dollars: sum((total) => total.dollars),
    sources: place
      ? (overview.places.find((entry) => entry.jurisdictionSlug === place)
          ?.sources ?? 0)
      : overview.sources,
    capped: overview.capped,
    categories,
  }
}
