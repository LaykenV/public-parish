import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { CATEGORY_ORDER } from '../../lib/labels'
import { summarize } from './overview'

export function useHomeFilters(place: JurisdictionSlug | undefined) {
  const navigate = useNavigate({ from: '/' })
  const overview = useQuery(api.receipts.public.overview)
  const summary = overview && summarize(overview, place)
  const available =
    !summary || summary.capped
      ? CATEGORY_ORDER
      : CATEGORY_ORDER.filter((topic) =>
          summary.categories.some(({ category }) => category === topic),
        )

  function apply(topics: Array<ReceiptCategory>) {
    void navigate({
      search: { place, topic: topics.join(',') || undefined },
      replace: true,
      resetScroll: false,
    })
  }
  return { available, apply }
}
