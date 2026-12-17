import { useQueries } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useMemo, useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import {
  compareRepresentative,
  isSameStory,
} from '../../../convex/receipts/ranking'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { localToday } from '../../lib/labels'
import type { PublicReceipt } from '../../lib/types'

export const PAGE_SIZE = 6

type HeadPage = FunctionReturnType<typeof api.receipts.public.rankedFeed>
type TailPage = FunctionReturnType<typeof api.receipts.public.rankedFeedTail>
type TailCursor = HeadPage['tailCursors'][number]

type FeedRequest =
  | { kind: 'head'; offset: number }
  | { kind: 'tail'; cursors: Array<TailCursor> }

type FeedStatus =
  'LoadingFirstPage' | 'LoadingMore' | 'CanLoadMore' | 'Exhausted'

function cursorKey(cursors: ReadonlyArray<TailCursor>): string {
  return JSON.stringify(cursors)
}

function asRankable(receipt: PublicReceipt) {
  return {
    ...receipt,
    sourceId: receipt.sourceName,
  }
}

function findStaleRequest(
  requests: ReadonlyArray<FeedRequest>,
  pages: Record<string, HeadPage | TailPage | Error | undefined>,
): { index: number; replacement: FeedRequest | undefined } | undefined {
  for (let i = 1; i < requests.length; i += 1) {
    const prevReq = requests[i - 1]
    const req = requests[i]
    const prevPage = pages[String(i - 1)]
    if (!prevPage || prevPage instanceof Error) return undefined

    if (prevReq.kind === 'head') {
      const head = prevPage as HeadPage
      if (req.kind === 'tail') {
        if (head.nextOffset !== undefined) {
          return {
            index: i,
            replacement: { kind: 'head', offset: head.nextOffset },
          }
        }
        if (cursorKey(req.cursors) !== cursorKey(head.tailCursors)) {
          return {
            index: i,
            replacement:
              head.tailCursors.length > 0
                ? { kind: 'tail', cursors: head.tailCursors }
                : undefined,
          }
        }
      }
    } else if (req.kind === 'tail') {
      const tail = prevPage as TailPage
      if (cursorKey(req.cursors) !== cursorKey(tail.nextCursors)) {
        return {
          index: i,
          replacement:
            tail.nextCursors.length > 0
              ? { kind: 'tail', cursors: tail.nextCursors }
              : undefined,
        }
      }
    }
  }
  return undefined
}

