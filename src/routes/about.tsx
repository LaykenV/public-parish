import { createFileRoute } from '@tanstack/react-router'

import { SiteShell } from '../components/site-shell'
import { AboutPage } from '../features/about/about-page'
import { parsePlace } from '../lib/labels'

export const Route = createFileRoute('/about')({
  validateSearch: (search: Record<string, unknown>) => {
    const place = parsePlace(search.place)
    return { ...(place ? { place } : {}) }
  },
  head: () => ({
    meta: [
      { title: 'How Public Parish works' },
      {
        name: 'description',
        content:
          'Look up the records Public Parish checks in your parish. See how we choose and verify receipts, report a mistake and read our funding rules.',
      },
    ],
  }),
  component: () => (
    <SiteShell>
      <AboutPage />
    </SiteShell>
  ),
})
