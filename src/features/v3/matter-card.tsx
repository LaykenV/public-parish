import { Link } from '@tanstack/react-router'

import { Icon } from '../../components/icon'
import { formatCalendarDay, isCalendarDay } from '../../lib/chicago-day'
import { splitHeadline } from '../../lib/format'
import { CATEGORY_LABELS, PLACE_LABELS } from '../../lib/labels'
import { useChicagoDay } from '../../lib/use-chicago-day'
import type {
  V3MatterState,
  V3MatterSummary,
  V3SourceBasis,
  V3VisualBlock,
} from './v3-types'
import {
  MONEY_PHASE_LABELS,
  formatAnchor,
  formatBodySlug,
  formatIsoDay,
} from './v3-types'

export type MatterStatusDisplay = {
  label: string
  className: string
  effectiveState: V3MatterState
}

export function getMatterStatusDisplay({
  state,
  scheduledDay,
  today,
}: {
  state: V3MatterState
  scheduledDay?: string
  today: string
}): MatterStatusDisplay {
  if (state === 'upcoming') {
    const validScheduled = isCalendarDay(scheduledDay)
    if (validScheduled && scheduledDay < today) {
      return {
        label: 'Waiting on official record',
        className: 'bg-surface text-ink-soft',
        effectiveState: 'awaiting_record',
      }
    }
    return {
      label: validScheduled
        ? `Action ahead · Weigh in by ${formatCalendarDay(scheduledDay)}`
        : 'Action ahead',
      className: 'bg-amber-tint font-[650] text-amber',
      effectiveState: 'upcoming',
    }
  }

  switch (state) {
    case 'outcome_verified':
      return {
        label: 'Decided',
        className: 'bg-verified-tint font-[650] text-verified',
        effectiveState: 'outcome_verified',
      }
    case 'deferred':
      return {
        label: 'Deferred',
        className: 'bg-amber-tint font-[600] text-amber',
        effectiveState: 'deferred',
      }
    case 'withdrawn':
      return {
        label: 'Withdrawn',
        className: 'bg-surface text-ink-soft',
        effectiveState: 'withdrawn',
      }
    case 'in_committee':
      return {
        label: 'In committee · No vote date set',
        className: 'bg-surface text-ink-soft',
        effectiveState: 'in_committee',
      }
    case 'awaiting_record':
      return {
        label: 'Waiting on official record',
        className: 'bg-surface text-ink-soft',
        effectiveState: 'awaiting_record',
      }
    case 'record_missing':
      return {
        label: 'Official record missing',
        className: 'bg-alert-tint font-[650] text-alert',
        effectiveState: 'record_missing',
      }
  }
}

export function MatterStatusBadge({
  state,
  sourceBasis,
  scheduledDay,
  today,
}: {
  state: V3MatterState
  sourceBasis: V3SourceBasis
  scheduledDay?: string
  today?: string
}) {
  const liveToday = useChicagoDay()
  const effectiveToday = today ?? liveToday
  const status = getMatterStatusDisplay({
    state,
    scheduledDay,
    today: effectiveToday,
  })

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className={`chip ${status.className}`}
        data-matter-state={status.effectiveState}
      >
        {status.label}
      </span>
      {sourceBasis === 'meeting_video' ? (
        <span
          className="chip bg-amber-tint text-amber"
          data-source-basis="meeting_video"
        >
          From meeting video · official minutes pending
        </span>
      ) : null}
    </div>
  )
}

