import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import { HeatTag } from '../../components/receipt-entry'
import { PageTitle, Section } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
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
        <ul className="reading dot-list">
          {receipt.tldrBullets.map((bullet) => (
            <li key={bullet}>{bullet}</li>
          ))}
        </ul>
      </Section>
      {receipt.whoIsAffected ? (
        <Section className="mt-12" title="Who this affects">
          <p className="reading">{receipt.whoIsAffected}</p>
        </Section>
      ) : null}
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
  const amount = receipt.moneyImpact.amountUsd
  return (
    <section aria-labelledby="money-label" className="panel-violet mt-8 p-6">
      <h2 className="eyebrow" id="money-label">
        The money
      </h2>
      {amount === undefined ? (
        <p className="mt-2 text-[20px] leading-[1.35] font-semibold tracking-[-0.01em]">
          {receipt.moneyImpact.summary}
        </p>
      ) : (
        <>
          <p className="figure mt-1 text-[clamp(2.5rem,10vw,4rem)] leading-[1.05] text-violet-deep">
            {formatAmountShort(amount)}
          </p>
          <p className="reading mt-3">{receipt.moneyImpact.summary}</p>
        </>
      )}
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
          // Only the step the record supports is marked. An approval can
          // come from a signature with no vote, so earlier steps are never
          // shown as done.
          const current = index === step
          const label =
            index === 2 && step === 2 ? STATUS_LABELS[receipt.status] : name
          return (
            <li
              aria-current={current ? 'step' : undefined}
              className="relative flex flex-1 flex-col items-center text-center"
              key={name}
            >
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className="absolute top-[7px] right-1/2 h-0.5 w-full bg-line"
                />
              ) : null}
              <span
                aria-hidden="true"
                className={`relative z-10 size-4 rounded-full border-2 ${current ? 'border-violet bg-violet ring-4 ring-violet-tint' : 'border-line-strong bg-canvas'}`}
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
    <Section className="mt-12" title="Part of">
      <ul className="grid gap-3">
        {linked.map((tracker) => (
          <li key={tracker._id}>
            <Link
              className="card card-link flex items-center gap-4 p-3 pr-5"
              params={{ slug: tracker.slug }}
              to="/tracker/$slug"
            >
              <TrackerArt
                category={tracker.category}
                className="w-24 flex-none rounded-[10px]"
                slug={tracker.slug}
              />
              <span className="text-[17px] leading-snug font-[650] tracking-[-0.01em]">
                {tracker.title}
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
