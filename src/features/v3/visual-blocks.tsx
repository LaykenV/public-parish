import { useId, useState } from 'react'

import { ExternalLink } from '../../components/external-link'
import { Icon } from '../../components/icon'
import { formatCalendarDay, isCalendarDay } from '../../lib/chicago-day'
import { PLACE_LABELS } from '../../lib/labels'
import { hostnameOf } from '../../lib/safe-url'
import { useChicagoDay } from '../../lib/use-chicago-day'
import type {
  V3Citation,
  V3MoneyPhase,
  V3VisualBlock,
} from './v3-types'
import {
  DOC_KIND_LABELS,
  MONEY_PHASE_LABELS,
  formatCentralTimestamp,
  formatIsoDay,
  formatVideoTimestamp,
} from './v3-types'

type MoneyBreakdownData = Extract<V3VisualBlock, { kind: 'money_breakdown' }>
type BeforeAfterData = Extract<V3VisualBlock, { kind: 'before_after' }>
type VoteBreakdownData = Extract<V3VisualBlock, { kind: 'vote_breakdown' }>
type DecisionTimelineData = Extract<
  V3VisualBlock,
  { kind: 'decision_timeline' }
>
type ActionWindowData = Extract<V3VisualBlock, { kind: 'action_window' }>
type ImpactMapData = Extract<V3VisualBlock, { kind: 'impact_map' }>
type MissingRecordData = Extract<V3VisualBlock, { kind: 'missing_record' }>

type CitationMap = ReadonlyMap<string, V3Citation>

function buildCitationMap(citations: ReadonlyArray<V3Citation>): CitationMap {
  const map = new Map<string, V3Citation>()
  for (const citation of citations) {
    map.set(citation.id, citation)
  }
  return map
}

const PHASE_TONES: Record<V3MoneyPhase, string> = {
  budgeted: 'bg-surface text-ink-soft',
  proposed: 'bg-amber-tint text-amber',
  awarded: 'bg-violet-tint text-violet-deep',
  paid: 'bg-verified-tint text-verified',
  tax_break: 'bg-violet-tint text-violet-deep',
  estimated: 'bg-surface text-ink-soft',
}

const VOTE_OUTCOME_LABELS: Record<
  VoteBreakdownData['outcome'],
  { label: string; className: string }
> = {
  passed: {
    label: 'Passed',
    className: 'bg-verified-tint text-verified',
  },
  failed: {
    label: 'Failed',
    className: 'bg-alert-tint text-alert',
  },
  deferred: {
    label: 'Deferred',
    className: 'bg-amber-tint text-amber',
  },
  withdrawn: {
    label: 'Withdrawn',
    className: 'bg-surface text-ink-soft',
  },
  no_action: {
    label: 'No action taken',
    className: 'bg-surface text-ink-soft',
  },
}

const ROLL_CALL_LABELS: Record<
  NonNullable<VoteBreakdownData['rollCall']>[number]['vote'],
  { label: string; className: string }
> = {
  yes: { label: 'Yes', className: 'bg-verified-tint text-verified' },
  no: { label: 'No', className: 'bg-alert-tint text-alert' },
  abstain: { label: 'Abstain', className: 'bg-amber-tint text-amber' },
  absent: { label: 'Absent', className: 'bg-surface text-ink-soft' },
}

const TIMELINE_STEP_STYLES: Record<
  DecisionTimelineData['steps'][number]['status'],
  { dot: string; badge: string; label: string }
> = {
  completed: {
    dot: 'bg-verified border-verified',
    badge: 'bg-verified-tint text-verified',
    label: 'Done',
  },
  current: {
    dot: 'bg-violet border-violet',
    badge: 'bg-violet-tint text-violet-deep',
    label: 'Current',
  },
  upcoming: {
    dot: 'bg-canvas border-amber',
    badge: 'bg-amber-tint text-amber',
    label: 'Upcoming',
  },
  missing: {
    dot: 'bg-alert-tint border-alert',
    badge: 'bg-alert-tint text-alert',
    label: 'Record missing',
  },
}

