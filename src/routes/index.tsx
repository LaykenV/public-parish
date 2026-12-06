import { createFileRoute } from '@tanstack/react-router'

import { HomePage } from '../features/site/home-page'
import { SiteShell } from '../features/site/site-shell'

export const Route = createFileRoute('/')({
  component: Home,
})

function Home() {
  return (
    <SiteShell>
      <HomePage />
    </SiteShell>
  )
}
