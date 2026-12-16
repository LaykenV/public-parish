import { Link } from '@tanstack/react-router'
import { useAction, useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import { AlertSignup } from '../../components/alert-signup'
import { InlineAsk } from '../../components/inline-ask'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { PageTitle, Section } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import { browserToken } from '../../lib/browser'
import { formatAmountCompact } from '../../lib/format'
import { CATEGORY_LABELS, PLACE_SHORT } from '../../lib/labels'
import type { Tracker } from '../../lib/types'

export function TrackerPage({
  slug,
  initial,
}: {
  slug: string
  initial: Tracker | null | undefined
}) {
  const live = useQuery(api.trackers.bySlug, { slug })
  const tracker = live === undefined ? initial : live
  if (tracker === undefined) {
    return (
      <div aria-busy="true" aria-label="Loading tracker">
        <div className="skeleton h-7 w-48 rounded-full" />
        <div className="skeleton mt-5 h-10 w-full" />
        <div className="skeleton mt-6 aspect-video w-full rounded-(--radius-card)" />
      </div>
    )
  }
  if (tracker === null) {
    return (
      <>
        <PageTitle>This tracker is not here.</PageTitle>
        <p className="lede mt-4">
          <Link to="/">Go to the home page</Link>.
        </p>
      </>
    )
  }
  return (
    <article>
      <div className="flex flex-wrap items-center gap-2">
        <span className="chip">
          {PLACE_SHORT[tracker.jurisdictionSlug]} ·{' '}
          {CATEGORY_LABELS[tracker.category]}
        </span>
        {tracker.archivedAt === undefined ? null : (
          <span className="chip">No new records lately</span>
        )}
      </div>
      <div className="mt-4">
        <PageTitle>{tracker.title}</PageTitle>
      </div>
      <TrackerArt
        category={tracker.category}
        className="mt-6 rounded-(--radius-card) border border-line"
        coverUrl={tracker.coverUrl}
        eager
        priority="high"
        sizes="(max-width: 767px) calc(100vw - 32px), 720px"
        slug={tracker.slug}
      />
      <Scoreboard tracker={tracker} />
      <p className="reading mt-10">{tracker.summaryPlainEnglish}</p>
      <TrackerAsk slug={tracker.slug} />
      <section
        aria-labelledby="tracker-alerts"
        className="panel-violet mt-12 p-6"
      >
        <h2
          className="text-[19px] font-[650] tracking-[-0.015em]"
          id="tracker-alerts"
        >
          Get an email when this changes
        </h2>
        <div className="mt-4">
          <AlertSignup
            allowCadenceChoice
            buttonLabel="Alert me"
            cadence="both"
            targets={[{ targetType: 'tracker', targetKey: tracker.slug }]}
          />
        </div>
      </section>
      <TrackerReceipts slug={tracker.slug} />
    </article>
  )
}

const TRACKER_STARTERS = [
  'What is the latest?',
  'How much money is involved?',
  'What happens next?',
]

function TrackerAsk({ slug }: { slug: string }) {
  const ask = useAction(api.ask.askAboutTracker)
  return (
    <InlineAsk
      lede="Answers come only from the official records on this story."
      linkReceipts
      onAsk={(question) =>
        ask({ trackerSlug: slug, question, browserToken: browserToken() })
      }
      starters={TRACKER_STARTERS}
      title="Ask about this story"
    />
  )
}

function Scoreboard({ tracker }: { tracker: Tracker }) {
  const overview = useQuery(api.receipts.public.overview)
  const stats = overview?.trackers.find(
    (entry) => entry.trackerId === tracker._id,
  )
  const loading = overview === undefined
  const hasDollars = stats !== undefined && stats.dollars > 0
  return (
    <div className="mt-8">
      {/* The dollars tile shows only when a linked receipt names a figure. */}
      <dl
        className={`grid grid-cols-2 gap-3 ${hasDollars ? 'sm:grid-cols-3' : ''}`}
      >
        {hasDollars ? (
          <Tile label="Dollars tracked">
            <span className="figure text-[28px] leading-tight text-violet-deep">
              {formatAmountCompact(stats.dollars)}
              {overview?.capped ? '+' : ''}
            </span>
          </Tile>
        ) : null}
        {/* Past the overview's read limit a tracker's count may be short,
            or missing. Then it shows with a plus, or not at all. */}
        {overview?.capped && !stats ? null : (
          <Tile label="Receipts">
            {loading ? (
              <Pending />
            ) : (
              <span className="figure text-[28px] leading-tight">
                {stats?.receipts ?? 0}
                {overview.capped ? '+' : ''}
              </span>
            )}
          </Tile>
        )}
        <Tile
          className={hasDollars ? 'col-span-2 sm:col-span-1' : ''}
          label="Status"
        >
          <span className="text-[17px] leading-snug font-[650]">
            {tracker.statusLabel}
          </span>
        </Tile>
      </dl>
      {tracker.nextMilestone ? (
        <p className="mt-4 text-[15px] text-ink-soft">
          Next: {tracker.nextMilestone}
        </p>
      ) : null}
    </div>
  )
}

function Pending() {
  return <span className="skeleton mt-2 block h-7 w-20" />
}

function Tile({
  label,
  className = '',
  children,
}: {
  label: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={`panel flex flex-col p-5 ${className}`}>
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  )
}

function TrackerReceipts({ slug }: { slug: string }) {
  const receipts = useQuery(api.receipts.public.trackerCards, {
    trackerSlug: slug,
  })
  return (
    <Section className="mt-14" title="Receipts">
      {receipts === undefined ? (
        <EntryPlaceholders className="grid gap-4" count={3} />
      ) : receipts.length === 0 ? (
        <p className="reading text-ink-soft">
          No checked receipts on this tracker yet.
        </p>
      ) : (
        <ol className="grid gap-4">
          {receipts.map((receipt) => (
            <li key={receipt._id}>
              <ReceiptEntry receipt={receipt} />
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}
