import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { formatRelative } from '../../lib/format'
import { PLACE_LABELS } from '../../lib/labels'
import { BudgetGauges } from './budget'
import { PipelineHealth } from './pipeline-health'

type SourceRow = FunctionReturnType<typeof api.sources.owner.health>[number]

const cell =
  'block py-1 md:table-cell md:border-b md:border-line md:py-3 md:pr-4 md:align-top before:block before:text-[13px] before:font-[550] before:text-ink-soft before:content-[attr(data-label)] md:before:hidden'

export function HealthTab() {
  const sources = useQuery(api.sources.owner.health)
  // Queries never read the clock, so the tab keeps its own, a minute at a time.
  const [now, setNow] = useState(() => Date.now())
  const firecrawl = useQuery(api.sources.owner.firecrawlUsage, { now })
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const summary = sources ? summarizeHealth(sources) : null
  return (
    <>
      <PipelineHealth now={now} />
      <h2 className="title-section">Sources</h2>
      {firecrawl ? (
        <p className="mt-2 text-[14.5px] text-ink-soft">
          Firecrawl Cloud fallback ({firecrawl.month}, deployment estimate):{' '}
          <span className="font-[600] text-ink">
            {firecrawl.creditsCharged} / {firecrawl.cap} credits
          </span>{' '}
          across {firecrawl.callsCount}{' '}
          {firecrawl.callsCount === 1 ? 'fallback call' : 'fallback calls'}{' '}
          (direct PDF parses use 0 credits).
        </p>
      ) : null}
      {summary ? (
        <p className="mt-2 text-[14.5px] text-ink-soft">
          <span className="font-[600] text-ink">{summary.active} active</span>
          {summary.failing > 0 ? (
            <>
              {' · '}
              <span className="font-[600] text-alert">
                {summary.failing} failing
              </span>
            </>
          ) : null}
          {summary.partialFailures > 0 ? (
            <>
              {' · '}
              <span className="font-[600] text-amber">
                {summary.partialFailures}{' '}
                {summary.partialFailures === 1 ? 'run' : 'runs'} with partial
                failures
              </span>
            </>
          ) : null}
          {summary.failedDocuments > 0 ? (
            <>
              {' · '}
              <span className="font-[600] text-alert">
                {summary.failedDocuments}
                {summary.failedDocumentsCapped ? '+' : ''} stored{' '}
                {summary.failedDocuments === 1 ? 'document' : 'documents'}{' '}
                failed extraction
              </span>
            </>
          ) : null}
          {summary.failedDocumentsCapped ? (
            <span className="block text-alert">
              Only recent failures are shown. Older failures may be missing from
              these counts.
            </span>
          ) : null}
        </p>
      ) : null}
      {sources === undefined ? (
        <div aria-busy="true" className="skeleton mt-4 h-40" />
      ) : (
        <table className="mt-2 block w-full text-[15px] md:table md:border-collapse">
          <thead className="hidden md:table-header-group">
            <tr className="eyebrow text-left">
              <th className="py-2 pr-4">Name</th>
              <th className="py-2 pr-4">Place</th>
              <th className="py-2 pr-4">Status</th>
              <th className="py-2 pr-4">Last run</th>
              <th className="py-2 pr-4">Errors &amp; extraction failures</th>
              <th className="py-2">
                <span className="sr-only">Run</span>
              </th>
            </tr>
          </thead>
          <tbody className="block md:table-row-group">
            {sources.map((source) => (
              <SourceRowView key={source.slug} now={now} source={source} />
            ))}
          </tbody>
        </table>
      )}
      <div className="mt-12">
        <BudgetGauges now={now} />
      </div>
    </>
  )
}

function summarizeHealth(sources: ReadonlyArray<SourceRow>) {
  let active = 0
  let failing = 0
  let partialFailures = 0
  let failedDocuments = 0
  let failedDocumentsCapped = false
  for (const source of sources) {
    if (source.status === 'active') active += 1
    if (source.status === 'failing') failing += 1
    if (source.lastRun?.hasPartialFailure) partialFailures += 1
    failedDocuments += source.failedDocuments.count
    if (source.failedDocuments.scanCapped) failedDocumentsCapped = true
  }
  return {
    active,
    failing,
    partialFailures,
    failedDocuments,
    failedDocumentsCapped,
  }
}

