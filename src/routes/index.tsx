import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { HomePage } from '../features/home/home-page'
import { parsePlace } from '../features/home/places'

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>) => {
    const place = parsePlace(search.place)
    return place ? { place } : {}
  },
  component: Home,
})

function Home() {
  const { place } = Route.useSearch()
  return (
    <SiteShell width="wide">
      <HomePage place={place} />
    </SiteShell>
  )
}
