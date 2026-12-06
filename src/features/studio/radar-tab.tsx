import { Link } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { ExternalLink } from '../../components/external-link'
import { formatAmountShort } from '../../lib/format'
import { PLACE_SHORT } from '../../lib/labels'
import { safeHttpUrl } from '../../lib/safe-url'
import type { RadarItem } from '../../lib/types'

type FilmedStatus = RadarItem['filmedStatus']

const STATUSES: Array<[FilmedStatus, string]> = [
  ['unfilmed', 'Unfilmed'],
  ['queued', 'Queued'],
  ['filmed', 'Filmed'],
  ['skipped', 'Skipped'],
]

function Segmented({
  label,
  value,
  onChange,
}: {
  label: string
  value: FilmedStatus
  onChange: (next: FilmedStatus) => void
}) {
  return (
    <div aria-label={label} className="flex flex-wrap gap-2" role="group">
      {STATUSES.map(([key, text]) => (
        <button
          aria-pressed={value === key}
          className="pill"
          key={key}
          onClick={() => onChange(key)}
          type="button"
        >
          {text}
        </button>
      ))}
    </div>
  )
}

export function RadarTab() {
  const [filter, setFilter] = useState<FilmedStatus>('unfilmed')
  const items = useQuery(api.receipts.public.videoRadar, {
    limit: 15,
    filmedStatus: filter,
  })
  return (
    <>
      <Segmented label="Show items" onChange={setFilter} value={filter} />
      {items === undefined ? (
        <div
          aria-busy="true"
          className="skeleton mt-6 h-64 rounded-(--radius-card)"
        />
      ) : items.length === 0 ? (
        <p className="reading mt-6">Nothing here.</p>
      ) : (
        <ol className="mt-6 grid gap-4">
          {items.map((item, index) => (
            <RadarEntry item={item} key={item.receipt._id} rank={index + 1} />
          ))}
        </ol>
      )}
    </>
  )
}

function briefText(item: RadarItem): string {
  const { receipt, videoBrief } = item
  const origin = window.location.origin
  return [
    receipt.headline,
    '',
    `Hook: ${videoBrief.hook}`,
    ...videoBrief.beats.map((beat, index) => `${index + 1}. ${beat.text}`),
    ...(videoBrief.angle ? [`Angle: ${videoBrief.angle}`] : []),
    '',
    `Receipt: ${origin}/receipt/${receipt.slug}`,
    `Official PDF: ${safeHttpUrl(receipt.citations[0]?.url) ?? 'none'}`,
  ].join('\n')
}

function RadarEntry({ item, rank }: { item: RadarItem; rank: number }) {
  const setStatus = useMutation(api.studio.setFilmedStatus)
  const [copied, setCopied] = useState(false)
  const { receipt, videoBrief } = item
  const amount = receipt.moneyImpact.amountUsd
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(briefText(item))
      setCopied(true)
      setTimeout(() => setCopied(false), 2_000)
    } catch {
      setCopied(false)
    }
  }
  return (
    <li className="card p-5 md:grid md:grid-cols-[5rem_minmax(0,1fr)] md:gap-6 md:p-6">
      <div className="flex items-baseline gap-3 md:flex-col md:gap-0">
        <span className="eyebrow">#{rank}</span>
        <span
          className={`figure text-[44px] leading-none ${receipt.citizenHeatScore >= 80 ? 'text-alert' : ''}`}
        >
          {receipt.citizenHeatScore}
        </span>
      </div>
      <div className="mt-3 min-w-0 md:mt-0">
        <span className="chip">
          {PLACE_SHORT[receipt.jurisdictionSlug]} · {receipt.sourceName}
        </span>
        <h3 className="mt-2 text-[20px] leading-[1.25] font-[650] tracking-[-0.02em]">
          {receipt.headline}
        </h3>
        {amount === undefined ? (
          <p className="mt-2 text-[16px] text-ink-soft">
            {receipt.moneyImpact.summary}
          </p>
        ) : (
          <span className="money mt-2">{formatAmountShort(amount)}</span>
        )}
        <h4 className="eyebrow mt-4">Hook (5 sec)</h4>
        <p className="reading mt-1">{videoBrief.hook}</p>
        <ol className="mt-4 space-y-3">
          {videoBrief.beats.map((beat, index) => {
            const quote = receipt.citations[beat.citationIndex]?.quote
            return (
              <li className="flex gap-3" key={index}>
                <span className="figure w-6 flex-none text-[18px] text-violet">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <p className="text-[16px] leading-normal">{beat.text}</p>
                  {quote ? (
                    <details className="mt-1">
                      <summary className="inline-flex min-h-11 items-center text-[15px] font-[600] text-violet">
                        Cited quote
                      </summary>
                      <blockquote className="rounded-r-[10px] border-l-[3px] border-violet-line bg-surface px-3 py-2 text-[15px] [overflow-wrap:anywhere]">
                        “{quote}”
                      </blockquote>
                    </details>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
        {videoBrief.angle ? (
          <>
            <h4 className="eyebrow mt-4">Angle</h4>
            <p className="mt-1 text-[16px]">{videoBrief.angle}</p>
          </>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-[15px] font-[600]">
          <Link
            className="inline-flex min-h-11 items-center"
            params={{ slug: receipt.slug }}
            to="/receipt/$slug"
          >
            Receipt page
          </Link>
          <ExternalLink
            className="inline-flex min-h-11 items-center"
            href={receipt.citations[0]?.url}
          >
            Official PDF
          </ExternalLink>
          <button
            className="min-h-11 text-violet"
            onClick={() => void copy()}
            type="button"
          >
            {copied ? 'Copied' : 'Copy brief'}
          </button>
          <Link
            className="inline-flex min-h-11 items-center"
            search={{ tab: 'cards', slug: receipt.slug }}
            to="/studio"
          >
            Make card
          </Link>
        </div>
        <div className="mt-3">
          <Segmented
            label="Filmed status"
            onChange={(next) =>
              void setStatus({ receiptId: receipt._id, filmedStatus: next })
            }
            value={item.filmedStatus}
          />
        </div>
      </div>
    </li>
  )
}