// Deduplicated, ranked home feed for a place and zero or more topics.
// Pages incrementally through the ranked head (sending only PAGE_SIZE rows per
// page), upgrades cross-page duplicates to the stronger representative,
// reconciles every tail cursor against its predecessor on live updates, and
// holds overflow cleanly so each "Show more" advances by PAGE_SIZE rows.
export function useTopicFeed(
  place: JurisdictionSlug | undefined,
  topics: Array<ReceiptCategory>,
) {
  const [today, setToday] = useState(() => localToday())
  const [visibleTarget, setVisibleTarget] = useState(PAGE_SIZE)
  const [requests, setRequests] = useState<Array<FeedRequest>>(() => [
    { kind: 'head', offset: 0 },
  ])
  const lastResultsRef = useRef<Array<PublicReceipt>>([])

  useEffect(() => {
    function refreshDay() {
      if (document.visibilityState === 'visible') {
        const current = localToday()
        setToday((prev) => (prev === current ? prev : current))
      }
    }
    document.addEventListener('visibilitychange', refreshDay)
    return () => document.removeEventListener('visibilitychange', refreshDay)
  }, [])

  const queries = useMemo(
    () =>
      Object.fromEntries(
        requests.map((req, index) =>
          req.kind === 'head'
            ? [
                String(index),
                {
                  query: api.receipts.public.rankedFeed,
                  args: {
                    ...(place ? { jurisdictionSlug: place } : {}),
                    ...(topics.length ? { categories: topics } : {}),
                    today,
                    offset: req.offset,
                    limit: PAGE_SIZE,
                  },
                },
              ]
            : [
                String(index),
                {
                  query: api.receipts.public.rankedFeedTail,
                  args: {
                    ...(place ? { jurisdictionSlug: place } : {}),
                    cursors: req.cursors,
                    today,
                    numItems: PAGE_SIZE,
                  },
                },
              ],
        ),
      ),
    [requests, place, topics, today],
  )

  const pages: Record<string, HeadPage | TailPage | Error | undefined> =
    useQueries(queries)

  const deduped: Array<PublicReceipt> = []
  const seenIds = new Set<string>()
  const shownRankables: Array<ReturnType<typeof asRankable>> = []
  let loading = false
  let lastLoaded: { req: FeedRequest; data: HeadPage | TailPage } | undefined

  for (const [index, req] of requests.entries()) {
    const page = pages[String(index)]
    if (page instanceof Error) throw page
    if (!page) {
      loading = true
      continue
    }
    lastLoaded = { req, data: page }
    for (const item of page.items) {
      if (seenIds.has(item._id)) continue
      const rankable = asRankable(item)
      // Deduplicate tail records against stories already shown in earlier
      // pages. When the later record is a stronger representative (e.g. a
      // denial or completion matching an earlier agenda), upgrade in place
      // rather than discarding the final outcome.
      if (req.kind === 'tail') {
        const matchIndex = shownRankables.findIndex((shown) =>
          isSameStory(shown, rankable),
        )
        if (matchIndex !== -1) {
          if (
            compareRepresentative(rankable, shownRankables[matchIndex], today) <
            0
          ) {
            seenIds.add(item._id)
            shownRankables[matchIndex] = rankable
            deduped[matchIndex] = item
          }
          continue
        }
      }
      seenIds.add(item._id)
      shownRankables.push(rankable)
      deduped.push(item)
    }
  }

  // Reconcile every tail page against its predecessor's live cursors so a new
  // publication shifting any earlier page boundary never skips a receipt.
  const stale = loading ? undefined : findStaleRequest(requests, pages)

  let nextFetch: FeedRequest | undefined
  if (!loading && !stale && lastLoaded) {
    if (lastLoaded.req.kind === 'head') {
      const head = lastLoaded.data as HeadPage
      if (head.nextOffset !== undefined) {
        nextFetch = { kind: 'head', offset: head.nextOffset }
      } else if (head.tailCursors.length > 0) {
        nextFetch = { kind: 'tail', cursors: head.tailCursors }
      }
    } else {
      const tail = lastLoaded.data as TailPage
      if (tail.nextCursors.length > 0) {
        nextFetch = { kind: 'tail', cursors: tail.nextCursors }
      }
    }
  }

  const needsMoreForTarget =
    !loading &&
    !stale &&
    deduped.length < visibleTarget &&
    nextFetch !== undefined

  useEffect(() => {
    if (stale) {
      setRequests((current) => {
        const prefix = current.slice(0, stale.index)
        return stale.replacement ? [...prefix, stale.replacement] : prefix
      })
      return
    }
    if (needsMoreForTarget && nextFetch) {
      const next = nextFetch
      setRequests((current) => [...current, next])
    }
  }, [stale, needsMoreForTarget, nextFetch])

  const sliced = deduped.slice(0, visibleTarget)
  useEffect(() => {
    if (!loading && !needsMoreForTarget && !stale) {
      lastResultsRef.current = sliced
    }
  }, [loading, needsMoreForTarget, stale, sliced])

  const busy = loading || needsMoreForTarget || stale !== undefined
  const results =
    busy &&
    sliced.length < lastResultsRef.current.length &&
    lastResultsRef.current.length > 0
      ? lastResultsRef.current
      : sliced
  const hasBufferedOverflow = deduped.length > visibleTarget
  const canLoadMore = hasBufferedOverflow || nextFetch !== undefined

  const status: FeedStatus = busy
    ? results.length === 0
      ? 'LoadingFirstPage'
      : 'LoadingMore'
    : canLoadMore
      ? 'CanLoadMore'
      : 'Exhausted'

  return {
    results,
    status,
    loadMore: () => {
      const nextTarget = visibleTarget + PAGE_SIZE
      setVisibleTarget(nextTarget)
      if (deduped.length < nextTarget && nextFetch) {
        setRequests((current) => [...current, nextFetch])
      }
    },
  }
}