function SourceRowView({ source, now }: { source: SourceRow; now: number }) {
  const runNow = useMutation(api.sources.owner.runNow)
  const [started, setStarted] = useState(false)
  const run = source.lastRun
  const counts = run?.receiptCounts
  const runError =
    run?.error ?? ('lastError' in source ? source.lastError : undefined)
  const failedDocs = source.failedDocuments
  const hasPartial = Boolean(run?.hasPartialFailure)
  const hasFailedDocs = failedDocs.count > 0
  return (
    <tr className="block border-b border-line py-3 md:table-row md:py-0">
      <td className={`${cell} font-[600]`} data-label="Name">
        {source.name}
      </td>
      <td className={cell} data-label="Place">
        {PLACE_LABELS[source.jurisdictionSlug]}
      </td>
      <td className={cell} data-label="Status">
        <span
          className={source.status === 'failing' ? 'font-[600] text-alert' : ''}
        >
          {source.status.replace('_', ' ')}
        </span>
        {source.status === 'active' && hasPartial ? (
          <span className="mt-1 block text-[13px] font-[600] text-amber">
            partial failure
          </span>
        ) : null}
        {hasFailedDocs ? (
          <span className="mt-1 block text-[13px] font-[600] text-alert">
            {failedDocs.count} extraction{' '}
            {failedDocs.count === 1 ? 'failure' : 'failures'}
          </span>
        ) : null}
      </td>
      <td className={cell} data-label="Last run">
        {run ? (
          <>
            {formatRelative(run.startedAt, now)},{' '}
            {hasPartial ? 'partial' : run.status}. {run.docsFound}{' '}
            {run.docsFound === 1 ? 'doc' : 'docs'}.
            {run.failedFetches > 0 ? (
              <span className="font-[600] text-alert">
                {' '}
                {run.failedFetches} failed{' '}
                {run.failedFetches === 1 ? 'fetch' : 'fetches'}.
              </span>
            ) : null}
            {run.failedExtractions > 0 ? (
              <span className="font-[600] text-alert">
                {' '}
                {run.failedExtractions} failed{' '}
                {run.failedExtractions === 1 ? 'extraction' : 'extractions'}.
              </span>
            ) : null}
            {counts
              ? ` ${counts.verified} verified, ${counts.flagged} flagged ${counts.flagged === 1 ? 'draft' : 'drafts'}, ${counts.pending} pending.`
              : ` ${run.receiptsCreated} receipts.`}
          </>
        ) : (
          'Never run'
        )}
      </td>
      <td
        className={`${cell} [overflow-wrap:anywhere]`}
        data-label="Errors & extraction failures"
      >
        {!runError && !hasFailedDocs ? (
          <span className="text-ink-soft">
            {run?.failedExtractions
              ? 'See last run'
              : failedDocs.scanCapped
                ? 'None in recent records'
                : 'None'}
          </span>
        ) : (
          <div className="space-y-1.5">
            {runError ? (
              <p className={hasPartial ? 'text-amber' : 'text-alert'}>
                {runError}
              </p>
            ) : null}
            {hasFailedDocs ? (
              <p className="text-alert">
                <span className="font-[600]">
                  {failedDocs.count} stored{' '}
                  {failedDocs.count === 1 ? 'doc' : 'docs'} failed extraction
                </span>
                {failedDocs.latestTitle ? ` (${failedDocs.latestTitle})` : ''}
                {failedDocs.latestDetail ? `: ${failedDocs.latestDetail}` : '.'}
              </p>
            ) : null}
          </div>
        )}
      </td>
      <td className={`${cell} md:pr-0`} data-label="">
        <button
          className="btn btn-secondary min-h-11 px-4 text-[15px] whitespace-nowrap"
          disabled={started}
          onClick={() => {
            setStarted(true)
            void runNow({ slug: source.slug }).catch(() => setStarted(false))
          }}
          type="button"
        >
          {started ? 'Started' : 'Run now'}
        </button>
      </td>
    </tr>
  )
}
