import { createFileRoute } from '@tanstack/react-router'

import { api } from '../../convex/_generated/api'
import { BackLink } from '../components/back-link'
import { SiteShell } from '../components/site-shell'
import { TrackerPage } from '../features/tracker/tracker-page'
import { convexClient } from '../integrations/convex/provider'
import { withTimeout } from '../lib/with-timeout'

export const Route = createFileRoute('/tracker/$slug')({
  loader: async ({ params, preload }) => {
    // Hold the subscription across the loader -> useQuery handoff on actual
    // navigation so TrackerPage attaches immediately without refetching.
    if (!preload && typeof window !== 'undefined') {
      convexClient?.prewarmQuery({
        query: api.trackers.bySlug,
        args: { slug: params.slug },
      })
    }
    return {
      tracker: await withTimeout(
        convexClient?.query(api.trackers.bySlug, { slug: params.slug }),
      ),
    }
  },
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData?.tracker
          ? `${loaderData.tracker.title} | Public Parish`
          : 'Tracker | Public Parish',
      },
    ],
  }),
  component: Tracker,
})

function Tracker() {
  const { slug } = Route.useParams()
  const { tracker } = Route.useLoaderData()
  return (
    <SiteShell>
      <BackLink />
      <TrackerPage initial={tracker} key={slug} slug={slug} />
    </SiteShell>
  )
}
