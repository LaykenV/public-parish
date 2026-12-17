import { createFileRoute } from '@tanstack/react-router'
import { SiteShell } from '../components/site-shell'
import { HomeHero } from '../features/home/home-hero'
import { HomePage } from '../features/home/home-page'
import { parseTopics } from '../features/home/topics'
import { parsePlace } from '../lib/labels'

export const Route = createFileRoute('/')({
  validateSearch: (s: Record<string, unknown>) => {
    const place = parsePlace(s.place),
      topic = parseTopics(s.topic).join(',')
    return {
      ...(place ? { place } : {}),
      ...(topic ? { topic } : {}),
      ...(s.saved === true ? { saved: true } : {}),
    }
  },
  component: Home,
})
function Home() {
  const { place, topic, saved } = Route.useSearch()
  return (
    <SiteShell
      width="feed"
      place={place}
      hero={place || saved ? null : <HomeHero />}
    >
      <HomePage place={place} topics={parseTopics(topic)} saved={saved} />
    </SiteShell>
  )
}
