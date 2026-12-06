import { Link } from '@tanstack/react-router'

// The transitional frame until the v2 screens land. Wave 4 replaces it.
export function SiteShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-4">
          <Link className="flex items-center gap-2 font-semibold" to="/">
            <img
              alt=""
              className="size-8"
              height={32}
              src="/brand-mark.svg?v=pelican-tile"
              width={32}
            />
            Public Parish
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8" id="main">
        {children}
      </main>
      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-3xl flex-wrap gap-x-6 gap-y-2 px-4 py-6 text-sm text-muted-foreground">
          <p>
            Free and nonpartisan. Built by{' '}
            <a className="underline" href="https://www.varholdt.com">
              Layken Varholdt
            </a>
            .
          </p>
          <Link className="underline" to="/privacy">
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
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="mt-3 text-muted-foreground">
        Public Parish is being rebuilt, so some old pages are gone.{' '}
        <Link className="underline" to="/">
          Go to the home page
        </Link>
        .
      </p>
    </SiteShell>
  )
}

export function RouteError() {
  return (
    <SiteShell>
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="mt-3">
        Reload the page. If it keeps happening, try again later.
      </p>
    </SiteShell>
  )
}
