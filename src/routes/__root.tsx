import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import { Suspense, lazy } from 'react'

import { NotFound } from '../components/site-shell'
import ConvexProvider from '../integrations/convex/provider'

import appCss from '../styles.css?url'

// Devtools stay out of the production bundle.
const Devtools = import.meta.env.DEV
  ? lazy(() => import('../integrations/devtools/devtools'))
  : () => null

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content:
          'width=device-width, initial-scale=1, interactive-widget=resizes-content',
      },
      {
        title: 'Public Parish | What Louisiana government does with your money',
      },
      {
        name: 'description',
        content:
          'Plain-English receipts on Louisiana taxes, bills, and public spending. Every claim links to the official document.',
      },
      {
        name: 'theme-color',
        content: '#FFFFFF',
      },
      {
        property: 'og:image',
        content: 'https://www.publicparish.com/brand/share.png',
      },
      {
        property: 'og:image:alt',
        content: 'Public Parish, a violet pelican with a folded-paper wing.',
      },
      {
        name: 'twitter:card',
        content: 'summary_large_image',
      },
    ],
    links: [
      {
        rel: 'icon',
        href: '/favicon-32.png?v=pelican-tile',
        type: 'image/png',
        sizes: '32x32',
      },
      {
        rel: 'icon',
        href: '/brand-mark.svg?v=pelican-tile',
        type: 'image/svg+xml',
        sizes: 'any',
      },
      {
        rel: 'apple-touch-icon',
        href: '/apple-touch-icon.png',
        sizes: '180x180',
      },
      {
        rel: 'stylesheet',
        href: appCss,
      },
    ],
  }),
  notFoundComponent: NotFound,
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <ConvexProvider>
          {children}
          <Suspense>
            <Devtools />
          </Suspense>
        </ConvexProvider>
        <Scripts />
      </body>
    </html>
  )
}
