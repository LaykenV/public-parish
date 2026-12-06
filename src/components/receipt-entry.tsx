import { Link } from '@tanstack/react-router'

import { formatAmountShort, formatTimestamp } from '../lib/format'
import {
  CATEGORY_LABELS,
  PLACE_LABELS,
  STATUS_LABELS,
  describeDeadline,
  heatTag,
  localToday,
} from '../lib/labels'
import type { PublicReceipt } from '../lib/types'
import { Highlight } from './money'

export function HeatTag({ score }: { score: number }) {
  const tag = heatTag(score)
  if (!tag) return null
  return (
    <span
      className={`label ${tag.tone === 'alert' ? 'text-alert' : 'text-ink-soft'}`}
    >
      {tag.label}
    </span>
  )
}

// One ruled row in a feed. The headline link covers the whole entry.
export function ReceiptEntry({ receipt }: { receipt: PublicReceipt }) {
  const amount = receipt.moneyImpact.amountUsd
  const status = STATUS_LABELS[receipt.status]
  // The date only. The receipt page carries the action.
  const deadline = describeDeadline(
    { date: receipt.nextDeadline.date },
    localToday(),
  )
  return (
    <article className="relative border-b border-rule py-5">
      <div className="flex items-start justify-between gap-3">
        <p className="label text-ink-soft">
          {PLACE_LABELS[receipt.jurisdictionSlug]} ·{' '}
          {CATEGORY_LABELS[receipt.category]}
        </p>
        <HeatTag score={receipt.citizenHeatScore} />
      </div>
      <h3 className="mt-2 text-[21px] leading-[1.2] font-extrabold tracking-[-0.02em] lg:text-[24px]">
        <Link
          className="text-ink no-underline after:absolute after:inset-0 hover:underline"
          params={{ slug: receipt.slug }}
          to="/receipt/$slug"
        >
          {receipt.headline}
        </Link>
      </h3>
      {amount === undefined ? (
        <p className="mt-2 line-clamp-2 border-l-4 border-highlighter pl-3 font-serif text-[16px] leading-normal">
          {receipt.moneyImpact.summary}
        </p>
      ) : (
        <p className="figure mt-2 text-[28px] leading-tight">
          <Highlight>{formatAmountShort(amount)}</Highlight>
        </p>
      )}
      {deadline?.kind === 'upcoming' ? (
        <p className="mt-2 text-[15px] font-semibold text-alert">
          {status} · {deadline.text}
        </p>
      ) : (
        <p className="mt-2 text-[15px] text-ink-soft">
          {deadline
            ? deadline.text
            : `${status} · Posted ${formatTimestamp(receipt.publishedAt)}`}
        </p>
      )}
    </article>
  )
}

export function EntryPlaceholders({ count = 3 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading receipts">
      {Array.from({ length: count }, (_, index) => (
        <div className="border-b border-rule py-5" key={index}>
          <div className="placeholder-bar h-3 w-40" />
          <div className="placeholder-bar mt-3 h-5 w-full" />
          <div className="placeholder-bar mt-2 h-5 w-3/4" />
          <div className="placeholder-bar mt-3 h-7 w-32" />
        </div>
      ))}
    </div>
  )
}