export function CitationPill({
  citationId,
  citation,
  active = false,
  controlsId,
  onSelect,
}: {
  citationId: string
  citation?: V3Citation
  active?: boolean
  controlsId?: string
  onSelect?: (citationId: string) => void
}) {
  const label = citation?.locator.trim() || 'Source'
  const isVideo = citation?.docKind === 'video_transcript'
  const pillText = isVideo ? `Video · ${label}` : label

  if (onSelect) {
    return (
      <button
        aria-controls={controlsId}
        aria-expanded={active}
        className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] font-[600] transition-colors ${
          active
            ? 'border-violet bg-violet text-on-violet'
            : 'border-violet-line bg-violet-tint text-violet-deep hover:border-violet'
        }`}
        data-citation-id={citationId}
        onClick={() => onSelect(citationId)}
        type="button"
      >
        <Icon name="file" />
        <span>{pillText}</span>
      </button>
    )
  }

  if (citation?.url) {
    return (
      <ExternalLink
        className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-violet-line bg-violet-tint px-2.5 py-1 text-[13px] font-[600] text-violet-deep no-underline hover:border-violet"
        href={citation.url}
      >
        <Icon name="file" />
        <span>{pillText}</span>
        <Icon name="arrow" />
      </ExternalLink>
    )
  }

  return (
    <span className="chip" data-citation-id={citationId}>
      {pillText}
    </span>
  )
}

export function CitationCard({
  citation,
  highlighted = false,
}: {
  citation: V3Citation
  highlighted?: boolean
}) {
  const isVideo = citation.docKind === 'video_transcript'
  const docLabel = DOC_KIND_LABELS[citation.docKind]
  const timestamp =
    citation.timestampSec !== undefined
      ? formatVideoTimestamp(citation.timestampSec)
      : null
  const host = hostnameOf(citation.url)

  return (
    <figure
      className={`rounded-[12px] border p-4 transition-colors [overflow-wrap:anywhere] ${
        highlighted
          ? 'border-violet bg-violet-tint/60'
          : 'border-line bg-canvas'
      }`}
      data-citation-card={citation.id}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span
          className={`chip ${
            isVideo
              ? 'bg-amber-tint text-amber'
              : citation.docKind === 'minutes'
                ? 'bg-verified-tint text-verified'
                : ''
          }`}
        >
          {docLabel}
        </span>
        {citation.locator ? (
          <span className="text-[13px] font-[600] text-ink-soft">
            {citation.locator}
          </span>
        ) : null}
        {timestamp ? (
          <span className="text-[13px] text-ink-soft">at {timestamp}</span>
        ) : null}
      </div>
      <blockquote className="font-serif text-[17px] leading-[1.55] text-ink">
        “{citation.quote}”
      </blockquote>
      <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[14px]">
        <ExternalLink
          className="inline-flex min-h-9 items-center gap-1.5 font-[600] text-violet"
          href={citation.url}
        >
          <span>
            Open official document{host ? ` (${host})` : ''}
          </span>
          <Icon name="arrow" />
        </ExternalLink>
      </figcaption>
    </figure>
  )
}

export function CitationTray({
  citations,
  activeCitationId,
  onClear,
  onSelect,
  trayId,
  defaultOpen = false,
}: {
  citations: ReadonlyArray<V3Citation>
  activeCitationId?: string | null
  onClear?: () => void
  onSelect?: (citationId: string) => void
  trayId?: string
  defaultOpen?: boolean
}) {
  const [expanded, setExpanded] = useState(defaultOpen)
  if (citations.length === 0) return null

  const activeCitation = activeCitationId
    ? citations.find((c) => c.id === activeCitationId)
    : undefined

  return (
    <section
      aria-label="Official citations and verbatim quotes"
      className="mt-5 rounded-[14px] border border-line bg-surface/65 p-4"
      id={trayId}
    >
      {activeCitation ? (
        <div className="mb-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="eyebrow">Selected source quote</p>
            {onClear ? (
              <button
                className="link-quiet min-h-8 text-[14px]"
                onClick={onClear}
                type="button"
              >
                Close quote
              </button>
            ) : null}
          </div>
          <CitationCard citation={activeCitation} highlighted />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          aria-expanded={expanded}
          className="paper-link min-h-10"
          onClick={() => setExpanded((prev) => !prev)}
          type="button"
        >
          <span>
            {expanded
              ? 'Hide all official quotes'
              : `See all ${citations.length} official ${citations.length === 1 ? 'quote' : 'quotes'}`}
          </span>
          <Icon name="down" />
        </button>
      </div>

      {expanded ? (
        <div className="mt-3 grid gap-3">
          {citations.map((citation) => (
            <div key={citation.id}>
              <CitationCard
                citation={citation}
                highlighted={citation.id === activeCitationId}
              />
              {onSelect && citation.id !== activeCitationId ? (
                <button
                  className="sr-only"
                  onClick={() => onSelect(citation.id)}
                  type="button"
                >
                  Focus quote {citation.locator}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

export function MoneyBreakdownBlock({
  block,
  citations = [],
  activeCitationId,
  trayId,
  onSelectCitation,
}: {
  block: MoneyBreakdownData
  citations?: ReadonlyArray<V3Citation>
  activeCitationId?: string | null
  trayId?: string
  onSelectCitation?: (citationId: string) => void
}) {
  const citationMap = buildCitationMap(citations)
  const maxAmount = Math.max(
    ...block.items.map((item) => Math.abs(item.amountUsd)),
    1,
  )

  return (
    <section className="card p-5" data-visual-block="money_breakdown">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[19px] font-[700] tracking-[-0.02em] text-ink">
          {block.title}
        </h3>
        <span className="eyebrow">Dollar breakdown</span>
      </div>

      <ul className="mt-4 grid gap-4">
        {block.items.map((item, idx) => {
          const widthPct = Math.max(
            6,
            Math.min(100, Math.round((Math.abs(item.amountUsd) / maxAmount) * 100)),
          )
          const citation = citationMap.get(item.citationId)
          return (
            <li
              className="border-t border-line pt-3 first:border-t-0 first:pt-0"
              key={`${item.label}-${item.citationId}-${idx}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[16px] font-[600] text-ink">
                    {item.label}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <span className={`chip ${PHASE_TONES[item.phase]}`}>
                      {MONEY_PHASE_LABELS[item.phase]}
                    </span>
                    <CitationPill
                      active={activeCitationId === item.citationId}
                      citation={citation}
                      citationId={item.citationId}
                      controlsId={trayId}
                      onSelect={onSelectCitation}
                    />
                  </div>
                </div>
                <p className="money shrink-0">{item.amountDisplay}</p>
              </div>
              <div
                aria-hidden="true"
                className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-surface"
              >
                <div
                  className="h-full rounded-full bg-violet"
                  style={{ width: `${widthPct}%` }}
                />
              </div>
            </li>
          )
        })}
      </ul>

      {block.note ? (
        <p className="mt-4 text-[14.5px] leading-[1.5] text-ink-soft">
          {block.note}
        </p>
      ) : null}
    </section>
  )
}

