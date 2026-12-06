import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { formatRelative } from '../../lib/format'
import { PLACE_LABELS } from '../../lib/labels'
import { BudgetGauges } from './budget'

type SourceRow = FunctionReturnType<typeof api.sources.owner.health>[number]

const cell =
  'block py-1 md:table-cell md:border-b md:border-rule md:py-3 md:pr-4 md:align-top before:block before:text-[12px] before:font-bold before:tracking-[0.08em] before:text-ink-soft before:uppercase before:content-[attr(data-label)] md:before:hidden'

export function HealthTab() {
  const sources = useQuery(api.sources.owner.health)
  // Queries never read the clock, so the tab keeps its own, a minute at a time.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return (
    <>
      <h2 className="section-head label">Sources</h2>
      {sources === undefined ? (
        <div className="bg-rule mt-4 h-40" />
      ) : (
        <table className="mt-2 block w-full text-[15px] md:table md:border-collapse">
          <thead className="hidden md:table-header-group">
            <tr className="label text-left text-ink-soft">
              <th className="py-2 pr-4">Name</th>
              <th className="py-2 pr-4">Place</th>
              <th className="py-2 pr-4">Status</th>
              <th className="py-2 pr-4">Last run</th>
              <th className="py-2 pr-4">Last error</th>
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
      <div className="mt-10">
        <BudgetGauges now={now} />
      </div>
    </>
  )
}

function SourceRowView({ source, now }: { source: SourceRow; now: number }) {
  const runNow = useMutation(api.sources.owner.runNow)
  const [started, setStarted] = useState(false)
  const run = source.lastRun
  const counts = run?.receiptCounts
  const error =
    run?.error ?? ('lastError' in source ? source.lastError : undefined)
  return (
    <tr className="block border-b border-rule py-3 md:table-row md:py-0">
      <td className={`${cell} font-bold`} data-label="Name">
        {source.name}
      </td>
      <td className={cell} data-label="Place">
        {PLACE_LABELS[source.jurisdictionSlug]}
      </td>
      <td
        className={`${cell} ${source.status === 'failing' ? 'font-bold text-alert' : ''}`}
        data-label="Status"
      >
        {source.status.replace('_', ' ')}
      </td>
      <td className={cell} data-label="Last run">
        {run ? (
          <>
            {formatRelative(run.startedAt, now)}, {run.status}. {run.docsFound}{' '}
            {run.docsFound === 1 ? 'doc' : 'docs'}.
            {counts
              ? ` ${counts.verified} verified, ${counts.flagged} flagged, ${counts.pending} pending.`
              : ` ${run.receiptsCreated} receipts.`}
          </>
        ) : (
          'Never run'
        )}
      </td>
      <td
        className={`${cell} text-alert [overflow-wrap:anywhere]`}
        data-label="Last error"
      >
        {error ?? <span className="text-ink-soft">None</span>}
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
