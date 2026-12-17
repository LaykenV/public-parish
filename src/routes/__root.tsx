import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import { Suspense, lazy, useLayoutEffect, useState } from 'react'

import { BOOT_ROUTE_SCRIPT, BootShell } from '../components/boot-shell'
import { NotFound } from '../components/site-shell'
import ConvexProvider from '../integrations/convex/provider'

import { FeedNavigation } from '../features/home/feed-navigation'
import { AskProvider } from '../features/ask/ask-provider'
import paperFontUrl from '@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2?url'
import appCss from '../styles.css?url'

const convexOrigin = (() => {
  try {
    return import.meta.env.VITE_CONVEX_URL
      ? new URL(import.meta.env.VITE_CONVEX_URL).origin
      : null
  } catch {
    return null
  }
})()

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
          'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content',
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
      ...(convexOrigin
        ? [
            {
              rel: 'preconnect',
              href: convexOrigin,
              crossOrigin: 'anonymous' as const,
            },
            {
              rel: 'dns-prefetch',
              href: convexOrigin,
            },
          ]
        : []),
      {
        rel: 'preload',
        as: 'font',
        type: 'font/woff2',
        href: paperFontUrl,
        crossOrigin: 'anonymous',
      },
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
    // The boot script sets dark paper and the browser color before hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <meta name="theme-color" content="#e8dbf9" suppressHydrationWarning />
        <script dangerouslySetInnerHTML={{ __html: BOOT_ROUTE_SCRIPT }} />
      </head>
      <body>
        {mounted ? (
          <ConvexProvider>
            <FeedNavigation>
              <AskProvider>{children}</AskProvider>
            </FeedNavigation>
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
