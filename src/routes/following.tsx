import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { FollowingPage } from '../features/alerts/following-page'
import { parsePlace } from '../lib/labels'

export const Route = createFileRoute('/following')({
  validateSearch: (search: Record<string, unknown>) => {
    const place = parsePlace(search.place)
    const tracker =
      typeof search.tracker === 'string' &&
      /^[a-z0-9-]{1,100}$/.test(search.tracker)
        ? search.tracker
        : undefined
    return { ...(place ? { place } : {}), ...(tracker ? { tracker } : {}) }
  },
  head: () => ({ meta: [{ title: 'Get alerts | Public Parish' }] }),
  component: Following,
})

function Following() {
  const { place, tracker } = Route.useSearch()
  return (
    <SiteShell>
      <FollowingPage
        key={`${place ?? ''}:${tracker ?? ''}`}
        place={place}
        tracker={tracker}
      />
    </SiteShell>
  )
}
