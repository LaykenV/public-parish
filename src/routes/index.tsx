import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { HomePage } from '../features/home/home-page'
import { parseCategory, parsePlace } from '../lib/labels'

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>) => {
    const place = parsePlace(search.place)
    const topic = parseCategory(search.topic)
    return { ...(place ? { place } : {}), ...(topic ? { topic } : {}) }
  },
  component: Home,
})

function Home() {
  const { place, topic } = Route.useSearch()
  return (
    <SiteShell width="wide">
      <HomePage place={place} topic={topic} />
    </SiteShell>
  )
}
