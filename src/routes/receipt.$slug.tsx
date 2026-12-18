import { noticeHeadline, receiptDisplay } from '../lib/receipt-display'
import { chicagoDay } from '../lib/chicago-day'
import { createFileRoute } from '@tanstack/react-router'

import { api } from '../../convex/_generated/api'
import { SiteShell } from '../components/site-shell'
import { ReceiptPage } from '../features/receipt/receipt-page'
import { convexClient } from '../integrations/convex/provider'
import { withTimeout } from '../lib/with-timeout'

export const Route = createFileRoute('/receipt/$slug')({
  loader: async ({ params, preload }) => {
    // Hold the subscription across the loader -> useQuery handoff on actual
    // navigation so ReceiptPage attaches immediately without refetching.
    if (!preload && typeof window !== 'undefined') {
      convexClient?.prewarmQuery({
        query: api.receipts.public.bySlug,
        args: { slug: params.slug },
      })
    }
    return {
      receipt: await withTimeout(
        convexClient?.query(api.receipts.public.bySlug, { slug: params.slug }),
      ),
    }
  },
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData?.receipt?.archive?.notices.length
          ? 'Updated record | Public Parish'
          : loaderData?.receipt?.archive ||
              loaderData?.receipt?.decision?.archived
            ? 'Archived record | Public Parish'
            : loaderData?.receipt
              ? `${noticeHeadline(loaderData.receipt.headline, receiptDisplay(loaderData.receipt, chicagoDay()))} | Public Parish`
              : 'Receipt | Public Parish',
      },
    ],
  }),
  component: Receipt,
})

function Receipt() {
  const { slug } = Route.useParams()
  const { receipt } = Route.useLoaderData()
  return (
    <SiteShell>
      <ReceiptPage initial={receipt} key={slug} slug={slug} />
    </SiteShell>
  )
}