export function BeforeAfterBlock({
  block,
  citations = [],
  activeCitationId,
  trayId,
  onSelectCitation,
}: {
  block: BeforeAfterData
  citations?: ReadonlyArray<V3Citation>
  activeCitationId?: string | null
  trayId?: string
  onSelectCitation?: (citationId: string) => void
}) {
  const citation = buildCitationMap(citations).get(block.citationId)

  return (
    <section className="card p-5" data-visual-block="before_after">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="eyebrow">
            {block.metricLabel}
            {block.unit ? ` (${block.unit})` : ''}
          </p>
          <h3 className="mt-0.5 text-[19px] font-[700] tracking-[-0.02em] text-ink">
            {block.title}
          </h3>
        </div>
        {block.deltaDisplay ? (
          <span className="money">{block.deltaDisplay}</span>
        ) : null}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-[12px] border border-line bg-surface/60 p-4">
          <p className="eyebrow">Before</p>
          <p className="figure mt-1 text-[24px] leading-tight text-ink">
            {block.beforeDisplay}
          </p>
        </div>
        <div className="rounded-[12px] border border-violet-line bg-violet-tint/55 p-4">
          <p className="eyebrow text-violet-deep">After</p>
          <p className="figure mt-1 text-[24px] leading-tight text-violet-deep">
            {block.afterDisplay}
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <CitationPill
          active={activeCitationId === block.citationId}
          citation={citation}
          citationId={block.citationId}
          controlsId={trayId}
          onSelect={onSelectCitation}
        />
      </div>
    </section>
  )
}

