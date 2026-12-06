import { Link } from '@tanstack/react-router'

import { ExternalLink } from './external-link'
import { PageTitle } from './section'

const WIDTHS = {
  reading: 'max-w-[720px]',
  wide: 'max-w-[1120px]',
} as const

const navLink =
  'inline-flex min-h-11 items-center rounded-full px-4 text-[15px] font-[550] text-ink no-underline hover:bg-surface aria-[current=page]:bg-violet-tint aria-[current=page]:text-violet-deep'

// The frame for every page: the pelican and two links on top, one footer line.
export function SiteShell({
  width = 'reading',
  children,
}: {
  width?: keyof typeof WIDTHS
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        className="sr-only z-10 rounded-full bg-ink px-4 py-3 font-semibold text-white focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
        href="#main"
      >
        Skip to content
      </a>
      <header className="px-4 sm:px-6">
        <div className="mx-auto flex h-16 max-w-[1120px] items-center justify-between gap-3">
          <Link
            className="flex min-h-11 items-center gap-2.5 text-ink no-underline"
            to="/"
          >
            <img
              alt=""
              height={32}
              src="/brand-mark.svg?v=pelican-tile"
              width={32}
            />
            <span className="text-[17px] font-[650] tracking-[-0.02em]">
              Public Parish
            </span>
          </Link>
          <nav aria-label="Main" className="-mr-2 flex gap-1">
            <Link className={navLink} to="/ask">
              Ask
            </Link>
            <Link className={navLink} to="/following">
              Alerts
            </Link>
          </nav>
        </div>
      </header>
      <main className="flex-1 px-4 pt-6 pb-20 sm:px-6 sm:pt-10" id="main">
        <div className={`mx-auto w-full ${WIDTHS[width]}`}>{children}</div>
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
          <Link className="link-quiet" to="/privacy">
            Privacy
          </Link>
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
