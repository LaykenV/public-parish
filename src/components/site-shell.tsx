import { Link } from '@tanstack/react-router'

import { useFeedPlace } from '../features/home/feed-navigation'
import { ExternalLink } from './external-link'
import { PageTitle } from './section'

import { SiteHeader } from './site-header'

const WIDTHS = {
  reading: 'max-w-[708px]',
  wide: 'max-w-[1120px]',
  feed: 'max-w-[822px]',
}
export function SiteShell({
  width = 'reading',
  hero,
  children,
}: {
  width?: keyof typeof WIDTHS
  hero?: React.ReactNode
  children: React.ReactNode
}) {
  const place = useFeedPlace()
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        className="sr-only z-10 rounded-full bg-ink px-4 py-3 font-semibold text-canvas focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
        href="#main"
      >
        Skip to content
      </a>
      <SiteHeader />
      <main className="flex-1 pb-12" id="main">
        {hero}
        <div
          className={`paper-gutter ${width === 'feed' ? '' : 'pt-3 sm:pt-6'}`}
        >
          <div className={`mx-auto w-full ${WIDTHS[width]}`}>{children}</div>
        </div>
      </main>
      <footer className="border-t border-line px-4 sm:px-6">
        <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-x-6 py-5 text-[15px] text-ink-soft">
          <p>
            Free and nonpartisan. Built by{' '}
            <ExternalLink href="https://www.varholdt.com">
              Layken Varholdt
            </ExternalLink>
            .
          </p>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5">
            <Link className="link-quiet" to="/about" search={{ place }}>
              How Public Parish works
            </Link>
            <Link className="link-quiet" to="/privacy">
              Privacy
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}

export function NotFound() {
  return (
    <SiteShell>
      <PageTitle>Page not found</PageTitle>
      <p className="reading mt-4 text-ink-soft">
        This page is not here. <Link to="/">Go to the home page</Link>.
      </p>
    </SiteShell>
  )
}

export function RouteError() {
  return (
    <SiteShell>
      <PageTitle>Something went wrong</PageTitle>
      <p className="reading mt-4 text-ink-soft">
        Reload the page. If it keeps happening, try again later.
      </p>
    </SiteShell>
  )
}
