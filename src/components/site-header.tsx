import { Link, useLocation } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../../convex/_generated/api'
import type { JurisdictionSlug } from '../../convex/validators'
import { useAsk } from '../features/ask/ask-provider'
import { SEEDED_FEATURED } from '../features/home/featured-trackers'
import { ParishPicker, useChoosePlace } from '../features/home/parish-picker'
import { trackerName } from '../features/tracker/tracker-name'
import { PLACE_SHORT } from '../lib/labels'
import { rememberedPlace, rememberPlace } from '../lib/remembered-place'
import { Icon } from './icon'
import { Sheet } from './sheet'
import { TrackerArt } from './tracker-art'

function Trackers({ close }: { close: () => void }) {
  const live = useQuery(api.trackers.featured)
  return (
    <Sheet title="Trackers" close={close}>
      <div className="sheet-list">
        {(live ?? SEEDED_FEATURED).map((t) => (
          <Link
            key={t.slug}
            to="/tracker/$slug"
            params={{ slug: t.slug }}
            onClick={close}
          >
            <TrackerArt
              className="w-16 shrink-0 rounded-lg"
              sizes="64px"
              category={t.category}
              slug={t.slug}
              coverUrl={
                'coverUrl' in t && typeof t.coverUrl === 'string'
                  ? t.coverUrl
                  : undefined
              }
            />
            <span className="flex-1">{trackerName(t)}</span>
            <Icon name="go" />
          </Link>
        ))}
      </div>
    </Sheet>
  )
}

