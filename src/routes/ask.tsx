import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMemo } from 'react'

import { AskChat } from '../features/ask/ask-page'
import type { AskOptions } from '../features/ask/ask-provider'
import { parseQuestion } from '../features/ask/prefill'
import { parsePlace } from '../lib/labels'

function parseMatterSlug(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const slug = value.trim()
  return /^[a-z0-9][a-z0-9-]{0,255}$/.test(slug) ? slug : undefined
}

export const Route = createFileRoute('/ask')({
  validateSearch: (search: Record<string, unknown>) => {
    const q = parseQuestion(search.q)
    const place = parsePlace(search.place)
    const matter = parseMatterSlug(search.matter)
    return {
      ...(q ? { q } : {}),
      ...(place ? { place } : {}),
      ...(matter ? { matter } : {}),
    }
  },
  head: () => ({ meta: [{ title: 'Ask | Public Parish' }] }),
  component: Ask,
})

function Ask() {
  const search = Route.useSearch()
  const navigate = useNavigate()
  const options = useMemo<AskOptions>(
    () => ({
      ...(search.place ? { place: search.place } : {}),
      ...(search.matter ? { matterSlug: search.matter } : {}),
    }),
    [search.place, search.matter],
  )
  return (
    <main className="ask-page" id="main">
      <AskChat
        open
        linkedQuestion={search.q}
        onLinkedSend={() =>
          void navigate({
            to: '/ask',
            search: {
              ...(search.place ? { place: search.place } : {}),
              ...(search.matter ? { matter: search.matter } : {}),
            },
            replace: true,
          })
        }
        options={options}
        close={() =>
          search.matter
            ? void navigate({
                to: '/matter/$slug',
                params: { slug: search.matter },
              })
            : void navigate({ to: '/', search: { place: search.place } })
        }
        clearPlace={() => void navigate({ to: '/ask', replace: true })}
      />
    </main>
  )
}
