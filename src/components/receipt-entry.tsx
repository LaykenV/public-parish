import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { formatTimestamp } from '../lib/format'
import {
  PLACE_LABELS,
  STATUS_LABELS,
  describeDeadline,
  localToday,
} from '../lib/labels'
import type { PublicReceipt } from '../lib/types'
import { Quote } from '../features/receipt/proof'
import { Bookmark } from './bookmarks'
import { Icon } from './icon'

export function Headline({ text }: { text: string }) {
  return (
    <>
      {text
        .split(
          /(\$[\d,]+(?:\.\d+)?(?: (?:billion|million|thousand)|[BMK])?|[\d.]+(?:-mill\b|%))/gi,
        )
        .map((s, j) =>
          j % 2 ? (
            <span key={j} className="text-violet">
              {s}
            </span>
          ) : (
            s
          ),
        )}
    </>
  )
}
export function Stamp({
  receipt,
  showStatus = false,
}: {
  receipt: PublicReceipt
  showStatus?: boolean
}) {
  return (
    <p className="receipt-stamp">
      {PLACE_LABELS[receipt.jurisdictionSlug]} <span>·</span>{' '}
      {formatTimestamp(receipt.publishedAt)}
      {showStatus && (
        <>
          {' '}
          <span>·</span> {STATUS_LABELS[receipt.status]}
        </>
      )}
    </p>
  )
}
function Evidence({ receipt }: { receipt: PublicReceipt }) {
  if (!receipt.citations.length) return <p>The record is unavailable.</p>
  const amount = receipt.headline.match(/\$[\d,.]+/)?.[0]
  const index = amount
    ? Math.max(
        0,
        receipt.citations.findIndex((c) => c.quote.includes(amount)),
      )
    : 0
  return (
    <div className="excerpt">
      <Quote citation={receipt.citations[index]} />
      <Link
        className="paper-link"
        to="/receipt/$slug"
        params={{ slug: receipt.slug }}
      >
        Full receipt <Icon name="go" />
      </Link>
    </div>
  )
}

export function ReceiptEntry({ receipt }: { receipt: PublicReceipt }) {
  const [open, setOpen] = useState(false)
  const deadline = describeDeadline(
    { date: receipt.nextDeadline.date },
    localToday(),
  )
  const detail = receipt.tldrBullets.find(
    (line, j) => j > 0 && line.length <= 165 && line !== receipt.headline,
  )
  return (
    <article className="receipt-row">
      <Stamp receipt={receipt} />
      <Bookmark slug={receipt.slug} />
      <h3>
        <Link to="/receipt/$slug" params={{ slug: receipt.slug }}>
          <Headline text={receipt.headline} />
        </Link>
      </h3>
      {deadline?.kind === 'upcoming' ? (
        <p className="text-amber">{deadline.text}</p>
      ) : detail ? (
        <p className="receipt-line">{detail}</p>
      ) : null}
      <button
        className="paper-link evidence-toggle"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        {open ? 'Hide evidence' : 'See evidence'}
        <Icon name="down" />
      </button>
      {open && <Evidence receipt={receipt} />}
    </article>
  )
}

export function EntryPlaceholders({
  count = 3,
  className = 'grid gap-5',
}: {
  count?: number
  className?: string
}) {
  return (
    <div aria-busy="true" aria-label="Loading receipts" className={className}>
      {Array.from({ length: count }, (_, i) => (
        <div className="border-b border-line py-6" key={i}>
          <div className="skeleton h-5 w-40" />
          <div className="skeleton mt-4 h-6 w-full" />
          <div className="skeleton mt-3 h-5 w-2/3" />
        </div>
      ))}
    </div>
  )
}
