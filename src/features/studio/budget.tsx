import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { errorMessage } from '../../lib/browser'
import { formatTimestamp } from '../../lib/format'

type Allowance = FunctionReturnType<
  typeof api.ai.spendingLedger.overview
>['allowances'][number]
type Scope = Allowance['scope']

const DAY_MS = 86_400_000
const RENEWAL: Record<Scope, { title: string; addUsd: number }> = {
  sources: { title: 'Sources', addUsd: 25 },
  ask: { title: 'Ask', addUsd: 15 },
}
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
})

export function BudgetGauges({ now }: { now: number }) {
  const overview = useQuery(api.ai.spendingLedger.overview)
  return (
    <>
      <h2 className="title-section">AI budget</h2>
      {overview === undefined ? (
        <div aria-busy="true" className="skeleton mt-4 h-24" />
      ) : (
        <>
          {overview.guardEnabled ? null : (
            <p className="mt-3 rounded-[12px] bg-alert-tint px-4 py-3 text-[15px] font-[550] text-alert">
              The spending guard is off on this deployment, so paid AI work is
              paused for sources and Ask.
            </p>
          )}
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {(['sources', 'ask'] as const).map((scope) => (
              <Gauge
                allowance={overview.allowances.find(
                  (row) => row.scope === scope,
                )}
                key={scope}
                now={now}
                scope={scope}
              />
            ))}
          </div>
        </>
      )}
    </>
  )
}

function Gauge({
  scope,
  allowance,
  now,
}: {
  scope: Scope
  allowance: Allowance | undefined
  now: number
}) {
  const renew = useMutation(api.ai.spendingLedger.renew)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { title, addUsd } = RENEWAL[scope]
  const used =
    allowance && allowance.allowanceUsd > 0
      ? allowance.chargedUsd / allowance.allowanceUsd
      : 0
  const daysLeft = allowance
    ? Math.max(0, Math.ceil((allowance.expiresAt - now) / DAY_MS))
    : 0
  const warn = !allowance || used > 0.8 || daysLeft < 14 || !allowance.enabled

  const press = async () => {
    setBusy(true)
    setError(null)
    try {
      await renew({ scope, addUsd })
    } catch (caught) {
      setError(errorMessage(caught, 'Renewal did not save.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card p-5">
      <h3 className="text-[18px] font-[650]">{title}</h3>
      {allowance ? (
        <>
          <p className={`figure mt-1 text-[22px] ${warn ? 'text-alert' : ''}`}>
            {dollars.format(allowance.chargedUsd)} of{' '}
            {dollars.format(allowance.allowanceUsd)} used
          </p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface">
            <div
              className={`h-full rounded-full ${warn ? 'bg-alert' : 'bg-violet'}`}
              style={{ width: `${Math.min(used, 1) * 100}%` }}
            />
          </div>
          <p className={`mt-2 text-[15px] ${warn ? 'text-alert' : ''}`}>
            {allowance.expiresAt > now ? 'Expires' : 'Expired'}{' '}
            {formatTimestamp(allowance.expiresAt)} ({daysLeft}{' '}
            {daysLeft === 1 ? 'day' : 'days'})
            {allowance.enabled ? '' : '. Turned off.'}
          </p>
        </>
      ) : (
        <p className="mt-1 text-[15px] text-alert">No allowance set.</p>
      )}
      <button
        className="btn btn-primary mt-3"
        disabled={busy}
        onClick={() => void press()}
        type="button"
      >
        Renew 90 days, add ${addUsd}
      </button>
      {error ? (
        <p className="mt-2 text-[15px] text-alert" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
