import { useId, useState } from 'react'

import type { ReceiptCategory } from '../../convex/validators'
import { LOUISIANA_OUTLINE_PATH } from '../features/home/louisiana-path'
import { CATEGORY_COLORS } from '../lib/labels'

export type ArtSource = {
  key: string
  src: string
  srcSet?: string
}

export function artSources(
  slug: string,
  coverUrl?: string,
  artMap: Record<string, ReadonlyArray<number>> = __TRACKER_ART__,
): Array<ArtSource> {
  const sources: Array<ArtSource> = []
  if (coverUrl) {
    sources.push({ key: `cover:${coverUrl}`, src: coverUrl })
  }
  if (Object.hasOwn(artMap, slug)) {
    const full = `/trackers/${slug}.webp`
    const widths = artMap[slug]
    if (widths.length > 0) {
      sources.push({
        key: `responsive:${slug}`,
        src: full,
        srcSet: [
          ...widths.map((w) => `/trackers/w${w}/${slug}.webp ${w}w`),
          `${full} 1200w`,
        ].join(', '),
      })
    }
    sources.push({ key: `full:${slug}`, src: full })
  }
  return sources
}

// The 16:9 artwork for a tracker. In order: a stored cover, the
// illustration in public/trackers/<slug>.webp (responsive widths first, then
// the full-size original), or a drawn cover in the category's color. A file
// that fails to load falls through to the next.
export function TrackerArt({
  slug,
  category,
  coverUrl,
  className = '',
  eager = false,
  priority,
  sizes,
}: {
  slug: string
  category: ReceiptCategory
  coverUrl?: string
  className?: string
  eager?: boolean
  priority?: 'high'
  sizes?: string
}) {
  const [failed, setFailed] = useState<Array<string>>([])
  const current = artSources(slug, coverUrl).find(
    (entry) => !failed.includes(entry.key),
  )
  return (
    <div
      className={`relative aspect-video overflow-hidden bg-violet-tint/50 ${className}`}
    >
      {current ? (
        <img
          alt=""
          className="size-full object-cover"
          decoding="async"
          fetchPriority={priority}
          height={670}
          key={current.key}
          loading={eager ? 'eager' : 'lazy'}
          onError={(event) => {
            const keys = [current.key]
            if (
              current.srcSet &&
              event.currentTarget.currentSrc.endsWith(current.src)
            ) {
              keys.push(`full:${slug}`)
            }
            setFailed((list) => [...list, ...keys])
          }}
          sizes={current.srcSet ? sizes : undefined}
          src={current.src}
          srcSet={current.srcSet}
          width={1200}
        />
      ) : (
        <DrawnCover category={category} slug={slug} />
      )}
    </div>
  )
}

// A small stable number from the slug, so each tracker gets its own wash.
function seedOf(slug: string): number {
  let hash = 0
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash
}

