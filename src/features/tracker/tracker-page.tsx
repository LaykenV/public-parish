import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import { AlertSignup } from '../../components/alert-signup'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { Section } from '../../components/section'
import { formatTimestamp } from '../../lib/format'
import { CATEGORY_LABELS, PLACE_LABELS } from '../../lib/labels'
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
        <div className="bg-rule h-3 w-48" />
        <div className="bg-rule mt-4 h-9 w-full" />
        <div className="bg-rule mt-8 h-32 w-full" />
      </div>
    )
  }
  if (tracker === null) {
    return (
      <>
        <h1 className="text-[30px] leading-[1.1] font-black tracking-[-0.02em]">
          This tracker is not here.
        </h1>
        <p className="reading mt-4">
          <Link to="/">Go to the home page</Link>.
        </p>
      </>
    )
  }
  return (
    <article>
      <p className="label text-ink-soft">
        {PLACE_LABELS[tracker.jurisdictionSlug]} ·{' '}
        {CATEGORY_LABELS[tracker.category]}
      </p>
      <h1 className="mt-3 text-[30px] leading-[1.1] font-black tracking-[-0.02em] lg:text-[44px]">
        {tracker.title}
      </h1>
      <dl className="mt-6 grid border-y-2 border-ink sm:grid-cols-3">
        <Cell label="Total so far">
          <span className="figure text-[28px] leading-tight">
            {tracker.totalDollarsLabel.startsWith('$') ? (
              <span className="hl">{tracker.totalDollarsLabel}</span>
            ) : (
              tracker.totalDollarsLabel
            )}
          </span>
        </Cell>
        <Cell label="Status">
          <span className="text-[17px] font-bold">{tracker.statusLabel}</span>
        </Cell>
        <Cell label="Next milestone">
          <span className="text-[17px] font-bold">
            {tracker.nextMilestone ?? 'None listed'}
          </span>
        </Cell>
      </dl>
      <p className="reading mt-6">{tracker.summaryPlainEnglish}</p>
      <div className="mt-8 border-[1.5px] border-ink p-4">
        <h2 className="text-[19px] font-extrabold">Alert me on updates</h2>
        <div className="mt-3">
          <AlertSignup
            buttonLabel="Alert me"
            cadence="instant"
            targets={[{ targetType: 'tracker', targetKey: tracker.slug }]}
          />
        </div>
      </div>
      <TrackerReceipts slug={tracker.slug} />
    </article>
  )
}

function Cell({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="border-rule py-4 not-first:border-t sm:px-4 sm:not-first:border-t-0 sm:not-first:border-l sm:first:pl-0">
      <dt className="label text-ink-soft">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  )
}

function TrackerReceipts({ slug }: { slug: string }) {
  const receipts = useQuery(api.receipts.public.byTracker, {
    trackerSlug: slug,
  })
  return (
    <Section title="Receipts on this tracker">
      {receipts === undefined ? (
        <EntryPlaceholders />
      ) : receipts.length === 0 ? (
        <p className="reading py-4">
          No checked receipts on this tracker yet. Get an email when the first
          one lands.
        </p>
      ) : (
        <ol>
          {receipts.map((receipt) => (
            <li
              className="max-sm:[&>article]:pt-2 sm:grid sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-4"
              key={receipt._id}
            >
              <p className="pt-4 font-mono text-[15px] text-ink-soft sm:border-b sm:border-rule sm:pt-5">
                {formatTimestamp(receipt.publishedAt)}
              </p>
              <ReceiptEntry receipt={receipt} />
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}
