import type { PublicReceipt } from '../../lib/types'
import { formatAmount, formatTimestamp } from '../../lib/format'
import {
  chicagoDay,
  formatCalendarDay,
  isCalendarDay,
} from '../../lib/chicago-day'
import { useDueTime } from '../../lib/use-chicago-day'
import { PLACE_LABELS } from '../../lib/labels'
import { Quote } from './proof'

type History = NonNullable<PublicReceipt['history']>[number]
type Archive = NonNullable<PublicReceipt['archive']>
const actions: Record<History['action'], string> = {
  proposed: 'Proposed',
  scheduled: 'Scheduled',
  deferred: 'Postponed',
  withdrawn: 'Withdrawn',
  cancelled: 'Canceled',
  approved: 'Approved',
  denied: 'Denied',
  order: 'Order',
  appeal: 'Appeal',
  award: 'Award',
  contract: 'Contract',
  payment: 'Payment',
  completed: 'Completed',
  audit_finding: 'Audit finding',
  ongoing: 'In progress',
}
const waiting = {
  result: 'a result',
  notice: 'a new notice',
  order: 'a written order',
  next_action: 'the next step',
}
const dateTime = new Intl.DateTimeFormat('en-US', {
  timeStyle: 'short',
  timeZone: 'America/Chicago',
})
function field(key: string, value: string) {
  if (
    key === 'amount' &&
    /^\d+(?:\.\d+)?$/.test(value) &&
    Number.isFinite(Number(value))
  )
    return formatAmount(Number(value))
  if (key === 'date' && isCalendarDay(value)) return formatCalendarDay(value)
  if (key === 'status') return value.replaceAll('_', ' ')
  return value
}
export function ArchiveNotice({ archive }: { archive: Archive }) {
  const issue = archive.notices.some((n) => n.kind === 'correction')
  return (
    <section
      className="my-5 border-l-2 border-amber bg-surface py-3 pr-3 pl-4 [overflow-wrap:anywhere]"
      aria-labelledby="archive-notice"
    >
      <h2 id="archive-notice" className="title-section">
        {issue
          ? 'Correction'
          : archive.notices.length
            ? 'Record update'
            : 'From the archive'}
      </h2>
      <p className="mt-1 text-[15px] text-ink-soft">
        This link keeps the original record from{' '}
        {formatTimestamp(archive.publishedAt)}.
        {archive.state === 'review' || archive.state === 'revoked'
          ? ' We’re checking part of it.'
          : ''}
      </p>
      {archive.notices.map((n) => (
        <div className="mt-3" key={n.claimKey}>
          <p className="receipt-stamp">
            {n.kind === 'correction'
              ? 'Corrected'
              : n.kind === 'revoked'
                ? 'Review withdrawn'
                : 'Later update'}{' '}
            · {formatTimestamp(n.reviewedAt)}
          </p>
          <p className="reading mt-1 font-[600]">{field(n.claimKey, n.text)}</p>
          <details className="mt-1">
            <summary className="paper-link cursor-pointer">
              Original wording and evidence
            </summary>
            <p className="text-ink-soft">
              Originally reported as “{field(n.claimKey, n.previous)}”
            </p>
            <Quote citation={n.citation} />
          </details>
        </div>
      ))}
    </section>
  )
}

export function RecordStatus({
  receipt,
  today,
}: {
  receipt: PublicReceipt
  today: string
}) {
  const data = receipt.decision
  const watch = data?.nextCheck
  const clockDue = useDueTime(data?.archived ? undefined : watch?.dueAt)
  if (!data) return null
  const checked = watch?.lastCheckedAt
  const overdue =
    watch &&
    (today > chicagoDay(watch.dueAt) ||
      (today === chicagoDay(watch.dueAt) && clockDue))
  return (
    <div className="mt-3 space-y-1 text-[15px] leading-6 text-ink-soft">
      {receipt.sourceName && <p>{receipt.sourceName}</p>}
      {data.recordDayCorrection && (
        <p className="text-ink-soft">
          Date corrected on{' '}
          {formatTimestamp(data.recordDayCorrection.correctedAt)}: originally
          listed as{' '}
          {formatCalendarDay(data.recordDayCorrection.previousRecordDay)}.{' '}
          {data.recordDayCorrection.reason}
        </p>
      )}
      {data.archived && (
        <p className="font-[600] text-amber">
          Archived record · Last verified {formatTimestamp(data.updatedAt)}.
          Check the agency’s record for later changes.
        </p>
      )}
      {data.localEffects?.map((effect) => (
        <details
          key={effect.parish}
          className="group mt-2 border-l-2 border-violet-line pl-3 [overflow-wrap:anywhere]"
        >
          <summary className="paper-link cursor-pointer py-1">
            Why this appears in {PLACE_LABELS[effect.parish]}
          </summary>
          <p className="my-2">{effect.reason}</p>
          <Quote citation={effect.citation} />
          {effect.support.map((citation, i) => (
            <Quote key={i} citation={citation} />
          ))}
        </details>
      ))}
      {data.tally && (
        <p className="font-[650] text-ink">Recorded vote · {data.tally}</p>
      )}
      {!data.archived && watch && (
        <p>
          {checked ? 'Last checked ' + formatTimestamp(checked) + '. ' : ''}
          {overdue
            ? 'The check for ' + waiting[watch.expected] + ' is overdue.'
            : 'Next check for ' +
              waiting[watch.expected] +
              ' by ' +
              formatTimestamp(watch.dueAt) +
              ' at ' +
              dateTime.format(watch.dueAt) +
              ' Central.'}
        </p>
      )}
    </div>
  )
}

export function DecisionHistory({ history }: { history: History[] }) {
  if (!history.length) return null
  return (
    <section
      className="mt-8 border-t border-line pt-5"
      aria-labelledby="decision-history"
    >
      <h2 id="decision-history" className="title-section">
        How we got here
      </h2>
      <ol className="mt-4 space-y-5">
        {history.map((e) => (
          <li
            key={e.eventKey}
            className="relative border-l-2 border-violet-line pl-4 [overflow-wrap:anywhere]"
          >
            <p className="receipt-stamp">
              {e.date ? formatCalendarDay(e.date) : 'Date not listed'} ·{' '}
              {actions[e.action]}
              {e.replaced ? ' · Replaced' : ''}
              {e.change === 'correction' ? ' · Correction' : ''}
            </p>
            <p className="mt-1 font-[600]">{e.headline}</p>
            {e.tally && (
              <p className="mt-1 text-[15px] text-ink-soft">
                Recorded vote · {e.tally}
              </p>
            )}
            <details>
              <summary className="paper-link cursor-pointer">
                See the evidence
              </summary>
              {e.citations.map((c, i) => (
                <Quote key={i} citation={c} />
              ))}
            </details>
          </li>
        ))}
      </ol>
    </section>
  )
}