// An editorial cover for a tracker with no illustration: soft watercolor
// washes in the category color, the state outline in two layers, and a
// line drawing for the category.
export function DrawnCover({
  slug,
  category,
}: {
  slug: string
  category: ReceiptCategory
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const color = CATEGORY_COLORS[category]
  const seed = seedOf(slug)
  const shiftX = (seed % 120) - 60
  const shiftY = ((seed >> 7) % 80) - 40
  const tilt = ((seed >> 13) % 9) - 4
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 size-full"
      data-testid="drawn-cover"
      preserveAspectRatio="xMidYMid slice"
      viewBox="0 0 1280 720"
    >
      <defs>
        <filter height="160%" id={`${id}-bleed`} width="160%" x="-30%" y="-30%">
          <feTurbulence
            baseFrequency="0.011"
            numOctaves="3"
            seed={seed % 97}
            type="fractalNoise"
          />
          <feDisplacementMap in="SourceGraphic" scale="70" />
          <feGaussianBlur stdDeviation="14" />
        </filter>
        <radialGradient id={`${id}-wash`}>
          <stop offset="0%" stopColor={color} stopOpacity="0.34" />
          <stop offset="70%" stopColor={color} stopOpacity="0.12" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-violet`}>
          <stop offset="0%" stopColor="#5b3a9e" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#5b3a9e" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect fill="#fbfaf7" height="720" width="1280" />
      <g filter={`url(#${id}-bleed)`}>
        <ellipse
          cx={360 + shiftX}
          cy={330 + shiftY}
          fill={`url(#${id}-wash)`}
          rx="420"
          ry="300"
        />
        <ellipse
          cx={930 - shiftX}
          cy={420 - shiftY}
          fill={`url(#${id}-violet)`}
          rx="440"
          ry="320"
        />
        <ellipse
          cx={820 + shiftY}
          cy={170 + shiftX / 3}
          fill={`url(#${id}-wash)`}
          rx="260"
          ry="160"
        />
      </g>
      <g transform={`translate(640 70) scale(2.35) rotate(${tilt} 130 120)`}>
        <path
          d={LOUISIANA_OUTLINE_PATH}
          fill={color}
          fillOpacity="0.14"
          transform="translate(9 8)"
        />
        <path
          d={LOUISIANA_OUTLINE_PATH}
          fill="#fff"
          fillOpacity="0.72"
          stroke={color}
          strokeLinejoin="round"
          strokeOpacity="0.55"
          strokeWidth="1.3"
        />
      </g>
      <g
        fill="none"
        stroke={color}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.85"
        strokeWidth="7"
        transform="translate(150 190)"
      >
        <Motif category={category} />
      </g>
    </svg>
  )
}

// Line drawings in a 340 by 340 box.
function Motif({ category }: { category: ReceiptCategory }) {
  switch (category) {
    case 'utilities':
      return (
        <>
          <path d="M120 330 L170 40 L220 330 M138 230 H202 M150 150 H190 M90 80 H250 M110 80 L170 150 L230 80" />
          <path
            d="M20 120 Q120 60 170 40 Q220 60 320 120"
            strokeOpacity="0.45"
          />
          <path d="M290 170 L255 245 H295 L262 320" strokeWidth="9" />
        </>
      )
    case 'tax_breaks':
      return (
        <>
          <path d="M20 330 V200 L90 240 V200 L160 240 V120 H200 V240 H230 V90 H270 V330 Z" />
          <path
            d="M215 70 Q205 40 225 20 M250 50 Q245 25 262 8"
            strokeOpacity="0.5"
          />
          <circle cx="70" cy="80" r="16" />
          <circle cx="140" cy="150" r="16" />
          <path d="M150 60 L60 170" />
        </>
      )
    case 'taxes_fees':
      return (
        <>
          <ellipse cx="170" cy="300" rx="110" ry="28" />
          <path d="M60 300 V250 M280 300 V250" />
          <ellipse cx="170" cy="250" rx="110" ry="28" />
          <path d="M60 250 V200 M280 250 V200" />
          <ellipse cx="170" cy="200" rx="110" ry="28" />
          <path d="M170 40 V140 M140 70 Q170 50 200 70 Q200 90 170 92 Q140 94 140 114 Q170 134 200 114" />
        </>
      )
    case 'contracts_spending':
      return (
        <>
          <path d="M60 20 H230 L290 80 V330 H60 Z M230 20 V80 H290" />
          <path
            d="M100 120 H250 M100 165 H250 M100 210 H210"
            strokeOpacity="0.55"
          />
          <path d="M100 285 Q125 250 145 285 T190 280 Q215 260 250 280" />
        </>
      )
    case 'audit_waste':
      return (
        <>
          <path d="M40 30 H220 V300 H40 Z" strokeOpacity="0.5" />
          <path d="M75 80 H185 M75 125 H185 M75 170 H150" strokeOpacity="0.4" />
          <circle cx="200" cy="200" r="80" />
          <path d="M258 258 L320 320" strokeWidth="14" />
        </>
      )
    case 'industry_land':
      return (
        <>
          <path d="M30 330 H320" />
          <path d="M50 330 V170 H150 V330 M180 330 V120 H300 V330" />
          <path
            d="M80 210 H120 M80 250 H120 M80 290 H120 M210 160 H270 M210 200 H270 M210 240 H270 M210 280 H270"
            strokeOpacity="0.55"
          />
          <path d="M240 120 V60 M270 120 V80" />
        </>
      )
    case 'coastal_infra':
      return (
        <>
          <path d="M10 220 Q50 190 90 220 T170 220 T250 220 T330 220" />
          <path
            d="M10 270 Q50 240 90 270 T170 270 T250 270 T330 270"
            strokeOpacity="0.65"
          />
          <path
            d="M10 320 Q50 290 90 320 T170 320 T250 320 T330 320"
            strokeOpacity="0.4"
          />
          <path d="M80 190 Q75 120 95 60 M110 195 Q110 140 130 100 M140 195 Q150 150 175 125 M60 195 Q50 150 35 120" />
        </>
      )
    case 'other':
      return (
        <>
          <circle cx="170" cy="170" r="140" strokeOpacity="0.35" />
          <circle cx="170" cy="170" r="90" strokeOpacity="0.6" />
          <path d="M170 90 C120 90 105 150 170 240 C235 150 220 90 170 90 Z" />
          <circle cx="170" cy="140" r="18" />
        </>
      )
  }
}
