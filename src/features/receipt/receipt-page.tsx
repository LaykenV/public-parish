import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import { MoneySlip } from '../../components/money'
import { HeatTag } from '../../components/receipt-entry'
import { Section } from '../../components/section'
import { formatTimestamp } from '../../lib/format'
import {
  PLACE_LABELS,
  describeDeadline,
  heatTag,
  localToday,
} from '../../lib/labels'
import type { PublicReceipt } from '../../lib/types'
import { Proof } from './proof'
import { ShareActions } from './share-actions'

export function ReceiptPage({
  slug,
  initial,
}: {
  slug: string
  initial: PublicReceipt | null | undefined
}) {
  const live = useQuery(api.receipts.public.bySlug, { slug })
  const receipt = live === undefined ? initial : live
  if (receipt === undefined) return <ReceiptPlaceholder />
  if (receipt === null) {
    return (
      <>
        <h1 className="text-[30px] leading-[1.1] font-black tracking-[-0.02em]">
          This receipt is not here.
        </h1>
        <p className="reading mt-4">
          It may have been removed after a correction.{' '}
          <Link to="/">Go to the home page</Link>.
        </p>
      </>
    )
  }
  return <ReceiptBody receipt={receipt} />
}

function ReceiptBody({ receipt }: { receipt: PublicReceipt }) {
  const deadline = describeDeadline(receipt.nextDeadline, localToday())
  return (
    <article>
      <p className="label text-ink-soft">
        {PLACE_LABELS[receipt.jurisdictionSlug]}
        {receipt.sourceName ? ` · ${receipt.sourceName}` : ''}
      </p>
      <p className="label mt-1 text-ink-soft">
        Checked and posted {formatTimestamp(receipt.publishedAt)}
        {heatTag(receipt.citizenHeatScore) ? ' · ' : null}
        <HeatTag score={receipt.citizenHeatScore} />
      </p>
      <h1 className="mt-3 text-[30px] leading-[1.1] font-black tracking-[-0.02em] lg:text-[44px]">
        {receipt.headline}
      </h1>
      <div className="mt-6">
        <MoneySlip receipt={receipt} />
      </div>
      <Section title="In plain English">
        <ul className="reading ink-list">
          {receipt.tldrBullets.map((bullet) => (
            <li key={bullet}>{bullet}</li>
          ))}
        </ul>
      </Section>
      {receipt.whoIsAffected ? (
        <Section title="Who this affects">
          <p className="reading">{receipt.whoIsAffected}</p>
        </Section>
      ) : null}
      {deadline ? (
        <Section title="What happens next">
          <p
            className={
              deadline.kind === 'upcoming'
                ? 'reading font-semibold text-alert'
                : 'reading text-ink-soft'
            }
          >
            {deadline.text}
          </p>
        </Section>
      ) : null}
      <PartOf trackerIds={receipt.trackerIds} />
      <Proof citations={receipt.citations} />
      <ShareActions receipt={receipt} />
    </article>
  )
}

function PartOf({ trackerIds }: { trackerIds: PublicReceipt['trackerIds'] }) {
  const trackers = useQuery(
    api.trackers.featured,
    trackerIds.length > 0 ? {} : 'skip',
  )
  const linked = (trackers ?? []).filter((tracker) =>
    trackerIds.includes(tracker._id),
  )
  if (linked.length === 0) return null
  return (
    <Section title="Part of">
      <ul className="space-y-3">
        {linked.map((tracker) => (
          <li key={tracker._id}>
            <Link
              className="text-[18px] font-extrabold"
              params={{ slug: tracker.slug }}
              to="/tracker/$slug"
            >
              {tracker.title}
            </Link>
            <p className="text-[15px] text-ink-soft">{tracker.statusLabel}</p>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function ReceiptPlaceholder() {
  return (
    <div aria-busy="true" aria-label="Loading receipt">
      <div className="placeholder-bar h-3 w-56" />
      <div className="placeholder-bar mt-5 h-8 w-full" />
      <div className="placeholder-bar mt-2 h-8 w-2/3" />
      <div className="placeholder-bar mt-8 h-48 w-full" />
    </div>
  )
}
