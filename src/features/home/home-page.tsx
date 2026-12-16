import { Link } from '@tanstack/react-router'
import { usePaginatedQuery, useQuery } from 'convex/react'
import { useState } from 'react'
import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { Bookmark, useBookmarks } from '../../components/bookmarks'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { Icon } from '../../components/icon'
import { Sheet } from '../../components/sheet'
import { CATEGORY_LABELS, PLACE_LABELS } from '../../lib/labels'
import { ChooseButton, useChoosePlace } from './parish-picker'
import { useHomeFilters } from './use-home-filters'

const PAGE_SIZE = 6
type Filters = { place?: JurisdictionSlug; topic?: ReceiptCategory }
export function HomePage({
  place,
  topic,
  saved,
}: Filters & { saved?: boolean }) {
  const choose = useChoosePlace()
  return (
    <>
      {(saved || place) && (
        <div className={saved ? 'mb-6' : 'local-heading'}>
          <button className="paper-link" onClick={() => choose()}>
            <span className="rotate-180">
              <Icon name="go" />
            </span>
            All Louisiana
          </button>
          <h1
            className="title-page mt-2"
            aria-label={!saved && place ? PLACE_LABELS[place] : undefined}
          >
            {saved
              ? 'Saved receipts'
              : place && (
                  <ChooseButton
                    className="flex items-center gap-2 text-left"
                    place={place}
                  >
                    {PLACE_LABELS[place]}
                  </ChooseButton>
                )}
          </h1>
        </div>
      )}
      {saved ? <Saved /> : <Feed place={place} topic={topic} />}
    </>
  )
}
function Saved() {
  const saved = useBookmarks()
  const [limit, setLimit] = useState(PAGE_SIZE)
  return (
    <section>
      {saved.length ? (
        <p className="text-ink-soft">Saved on this device</p>
      ) : (
        <p>Use the bookmark on a receipt to save it on this device.</p>
      )}
      {saved.slice(0, limit).map((slug) => (
        <SavedRow key={slug} slug={slug} />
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
function SavedRow({ slug }: { slug: string }) {
  const row = useQuery(api.receipts.public.bySlug, { slug })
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
function Feed({ place, topic }: Filters) {
  const { summary, activeTopic, show } = useHomeFilters(place, topic)
  const [filter, setFilter] = useState(false)
  const { results, status, loadMore } = usePaginatedQuery(
    api.receipts.public.feed,
    { jurisdictionSlug: place, category: activeTopic },
    { initialNumItems: PAGE_SIZE },
  )
  if (place && !activeTopic && status === 'Exhausted' && !results.length) {
    return (
      <section id="receipts" className="pt-5" key={place}>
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
      </section>
    )
  }
  return (
    <section id="receipts">
      <div className="feed-head">
        <h2>Receipts</h2>
        <button onClick={() => setFilter(true)}>
          {activeTopic ? CATEGORY_LABELS[activeTopic] : 'All topics'}
          <Icon name="down" />
        </button>
      </div>
      {filter && (
        <Sheet title="Filter by topic" close={() => setFilter(false)}>
          <div className="sheet-list">
            {[
              undefined,
              ...(summary?.categories.map((c) => c.category) ?? []),
            ].map((t) => (
              <button
                key={t ?? 'all'}
                aria-pressed={t === activeTopic}
                onClick={() => {
                  setFilter(false)
                  show({ place, topic: t })
                }}
              >
                {t ? CATEGORY_LABELS[t] : 'All topics'}
                {t === activeTopic && <Icon name="check" />}
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {status === 'LoadingFirstPage' ? (
        <EntryPlaceholders />
      ) : results.length === 0 ? (
        <p className="py-6 text-lg">
          No receipts {place ? 'from ' + PLACE_LABELS[place] + ' ' : ''}yet.{' '}
          {activeTopic && (
            <button
              className="paper-link"
              onClick={() => show({ place, topic: undefined })}
            >
              Clear topic
            </button>
          )}
        </p>
      ) : (
        results.map((r) => <ReceiptEntry key={r._id} receipt={r} />)
      )}
      {status === 'CanLoadMore' || status === 'LoadingMore' ? (
        <div className="my-6 text-center">
          <button
            className="btn btn-secondary"
            disabled={status === 'LoadingMore'}
            onClick={() => loadMore(PAGE_SIZE)}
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