function HighlightedHeadline({ text }: { text: string }) {
  return (
    <>
      {splitHeadline(text).map((part, idx) =>
        idx % 2 === 1 ? (
          <span className="text-violet" key={idx}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  )
}

function CompactBlockPreview({
  block,
  today,
}: {
  block: V3VisualBlock
  today: string
}) {
  switch (block.kind) {
    case 'money_breakdown': {
      const top = block.items.at(0)
      if (!top) return null
      return (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] border border-line bg-surface/55 px-3.5 py-2.5 text-[14.5px]">
          <span className="money">{top.amountDisplay}</span>
          <span className="font-[600] text-ink">{top.label}</span>
          <span className="chip">{MONEY_PHASE_LABELS[top.phase]}</span>
          {block.items.length > 1 ? (
            <span className="text-[13.5px] text-ink-soft">
              +{block.items.length - 1} more
            </span>
          ) : null}
        </div>
      )
    }
    case 'before_after':
      return (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] border border-line bg-surface/55 px-3.5 py-2.5 text-[14.5px]">
          <span className="text-ink-soft">{block.metricLabel}:</span>
          <span className="font-[600] text-ink">
            {block.beforeDisplay} → {block.afterDisplay}
          </span>
          {block.deltaDisplay ? (
            <span className="money">{block.deltaDisplay}</span>
          ) : null}
        </div>
      )
    case 'vote_breakdown': {
      const tally =
        block.yes !== undefined && block.no !== undefined
          ? `${block.yes}–${block.no}`
          : null
      return (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] border border-line bg-surface/55 px-3.5 py-2.5 text-[14.5px]">
          {tally ? (
            <span className="chip bg-verified-tint font-[650] text-verified">
              Vote {tally}
            </span>
          ) : null}
          <span className="text-ink">{block.summary}</span>
        </div>
      )
    }
    case 'action_window': {
      const active =
        isCalendarDay(block.deadlineDay) && block.deadlineDay >= today
      const dateLabel = formatIsoDay(block.deadlineDay)
      return (
        <div
          className={`mt-3 flex flex-wrap items-center gap-2 rounded-[12px] border px-3.5 py-2.5 text-[14.5px] ${
            active
              ? 'border-amber/35 bg-amber-tint/55 text-ink'
              : 'border-line bg-surface/55 text-ink-soft'
          }`}
        >
          {active ? (
            <>
              <span className="font-[650] text-amber">{block.actionLabel}</span>
              {dateLabel ? <span>· {dateLabel}</span> : null}
              {block.timeDisplay ? <span>· {block.timeDisplay}</span> : null}
            </>
          ) : (
            <span>Meeting date passed · Checking for the official result</span>
          )}
        </div>
      )
    }
    case 'impact_map':
      return (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[13.5px]">
          <span className="text-ink-soft">Areas:</span>
          {block.areas.slice(0, 3).map((area, idx) => (
            <span className="chip max-w-full whitespace-normal [overflow-wrap:anywhere]" key={`${area.label}-${idx}`}>
              {area.label}
            </span>
          ))}
          {block.areas.length > 3 ? (
            <span className="text-ink-soft">+{block.areas.length - 3} more</span>
          ) : null}
        </div>
      )
    case 'missing_record':
      return (
        <div className="mt-3 rounded-[12px] border border-alert/30 bg-alert-tint/45 px-3.5 py-2.5 text-[14.5px] text-ink">
          Expected record: <strong>{block.expectedRecord}</strong> (
          {block.checkedSources.length}{' '}
          {block.checkedSources.length === 1 ? 'source' : 'sources'} checked)
        </div>
      )
    case 'decision_timeline': {
      const current =
        block.steps.find((step) => step.status === 'current') ??
        block.steps.at(-1)
      if (!current) return null
      return (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[14.5px] text-ink-soft">
          <span className="font-[600] text-ink">{current.label}</span>
          {current.date ? <span>· {formatIsoDay(current.date)}</span> : null}
        </div>
      )
    }
  }
}

export function MatterCard({
  matter,
  bodyName,
  previewBlock,
  today,
}: {
  matter: V3MatterSummary
  bodyName?: string
  previewBlock?: V3VisualBlock
  today?: string
}) {
  const liveToday = useChicagoDay()
  const effectiveToday = today ?? liveToday
  const place = PLACE_LABELS[matter.jurisdictionSlug]
  const body = bodyName ?? formatBodySlug(matter.bodySlug)
  const officialDate = formatIsoDay(matter.latestEventDay)
  const anchor = formatAnchor(matter.anchorType, matter.anchorValue)

  return (
    <article className="receipt-row" data-matter-slug={matter.slug}>
      <MatterStatusBadge
        scheduledDay={matter.scheduledDay}
        sourceBasis={matter.sourceBasis}
        state={matter.state}
        today={effectiveToday}
      />

      <p className="receipt-stamp mt-2">
        {place} <span>·</span> {body}
        {officialDate ? (
          <>
            {' '}
            <span>·</span> {officialDate}
          </>
        ) : null}
        {anchor ? (
          <>
            {' '}
            <span>·</span> {anchor}
          </>
        ) : null}
      </p>

      <h3>
        <Link params={{ slug: matter.slug }} to="/matter/$slug">
          <HighlightedHeadline text={matter.title} />
        </Link>
      </h3>

      <p className="receipt-line">{matter.plainSummary}</p>

      {previewBlock ? (
        <CompactBlockPreview block={previewBlock} today={effectiveToday} />
      ) : null}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="chip">{CATEGORY_LABELS[matter.category]}</span>
        <Link
          className="paper-link"
          params={{ slug: matter.slug }}
          to="/matter/$slug"
        >
          Read full record
          <Icon name="go" />
        </Link>
      </div>
    </article>
  )
}
