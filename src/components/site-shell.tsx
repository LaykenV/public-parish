import { Link } from '@tanstack/react-router'

import { ExternalLink } from './external-link'

const WIDTHS = {
  reading: 'max-w-[680px]',
  wide: 'max-w-[1200px]',
  studio: 'max-w-[1100px]',
} as const

const navLink =
  'inline-flex min-h-11 items-center px-2 font-bold text-ink no-underline aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:underline-offset-4'

// The frame for every page: wordmark and two links on top, one footer line.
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
        className="sr-only z-10 bg-ink px-4 py-3 font-bold text-paper focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
        href="#main"
      >
        Skip to content
      </a>
      <header className="border-b-[3px] border-ink">
        <div className="mx-auto flex h-14 max-w-[1200px] items-center justify-between gap-3 px-4 sm:px-6">
          <Link
            className="flex min-h-11 items-center gap-2 text-ink no-underline"
            to="/"
          >
            <img
              alt=""
              height={28}
              src="/brand-mark.svg?v=pelican-tile"
              width={28}
            />
            <span className="text-[17px] font-black tracking-[-0.01em] uppercase">
              Public Parish
            </span>
          </Link>
          <nav aria-label="Main" className="flex">
            <Link className={navLink} to="/ask">
              Ask
            </Link>
            <Link className={navLink} to="/following">
              Alerts
            </Link>
          </nav>
        </div>
      </header>
      <main className="flex-1 px-4 pt-6 pb-14 sm:px-6" id="main">
        <div className={`mx-auto w-full ${WIDTHS[width]}`}>{children}</div>
      </main>
      <footer className="border-t border-rule">
        <div className="mx-auto max-w-[1200px] px-4 py-6 text-[15px] text-ink-soft sm:px-6">
          <p>
            Public Parish is free, non-partisan, and built by{' '}
            <ExternalLink href="https://www.varholdt.com">
              Layken Varholdt
            </ExternalLink>
            .
          </p>
          <p className="mt-2">
            <Link to="/privacy">Privacy</Link>
          </p>
        </div>
      </footer>
    </div>
  )
}

export function NotFound() {
  return (
    <SiteShell>
      <h1 className="text-[34px] leading-[1.1] font-black tracking-[-0.02em]">
        Page not found
      </h1>
      <p className="reading mt-4">
        This page is not here. <Link to="/">Go to the home page</Link>.
      </p>
    </SiteShell>
  )
}

export function RouteError() {
  return (
    <SiteShell>
      <h1 className="text-[34px] leading-[1.1] font-black tracking-[-0.02em]">
        Something went wrong
      </h1>
      <p className="reading mt-4">
        Reload the page. If it keeps happening, try again later.
      </p>
    </SiteShell>
  )
}
