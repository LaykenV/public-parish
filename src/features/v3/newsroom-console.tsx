import { useMutation, useQuery } from 'convex/react'
import { useEffect, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { formatRelative } from '../../lib/format'
import type { V3NewsroomStatus } from './v3-types'
import { formatCentralTimestamp } from './v3-types'

export function NewsroomConsole() {
  const status = useQuery(api.v3.public.studioNewsroomStatus, {
    logLimit: 30,
    draftLimit: 30,
  })
  const setCutoverConfig = useMutation(api.v3.public.setCutoverConfig)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  if (status === undefined) {
    return (
      <div aria-busy="true" aria-label="Loading newsroom status" className="space-y-4">
        <div className="skeleton h-36 w-full rounded-(--radius-card)" />
        <div className="skeleton h-32 w-full rounded-(--radius-card)" />
        <div className="skeleton h-48 w-full rounded-(--radius-card)" />
      </div>
    )
  }

  return (
    <NewsroomConsoleView
      now={now}
      onSaveCutover={(args) => setCutoverConfig(args)}
      status={status}
    />
  )
}

export function NewsroomConsoleView({
  status,
  now = Date.now(),
  onSaveCutover,
}: {
  status: V3NewsroomStatus
  now?: number
  onSaveCutover?: (args: {
    readerMode: 'v2' | 'v3'
    alertsMode: 'paused' | 'v3_live'
  }) => Promise<unknown>
}) {
  return (
    <div className="space-y-10" data-testid="v3-newsroom-console">
      <CutoverPanel
        config={status.cutoverConfig}
        key={`${status.cutoverConfig.readerMode}:${status.cutoverConfig.alertsMode}:${status.cutoverConfig.updatedAt}`}
        onSave={onSaveCutover}
      />
      <QueueAndLeasesPanel
        activeLeases={status.activeLeases}
        now={now}
        queueCounts={status.queueCounts}
      />
      <GateLogsPanel logs={status.recentGateLogs} now={now} />
      <PublicRecordsDraftsPanel drafts={status.publicRecordsDrafts} />
    </div>
  )
}

function CutoverPanel({
  config,
  onSave,
}: {
  config: V3NewsroomStatus['cutoverConfig']
  onSave?: (args: {
    readerMode: 'v2' | 'v3'
    alertsMode: 'paused' | 'v3_live'
  }) => Promise<unknown>
}) {
  const [readerMode, setReaderMode] = useState<'v2' | 'v3'>(config.readerMode)
  const [alertsMode, setAlertsMode] = useState<'paused' | 'v3_live'>(
    config.alertsMode,
  )
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'error'
    text: string
  } | null>(null)

  const effectiveAlertsMode: 'paused' | 'v3_live' =
    readerMode === 'v2' ? 'paused' : alertsMode
  const dirty =
    readerMode !== config.readerMode ||
    effectiveAlertsMode !== config.alertsMode

  const handleSave = async () => {
    if (!onSave) return
    setSaving(true)
    setFeedback(null)
    try {
      await onSave({ readerMode, alertsMode: effectiveAlertsMode })
      setFeedback({ kind: 'ok', text: 'Cutover settings saved.' })
    } catch (error) {
      setFeedback({
        kind: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Could not update cutover settings.',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="card p-5" aria-labelledby="cutover-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="title-section" id="cutover-heading">
            V3 Cutover Control
          </h2>
          <p className="mt-1 text-[15px] text-ink-soft">
            Switch the public home feed and legacy receipt redirects between V2
            and V3, or toggle V3 email alerts.
          </p>
        </div>
        {config.updatedAt > 0 ? (
          <span className="text-[13.5px] text-ink-soft">
            Updated {formatCentralTimestamp(config.updatedAt)}
          </span>
        ) : (
          <span className="text-[13.5px] text-ink-soft">Using defaults</span>
        )}
      </div>

      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        <fieldset className="space-y-2">
          <legend className="eyebrow">Reader feed &amp; routes</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className="choice min-h-12">
              <input
                checked={readerMode === 'v2'}
                name="v3-reader-mode"
                onChange={() => {
                  setReaderMode('v2')
                  setAlertsMode('paused')
                }}
                type="radio"
                value="v2"
              />
              <div>
                <span className="block text-[15px] font-[650]">V2 live</span>
                <span className="block text-[13px] text-ink-soft">
                  Current receipts feed
                </span>
              </div>
            </label>
            <label className="choice min-h-12">
              <input
                checked={readerMode === 'v3'}
                name="v3-reader-mode"
                onChange={() => setReaderMode('v3')}
                type="radio"
                value="v3"
              />
              <div>
                <span className="block text-[15px] font-[650]">V3 live</span>
                <span className="block text-[13px] text-ink-soft">
                  Matters &amp; redirects
                </span>
              </div>
            </label>
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="eyebrow">V3 alert delivery</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className="choice min-h-12">
              <input
                checked={effectiveAlertsMode === 'paused'}
                name="v3-alerts-mode"
                onChange={() => setAlertsMode('paused')}
                type="radio"
                value="paused"
              />
              <div>
                <span className="block text-[15px] font-[650]">Paused</span>
                <span className="block text-[13px] text-ink-soft">
                  No V3 emails sent
                </span>
              </div>
            </label>
            <label
              className={`choice min-h-12 ${
                readerMode === 'v2' ? 'cursor-not-allowed opacity-60' : ''
              }`}
            >
              <input
                checked={effectiveAlertsMode === 'v3_live'}
                disabled={readerMode === 'v2'}
                name="v3-alerts-mode"
                onChange={() => setAlertsMode('v3_live')}
                type="radio"
                value="v3_live"
              />
              <div>
                <span className="block text-[15px] font-[650]">V3 live</span>
                <span className="block text-[13px] text-ink-soft">
                  Send V3 matter alerts
                </span>
              </div>
            </label>
          </div>
          {readerMode === 'v2' ? (
            <p
              className="text-[13.5px] text-ink-soft"
              data-testid="v3-alerts-requires-v3-note"
            >
              Switch Reader Mode to V3 before enabling V3 alerts.
            </p>
          ) : null}
        </fieldset>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          aria-busy={saving || undefined}
          className="btn btn-primary"
          disabled={saving || !dirty}
          onClick={() => void handleSave()}
          type="button"
        >
          {saving ? 'Saving…' : 'Apply cutover settings'}
        </button>
        {feedback ? (
          <p
            className={`text-[14.5px] font-[600] ${
              feedback.kind === 'error' ? 'text-alert' : 'text-verified'
            }`}
            role="status"
          >
            {feedback.text}
          </p>
        ) : null}
      </div>
    </section>
  )
}

function QueueAndLeasesPanel({
  queueCounts,
  activeLeases,
  now,
}: {
  queueCounts: V3NewsroomStatus['queueCounts']
  activeLeases: V3NewsroomStatus['activeLeases']
  now: number
}) {
  const buckets = [
    { key: 'queued', label: 'Queued', data: queueCounts.queued, tone: 'text-ink' },
    { key: 'delayed', label: 'Delayed', data: queueCounts.delayed, tone: 'text-amber' },
    { key: 'leased', label: 'Leased (active)', data: queueCounts.leased, tone: 'text-violet' },
    { key: 'completed', label: 'Completed', data: queueCounts.completed, tone: 'text-verified' },
    { key: 'failed', label: 'Failed', data: queueCounts.failed, tone: 'text-amber' },
    { key: 'dead', label: 'Dead', data: queueCounts.dead, tone: 'text-alert' },
  ] as const

  return (
    <section aria-labelledby="queue-heading" className="space-y-4">
      <h2 className="title-section" id="queue-heading">
        Work queue &amp; active Dell leases
      </h2>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
        {buckets.map((bucket) => (
          <div className="card p-4" key={bucket.key}>
            <p className="eyebrow">{bucket.label}</p>
            <p className={`figure mt-1 text-[28px] leading-tight ${bucket.tone}`}>
              {bucket.data.count}
              {bucket.data.capped ? '+' : ''}
            </p>
          </div>
        ))}
      </div>

      <div className="card p-5">
        <h3 className="text-[17px] font-[700] text-ink">
          Active leases ({activeLeases.length})
        </h3>
        {activeLeases.length === 0 ? (
          <p className="mt-2 text-[14.5px] text-ink-soft">
            No active Dell worker leases right now.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-left text-[14.5px]">
              <thead>
                <tr className="eyebrow border-b border-line">
                  <th className="py-2 pr-4">Job type</th>
                  <th className="py-2 pr-4">Body / matter</th>
                  <th className="py-2 pr-4">Worker</th>
                  <th className="py-2 pr-4">Attempts</th>
                  <th className="py-2">Lease expires</th>
                </tr>
              </thead>
              <tbody>
                {activeLeases.map((lease) => (
                  <tr className="border-b border-line last:border-b-0" key={lease.jobId}>
                    <td className="py-2.5 pr-4 font-[600] text-ink">
                      {lease.jobType}
                    </td>
                    <td className="py-2.5 pr-4">
                      <span className="font-[550] text-ink">{lease.bodySlug}</span>
                      {lease.matterKey ? (
                        <span className="block text-[13px] text-ink-soft">
                          {lease.matterKey}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2.5 pr-4 text-ink-soft">
                      {lease.leaseOwner ?? 'Unassigned'}
                    </td>
                    <td className="figure py-2.5 pr-4 text-ink">
                      {lease.attempts}
                    </td>
                    <td className="py-2.5 text-ink-soft">
                      {lease.leaseExpiresAt !== undefined
                        ? lease.leaseExpiresAt > now
                          ? formatCentralTimestamp(lease.leaseExpiresAt)
                          : `Expired (${formatRelative(lease.leaseExpiresAt, now)})`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

function GateLogsPanel({
  logs,
  now,
}: {
  logs: V3NewsroomStatus['recentGateLogs']
  now: number
}) {
  return (
    <section aria-labelledby="gate-logs-heading" className="space-y-3">
      <h2 className="title-section" id="gate-logs-heading">
        Recent Truth Gate logs
      </h2>

      {logs.length === 0 ? (
        <div className="card p-5 text-[15px] text-ink-soft">
          No Truth Gate evaluations logged yet.
        </div>
      ) : (
        <ul className="space-y-3">
          {logs.map((log) => {
            const accepted = log.outcome === 'accepted'
            return (
              <li
                className={`card p-4 [overflow-wrap:anywhere] ${
                  accepted ? '' : 'border-alert/35'
                }`}
                key={log._id}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`chip font-[650] ${
                        accepted
                          ? 'bg-verified-tint text-verified'
                          : 'bg-alert-tint text-alert'
                      }`}
                    >
                      {accepted ? 'Accepted' : 'Rejected'}
                    </span>
                    <span className="font-[650] text-ink">{log.matterKey}</span>
                  </div>
                  <span className="text-[13.5px] text-ink-soft">
                    {formatRelative(log.createdAt, now)} ·{' '}
                    {formatCentralTimestamp(log.createdAt)}
                  </span>
                </div>

                <p className="mt-2 text-[13.5px] text-ink-soft">
                  Writer: <strong className="text-ink">{log.writerModel}</strong>
                  {log.reviewerModel ? (
                    <>
                      {' '}
                      · Reviewer:{' '}
                      <strong className="text-ink">{log.reviewerModel}</strong>
                    </>
                  ) : null}{' '}
                  · Harness {log.harnessVersion}
                </p>

                {log.reasons.length > 0 ? (
                  <ul className="mt-2.5 space-y-1 border-t border-line pt-2.5 text-[14px]">
                    {log.reasons.map((reason, idx) => (
                      <li
                        className={accepted ? 'text-ink-soft' : 'font-[550] text-alert'}
                        key={`${log._id}-r-${idx}`}
                      >
                        • {reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function PublicRecordsDraftsPanel({
  drafts,
}: {
  drafts: V3NewsroomStatus['publicRecordsDrafts']
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const copyDraft = async (
    draft: V3NewsroomStatus['publicRecordsDrafts'][number],
  ) => {
    const text = `To: ${draft.recipientName}\nSubject: ${draft.subject}\n\n${draft.bodyText}`
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(draft._id)
      setTimeout(() => {
        setCopiedId((current) => (current === draft._id ? null : current))
      }, 2500)
    } catch {
      setCopiedId(null)
    }
  }

  return (
    <section aria-labelledby="prr-drafts-heading" className="space-y-3">
      <div>
        <h2 className="title-section" id="prr-drafts-heading">
          Open Louisiana Public Records Request drafts
        </h2>
        <p className="mt-1 text-[15px] text-ink-soft">
          Prepared automatically for missing official records. Review and send
          directly.
        </p>
      </div>

      {drafts.length === 0 ? (
        <div className="card p-5 text-[15px] text-ink-soft">
          No open Public Records Request drafts right now.
        </div>
      ) : (
        <div className="space-y-4">
          {drafts.map((draft) => (
            <article
              className="card p-5 [overflow-wrap:anywhere]"
              key={draft._id}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="chip bg-violet-tint text-violet-deep">
                      {draft.bodySlug}
                    </span>
                    <span className="text-[13.5px] text-ink-soft">
                      {draft.matterKey}
                    </span>
                  </div>
                  <h3 className="mt-2 text-[17px] font-[700] text-ink">
                    {draft.subject}
                  </h3>
                  <p className="mt-1 text-[14.5px] text-ink-soft">
                    Recipient:{' '}
                    <strong className="font-[600] text-ink">
                      {draft.recipientName}
                    </strong>
                  </p>
                </div>
                <button
                  className="btn btn-secondary min-h-11 px-4 text-[14.5px]"
                  onClick={() => void copyDraft(draft)}
                  type="button"
                >
                  {copiedId === draft._id ? 'Copied!' : 'Copy draft'}
                </button>
              </div>

              <pre className="mt-3 overflow-x-auto rounded-[12px] border border-line bg-surface/65 p-4 font-sans text-[14.5px] leading-[1.55] whitespace-pre-wrap text-ink">
                {draft.bodyText}
              </pre>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
