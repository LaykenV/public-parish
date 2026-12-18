import { useQuery } from 'convex/react'
import { useState } from 'react'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { Headline } from '../../components/receipt-entry'
import { formatCalendarDay } from '../../lib/chicago-day'
import { launchParishes } from '../../lib/launch-parishes'
import { PLACE_LABELS } from '../../lib/labels'
import { Quote } from '../receipt/proof'

const preview = api.pipeline.preview
type View = NonNullable<FunctionReturnType<typeof preview.detail>>
type Run = { generation: string; asOf: number }
const time = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})
const control =
  'min-h-11 min-w-0 rounded-control border border-line-strong bg-canvas px-3 text-[15px] text-ink'
function stamp(row: View['card']) {
  return [
    PLACE_LABELS[row.jurisdictionSlug],
    row.recordDate ? formatCalendarDay(row.recordDate) : 'Record date unknown',
    row.status,
  ].join(' · ')
}
function emailLabel(reason: string) {
  if (reason === 'not_live') return 'Historical or replayed evidence'
  if (reason === 'not_sender') return 'Private run'
  if (reason === 'stale_notice') return 'The date has passed'
  return reason.replaceAll('_', ' ')
}

export function RecordReview({ view }: { view: View }) {
  return (
    <article className="mt-3 border-l-2 border-violet-line pl-4 [overflow-wrap:anywhere]">
      <p className="receipt-stamp">{stamp(view.card)}</p>
      <h3 className="mt-1 text-[21px] leading-tight font-[700]">
        <Headline text={view.card.headline} />
      </h3>
      <p className="mt-1 text-[14px] text-ink-soft">
        {view.card.sourceName} · {view.item}
      </p>
      {view.card.note && (
        <p className="mt-3 font-[600] text-amber">{view.card.note}</p>
      )}
      {view.nextCheck && (
        <p className="mt-2">
          Next check for {view.nextCheck.expected.replaceAll('_', ' ')} ·{' '}
          {time.format(view.nextCheck.dueAt)}
        </p>
      )}
      {view.summary && <p className="mt-3">{view.summary}</p>}
      {!!view.bullets.length && (
        <ul className="mt-3 dot-list">
          {view.bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>
      )}
      {!!view.omittedBullets.length && (
        <p className="mt-3 text-amber text-[14px]">
          Held for evidence review · {view.omittedBullets.length}{' '}
          {view.omittedBullets.length === 1 ? 'detail' : 'details'} left out
        </p>
      )}
      {view.card.projects.length > 0 && (
        <p className="mt-2">
          Reviewed trackers · {view.card.projects.join(', ')}
        </p>
      )}
      <details className="mt-3">
        <summary className="min-h-11 cursor-pointer py-2 font-[650]">
          History and evidence
        </summary>
        <ol className="mb-3 space-y-2">
          {view.actions.map((action, i) => (
            <li key={i} className="text-[15px]">
              <span className="font-[600]">
                {action.date ? formatCalendarDay(action.date) : 'Date unknown'}{' '}
                ·{' '}
                {action.replaced
                  ? 'Replaced'
                  : action.action.replaceAll('_', ' ')}
                {action.tally ? ' · ' + action.tally : ''}
              </span>
              <p>{action.headline}</p>
            </li>
          ))}
        </ol>
        {view.citations.map((citation, i) => (
          <Quote key={i} citation={citation} />
        ))}
        <p className="text-[13px] text-ink-soft">
          {view.readerVersion} · Original SHA-256{' '}
          <code className="break-all">{view.originalDigest}</code>
        </p>
      </details>
      <details>
        <summary className="min-h-11 cursor-pointer py-2 font-[650]">
          Source text for Ask
        </summary>
        <p
          className="max-h-96 overflow-auto rounded-control bg-surface p-3 text-[14px] whitespace-pre-wrap"
          tabIndex={0}
        >
          {view.askExcerpt}
        </p>
      </details>
      {(['instant', 'weekly'] as const).map((kind) => (
        <details key={kind}>
          <summary className="min-h-11 cursor-pointer py-2 font-[650]">
            {kind === 'instant' ? 'Instant alert' : 'Monday roundup'} preview
          </summary>
          <p className="mb-2 text-[14px] text-amber">
            No delivery ·{' '}
            {emailLabel(
              kind === 'instant' ? view.mail.instantHold : view.mail.weeklyHold,
            )}
          </p>
          <p className="whitespace-pre-wrap text-[15px]">{view.mail[kind]}</p>
        </details>
      ))}
    </article>
  )
}

export function PipelinePreview({ generation, asOf }: Run) {
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Id<'pipelineDrafts'> | null>(null)
  const [parish, setParish] = useState<View['card']['jurisdictionSlug']>()
  const report = useQuery(preview.feed, { generation, asOf, search, parish })
  const view = useQuery(
    preview.detail,
    selected ? { generation, asOf, draftId: selected } : 'skip',
  )
  return (
    <div className="mt-3">
      <form
        role="search"
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setSearch(input.trim())
          setSelected(null)
        }}
      >
        <select
          className={control + ' max-w-full'}
          aria-label="Filter by parish"
          value={parish ?? ''}
          onChange={(e) => {
            const place = ['louisiana' as const, ...launchParishes].find(
              (p) => p === e.target.value,
            )
            setParish(place)
            setSelected(null)
          }}
        >
          <option value="">All places</option>
          <option value="louisiana">Statewide</option>
          {launchParishes.map((p) => (
            <option key={p} value={p}>
              {PLACE_LABELS[p]}
            </option>
          ))}
        </select>
        <input
          type="search"
          className={control + ' grow'}
          aria-label="Search verified records"
          value={input}
          maxLength={140}
          onChange={(e) => setInput(e.target.value)}
          placeholder="School, street or docket number"
        />
        <button type="submit" className="btn btn-secondary min-h-11 px-4">
          Search
        </button>
      </form>
      {report === undefined ? (
        <p className="mt-3" aria-busy="true">
          Checking verified records…
        </p>
      ) : (
        <>
          <p role="status" className="mt-3 text-[14px] text-ink-soft">
            {report.cards.length
              ? report.cards.length +
                ' verified ' +
                (report.cards.length === 1 ? 'record' : 'records')
              : 'No current verified record in this selection.'}
            {report.truncated
              ? ' Only a sample is shown. Try a more specific search.'
              : ''}
            {report.held > 0
              ? ' ' +
                report.held +
                ' omitted after checking the latest evidence.'
              : ''}
          </p>
          {report.cards.map((row) => (
            <div key={row.draftId} className="border-b border-line pb-3">
              <button
                type="button"
                className="w-full cursor-pointer py-3 text-left hover:text-violet"
                aria-expanded={selected === row.draftId}
                onClick={() =>
                  setSelected(selected === row.draftId ? null : row.draftId)
                }
              >
                <span className="block text-[14px] text-ink-soft">
                  {stamp(row)}
                </span>
                <span className="mt-1 block font-[650]">{row.headline}</span>
                {row.localReason && (
                  <span className="block text-[14px]">{row.localReason}</span>
                )}
              </button>
              {selected === row.draftId &&
                (view === undefined ? (
                  <p aria-busy="true">Checking the source…</p>
                ) : view === null ? (
                  <p>The record changed. Open its latest review.</p>
                ) : (
                  <>
                    {row.localProof?.map((c, i) => (
                      <Quote key={i} citation={c} />
                    ))}
                    <RecordReview view={view} />
                  </>
                ))}
            </div>
          ))}
        </>
      )}
    </div>
  )
}
