import { Link } from '@tanstack/react-router'

import { formatAmountShort, formatTimestamp } from '../lib/format'
import {
  CATEGORY_LABELS,
  PLACE_SHORT,
  STATUS_LABELS,
  describeDeadline,
  heatTag,
  isMajor,
  localToday,
} from '../lib/labels'
import type { PublicReceiptCard } from '../lib/types'

export function HeatTag({ score }: { score: number }) {
  const tag = heatTag(score)
  if (!tag) return null
  return (
    <span className={tag.tone === 'alert' ? 'chip chip-major' : 'chip'}>
      {tag.label}
    </span>
  )
}

// One receipt in a feed: where and what, the headline, the dollars, and
// when. The headline link covers the whole card. A Major receipt gets a
// lavender surface, a solid purple tag in front, and a white dollar badge.
export function ReceiptEntry({ receipt }: { receipt: PublicReceiptCard }) {
  const amount = receipt.moneyImpact.amountUsd
  const major = isMajor(receipt.citizenHeatScore)
  const status = STATUS_LABELS[receipt.status]
  // The date only. The receipt page carries the action.
  const deadline = describeDeadline(
    { date: receipt.nextDeadline.date },
    localToday(),
  )
  return (
    <article
      className={`card card-link relative ${major ? 'card-major' : ''} flex h-full flex-col p-5 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-violet`}
      data-major={major ? 'true' : undefined}
    >
      <div className="flex flex-wrap items-center gap-2">
        {major ? <HeatTag score={receipt.citizenHeatScore} /> : null}
        <span className="chip">
          {PLACE_SHORT[receipt.jurisdictionSlug]} ·{' '}
          {CATEGORY_LABELS[receipt.category]}
        </span>
        {major ? null : <HeatTag score={receipt.citizenHeatScore} />}
      </div>
      <div className="mt-3 flex flex-col items-start gap-3 sm:flex-row sm:justify-between sm:gap-5">
        <h3 className="text-[18px] leading-[1.3] font-[650] tracking-[-0.02em] lg:text-[19px]">
          <Link
            className="text-ink no-underline outline-none after:absolute after:inset-0 after:rounded-(--radius-card)"
            params={{ slug: receipt.slug }}
            to="/receipt/$slug"
          >
            {receipt.headline}
          </Link>
        </h3>
        {amount === undefined ? null : (
          <span className={`money flex-none ${major ? 'money-major' : ''}`}>
            {formatAmountShort(amount)}
          </span>
        )}
      </div>
      <p className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-4 text-[14px] text-ink-soft">
        {deadline?.kind === 'upcoming' ? (
          <span className="font-[550] text-amber">
            {status} · {deadline.text}
          </span>
        ) : (
          <span>
            {deadline
              ? deadline.text
              : `${status} · ${formatTimestamp(receipt.publishedAt)}`}
          </span>
        )}
        <span aria-hidden="true" className="font-[550] text-violet">
          View receipt →
        </span>
      </p>
    </article>
  )
}

export function EntryPlaceholders({
  count = 4,
  className = 'grid gap-4 lg:grid-cols-2',
}: {
  count?: number
  className?: string
}) {
  return (
    <div aria-busy="true" aria-label="Loading receipts" className={className}>
      {Array.from({ length: count }, (_, index) => (
        <div className="card p-5" key={index}>
          <div className="skeleton h-6 w-40" />
          <div className="skeleton mt-4 h-5 w-full" />
          <div className="skeleton mt-2 h-5 w-2/3" />
          <div className="skeleton mt-5 h-4 w-48" />
        </div>
      ))}
    </div>
  )
}
