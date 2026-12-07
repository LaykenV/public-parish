import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { AskPage } from '../features/ask/ask-page'
import { parseQuestion } from '../features/ask/prefill'
import { parsePlace } from '../lib/labels'

export const Route = createFileRoute('/ask')({
  // The home Ask bar links here with ?q=, and ?place= when a place is picked.
  validateSearch: (search: Record<string, unknown>) => {
    const q = parseQuestion(search.q)
    const place = parsePlace(search.place)
    return { ...(q ? { q } : {}), ...(place ? { place } : {}) }
  },
  head: () => ({ meta: [{ title: 'Ask | Public Parish' }] }),
  component: Ask,
})

function Ask() {
  const { q, place } = Route.useSearch()
  return (
    <SiteShell>
      <AskPage linkedQuestion={q} place={place} />
    </SiteShell>
  )
}
