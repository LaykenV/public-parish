import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { summarize } from './overview'

// The place and topic filters behind the home page. The hero card and the
// Receipts section both read them, and both change them through `show`.
export function useHomeFilters(
  place: JurisdictionSlug | undefined,
  topic: ReceiptCategory | undefined,
) {
  const navigate = useNavigate({ from: '/' })
  const overview = useQuery(api.receipts.public.overview)
  const summary = overview ? summarize(overview, place) : undefined
  // A topic with nothing in this place is dropped, so the feed is never
  // filtered by a chip the reader cannot see.
  const activeTopic =
    topic && summary && !summary.categories.some((c) => c.category === topic)
      ? undefined
      : topic

  const show = (next: {
    place: JurisdictionSlug | undefined
    topic: ReceiptCategory | undefined
  }) =>
    void navigate({
      search: {
        ...(next.place ? { place: next.place } : {}),
        ...(next.topic ? { topic: next.topic } : {}),
      },
      replace: true,
      resetScroll: false,
    })

  return { overview, summary, activeTopic, show }
}
