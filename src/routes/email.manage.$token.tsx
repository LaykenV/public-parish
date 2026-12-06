import { createFileRoute } from '@tanstack/react-router'

import { ManageAlertsPage } from '../features/site/manage-alerts-page'
import { SiteShell } from '../features/site/site-shell'

export const Route = createFileRoute('/email/manage/$token')({
  component: ManageAlerts,
})

function ManageAlerts() {
  const { token } = Route.useParams()
  return (
    <SiteShell>
      <ManageAlertsPage token={token} />
    </SiteShell>
  )
}
