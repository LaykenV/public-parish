import { createFileRoute } from '@tanstack/react-router'

import { PrivacyPage } from '../features/site/privacy-page'
import { SiteShell } from '../features/site/site-shell'

export const Route = createFileRoute('/privacy')({
  component: Privacy,
})

function Privacy() {
  return (
    <SiteShell>
      <PrivacyPage />
    </SiteShell>
  )
}
