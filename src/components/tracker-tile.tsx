import { Link } from '@tanstack/react-router'

import { CATEGORY_LABELS } from '../lib/labels'
import type { Tracker } from '../lib/types'
import { TotalLabel } from './money'

export function TrackerTile({ tracker }: { tracker: Tracker }) {
  return (
    <Link
      className="press block w-[260px] flex-none snap-start border-[1.5px] border-ink bg-paper p-4 text-ink no-underline hover:bg-tape lg:w-auto"
      params={{ slug: tracker.slug }}
      to="/tracker/$slug"
    >
      <span className="label block text-ink-soft">
        {CATEGORY_LABELS[tracker.category]}
      </span>
      <span className="mt-2 line-clamp-2 block text-[18px] leading-[1.2] font-extrabold tracking-[-0.01em]">
        {tracker.title}
      </span>
      <span className="figure mt-3 block text-[17px]">
        <TotalLabel label={tracker.totalDollarsLabel} />
      </span>
      <span className="mt-1 block text-[15px] text-ink-soft">
        {tracker.statusLabel}
      </span>
    </Link>
  )
}
