import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { ManageAlertsPage } from '../features/alerts/manage-alerts-page'

export const Route = createFileRoute('/email/manage/$token')({
  head: () => ({ meta: [{ title: 'Your alerts | Public Parish' }] }),
  component: ManageAlerts,
})

function ManageAlerts() {
  const { token } = Route.useParams()
  return (
    <SiteShell>
      <ManageAlertsPage key={token} token={token} />
    </SiteShell>
  )
}
