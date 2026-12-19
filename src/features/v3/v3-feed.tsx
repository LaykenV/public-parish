import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { Icon } from '../../components/icon'
import { EntryPlaceholders } from '../../components/receipt-entry'
import { CATEGORY_LABELS, PLACE_LABELS } from '../../lib/labels'
import { useChicagoDay } from '../../lib/use-chicago-day'
import { TopicFilter } from '../home/topic-filter'
import { useHomeFilters } from '../home/use-home-filters'
import { MatterCard } from './matter-card'

export function V3Feed({
  place,
  topics,
}: {
  place?: JurisdictionSlug
  topics: Array<ReceiptCategory>
}) {
  const today = useChicagoDay()
  const { available, apply } = useHomeFilters(place)
  const [filterOpen, setFilterOpen] = useState(false)

  const matters = useQuery(api.v3.public.listFeed, {
    today,
    jurisdictionSlug: place,
    categories: topics.length > 0 ? topics : undefined,
    limit: 50,
  })
  const bodies = useQuery(api.v3.public.listBodies, {
    jurisdictionSlug: place,
    limit: 200,
  })

  const bodyNameBySlug = new Map(
    (bodies ?? []).map((body) => [body.slug, body.name]),
  )

  const filtered = matters

  const label =
    topics.length > 1
      ? `${topics.length} topics`
      : topics.length === 1
        ? CATEGORY_LABELS[topics[0]]
        : 'All topics'

  if (place && !topics.length && filtered && filtered.length === 0) {
    return (
      <div className="pt-5" key={place}>
        <h2 className="title-section">
          No records from {PLACE_LABELS[place]} yet
        </h2>
        <p className="reading mt-2 mb-5">
          Get an email when we publish the first one.
        </p>
        <AlertSignup
          allowCadenceChoice
          buttonLabel="Send code"
          targets={[{ targetType: 'jurisdiction', targetKey: place }]}
        />
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1">
          <Link
            className="paper-link"
            search={{ place }}
            to="/awaiting"
          >
            Awaiting results &amp; missing records
            <Icon name="go" />
          </Link>
          <Link
            className="paper-link"
            hash="coverage"
            search={{ place }}
            to="/about"
          >
            Check our sources for {PLACE_LABELS[place]}
            <Icon name="go" />
          </Link>
        </div>
      </div>
    )
  }

  return (
    <section
      className={place ? 'pt-3 sm:pt-7' : undefined}
      id="receipts"
    >
      <div className="feed-head">
        <h2>Public records</h2>
        <button
          aria-haspopup="dialog"
          aria-label={`Filter by topic, ${label}`}
          onClick={() => setFilterOpen(true)}
          type="button"
        >
          {label}
          <Icon name="down" />
        </button>
      </div>

      {filterOpen ? (
        <TopicFilter
          apply={apply}
          available={available}
          close={() => setFilterOpen(false)}
          topics={topics}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2.5 text-[14.5px]">
        <span className="text-ink-soft">
          Verified decisions and upcoming public hearings
        </span>
        <Link
          className="paper-link min-h-9"
          search={place ? { place } : {}}
          to="/awaiting"
        >
          Awaiting results &amp; missing records
          <Icon name="go" />
        </Link>
      </div>

      {filtered === undefined ? (
        <EntryPlaceholders />
      ) : filtered.length === 0 ? (
        <p className="py-6 text-lg">
          No records match these topics.{' '}
          <button
            className="paper-link"
            onClick={() => apply([])}
            type="button"
          >
            Clear filters
          </button>
        </p>
      ) : (
        filtered.map((matter) => (
          <MatterCard
            bodyName={bodyNameBySlug.get(matter.bodySlug)}
            key={matter._id}
            matter={matter}
            today={today}
          />
        ))
      )}

      <Link className="paper-link mt-4" search={{ place }} to="/following">
        <Icon name="alerts" />
        {place ? `Get alerts for ${PLACE_LABELS[place]}` : 'Get email alerts'}
      </Link>
    </section>
  )
}
