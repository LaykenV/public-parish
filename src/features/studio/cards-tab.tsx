import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useEffect, useId, useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { useChicagoDay } from '../../lib/use-chicago-day'
import {
  canvasToPng,
  cardFromReceipt,
  cardFromTracker,
  downloadBlob,
  drawShareCard,
} from '../share-card/draw-share-card'
import type { CardFormat, ShareCardData } from '../share-card/draw-share-card'

export function CardsTab({ slug }: { slug?: string }) {
  const [kind, setKind] = useState<'receipt' | 'tracker'>('receipt')
  const [text, setText] = useState('')
  const [trackerSlug, setTrackerSlug] = useState<string | null>(null)
  const navigate = useNavigate({ from: '/studio' })
  const id = useId()
  const today = useChicagoDay()
  const searched = useQuery(
    api.receipts.public.search,
    kind === 'receipt' && text.trim() ? { text } : 'skip',
  )
  const latest = useQuery(
    api.receipts.public.feed,
    kind === 'receipt' && !text.trim()
      ? { minHeat: 1, paginationOpts: { numItems: 30, cursor: null } }
      : 'skip',
  )
  const receipt = useQuery(
    api.receipts.public.bySlug,
    kind === 'receipt' && slug ? { slug } : 'skip',
  )
  const trackers = useQuery(
    api.trackers.featured,
    kind === 'tracker' ? {} : 'skip',
  )
  const receipts = text.trim() ? searched : latest?.page
  const tracker = trackers?.find((item) => item.slug === trackerSlug)
  const linked = useQuery(
    api.receipts.public.byTracker,
    kind === 'tracker' && tracker ? { trackerSlug: tracker.slug } : 'skip',
  )
  const card: ShareCardData | null =
    kind === 'receipt'
      ? receipt
        ? cardFromReceipt(receipt, today)
        : null
      : tracker && linked
        ? cardFromTracker(tracker, linked, today)
        : null
  const name = kind === 'receipt' ? slug : trackerSlug

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-8">
      <div>
        <div aria-label="Card type" className="flex gap-2" role="group">
          {(['receipt', 'tracker'] as const).map((value) => (
            <button
              aria-pressed={kind === value}
              className="pill"
              key={value}
              onClick={() => setKind(value)}
              type="button"
            >
              {value === 'receipt' ? 'Receipt' : 'Tracker'}
            </button>
          ))}
        </div>
        {kind === 'receipt' ? (
          <>
            <label
              className="mt-5 block text-[15px] font-[600]"
              htmlFor={`${id}-search`}
            >
              Search receipts
            </label>
            <input
              className="field mt-1"
              id={`${id}-search`}
              onChange={(event) => setText(event.target.value)}
              value={text}
            />
            <PickList
              items={(receipts ?? []).map((item) => ({
                key: item.slug,
                label: item.headline,
              }))}
              onPick={(value) =>
                void navigate({ search: { tab: 'cards', slug: value } })
              }
              selected={slug}
            />
          </>
        ) : (
          <PickList
            items={(trackers ?? []).map((item) => ({
              key: item.slug,
              label: item.title,
            }))}
            onPick={setTrackerSlug}
            selected={trackerSlug ?? undefined}
          />
        )}
      </div>
      <div className="mt-6 lg:mt-0">
        {card && name ? (
          <div className="grid gap-6 sm:grid-cols-2">
            <CardPreview card={card} format="4:5" name={name} />
            <CardPreview card={card} format="9:16" name={name} />
          </div>
        ) : (
          <p className="reading text-ink-soft">Pick one to see its cards.</p>
        )}
      </div>
    </div>
  )
}

function PickList({
  items,
  selected,
  onPick,
}: {
  items: Array<{ key: string; label: string }>
  selected: string | undefined
  onPick: (key: string) => void
}) {
  return (
    <ul className="card mt-3 max-h-[26rem] overflow-y-auto p-1.5">
      {items.map((item) => (
        <li key={item.key}>
          <button
            aria-pressed={selected === item.key}
            className="block min-h-11 w-full rounded-[10px] px-3 py-2 text-left text-[15px] font-[500] hover:bg-surface aria-pressed:bg-violet-tint aria-pressed:font-[600] aria-pressed:text-violet-deep"
            onClick={() => onPick(item.key)}
            type="button"
          >
            {item.label}
          </button>
        </li>
      ))}
    </ul>
  )
}

function CardPreview({
  card,
  format,
  name,
}: {
  card: ShareCardData
  format: CardFormat
  name: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState(false)
  // The card object is rebuilt on every render. Redraw only when its
  // content changes.
  const content = JSON.stringify(card)
  useEffect(() => {
    if (!canvas.current) return
    setError(false)
    drawShareCard(
      canvas.current,
      JSON.parse(content) as ShareCardData,
      format,
    ).catch(() => setError(true))
  }, [content, format])

  // Draws the picked card again on its own canvas. The preview may still be
  // drawing, and exporting it could save the last card under this name.
  const download = async () => {
    try {
      const fresh = document.createElement('canvas')
      await drawShareCard(fresh, card, format)
      downloadBlob(
        await canvasToPng(fresh),
        `public-parish-${name}-${format === '4:5' ? '4x5' : '9x16'}.png`,
      )
    } catch {
      setError(true)
    }
  }

  return (
    <figure>
      <canvas
        aria-label={`${format} share card`}
        className="h-auto w-full rounded-[12px] border border-line"
        ref={canvas}
        role="img"
      />
      {error ? (
        <p className="mt-2 text-[15px] text-alert" role="alert">
          This card did not render.
        </p>
      ) : null}
      <button
        className="btn btn-secondary mt-3 w-full"
        onClick={() => void download()}
        type="button"
      >
        Download {format} PNG
      </button>
    </figure>
  )
}
