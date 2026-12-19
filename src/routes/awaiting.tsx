import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { AwaitingPage } from '../features/v3/awaiting-page'
import type { AwaitingTab } from '../features/v3/awaiting-page'
import { parsePlace } from '../lib/labels'

export const Route = createFileRoute('/awaiting')({
  validateSearch: (search: Record<string, unknown>) => {
    const place = parsePlace(search.place)
    const tab: AwaitingTab | undefined =
      search.tab === 'awaiting' || search.tab === 'missing'
        ? search.tab
        : undefined
    return {
      ...(place ? { place } : {}),
      ...(tab ? { tab } : {}),
    }
  },
  head: () => ({
    meta: [{ title: 'Awaiting results & missing records | Public Parish' }],
  }),
  component: AwaitingRoute,
})

function AwaitingRoute() {
  const { place, tab } = Route.useSearch()
  return (
    <SiteShell width="feed">
      <AwaitingPage
        initialTab={tab ?? 'awaiting'}
        key={`${place ?? ''}:${tab ?? ''}`}
        place={place}
      />
    </SiteShell>
  )
}
