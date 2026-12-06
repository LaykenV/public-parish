import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { AskPage } from '../features/ask/ask-page'

export const Route = createFileRoute('/ask')({
  head: () => ({ meta: [{ title: 'Ask | Public Parish' }] }),
  component: () => (
    <SiteShell>
      <AskPage />
    </SiteShell>
  ),
})
