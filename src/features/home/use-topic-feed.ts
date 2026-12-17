import { usePaginatedQuery, useQueries } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useMemo, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'

const feed = api.receipts.public.feed
type Page = FunctionReturnType<typeof feed>
type Request = { category: ReceiptCategory; cursor: string | null }
export const PAGE_SIZE = 6

// The public feed has one index per topic. Merge those pages in impact order
// so a less common topic can surface even when it isn't on the first page.
export function useTopicFeed(
  place: JurisdictionSlug | undefined,
  topics: Array<ReceiptCategory>,
) {
  const multi = topics.length > 1
  const single = usePaginatedQuery(
    feed,
    multi ? 'skip' : { jurisdictionSlug: place, category: topics[0] },
    { initialNumItems: PAGE_SIZE },
  )
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [requests, setRequests] = useState<Array<Request>>(() =>
    multi ? topics.map((category) => ({ category, cursor: null })) : [],
  )
  const queries = useMemo(
    () =>
      Object.fromEntries(
        requests.map(({ category, cursor }, i) => [
          i,
          {
            query: feed,
            args: {
              ...(place ? { jurisdictionSlug: place } : {}),
              category,
              paginationOpts: { numItems: PAGE_SIZE, cursor },
            },
          },
        ]),
      ),
    [requests, place],
  )
  const pages: Record<string, Page | Error | undefined> = useQueries(queries)
  if (!multi) return { ...single, loadMore: () => single.loadMore(PAGE_SIZE) }
  const latest = new Map<ReceiptCategory, Page>()
  const rows = new Map<string, Page['page'][number]>()
  let loading = false
  for (const [i, { category }] of requests.entries()) {
    const page = pages[i]
    if (page instanceof Error) throw page
    if (!page) {
      loading = true
      continue
    }
    latest.set(category, page)
    for (const row of page.page) rows.set(row._id, row)
  }
  // Keep the index order on ties so later pages cannot displace earlier rows.
  const sorted = [...rows.values()].sort(
    (a, b) => b.citizenHeatScore - a.citizenHeatScore,
  )
  const results = sorted.slice(0, loading ? limit - PAGE_SIZE : limit)
  const next: Array<Request> = []
  for (const [category, page] of latest) {
    // Even if all six of the next records come from this topic, avoid
    // another request when we already have enough of it in the buffer.
    if (
      !page.isDone &&
      sorted.slice(limit).filter((r) => r.category === category).length <
        PAGE_SIZE
    ) {
      next.push({ category, cursor: page.continueCursor })
    }
  }
  return {
    results,
    status: loading
      ? limit === PAGE_SIZE
        ? 'LoadingFirstPage'
        : 'LoadingMore'
      : sorted.length > limit || next.length
        ? 'CanLoadMore'
        : 'Exhausted',
    loadMore: () => {
      setRequests([...requests, ...next])
      setLimit(limit + PAGE_SIZE)
    },
  }
}
