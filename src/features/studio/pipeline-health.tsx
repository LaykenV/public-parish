import { PipelinePreview } from './pipeline-preview'
import { useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useState } from 'react'
import { api } from '../../../convex/_generated/api'
import { formatRelative } from '../../lib/format'
import { PLACE_LABELS } from '../../lib/labels'

const owner = api.pipeline.monitor
type Run = FunctionReturnType<typeof owner.runs>[number]
type Health = FunctionReturnType<typeof owner.health>
type Listing = Health['listings'][number]
const control =
  'min-h-11 min-w-0 rounded-control border border-line-strong bg-canvas px-3 text-[15px] text-ink'
const labels = {
  failed: 'Failed',
  partial: 'Incomplete',
  waiting: 'Awaiting first check',
  stale: 'Overdue',
  working: 'In progress',
  complete: 'Complete',
  replay: 'Last replay',
}
const priorities = {
  failed: 0,
  stale: 1,
  partial: 2,
  working: 3,
  waiting: 4,
  complete: 5,
  replay: 6,
}
const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 4,
})
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})
function count(n: number) {
  return n > 100 ? '100+' : String(n)
}
function describe(code: string) {
  const text: Record<string, string> = {
    empty_listing: 'The listing returned no records.',
    partial_listing: 'Part of the listing could not be checked.',
    incomplete_review: 'Review stopped before all items were accounted for.',
    processing_failed: 'A worker ran out of retries.',
    previous_read_incomplete:
      'The unchanged file still has an incomplete reading.',
    previous_review_pending:
      'The unchanged file still has items waiting for review.',
    previous_review_held: 'A previous review is still on hold.',
    previous_review_blocked: 'The unchanged file still has a blocked review.',
    oversized_file: 'The file exceeds the 25 MiB download limit.',
    missing_or_blocked_record:
      'The site returned a challenge or the wrong file.',
    invalid_ocr_archive: 'The transcript does not match this file.',
    lease_expired: 'The worker stopped reporting progress.',
    unsafe_location: 'The file moved outside this source’s allowed sites.',
    monitor_off: 'Scheduled checks are off.',
  }
  return text[code] ?? code.replaceAll('_', ' ')
}

function Problems({ scan }: { scan: NonNullable<Listing['scan']> }) {
  const report = useQuery(owner.holds, {
    generation: scan.generation,
    scanId: scan._id,
  })
  if (!report) return <p aria-busy="true">Checking held items…</p>
  return (
    <div className="mt-3 space-y-3">
      {report.rows.map((job) => (
        <div
          key={job.jobId}
          className="border-l-2 border-amber pl-3 text-[14px]"
        >
          <p className="font-[650]">
            {job.stage === 'discover'
              ? 'Listing'
              : job.stage === 'fetch'
                ? 'Download'
                : job.stage === 'read'
                  ? 'Reading'
                  : 'Review'}{' '}
            · {describe(job.reason)}
          </p>
          {job.url && (
            <p>
              <a
                href={job.url}
                target="_blank"
                rel="noreferrer"
                className="text-violet underline"
              >
                {job.file ?? 'Official record'}
              </a>{' '}
              {[job.item, job.locator].filter(Boolean).join(' · ')}
            </p>
          )}
          <p className="break-all text-ink-soft">
            {job.attempts} {job.attempts === 1 ? 'attempt' : 'attempts'} ·{' '}
            <code>{job.jobId}</code>
          </p>
        </div>
      ))}
      {report.more && (
        <p>The first 10 holds are shown. Check the run log for the rest.</p>
      )}
    </div>
  )
}

