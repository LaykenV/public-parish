import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { PrivacyPage } from '../features/alerts/privacy-page'

export const Route = createFileRoute('/privacy')({
  head: () => ({ meta: [{ title: 'Privacy | Public Parish' }] }),
  component: () => (
    <SiteShell>
      <PrivacyPage />
    </SiteShell>
  ),
})
