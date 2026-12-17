import { formatCalendarDay } from '../lib/chicago-day'
import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'
import { formatTimestamp, splitHeadline } from '../lib/format'
import { PLACE_LABELS } from '../lib/labels'
import { noticeHeadline, receiptDisplay } from '../lib/receipt-display'
import { useChicagoDay } from '../lib/use-chicago-day'
import type { PublicReceipt } from '../lib/types'
import {
  evidenceQuote,
  missingAmount,
} from '../features/receipt/receipt-amount'
import { Quote } from '../features/receipt/proof'
import { Bookmark } from './bookmarks'
import { Icon } from './icon'

export function Headline({ text }: { text: string }) {
  return (
    <>
      {splitHeadline(text).map((s, j) =>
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
  status,
  amount,
}: {
  receipt: PublicReceipt
  status?: string
  amount?: string
}) {
  return (
    <p className="receipt-stamp">
      {PLACE_LABELS[receipt.jurisdictionSlug]} <span>·</span>{' '}
      {receipt.decision?.recordDay
        ? formatCalendarDay(receipt.decision.recordDay)
        : formatTimestamp(receipt.publishedAt)}
      {amount && (
        <>
          {' '}
          <span>·</span> <strong className="text-violet">{amount}</strong>
        </>
      )}
      {status && (
        <>
          {' '}
          <span>·</span> {status}
        </>
      )}
    </p>
  )
}
function Evidence({ receipt }: { receipt: PublicReceipt }) {
  if (!receipt.citations.length) return <p>The record is unavailable.</p>
  const { localCitation, localSupport } = receipt.decision ?? {}
  const proof = [
    evidenceQuote(receipt),
    ...(localCitation ? [localCitation] : []),
    ...(localSupport ?? []),
  ]
  return (
    <div className="excerpt">
      {proof
        .filter(
          (c, i) =>
            proof.findIndex(
              (v) =>
                v.url === c.url &&
                v.pageOrSection === c.pageOrSection &&
                v.quote === c.quote,
            ) === i,
        )
        .map((citation, i) => (
          <Quote key={i} citation={citation} />
        ))}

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
  const headlineId = useId()
  const display = receiptDisplay(receipt, useChicagoDay())
  const { deadline } = display
  const detail = receipt.tldrBullets.find(
    (line, j) => j > 0 && line.length <= 165 && line !== receipt.headline,
  )
  return (
    <article className="receipt-row">
      <Stamp
        receipt={receipt}
        status={display.inactive ? display.status : undefined}
        amount={missingAmount(
          receipt.moneyImpact.amountUsd,
          receipt.headline,
          deadline ? '' : (detail ?? ''),
        )}
      />
      <Bookmark slug={receipt.slug} describedBy={headlineId} />
      <h3 id={headlineId}>
        <Link to="/receipt/$slug" params={{ slug: receipt.slug }}>
          <Headline text={noticeHeadline(receipt.headline, display)} />
        </Link>
      </h3>
      {receipt.decision?.localReason && (
        <p className="receipt-line">{receipt.decision.localReason}</p>
      )}
      {deadline?.kind === 'upcoming' ? (
        <p className="text-amber">
          {receipt.status === 'upcoming_vote'
            ? display.status
            : 'Next deadline'}{' '}
          · {deadline.text}
        </p>
      ) : display.note ? (
        <p className="receipt-line">{display.note}</p>
      ) : detail ? (
        <p className="receipt-line">{detail}</p>
      ) : null}
      <button
        className="paper-link evidence-toggle"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-describedby={headlineId}
      >
        {open ? 'Hide evidence' : 'See evidence'}
        <Icon name="down" />
      </button>
      {display.inactive && (
        <Link
          className="paper-link ml-4"
          to="/receipt/$slug"
          params={{ slug: receipt.slug }}
          hash="correction"
        >
          Report an error
        </Link>
      )}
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
