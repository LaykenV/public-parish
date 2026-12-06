import { useState } from 'react'

import type { ReceiptCategory } from '../../convex/validators'
import { LOUISIANA_OUTLINE_PATH } from '../features/home/louisiana-path'
import { CATEGORY_COLORS } from '../lib/labels'

const ART = new Set(__TRACKER_ART__)

// The 16:9 artwork for a tracker, from public/trackers/<slug>.webp. A tracker
// with no file, or a file that fails to load, shows a soft tint of its
// category color with the state outline.
export function TrackerArt({
  slug,
  category,
  className = '',
  eager = false,
}: {
  slug: string
  category: ReceiptCategory
  className?: string
  eager?: boolean
}) {
  const [failed, setFailed] = useState(false)
  const hasArt = ART.has(slug) && !failed
  return (
    <div
      className={`relative aspect-video overflow-hidden bg-surface ${className}`}
      style={
        hasArt
          ? undefined
          : {
              background: `linear-gradient(135deg, color-mix(in oklab, ${CATEGORY_COLORS[category]} 16%, #fff), var(--color-violet-tint) 70%)`,
            }
      }
    >
      {hasArt ? (
        <img
          alt=""
          className="size-full object-cover"
          decoding="async"
          height={720}
          loading={eager ? 'eager' : 'lazy'}
          onError={() => setFailed(true)}
          src={`/trackers/${slug}.webp`}
          width={1280}
        />
      ) : (
        <svg
          aria-hidden="true"
          className="absolute top-1/2 right-[6%] h-[82%] -translate-y-1/2"
          viewBox="0 0 260 240"
        >
          <path
            d={LOUISIANA_OUTLINE_PATH}
            fill="#fff"
            fillOpacity="0.55"
            stroke={CATEGORY_COLORS[category]}
            strokeLinejoin="round"
            strokeOpacity="0.5"
            strokeWidth="1.5"
          />
        </svg>
      )}
    </div>
  )
}