export function VoteBreakdownBlock({
  block,
  citations = [],
  activeCitationId,
  trayId,
  onSelectCitation,
}: {
  block: VoteBreakdownData
  citations?: ReadonlyArray<V3Citation>
  activeCitationId?: string | null
  trayId?: string
  onSelectCitation?: (citationId: string) => void
}) {
  const citation = buildCitationMap(citations).get(block.citationId)
  const outcomeMeta = VOTE_OUTCOME_LABELS[block.outcome]

  const segments = [
    {
      key: 'yes',
      label: 'Yes',
      count: block.yes ?? 0,
      barClass: 'bg-verified',
      textClass: 'text-verified',
    },
    {
      key: 'no',
      label: 'No',
      count: block.no ?? 0,
      barClass: 'bg-alert',
      textClass: 'text-alert',
    },
    {
      key: 'abstain',
      label: 'Abstain',
      count: block.abstain ?? 0,
      barClass: 'bg-amber',
      textClass: 'text-amber',
    },
    {
      key: 'absent',
      label: 'Absent',
      count: block.absent ?? 0,
      barClass: 'bg-line-strong',
      textClass: 'text-ink-soft',
    },
  ].filter((segment) => segment.count > 0)

  const totalVotes = segments.reduce((sum, segment) => sum + segment.count, 0)

  return (
    <section className="card p-5" data-visual-block="vote_breakdown">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`chip font-[650] ${outcomeMeta.className}`}>
            {outcomeMeta.label}
          </span>
          <span className="eyebrow">Recorded vote</span>
        </div>
        <CitationPill
          active={activeCitationId === block.citationId}
          citation={citation}
          citationId={block.citationId}
          controlsId={trayId}
          onSelect={onSelectCitation}
        />
      </div>

      <p className="reading mt-3 font-[600] text-ink">{block.summary}</p>

      {totalVotes > 0 ? (
        <div className="mt-4">
          <div
            aria-label={`Vote tally: ${segments.map((s) => `${s.label} ${s.count}`).join(', ')}`}
            className="flex h-3 w-full overflow-hidden rounded-full bg-surface"
            role="img"
          >
            {segments.map((segment) => (
              <div
                className={segment.barClass}
                key={segment.key}
                style={{ width: `${(segment.count / totalVotes) * 100}%` }}
              />
            ))}
          </div>
          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-[14.5px]">
            {segments.map((segment) => (
              <div className="flex items-baseline gap-1.5" key={segment.key}>
                <dt className="text-ink-soft">{segment.label}</dt>
                <dd className={`figure ${segment.textClass}`}>
                  {segment.count}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {block.rollCall && block.rollCall.length > 0 ? (
        <details className="mt-4 border-t border-line pt-3">
          <summary className="paper-link min-h-10">
            See how each member voted ({block.rollCall.length})
            <Icon name="down" />
          </summary>
          <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {block.rollCall.map((entry, idx) => {
              const voteStyle = ROLL_CALL_LABELS[entry.vote]
              return (
                <li
                  className="flex items-center justify-between gap-2 rounded-[10px] border border-line bg-surface/50 px-3 py-2 text-[14.5px]"
                  key={`${entry.member}-${idx}`}
                >
                  <span className="font-[550] text-ink">{entry.member}</span>
                  <span className={`chip ${voteStyle.className}`}>
                    {voteStyle.label}
                  </span>
                </li>
              )
            })}
          </ul>
        </details>
      ) : null}
    </section>
  )
}

export function DecisionTimelineBlock({
  block,
  citations = [],
  activeCitationId,
  trayId,
  onSelectCitation,
}: {
  block: DecisionTimelineData
  citations?: ReadonlyArray<V3Citation>
  activeCitationId?: string | null
  trayId?: string
  onSelectCitation?: (citationId: string) => void
}) {
  const citationMap = buildCitationMap(citations)

  return (
    <section className="card p-5" data-visual-block="decision_timeline">
      <h3 className="text-[19px] font-[700] tracking-[-0.02em] text-ink">
        Decision steps
      </h3>

      <ol className="mt-4 space-y-4">
        {block.steps.map((step, idx) => {
          const style = TIMELINE_STEP_STYLES[step.status]
          const formattedDate = formatIsoDay(step.date)
          const citation = step.citationId
            ? citationMap.get(step.citationId)
            : undefined
          return (
            <li
              className="relative border-l-2 border-line pl-5 pb-1 last:border-l-transparent"
              key={`${step.label}-${idx}`}
            >
              <span
                aria-hidden="true"
                className={`absolute top-1.5 -left-[7px] h-3 w-3 rounded-full border-2 ${style.dot}`}
              />
              <div className="flex flex-wrap items-center gap-2">
                <span className={`chip ${style.badge}`}>{style.label}</span>
                {formattedDate ? (
                  <span className="text-[14px] font-[550] text-ink-soft">
                    {formattedDate}
                  </span>
                ) : null}
              </div>
              <p className="mt-1.5 text-[16px] font-[600] text-ink">
                {step.label}
              </p>
              {step.citationId ? (
                <div className="mt-2">
                  <CitationPill
                    active={activeCitationId === step.citationId}
                    citation={citation}
                    citationId={step.citationId}
                    controlsId={trayId}
                    onSelect={onSelectCitation}
                  />
                </div>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function ActionWindowBlock({
  block,
  today,
  citations = [],
  activeCitationId,
  trayId,
  onSelectCitation,
}: {
  block: ActionWindowData
  today?: string
  citations?: ReadonlyArray<V3Citation>
  activeCitationId?: string | null
  trayId?: string
  onSelectCitation?: (citationId: string) => void
}) {
  const liveToday = useChicagoDay()
  const effectiveToday = today ?? liveToday
  const citation = buildCitationMap(citations).get(block.citationId)
  const validDay = isCalendarDay(block.deadlineDay)
  const isActive = validDay && block.deadlineDay >= effectiveToday
  const formattedDate = validDay
    ? formatCalendarDay(block.deadlineDay)
    : block.deadlineDay

  if (!isActive) {
    return (
      <section
        className="card border-line bg-surface/65 p-5"
        data-action-window-state="past"
        data-visual-block="action_window"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="chip bg-canvas text-ink-soft">
            Meeting date passed · Checking for the official result
          </span>
          <CitationPill
            active={activeCitationId === block.citationId}
            citation={citation}
            citationId={block.citationId}
            controlsId={trayId}
            onSelect={onSelectCitation}
          />
        </div>
        <p className="mt-3 text-[15.5px] text-ink-soft">
          Originally scheduled for {formattedDate}
          {block.timeDisplay ? ` · ${block.timeDisplay}` : ''}. Public comment
          or meeting window has closed.
        </p>
      </section>
    )
  }

  return (
    <section
      className="card border-amber/35 bg-amber-tint/55 p-5"
      data-action-window-state="active"
      data-visual-block="action_window"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="chip bg-amber-tint font-[650] text-amber">
          Action ahead · {formattedDate}
          {block.timeDisplay ? ` · ${block.timeDisplay}` : ''}
        </span>
        <CitationPill
          active={activeCitationId === block.citationId}
          citation={citation}
          citationId={block.citationId}
          controlsId={trayId}
          onSelect={onSelectCitation}
        />
      </div>

      <h3 className="mt-3 text-[19px] font-[700] tracking-[-0.02em] text-ink">
        {block.actionLabel}
      </h3>

      {block.location ? (
        <p className="mt-2 flex items-start gap-2 text-[15px] font-[550] text-ink">
          <Icon name="pin" />
          <span>{block.location}</span>
        </p>
      ) : null}

      <p className="reading mt-2 text-ink">{block.howToParticipate}</p>
    </section>
  )
}

export function ImpactMapBlock({
  block,
  citations = [],
  activeCitationId,
  trayId,
  onSelectCitation,
}: {
  block: ImpactMapData
  citations?: ReadonlyArray<V3Citation>
  activeCitationId?: string | null
  trayId?: string
  onSelectCitation?: (citationId: string) => void
}) {
  const citation = buildCitationMap(citations).get(block.citationId)

  return (
    <section className="card p-5" data-visual-block="impact_map">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="eyebrow">Documented areas affected</p>
          <h3 className="mt-0.5 text-[19px] font-[700] tracking-[-0.02em] text-ink">
            {block.title}
          </h3>
        </div>
        <CitationPill
          active={activeCitationId === block.citationId}
          citation={citation}
          citationId={block.citationId}
          controlsId={trayId}
          onSelect={onSelectCitation}
        />
      </div>

      <ul className="mt-4 grid gap-2.5 sm:grid-cols-2">
        {block.areas.map((area, idx) => (
          <li
            className="rounded-[12px] border border-line bg-surface/55 p-3.5"
            key={`${area.label}-${idx}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[15.5px] font-[650] text-ink">
                {area.label}
              </span>
              {area.jurisdictionSlug ? (
                <span className="chip">
                  {PLACE_LABELS[area.jurisdictionSlug]}
                </span>
              ) : null}
            </div>
            {area.detail ? (
              <p className="mt-1.5 text-[14.5px] leading-[1.45] text-ink-soft">
                {area.detail}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function MissingRecordBlock({ block }: { block: MissingRecordData }) {
  const nextCheck = formatIsoDay(block.nextCheckDay)

  return (
    <section
      className="card border-alert/35 bg-alert-tint/45 p-5"
      data-visual-block="missing_record"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="chip bg-alert-tint font-[650] text-alert">
          Official record missing
        </span>
        {block.publicRecordsDraftReady ? (
          <span className="chip bg-violet-tint font-[600] text-violet-deep">
            Public records request draft prepared
          </span>
        ) : null}
      </div>

      <h3 className="mt-3 text-[19px] font-[700] tracking-[-0.02em] text-ink">
        Expected record: {block.expectedRecord}
      </h3>

      {nextCheck ? (
        <p className="mt-2 text-[15px] text-ink-soft">
          Next automatic check scheduled for{' '}
          <strong className="font-[650] text-ink">{nextCheck}</strong>.
        </p>
      ) : null}

      <div className="mt-4 border-t border-line pt-3">
        <p className="eyebrow">Sources checked</p>
        {block.checkedSources.length === 0 ? (
          <p className="mt-2 text-[14.5px] text-ink-soft">
            No checked source entries logged yet.
          </p>
        ) : (
          <ul className="mt-2 space-y-2.5">
            {block.checkedSources.map((source, idx) => (
              <li
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[14.5px]"
                key={`${source.name}-${source.checkedAt}-${idx}`}
              >
                <span className="font-[600] text-ink">
                  {source.url ? (
                    <ExternalLink
                      className="inline-flex items-center gap-1 text-violet"
                      href={source.url}
                    >
                      <span>{source.name}</span>
                      <Icon name="arrow" />
                    </ExternalLink>
                  ) : (
                    source.name
                  )}
                </span>
                <span className="text-[13.5px] text-ink-soft">
                  Checked {formatCentralTimestamp(source.checkedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

export function VisualBlock({
  block,
  citations = [],
  today,
  activeCitationId,
  trayId,
  onSelectCitation,
}: {
  block: V3VisualBlock
  citations?: ReadonlyArray<V3Citation>
  today?: string
  activeCitationId?: string | null
  trayId?: string
  onSelectCitation?: (citationId: string) => void
}) {
  switch (block.kind) {
    case 'money_breakdown':
      return (
        <MoneyBreakdownBlock
          activeCitationId={activeCitationId}
          block={block}
          citations={citations}
          onSelectCitation={onSelectCitation}
          trayId={trayId}
        />
      )
    case 'before_after':
      return (
        <BeforeAfterBlock
          activeCitationId={activeCitationId}
          block={block}
          citations={citations}
          onSelectCitation={onSelectCitation}
          trayId={trayId}
        />
      )
    case 'vote_breakdown':
      return (
        <VoteBreakdownBlock
          activeCitationId={activeCitationId}
          block={block}
          citations={citations}
          onSelectCitation={onSelectCitation}
          trayId={trayId}
        />
      )
    case 'decision_timeline':
      return (
        <DecisionTimelineBlock
          activeCitationId={activeCitationId}
          block={block}
          citations={citations}
          onSelectCitation={onSelectCitation}
          trayId={trayId}
        />
      )
    case 'action_window':
      return (
        <ActionWindowBlock
          activeCitationId={activeCitationId}
          block={block}
          citations={citations}
          onSelectCitation={onSelectCitation}
          today={today}
          trayId={trayId}
        />
      )
    case 'impact_map':
      return (
        <ImpactMapBlock
          activeCitationId={activeCitationId}
          block={block}
          citations={citations}
          onSelectCitation={onSelectCitation}
          trayId={trayId}
        />
      )
    case 'missing_record':
      return <MissingRecordBlock block={block} />
  }
}

export function VisualBlockList({
  blocks,
  citations,
  today,
  initialCitationId = null,
}: {
  blocks: ReadonlyArray<V3VisualBlock>
  citations: ReadonlyArray<V3Citation>
  today?: string
  initialCitationId?: string | null
}) {
  const trayId = useId()
  const [activeCitationId, setActiveCitationId] = useState<string | null>(
    initialCitationId,
  )

  const handleSelect = (citationId: string) => {
    setActiveCitationId((current) =>
      current === citationId ? null : citationId,
    )
  }

  if (blocks.length === 0 && citations.length === 0) return null

  return (
    <div className="space-y-4">
      {blocks.map((block, idx) => (
        <VisualBlock
          activeCitationId={activeCitationId}
          block={block}
          citations={citations}
          key={`${block.kind}-${idx}`}
          onSelectCitation={handleSelect}
          today={today}
          trayId={trayId}
        />
      ))}
      <CitationTray
        activeCitationId={activeCitationId}
        citations={citations}
        onClear={() => setActiveCitationId(null)}
        onSelect={handleSelect}
        trayId={trayId}
      />
    </div>
  )
}
