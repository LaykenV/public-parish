import { Link } from '@tanstack/react-router'

import { ExternalLink } from './external-link'
import { PageTitle } from './section'

const WIDTHS = {
  reading: 'max-w-[720px]',
  wide: 'max-w-[1120px]',
} as const

const navLink =
  'inline-flex min-h-11 items-center rounded-full px-4 text-[15px] font-[550] no-underline'
const navLinkLight = `${navLink} text-ink hover:bg-surface aria-[current=page]:bg-violet-tint aria-[current=page]:text-violet-deep`
// On the home page the header sits on the dark hero band.
const navLinkDark = `${navLink} text-white hover:bg-white/10 focus-visible:outline-white`

// The frame for every page: the pelican and two links on top, one footer line.
export function SiteShell({
  width = 'reading',
  hero,
  children,
}: {
  width?: keyof typeof WIDTHS
  // A full-width band at the top of the page, such as the home hero. It runs
  // up under the header, so the header turns white on dark. Every page
  // without one keeps the white header.
  hero?: React.ReactNode
  children: React.ReactNode
}) {
  const link = hero ? navLinkDark : navLinkLight
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        className="sr-only z-10 rounded-full bg-ink px-4 py-3 font-semibold text-white focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
        href="#main"
      >
        Skip to content
      </a>
      <header
        className={hero ? 'relative z-3 px-4 sm:px-6' : 'px-4 sm:px-6'}
        data-header={hero ? 'dark' : 'light'}
      >
        <div className="mx-auto flex h-16 max-w-[1120px] items-center justify-between gap-3">
          <Link
            className={`flex min-h-11 items-center gap-2.5 no-underline ${hero ? 'text-white focus-visible:outline-white' : 'text-ink'}`}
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
            <Link className={link} to="/ask">
              Ask
            </Link>
            <Link className={link} to="/following">
              Alerts
            </Link>
          </nav>
        </div>
      </header>
      <main className="flex-1 pb-20" id="main">
        {hero}
        <div className={`px-4 sm:px-6 ${hero ? '' : 'pt-6 sm:pt-10'}`}>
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
