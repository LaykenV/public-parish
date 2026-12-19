import { createFileRoute } from '@tanstack/react-router'

import { api } from '../../convex/_generated/api'
import { SiteShell } from '../components/site-shell'
import { MatterPage } from '../features/v3/matter-page'
import { convexClient } from '../integrations/convex/provider'
import { withTimeout } from '../lib/with-timeout'

export const Route = createFileRoute('/matter/$slug')({
  loader: async ({ params, preload }) => {
    if (!preload && typeof window !== 'undefined') {
      convexClient?.prewarmQuery({
        query: api.v3.public.getMatterBySlug,
        args: { slug: params.slug },
      })
    }
    return {
      data: await withTimeout(
        convexClient?.query(api.v3.public.getMatterBySlug, {
          slug: params.slug,
        }),
      ),
    }
  },
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData?.data?.matter
          ? `${loaderData.data.matter.title} | Public Parish`
          : 'Public record | Public Parish',
      },
    ],
  }),
  component: MatterRoute,
})

function MatterRoute() {
  const { slug } = Route.useParams()
  const { data } = Route.useLoaderData()
  return (
    <SiteShell>
      <MatterPage initial={data} key={slug} slug={slug} />
    </SiteShell>
  )
}
