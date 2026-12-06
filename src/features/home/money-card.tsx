import { useState } from 'react'

import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { formatAmountCompact } from '../../lib/format'
import {
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  PLACE_LABELS,
} from '../../lib/labels'
import type { CategoryTotal, Summary } from './overview'

const plural = (count: number, word: string) =>
  `${count} ${count === 1 ? word : `${word}s`}`

// The verified receipts as one picture: three totals, then a bar split by
// category. The bar shows dollars. A place with no dollar figures yet shows
// its receipts instead. Picking a category filters the feed.
export function MoneyCard({
  summary,
  place,
  topic,
  onTopic,
}: {
  summary: Summary | undefined
  place: JurisdictionSlug | undefined
  topic: ReceiptCategory | undefined
  onTopic: (topic: ReceiptCategory | undefined) => void
}) {
  if (summary === undefined) {
    return (
      <div
        aria-busy="true"
        aria-label="Loading totals"
        className="skeleton mt-10 h-[340px] sm:mt-14 sm:h-[280px]"
      />
    )
  }
  return (
    <Card onTopic={onTopic} place={place} summary={summary} topic={topic} />
  )
}

// A phone shows this many categories until the reader asks for the rest.
const SHOWN_FIRST = 4

function Card({
  summary,
  place,
  topic,
  onTopic,
}: {
  summary: Summary
  place: JurisdictionSlug | undefined
  topic: ReceiptCategory | undefined
  onTopic: (topic: ReceiptCategory | undefined) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const byDollars = summary.dollars > 0
  const measure = (total: CategoryTotal) =>
    byDollars ? total.dollars : total.receipts
  const whole = byDollars ? summary.dollars : summary.receipts
  const more = summary.capped ? '+' : ''
  return (
    <section
      aria-labelledby="money-title"
      className="card mt-10 p-5 sm:mt-14 sm:p-8"
    >
      <div className="flex flex-col gap-x-4 gap-y-1 sm:flex-row sm:items-baseline sm:justify-between">
        <h2 className="title-section" id="money-title">
          Where the money is
        </h2>
        <p className="text-[15px] text-ink-soft">
          {place ? PLACE_LABELS[place] : 'All Louisiana'}
        </p>
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Metric
          className="col-span-2 sm:col-span-1"
          label="Dollars tracked"
          value={
            byDollars
              ? `${formatAmountCompact(summary.dollars)}${more}`
              : 'None yet'
          }
        />
        <Metric
          label="Verified receipts"
          value={`${summary.receipts}${more}`}
        />
        <Metric label="Official sources" value={String(summary.sources)} />
      </dl>
      {summary.receipts === 0 ? (
        <p className="mt-6 text-[16px] text-ink-soft">
          No checked receipts here yet.
        </p>
      ) : (
        <>
          <div
            aria-hidden="true"
            className="mt-7 flex h-3 gap-[2px] overflow-hidden rounded-full"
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
                />
              ) : null,
            )}
          </div>
          <ul className="mt-4 grid gap-x-8 lg:grid-cols-2">
            {summary.categories.map((total, index) => {
              const picked = topic === total.category
              const extra = index >= SHOWN_FIRST && !showAll && !picked
              return (
                <li
                  className={extra ? 'max-lg:hidden' : ''}
                  key={total.category}
                >
                  <button
                    aria-pressed={picked}
                    className="-mx-3 flex min-h-12 w-[calc(100%+1.5rem)] items-center gap-3 rounded-(--radius-control) px-3 py-2 text-left hover:bg-surface aria-pressed:bg-violet-tint aria-pressed:ring-1 aria-pressed:ring-violet aria-pressed:ring-inset"
                    onClick={() => onTopic(picked ? undefined : total.category)}
                    type="button"
                  >
                    <span
                      aria-hidden="true"
                      className="size-2.5 flex-none rounded-full"
                      style={{ background: CATEGORY_COLORS[total.category] }}
                    />
                    <span className="min-w-0 flex-1 text-[15px] font-[550]">
                      {CATEGORY_LABELS[total.category]}
                    </span>
                    {total.dollars > 0 ? (
                      <span className="flex-none text-[15px] font-semibold tabular-nums">
                        {formatAmountCompact(total.dollars)}
                      </span>
                    ) : null}
                    <span className="w-[5.75rem] flex-none text-right text-[14px] text-ink-soft tabular-nums">
                      {plural(total.receipts, 'receipt')}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {summary.categories.length > SHOWN_FIRST && !showAll ? (
            <button
              className="link-quiet lg:hidden"
              onClick={() => setShowAll(true)}
              type="button"
            >
              Show all {summary.categories.length} categories
            </button>
          ) : null}
          <p className="mt-4 text-[13px] text-ink-soft">
            {byDollars
              ? 'Adds each dollar figure these receipts name, once. Pick a category to see them.'
              : 'No dollar figures here yet, so the bar shows receipts.'}
          </p>
        </>
      )}
    </section>
  )
}

function Metric({
  label,
  value,
  className = '',
}: {
  label: string
  value: string
  className?: string
}) {
  return (
    <div className={`panel px-4 py-4 sm:px-5 ${className}`}>
      <dt className="eyebrow">{label}</dt>
      <dd className="figure mt-1 text-[28px] leading-tight sm:text-[34px]">
        {value}
      </dd>
    </div>
  )
}