function Check({ row, now }: { row: Listing; now: number }) {
  const [open, setOpen] = useState(false)
  const { scan } = row
  const tone =
    row.status === 'failed'
      ? 'text-alert'
      : row.status === 'stale' || row.status === 'partial'
        ? 'text-amber'
        : row.status === 'complete'
          ? 'text-verified'
          : 'text-ink-soft'
  return (
    <details
      className="border-b border-line py-1"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="min-h-11 cursor-pointer py-2 text-[15px]">
        <span className={'font-[650] ' + tone}>{labels[row.status]}</span>{' '}
        <span className="font-[550]">{row.name}</span>
        <span className="mt-1 block pl-4 text-[14px] text-ink-soft tabular-nums">
          {row.jurisdictionSlug && PLACE_LABELS[row.jurisdictionSlug]} ·{' '}
          {row.lastCompleteAt
            ? 'Last complete check ' + formatRelative(row.lastCompleteAt, now)
            : 'No complete check'}
          {scan &&
            Boolean(scan.held || scan.failed) &&
            ' · ' + (scan.held + scan.failed) + ' stopped'}
        </span>
      </summary>
      {open && (
        <div className="pb-4 pl-4 text-[15px]">
          {row.officialUrl && (
            <a
              href={row.officialUrl}
              rel="noreferrer"
              target="_blank"
              className="text-violet underline"
            >
              Open the official listing
            </a>
          )}
          <p className="mt-1 text-ink-soft">
            Every {row.intervalMs / 3_600_000} hours · Last attempt{' '}
            {row.lastAttemptAt ? clock.format(row.lastAttemptAt) : 'pending'}
          </p>
          {row.problem && (
            <p className="mt-2 text-amber">{describe(row.problem)}</p>
          )}
          {scan && (
            <>
              <ol className="mt-3 space-y-1 border-l-2 border-violet-line pl-3 tabular-nums">
                <li>
                  {scan.found} listed · {scan.excluded} outside the window
                </li>
                <li>
                  {scan.versions} new versions · {scan.unchanged} unchanged
                </li>
                <li>
                  {scan.pages} pages or sections · {scan.items} items
                </li>
                <li>
                  {scan.verified} verified · {scan.archived} archived ·{' '}
                  {scan.pending} jobs in progress
                </li>
              </ol>
              {Boolean(scan.held || scan.failed) && <Problems scan={scan} />}
            </>
          )}
        </div>
      )}
    </details>
  )
}
export function CheckList({ health, now }: { health: Health; now: number }) {
  const [term, setTerm] = useState('')
  const [status, setStatus] = useState('all')
  const [limit, setLimit] = useState(8)
  const rows = health.listings
    .filter((row) => {
      if (status !== 'all' && row.status !== status) return false
      const place = row.jurisdictionSlug
        ? PLACE_LABELS[row.jurisdictionSlug]
        : ''
      return (place + ' ' + row.name + ' ' + row.listingKey)
        .toLowerCase()
        .includes(term.trim().toLowerCase())
    })
    .sort(
      (a, b) =>
        priorities[a.status] - priorities[b.status] ||
        a.name.localeCompare(b.name),
    )
  return (
    <div className="mt-4">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <input
          type="search"
          className={control}
          value={term}
          placeholder="Find an agency or parish"
          aria-label="Find an agency or parish"
          onChange={(event) => {
            setTerm(event.target.value)
            setLimit(8)
          }}
        />
        <select
          className={control}
          value={status}
          aria-label="Filter by check status"
          onChange={(event) => {
            setStatus(event.target.value)
            setLimit(8)
          }}
        >
          <option value="all">All checks</option>
          {Object.entries(labels).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <p className="mt-3 text-[14px] text-ink-soft" role="status">
        {rows.length
          ? rows.length +
            ' matching ' +
            (rows.length === 1 ? 'listing' : 'listings')
          : 'No listings match. Try the parish name or choose all checks.'}
      </p>
      {rows.slice(0, limit).map((row) => (
        <Check row={row} now={now} key={row.listingKey} />
      ))}
      {rows.length > limit && (
        <button
          type="button"
          className="btn btn-secondary mt-3 min-h-11 px-4"
          onClick={() => setLimit(limit + 20)}
        >
          Show {Math.min(20, rows.length - limit)} more
        </button>
      )}
    </div>
  )
}

function Report({ run, now }: { run: Run; now: number }) {
  const [preview, setPreview] = useState(false)
  const health = useQuery(owner.health, { generation: run.generation, now })
  if (!health) return <div aria-busy="true" className="skeleton mt-3 h-24" />
  const { listings, budget, inventory, due } = health
  const complete = listings.filter((l) => l.status === 'complete').length
  const overdue = listings.filter((l) => l.status === 'stale').length
  return (
    <>
      <p className="mt-2 text-[15px] text-ink-soft">
        {run.mode === 'backfill'
          ? 'Backfill'
          : run.mode === 'replay'
            ? 'Offline replay'
            : 'Parallel check'}{' '}
        · {run.state} · Started {clock.format(run.startedAt)}
      </p>
      <p className="mt-3 font-[600] tabular-nums">
        {complete} of {listings.length} listings complete · {overdue} overdue ·{' '}
        {count(health.heldJobs)} jobs held · {count(health.failedJobs)} failed
      </p>
      {health.publishing === 'on' && (
        <p>Verified changes publish automatically.</p>
      )}
      {health.publishing === 'stopped' && (
        <p className="text-alert">
          Public updates stopped. Check the publisher, release settings and
          inventory pass.
        </p>
      )}
      {health.updateIssues.length > 0 && (
        <details className="mt-3 text-[15px]">
          <summary className="cursor-pointer text-alert">
            Public updates waiting for evidence
          </summary>
          <ul>
            {health.updateIssues.map((issue, i) => (
              <li key={i}>
                {issue.headline} · {describe(issue.issue)}
                {issue.retryAt && (
                  <> · Next check {clock.format(issue.retryAt)}</>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {health.oldestQueuedAt && (
        <p>
          Oldest waiting job added {formatRelative(health.oldestQueuedAt, now)}.
        </p>
      )}
      {health.oldestOverdueLease && (
        <p className="text-alert">
          A worker is overdue. Next check will recover its job.
        </p>
      )}
      {health.earliestUncertainCall && (
        <p className="text-alert">
          Compare the provider invoice with the call from{' '}
          {clock.format(health.earliestUncertainCall)} before retrying.
        </p>
      )}
      {inventory && (
        <p className="mt-2 text-[15px]">
          Archive pass {inventory.pass}
          {inventory.completedAt ? ' finished' : ' in progress'} ·{' '}
          {inventory.scanned} records · {inventory.undated} undated ·{' '}
          {inventory.missingOriginal} missing originals · {inventory.held} held.
        </p>
      )}
      <p className="mt-2 text-[15px] text-ink-soft">
        {run.allowPaid ? 'Paid review enabled' : 'Paid review off'}
        {budget
          ? ' · ' +
            money.format(budget.chargedMicros / 1_000_000) +
            ' of ' +
            money.format(budget.totalMicros / 1_000_000)
          : ''}
      </p>
      {health.spend.map((stage) => (
        <p key={stage._id} className="text-[14px] text-ink-soft">
          {stage.key} · {stage.calls} calls · {stage.cacheReuses} reused ·{' '}
          {money.format(stage.chargedMicros / 1_000_000)}
        </p>
      ))}
      {due.length > 0 && (
        <div className="mt-4 border-l-2 border-amber pl-3">
          <h3 className="font-[650]">
            Follow-ups due{health.moreDue ? ' · first 10' : ''}
          </h3>
          {due.map((watch, i) => (
            <p key={i} className="mt-1 text-[15px]">
              {watch.question} · {watch.expected.replaceAll('_', ' ')} due{' '}
              {clock.format(watch.dueAt)}
              {watch.escalated ? ' · needs review' : ''}
            </p>
          ))}
        </div>
      )}
      <details
        className="mt-4 border-y border-line"
        onToggle={(event) => setPreview(event.currentTarget.open)}
      >
        <summary className="min-h-11 cursor-pointer py-3 font-[650] text-violet">
          Preview verified records and alerts
        </summary>
        {preview && <PipelinePreview generation={run.generation} asOf={now} />}
      </details>
      <CheckList health={health} now={now} />
    </>
  )
}

export function PipelineHealth({ now }: { now: number }) {
  const runs = useQuery(owner.runs, {})
  const [selected, setSelected] = useState('')
  if (!runs?.length) return null
  const run = runs.find((r) => r.generation === selected) ?? runs[0]
  return (
    <section
      aria-label="Private record checks"
      className="mb-10 min-w-0 [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="title-section">Private record checks</h2>
        <select
          value={run.generation}
          aria-label="Choose a private run"
          className={control + ' max-w-full'}
          onChange={(e) => setSelected(e.target.value)}
        >
          {runs.map((item) => (
            <option key={item.generation} value={item.generation}>
              {item.generation}
            </option>
          ))}
        </select>
      </div>
      <p className="mt-1 text-[15px] text-ink-soft">
        These runs cannot publish receipts or send alerts.
      </p>
      <Report key={run.generation} run={run} now={now} />
    </section>
  )
}
