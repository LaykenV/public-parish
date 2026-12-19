import { Link } from '@tanstack/react-router'
import { useQueries, useQuery } from 'convex/react'
import { useMemo, useState } from 'react'
import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { Bookmark, useBookmarks } from '../../components/bookmarks'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { Icon } from '../../components/icon'
import { useFeedReturn } from './feed-navigation'
import { TopicFilter } from './topic-filter'
import type { PublicReceipt } from '../../lib/types'
import { CATEGORY_LABELS, PLACE_LABELS } from '../../lib/labels'
import { useTopicFeed, PAGE_SIZE } from './use-topic-feed'
import { useHomeFilters } from './use-home-filters'
import { V3Feed } from '../v3/v3-feed'

type Filters = { place?: JurisdictionSlug; topics: Array<ReceiptCategory> }
export function HomePage({
  place,
  topics,
  saved,
}: Filters & { saved?: boolean }) {
  if (saved)
    return (
      <>
        <h1 className="title-page mt-6 mb-3">Saved receipts</h1>
        <Saved />
      </>
    )
  return (
    <>
      {place && <h1 className="sr-only">{PLACE_LABELS[place]}</h1>}
      <FeedSwitch place={place} topics={topics} />
    </>
  )
}
function FeedSwitch({ place, topics }: Filters) {
  const cutover = useQuery(api.v3.public.getCutoverConfig)
  const key = [place, ...topics].join(',')
  if (cutover?.readerMode === 'v3') {
    return <V3Feed key={key} place={place} topics={topics} />
  }
  return <Feed key={key} place={place} topics={topics} />
}
function Saved() {
  const saved = useBookmarks()
  const [limit, setLimit] = useState(PAGE_SIZE)
  const queries = useMemo(
    () =>
      Object.fromEntries(
        saved
          .slice(0, limit)
          .map((slug) => [
            slug,
            { query: api.receipts.public.bySlug, args: { slug } },
          ]),
      ),
    [saved, limit],
  )
  const rows: Record<string, PublicReceipt | null | Error | undefined> =
    useQueries(queries)
  const onLeave = useFeedReturn(
    limit,
    saved.length > limit ? () => setLimit(limit + PAGE_SIZE) : undefined,
    Object.values(rows).some((row) => row === undefined),
  )
  return (
    <section onClickCapture={onLeave}>
      <p className="text-ink-soft">
        {saved.length
          ? 'Saved on this device only.'
          : 'Use the bookmark on a receipt to save it on this device.'}{' '}
        Saving a receipt doesn’t sign you up for email.
      </p>
      {saved.slice(0, limit).map((slug) => (
        <SavedRow key={slug} slug={slug} row={rows[slug]} />
      ))}
      {saved.length > limit && (
        <button
          className="btn btn-secondary mt-6"
          onClick={() => setLimit(limit + PAGE_SIZE)}
        >
          Show more receipts
        </button>
      )}
    </section>
  )
}
function SavedRow({
  slug,
  row,
}: {
  slug: string
  row: PublicReceipt | null | Error | undefined
}) {
  if (row instanceof Error) throw row
  if (row === undefined) return <EntryPlaceholders count={1} />
  return row ? (
    <ReceiptEntry receipt={row} />
  ) : (
    <div className="flex items-center justify-between">
      This receipt is no longer available.
      <Bookmark slug={slug} />
    </div>
  )
}
function Feed({ place, topics }: Filters) {
  const { available, apply } = useHomeFilters(place)
  const [filter, setFilter] = useState(false)
  const label =
    topics.length > 1
      ? topics.length + ' topics'
      : topics.length
        ? CATEGORY_LABELS[topics[0]]
        : 'All topics'
  const { results, status, loadMore } = useTopicFeed(place, topics)
  const onLeave = useFeedReturn(
    results.length,
    status === 'CanLoadMore' ? loadMore : undefined,
    status === 'LoadingFirstPage' || status === 'LoadingMore',
  )
  if (place && !topics.length && status === 'Exhausted' && !results.length) {
    return (
      <div className="pt-5" key={place}>
        <h2 className="title-section">
          No receipts from {PLACE_LABELS[place]} yet
        </h2>
        <p className="reading mt-2 mb-5">
          Get an email when we publish the first one.
        </p>
        <AlertSignup
          allowCadenceChoice
          buttonLabel="Send code"
          targets={[{ targetType: 'jurisdiction', targetKey: place }]}
        />
        <Link
          className="paper-link mt-3"
          to="/about"
          search={{ place }}
          hash="coverage"
        >
          Check our sources for {PLACE_LABELS[place]}
          <Icon name="go" />
        </Link>
      </div>
    )
  }
  return (
    <section
      onClickCapture={onLeave}
      id="receipts"
      className={place ? 'pt-3 sm:pt-7' : undefined}
    >
      <div className="feed-head">
        <h2>Receipts</h2>
        <button
          aria-haspopup="dialog"
          aria-label={'Filter by topic, ' + label}
          onClick={() => setFilter(true)}
        >
          {label}
          <Icon name="down" />
        </button>
      </div>
      {filter && (
        <TopicFilter
          topics={topics}
          available={available}
          apply={apply}
          close={() => setFilter(false)}
        />
      )}
      {status === 'LoadingFirstPage' ? (
        <EntryPlaceholders />
      ) : results.length === 0 ? (
        <p className="py-6 text-lg">
          No receipts match these topics.{' '}
          <button className="paper-link" onClick={() => apply([])}>
            Clear filters
          </button>
        </p>
      ) : (
        results.map((r) => <ReceiptEntry key={r._id} receipt={r} />)
      )}
      {status === 'CanLoadMore' || status === 'LoadingMore' ? (
        <div className="my-6 text-center">
          <button
            className="btn btn-secondary"
            disabled={status === 'LoadingMore'}
            onClick={loadMore}
          >
            {status === 'LoadingMore' ? 'Loading…' : 'Show more receipts'}
          </button>
        </div>
      ) : null}
      <Link to="/following" search={{ place }} className="paper-link mt-3">
        <Icon name="alerts" />
        {place ? 'Get alerts for ' + PLACE_LABELS[place] : 'Get email alerts'}
      </Link>
    </section>
  )
}
