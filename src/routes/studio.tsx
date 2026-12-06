import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { StudioPage } from '../features/studio/studio-page'
import type { StudioTab } from '../features/studio/studio-page'

const TABS: Array<StudioTab> = ['radar', 'cards', 'health']

export const Route = createFileRoute('/studio')({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: StudioTab; slug?: string } => {
    const tab = TABS.find((value) => value === search.tab)
    const slug =
      typeof search.slug === 'string' && /^[a-z0-9-]{1,200}$/.test(search.slug)
        ? search.slug
        : undefined
    return { ...(tab ? { tab } : {}), ...(slug ? { slug } : {}) }
  },
  head: () => ({
    meta: [
      { title: 'Studio | Public Parish' },
      { name: 'robots', content: 'noindex' },
    ],
  }),
  component: Studio,
})

function Studio() {
  const { tab, slug } = Route.useSearch()
  return (
    <SiteShell width="studio">
      <StudioPage slug={slug} tab={tab ?? 'radar'} />
    </SiteShell>
  )
}
