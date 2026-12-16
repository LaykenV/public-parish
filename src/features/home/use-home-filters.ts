import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { summarize } from './overview'

export function useHomeFilters(
  place: JurisdictionSlug | undefined,
  topic: ReceiptCategory | undefined,
) {
  const navigate = useNavigate({ from: '/' })
  const overview = useQuery(api.receipts.public.overview)
  const summary = overview ? summarize(overview, place) : undefined
  // An incomplete count cannot rule out an older receipt for this topic.
  const activeTopic =
    topic &&
    summary &&
    !summary.capped &&
    !summary.categories.some((c) => c.category === topic)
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

  return { summary, activeTopic, show }
}
