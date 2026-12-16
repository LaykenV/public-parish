import { useRef } from 'react'

import type { ReceiptCategory } from '../../../convex/validators'
import { formatAmountCompact } from '../../lib/format'
import { CATEGORY_COLORS, CATEGORY_LABELS } from '../../lib/labels'
import type { CategoryTotal, Summary } from './overview'
import { useCenterPressed } from './use-center-pressed'

// The smallest topic total that gets a dollar figure on its chip.
const MIN_DOLLAR_CHIP = 1_000

const plural = (count: number) =>
  `${count} ${count === 1 ? 'receipt' : 'receipts'}`

// The receipts in view as one thin bar split by topic, with a chip for each
// topic under it. The bar shows dollars. A place with no dollar figures yet
// shows its receipts instead. Picking a chip filters the feed.
export function TopicStrip({
  summary,
  topic,
  onTopic,
}: {
  summary: Summary | undefined
  topic: ReceiptCategory | undefined
  onTopic: (topic: ReceiptCategory | undefined) => void
}) {
  const row = useRef<HTMLDivElement>(null)
  // The row mounts once the totals load, so the key waits for them too.
  useCenterPressed(row, summary ? topic : undefined)
  if (summary === undefined) {
    return (
      <div aria-busy="true" aria-label="Loading topics" key="loading">
        <div className="skeleton h-2 rounded-full" />
        <div className="skeleton mt-3 h-9 w-3/4 rounded-full" />
      </div>
    )
  }
  if (summary.receipts === 0) return null
  const byDollars = summary.dollars > 0
  const measure = (total: CategoryTotal) =>
    byDollars ? total.dollars : total.receipts
  const whole = byDollars ? summary.dollars : summary.receipts
  // A topic under $1,000 is a per-unit rate or fee, such as a $10.50 toll,
  // not a lump sum. Its chip shows no dollar figure, like a $0 topic.
  const value = (total: CategoryTotal) =>
    byDollars
      ? total.dollars >= MIN_DOLLAR_CHIP
        ? formatAmountCompact(total.dollars)
        : null
      : String(total.receipts)
  return (
    <div key="loaded">
      <div
        aria-hidden="true"
        className="flex h-2 gap-[2px] overflow-hidden rounded-full"
      >
        {summary.categories.map((total) =>
          measure(total) > 0 ? (
            <span
              className="min-w-[6px] transition-opacity duration-150"
              key={total.category}
              style={{
                flexGrow: measure(total) / whole,
                flexBasis: 0,
                background: CATEGORY_COLORS[total.category],
                opacity: topic && topic !== total.category ? 0.25 : 1,
              }}
              title={`${CATEGORY_LABELS[total.category]}: ${value(total) ?? ''}`}
            />
          ) : null,
        )}
      </div>
      <div
        aria-label="Filter by topic"
        className="scroll-row -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
        ref={row}
        role="group"
      >
        {summary.categories.map((total) => {
          const picked = topic === total.category
          const shown = value(total)
          return (
            <button
              aria-label={`${CATEGORY_LABELS[total.category]}, ${
                total.dollars > 0
                  ? `${formatAmountCompact(total.dollars)} in `
                  : ''
              }${plural(total.receipts)}`}
              aria-pressed={picked}
              className="topic-chip group"
              key={total.category}
              onClick={() => onTopic(picked ? undefined : total.category)}
              type="button"
            >
              <span
                aria-hidden="true"
                className="size-2 flex-none rounded-full ring-2 ring-transparent group-aria-pressed:ring-white"
                style={{ background: CATEGORY_COLORS[total.category] }}
              />
              {CATEGORY_LABELS[total.category]}
              {shown ? (
                <span className="font-[500] text-ink-soft tabular-nums group-aria-pressed:text-white/80">
                  {shown}
                </span>
              ) : null}
              {picked ? (
                <span aria-hidden="true" className="text-white/80">
                  ✕
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
      <p className="sr-only">
        {byDollars
          ? 'The bar splits the dollar figures these receipts name by topic.'
          : 'The bar splits these receipts by topic.'}
      </p>
    </div>
  )
}
