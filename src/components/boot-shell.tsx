import { LOUISIANA_OUTLINE_PATH } from '../features/home/louisiana-path'
import { Chevron, SearchIcon } from '../features/home/parish-picker'
import { placeName, trackedParishes } from '../features/home/parishes'

// The first paint, before the app's script loads. The page is prerendered
// once for every path, so this is what the HTML holds. On the home page it
// is the header and the plum hero with the Ask card, so a visitor from a
// video sees the brand at once instead of a white screen. On every other
// path the inline script in the head adds .pp-inner to <html>, and only the
// plain white header shows. Plain markup only: no router links and no data,
// so the server and the first client render match exactly.
export const BOOT_ROUTE_SCRIPT =
  "if(location.pathname!=='/')document.documentElement.classList.add('pp-inner')"

const navLink =
  'inline-flex min-h-11 items-center rounded-full px-4 text-[15px] font-[550] no-underline'

export function BootShell() {
  const quick = (['louisiana', ...trackedParishes(undefined)] as const).slice(
    0,
    4,
  )
  return (
    <div aria-busy="true" className="pp-boot">
      <div className="pp-boot-home flex min-h-dvh flex-col">
        <BootHeader dark />
        <div className="flex-1 pb-20">
          <section className="hero-band">
            <div aria-hidden="true" className="hero-backdrop">
              <div className="hero-glow" />
              <div className="hero-dots" />
              <svg className="hero-state" viewBox="0 0 260 240">
                <path d={LOUISIANA_OUTLINE_PATH} />
              </svg>
            </div>
            <div className="hero">
              <p className="hero-title text-balance">
                Understand what Louisiana&rsquo;s government is deciding.
              </p>
              <p className="hero-sub">
                Plain English. Every claim linked to the official PDF. Built by{' '}
                <a href="https://www.varholdt.com">Layken Varholdt</a>.
              </p>
              <div className="spotlight">
                <div className="chooser">
                  <div className="picker">
                    <div className="picker-trigger">
                      <span className="picker-name">
                        <span className="picker-wide">All Louisiana</span>
                        <span className="picker-narrow">
                          Choose your parish
                        </span>
                      </span>
                      <Chevron />
                    </div>
                  </div>
                  <div className="quick">
                    {quick.map((slug) => (
                      <span
                        className="quick-item inline-flex items-center justify-center"
                        key={slug}
                      >
                        {placeName(slug)}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="hero-ask">
                  <SearchIcon className="hero-ask-icon" />
                  {/* home-hero.css sets display and color on the
                      input class, so the look-alike sets them inline. */}
                  <div
                    className="hero-ask-input"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      color: '#8b8798',
                      textAlign: 'left',
                    }}
                  >
                    Ask public records…
                  </div>
                  <span className="hero-ask-button inline-flex items-center">
                    Ask
                  </span>
                </div>
                <p className="spotlight-note">
                  Answers come only from official records on file.
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
      <div className="pp-boot-inner min-h-dvh">
        <BootHeader dark={false} />
      </div>
    </div>
  )
}

// The site header from SiteShell, as plain links.
function BootHeader({ dark }: { dark: boolean }) {
  const link = dark ? `${navLink} text-white` : `${navLink} text-ink`
  return (
    <header className={dark ? 'relative z-3 px-4 sm:px-6' : 'px-4 sm:px-6'}>
      <div className="mx-auto flex h-16 max-w-[1120px] items-center justify-between gap-3">
        <a
          className={`flex min-h-11 items-center gap-2.5 no-underline ${dark ? 'text-white' : 'text-ink'}`}
          href="/"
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
        </a>
        <nav aria-label="Main" className="-mr-2 flex gap-1">
          <a className={link} href="/ask">
            Ask
          </a>
          <a className={link} href="/following">
            Alerts
          </a>
        </nav>
      </div>
    </header>
  )
}
