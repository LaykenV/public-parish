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
          'See which records Public Parish is set up to check in your parish. Learn how we check receipts, who runs the site and how to report a mistake.',
      },
    ],
  }),
  component: () => (
    <SiteShell>
      <AboutPage />
    </SiteShell>
  ),
})
