import { Link } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { ExternalLink } from '../../components/external-link'
import { formatAmountShort } from '../../lib/format'
import { PLACE_LABELS } from '../../lib/labels'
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
    <div
      aria-label={label}
      className="grid grid-cols-2 gap-[1.5px] border-[1.5px] border-ink bg-ink sm:grid-cols-4"
      role="group"
    >
      {STATUSES.map(([key, text]) => (
        <button
          aria-pressed={value === key}
          className="min-h-11 bg-paper px-3 text-[15px] font-bold aria-pressed:bg-ink aria-pressed:text-paper"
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
        <div className="bg-rule mt-6 h-40" />
      ) : items.length === 0 ? (
        <p className="reading mt-6">Nothing here.</p>
      ) : (
        <ol className="mt-6">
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
    <li className="border-t-[3px] border-ink py-5 md:grid md:grid-cols-[6rem_minmax(0,1fr)] md:gap-6">
      <div className="flex items-baseline gap-3 md:flex-col md:gap-0">
        <span className="label text-ink-soft">#{rank}</span>
        <span
          className={`figure text-[44px] leading-none ${receipt.citizenHeatScore >= 80 ? 'text-alert' : ''}`}
        >
          {receipt.citizenHeatScore}
        </span>
      </div>
      <div className="mt-3 min-w-0 md:mt-0">
        <h3 className="text-[21px] leading-[1.2] font-extrabold tracking-[-0.01em]">
          {receipt.headline}
        </h3>
        <p className="label mt-1 text-ink-soft">
          {PLACE_LABELS[receipt.jurisdictionSlug]} · {receipt.sourceName}
        </p>
        <p className="mt-2 text-[17px] font-bold">
          {amount === undefined
            ? receipt.moneyImpact.summary
            : formatAmountShort(amount)}
        </p>
        <h4 className="label mt-4">Hook (5 sec)</h4>
        <p className="reading mt-1">{videoBrief.hook}</p>
        <ol className="mt-4 space-y-3">
          {videoBrief.beats.map((beat, index) => {
            const quote = receipt.citations[beat.citationIndex]?.quote
            return (
              <li className="flex gap-3" key={index}>
                <span className="figure w-6 flex-none text-[20px]">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <p className="text-[16px] leading-normal">{beat.text}</p>
                  {quote ? (
                    <details className="mt-1">
                      <summary className="inline-flex min-h-11 items-center text-[15px] font-bold text-violet underline">
                        Cited quote
                      </summary>
                      <blockquote className="border-l-[3px] border-ink pl-3 font-serif text-[16px] italic [overflow-wrap:anywhere]">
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
            <h4 className="label mt-4">Angle</h4>
            <p className="mt-1 text-[16px]">{videoBrief.angle}</p>
          </>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-[15px] font-bold">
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
            className="min-h-11 underline"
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
