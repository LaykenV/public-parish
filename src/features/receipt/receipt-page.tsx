import { Link } from '@tanstack/react-router'
import { useAction, useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import { ExternalLink } from '../../components/external-link'
import { InlineAsk } from '../../components/inline-ask'
import { HeatTag } from '../../components/receipt-entry'
import { PageTitle, Section } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import { browserToken } from '../../lib/browser'
import { contextNoteFor } from '../../lib/context-notes'
import type { ContextNote } from '../../lib/context-notes'
import { formatAmountShort, formatTimestamp } from '../../lib/format'
import {
  DECISION_STEPS,
  PLACE_SHORT,
  STATUS_LABELS,
  decisionStep,
  describeDeadline,
  localToday,
} from '../../lib/labels'
import type { Deadline } from '../../lib/labels'
import type { PublicReceipt } from '../../lib/types'
import { distinctBullets } from './distinct-bullets'
import { Proof } from './proof'
import { receiptStartersFor } from './receipt-starters'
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
        <PageTitle>This receipt is not here.</PageTitle>
        <p className="lede mt-4">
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
  const step = decisionStep(receipt.status)
  const note = contextNoteFor(receipt)
  const bullets = distinctBullets(
    receipt.plainEnglishSummary,
    receipt.tldrBullets,
  )
  return (
    <article>
      <div className="flex flex-wrap items-center gap-2">
        <span className="chip">{PLACE_SHORT[receipt.jurisdictionSlug]}</span>
        <HeatTag score={receipt.citizenHeatScore} />
      </div>
      <div className="mt-4">
        <PageTitle>{receipt.headline}</PageTitle>
      </div>
      <p className="mt-3 text-[15px] text-ink-soft">
        {receipt.sourceName ? `${receipt.sourceName} · ` : ''}
        Checked {formatTimestamp(receipt.publishedAt)}
      </p>
      <Money receipt={receipt} showStatus={step === null} />
      {step === null ? (
        deadline ? (
          <Section className="mt-12" title="What happens next">
            <DeadlineLine deadline={deadline} />
          </Section>
        ) : null
      ) : (
        <DecisionStatus deadline={deadline} receipt={receipt} step={step} />
      )}
      <Section className="mt-12" title="In plain English">
        {receipt.plainEnglishSummary ? (
          <p className="reading text-[18px] leading-[1.6]">
            {receipt.plainEnglishSummary}
          </p>
        ) : null}
        {bullets.length > 0 ? (
          <ul
            className={`reading dot-list ${receipt.plainEnglishSummary ? 'mt-6' : ''}`}
          >
            {bullets.map((bullet) => (
              <li key={bullet}>{bullet}</li>
            ))}
          </ul>
        ) : null}
      </Section>
      {receipt.whoIsAffected ? (
        <Section className="mt-12" title="Who this affects">
          <p className="reading">{receipt.whoIsAffected}</p>
        </Section>
      ) : null}
      {note ? <HowItWorks note={note} /> : null}
      <ReceiptAsk receipt={receipt} />
      <PartOf trackerIds={receipt.trackerIds} />
      <Proof citations={receipt.citations} />
      <ShareActions receipt={receipt} />
    </article>
  )
}

