import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { UnsubscribePage } from '../features/alerts/unsubscribe-page'

export const Route = createFileRoute('/email/unsubscribe/$token')({
  head: () => ({ meta: [{ title: 'Unsubscribe | Public Parish' }] }),
  component: Unsubscribe,
})

function Unsubscribe() {
  const { token } = Route.useParams()
  return (
    <SiteShell>
      <UnsubscribePage key={token} token={token} />
    </SiteShell>
  )
}
