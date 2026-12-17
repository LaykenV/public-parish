import { createFileRoute, useNavigate } from '@tanstack/react-router'

import { AskChat } from '../features/ask/ask-page'
import { parseQuestion } from '../features/ask/prefill'
import { parsePlace } from '../lib/labels'

export const Route = createFileRoute('/ask')({
  validateSearch: (search: Record<string, unknown>) => {
    const q = parseQuestion(search.q)
    const place = parsePlace(search.place)
    return { ...(q ? { q } : {}), ...(place ? { place } : {}) }
  },
  head: () => ({ meta: [{ title: 'Ask | Public Parish' }] }),
  component: Ask,
})

function Ask() {
  const options = Route.useSearch()
  const navigate = useNavigate()
  return (
    <main className="ask-page" id="main">
      <AskChat
        open
        linkedQuestion={options.q}
        onLinkedSend={() =>
          void navigate({
            to: '/ask',
            search: { place: options.place },
            replace: true,
          })
        }
        options={options}
        close={() =>
          void navigate({ to: '/', search: { place: options.place } })
        }
        clearPlace={() => void navigate({ to: '/ask', replace: true })}
      />
    </main>
  )
}