// The chips row above already names the place and source, and the stepper
// shows the status. The status chip shows only when there is no stepper.
function Money({
  receipt,
  showStatus,
}: {
  receipt: PublicReceipt
  showStatus: boolean
}) {
  const { amountUsd, items } = receipt.moneyImpact
  return (
    <section aria-labelledby="money-label" className="panel-violet mt-8 p-6">
      <h2 className="eyebrow" id="money-label">
        The money
      </h2>
      {amountUsd === undefined ? (
        <p className="mt-2 text-[20px] leading-[1.35] font-semibold tracking-[-0.01em]">
          {receipt.moneyImpact.summary}
        </p>
      ) : (
        <>
          <p className="figure mt-1 text-[clamp(2.5rem,10vw,4rem)] leading-[1.05] text-violet-deep">
            {formatAmountShort(amountUsd)}
          </p>
          <p className="reading mt-3">{receipt.moneyImpact.summary}</p>
        </>
      )}
      {items?.length ? (
        <div className="mt-5">
          <h3 className="mb-2 text-sm font-semibold text-ink-soft">
            Items in the record
          </h3>
          <ul>
            {items.map(({ amount, label, citationIndex }) => (
              <li className="border-t border-violet-line" key={label}>
                <a
                  href={`#quote-${citationIndex + 1}`}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 no-underline [overflow-wrap:anywhere]"
                >
                  <span className="text-ink">{label}</span>
                  <span className="font-semibold text-violet-deep underline decoration-violet-line underline-offset-4">
                    {amount}
                    <span className="sr-only">
                      , see source quote {citationIndex + 1}
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {showStatus ? (
        <p className="mt-5">
          <span className="chip bg-canvas">
            {STATUS_LABELS[receipt.status]}
          </span>
        </p>
      ) : null}
    </section>
  )
}

function DecisionStatus({
  receipt,
  step,
  deadline,
}: {
  receipt: PublicReceipt
  step: 0 | 1 | 2
  deadline: Deadline
}) {
  return (
    <div className="mt-10">
      <ol aria-label="Decision status" className="flex items-start">
        {DECISION_STEPS.map((name, index) => {
          // Steps before the current one read as passed: a solid dot and a
          // violet line. No check mark, since an approval can come from a
          // signature with no vote. Steps after it stay gray.
          const current = index === step
          const passed = index < step
          const label =
            index === 2 && step === 2 ? STATUS_LABELS[receipt.status] : name
          return (
            <li
              aria-current={current ? 'step' : undefined}
              className="relative flex flex-1 flex-col items-center text-center"
              data-state={current ? 'current' : passed ? 'passed' : 'ahead'}
              key={name}
            >
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className={`absolute top-[7px] right-1/2 h-0.5 w-full ${index <= step ? 'bg-violet' : 'bg-line'}`}
                />
              ) : null}
              <span
                aria-hidden="true"
                className={`relative z-10 size-4 rounded-full border-2 ${current ? 'border-violet bg-violet ring-4 ring-violet-tint' : passed ? 'border-violet bg-violet' : 'border-line-strong bg-canvas'}`}
              />
              <span
                className={`mt-2 text-[14px] leading-tight ${current ? 'font-[650] text-ink' : 'text-ink-soft'}`}
              >
                {label}
              </span>
            </li>
          )
        })}
      </ol>
      {deadline ? (
        <div
          className={
            deadline.kind === 'upcoming'
              ? 'mt-5 rounded-(--radius-control) bg-amber-tint px-4 py-3'
              : 'mt-5 text-center'
          }
        >
          <DeadlineLine deadline={deadline} />
        </div>
      ) : null}
    </div>
  )
}

function DeadlineLine({ deadline }: { deadline: NonNullable<Deadline> }) {
  return (
    <p
      className={
        deadline.kind === 'upcoming'
          ? 'text-[16px] font-[550] text-amber'
          : 'text-[16px] text-ink-soft'
      }
    >
      {deadline.text}
    </p>
  )
}

// General background on the process, picked by plain rules and written by
// hand. It never speaks about this receipt, so a rule on its left sets it
// apart from the checked copy above.
function HowItWorks({ note }: { note: ContextNote }) {
  return (
    <aside
      aria-labelledby="how-it-works"
      className="mt-12 border-l-2 border-line-strong pl-5"
      data-testid="context-note"
    >
      <p className="eyebrow">How this works in Louisiana</p>
      <h2
        className="mt-1 text-[18px] font-[650] tracking-[-0.015em]"
        id="how-it-works"
      >
        {note.title}
      </h2>
      <div className="mt-3 grid gap-3 text-[16px] leading-[1.6] text-ink-soft">
        {note.paragraphs.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
      {note.source ? (
        <ExternalLink
          className="mt-2 inline-flex min-h-11 items-center text-[15px] font-[600]"
          href={note.source.href}
        >
          {note.source.label}
        </ExternalLink>
      ) : null}
    </aside>
  )
}

function ReceiptAsk({ receipt }: { receipt: PublicReceipt }) {
  const ask = useAction(api.ask.askAboutReceipt)
  const slug = receipt.slug
  return (
    <InlineAsk
      lede="Answers come straight from the official record."
      linkReceipts={false}
      onAsk={(question) =>
        ask({ receiptSlug: slug, question, browserToken: browserToken() })
      }
      starters={receiptStartersFor(receipt)}
      title="Ask about this record"
    />
  )
}

function PartOf({ trackerIds }: { trackerIds: PublicReceipt['trackerIds'] }) {
  const trackers = useQuery(
    api.trackers.byIds,
    trackerIds.length > 0 ? { ids: trackerIds } : 'skip',
  )
  const linked = trackers ?? []
  if (linked.length === 0) return null
  return (
    <Section className="mt-12" title="Part of">
      <ul>
        {linked.map((tracker) => (
          <li className="border-t border-line" key={tracker._id}>
            <Link
              className="row-link flex items-center gap-4 py-4"
              params={{ slug: tracker.slug }}
              to="/tracker/$slug"
            >
              <TrackerArt
                category={tracker.category}
                className="w-20 flex-none rounded-[8px]"
                coverUrl={tracker.coverUrl}
                sizes="80px"
                slug={tracker.slug}
              />
              <span className="min-w-0 flex-1 text-[17px] leading-snug font-[650] tracking-[-0.01em]">
                {tracker.title}
              </span>
              <span aria-hidden="true" className="row-link-arrow flex-none">
                →
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function ReceiptPlaceholder() {
  return (
    <div aria-busy="true" aria-label="Loading receipt">
      <div className="skeleton h-7 w-48 rounded-full" />
      <div className="skeleton mt-5 h-10 w-full" />
      <div className="skeleton mt-2 h-10 w-2/3" />
      <div className="skeleton mt-8 h-52 w-full rounded-(--radius-card)" />
    </div>
  )
}