export function SiteHeader({
  place: currentPlace,
}: {
  place?: JurisdictionSlug
}) {
  const { openAsk } = useAsk()
  const path = useLocation({ select: (l) => l.pathname })
  const saved = useLocation({ select: (l) => l.search.saved })
  const place =
    currentPlace ?? (path !== '/' || saved ? rememberedPlace() : undefined)
  const [panel, setPanel] = useState<'menu' | 'places' | 'trackers' | null>(
    null,
  )
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains('dark'),
  )
  const [scrolled, setScrolled] = useState(() => window.scrollY > 10)
  const menu = useRef<HTMLDialogElement>(null)
  const choose = useChoosePlace()
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 10)
    const mq = matchMedia('(min-width:851px)')
    const resize = () => {
      if (mq.matches && menu.current?.open) menu.current.close()
    }
    const scheme = matchMedia('(prefers-color-scheme:dark)')
    const sync = () => {
      try {
        if (!localStorage.getItem('pp-theme')) setDark(scheme.matches)
      } catch {
        setDark(scheme.matches)
      }
    }
    window.addEventListener('scroll', update, { passive: true })
    mq.addEventListener('change', resize)
    scheme.addEventListener('change', sync)
    return () => {
      window.removeEventListener('scroll', update)
      mq.removeEventListener('change', resize)
      scheme.removeEventListener('change', sync)
    }
  }, [])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    const themeColor = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    )
    if (themeColor)
      themeColor.content = getComputedStyle(root)
        .getPropertyValue('--paper-top')
        .trim()
  }, [dark])
  function toggle() {
    try {
      localStorage.setItem('pp-theme', dark ? 'light' : 'dark')
    } catch {
      /* theme still applies */
    }
    setDark(!dark)
  }
  function ask() {
    const [, kind, slug] = path.split('/')
    openAsk({
      place,
      receiptSlug: kind === 'receipt' ? slug : undefined,
      trackerSlug: kind === 'tracker' ? slug : undefined,
    })
  }
  async function fold(next?: () => void) {
    const node = menu.current
    if (!node?.open || node.classList.contains('closing')) return
    node.classList.add('closing')
    const animation = node
      .getAnimations()
      .find((a) => a instanceof CSSAnimation && a.animationName === 'menu-fold')
    if (animation) await animation.finished.catch(() => {})
    node.classList.remove('closing')
    node.close()
    setPanel(null)
    next?.()
  }
  const identity = (
    <div className="site-identity">
      <Link
        className="paper-brand"
        aria-label="Public Parish home"
        to="/"
        onClick={() => {
          rememberPlace()
          void fold()
        }}
      >
        <img src="/brand/pelican-320.webp" alt="" />
        {!place && 'Public Parish'}
      </Link>
      {place && (
        <button
          className="paper-brand"
          aria-haspopup="dialog"
          aria-label={PLACE_SHORT[place] + ', change parish'}
          onClick={() => {
            if (menu.current?.open) void fold(() => setPanel('places'))
            else setPanel('places')
          }}
        >
          <span>{PLACE_SHORT[place]}</span>
          <Icon name="down" />
        </button>
      )}
    </div>
  )
  const theme = dark ? 'Use light paper' : 'Use dark paper'
  return (
    <>
      <header className={'site-head' + (scrolled ? ' is-scrolled' : '')}>
        <div className="site-bar">
          {identity}
          <nav aria-label="Main">
            <button onClick={ask}>
              <Icon name="chat" />
              Ask
            </button>
            <button
              className="desktop-only"
              onClick={() => setPanel('trackers')}
            >
              Trackers
            </button>
            <Link className="desktop-only" to="/" search={{ saved: true }}>
              <Icon name="saved" />
              Saved
            </Link>
            <Link className="desktop-only" to="/following" search={{ place }}>
              <Icon name="alerts" />
              Alerts
            </Link>
            <button
              className="paper-icon desktop-only"
              aria-label={theme}
              onClick={toggle}
            >
              <Icon name={dark ? 'sun' : 'moon'} />
            </button>
            <button
              className="paper-icon phone-only"
              aria-label="Menu"
              aria-expanded={panel === 'menu'}
              aria-controls="site-menu"
              onClick={(event) => {
                setPanel('menu')
                menu.current?.toggleAttribute(
                  'data-pointer-open',
                  event.detail > 0 ||
                    !event.currentTarget.matches(':focus-visible'),
                )
                menu.current?.showModal()
              }}
            >
              <Icon name="menu" />
            </button>
          </nav>
        </div>
      </header>
      <dialog
        className="site-menu"
        id="site-menu"
        aria-label="Menu"
        ref={menu}
        onKeyDown={() => menu.current?.removeAttribute('data-pointer-open')}
        onCancel={(e) => {
          e.preventDefault()
          void fold()
        }}
        onClose={() => setPanel((p) => (p === 'menu' ? null : p))}
        onClick={(e) => {
          if (e.target === e.currentTarget) void fold()
        }}
      >
        <div>
          <div className="site-bar">
            {identity}
            <div className="menu-actions">
              <button
                className="paper-icon"
                aria-label={
                  dark ? 'Switch to light theme' : 'Switch to dark theme'
                }
                onClick={toggle}
              >
                <Icon name={dark ? 'sun' : 'moon'} />
              </button>
              <button
                className="paper-icon"
                aria-label="Close menu"
                onClick={() => void fold()}
              >
                <Icon name="close" />
              </button>
            </div>
          </div>
          <nav>
            <button onClick={() => void fold(() => choose())}>
              All receipts
            </button>
            <button onClick={() => void fold(() => setPanel('places'))}>
              Find your parish
            </button>
            <button onClick={() => void fold(() => setPanel('trackers'))}>
              Trackers
            </button>
            <Link to="/" search={{ saved: true }} onClick={() => void fold()}>
              Saved receipts
            </Link>
            <Link
              to="/following"
              search={{ place }}
              onClick={() => void fold()}
            >
              Alerts
            </Link>
          </nav>
        </div>
      </dialog>
      {panel === 'places' && (
        <ParishPicker close={() => setPanel(null)} place={place} />
      )}
      {panel === 'trackers' && <Trackers close={() => setPanel(null)} />}
    </>
  )
}
