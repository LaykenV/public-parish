import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import { Suspense, lazy, useLayoutEffect, useState } from 'react'

import { BOOT_ROUTE_SCRIPT, BootShell } from '../components/boot-shell'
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
        title:
          'Public Parish | Understand what Louisiana’s government is deciding',
      },
      {
        name: 'description',
        content:
          'Plain English. Every claim linked to the official PDF. Built by Layken Varholdt.',
      },
      {
        name: 'theme-color',
        content: '#FFFFFF',
      },
      {
        property: 'og:type',
        content: 'website',
      },
      {
        property: 'og:site_name',
        content: 'Public Parish',
      },
      {
        property: 'og:locale',
        content: 'en_US',
      },
      {
        property: 'og:url',
        content: 'https://www.publicparish.com/',
      },
      {
        property: 'og:title',
        content: 'Understand what Louisiana’s government is deciding.',
      },
      {
        property: 'og:description',
        content:
          'Plain English. Every claim linked to the official PDF. Built by Layken Varholdt.',
      },
      {
        property: 'og:image',
        content: 'https://www.publicparish.com/brand/share.png?v=20261207',
      },
      {
        property: 'og:image:width',
        content: '1200',
      },
      {
        property: 'og:image:height',
        content: '630',
      },
      {
        property: 'og:image:alt',
        content:
          'Public Parish: Understand what Louisiana’s government is deciding. Plain English. Every claim linked to the official PDF.',
      },
      {
        name: 'twitter:card',
        content: 'summary_large_image',
      },
      {
        name: 'twitter:title',
        content: 'Understand what Louisiana’s government is deciding.',
      },
      {
        name: 'twitter:description',
        content:
          'Plain English. Every claim linked to the official PDF. Built by Layken Varholdt.',
      },
      {
        name: 'twitter:image',
        content: 'https://www.publicparish.com/brand/share.png?v=20261207',
      },
      {
        name: 'twitter:image:alt',
        content:
          'Public Parish: Understand what Louisiana’s government is deciding. Plain English. Every claim linked to the official PDF.',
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
  // The prerendered HTML and the first client render both hold the boot
  // shell, so hydration matches. The layout effect swaps in the app before
  // the browser paints again.
  const [mounted, setMounted] = useState(false)
  useLayoutEffect(() => setMounted(true), [])
  return (
    // The boot script adds .pp-inner to <html> before hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: BOOT_ROUTE_SCRIPT }} />
      </head>
      <body>
        {mounted ? (
          <ConvexProvider>
            {children}
            <Suspense>
              <Devtools />
            </Suspense>
          </ConvexProvider>
        ) : (
          <BootShell />
        )}
        <Scripts />
      </body>
    </html>
  )
}
