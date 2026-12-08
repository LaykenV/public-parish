import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'

import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { ExternalLink } from '../../components/external-link'
import { MAX_QUESTION } from '../ask/prefill'
import { LOUISIANA_OUTLINE_PATH } from './louisiana-path'
import { ParishPicker, SearchIcon } from './parish-picker'
import { placeName, trackedParishes } from './parishes'
import { useHomeFilters } from './use-home-filters'

// A wide screen shows this many shortcuts beside the picker, however many
// parishes go live. A phone shows the picker alone.
const QUICK_LIMIT = 4

// The top of the band. A phone's browser bar takes this color on the home
// page, and goes back to white on every other page.
const BAND_TOP = '#1b1230'

// The top of the home page: a deep plum band with the headline, and a white
// card across its lower edge. The card picks the place and asks a question.
export function HomeHero({
  place,
  topic,
}: {
  place: JurisdictionSlug | undefined
  topic: ReceiptCategory | undefined
}) {
  const navigate = useNavigate()
  const { overview, activeTopic, show } = useHomeFilters(place, topic)
  const tracked = trackedParishes(
    overview?.places.map((entry) => entry.jurisdictionSlug),
  )
  const quick: Array<JurisdictionSlug> = (
    ['louisiana', ...tracked] as const
  ).slice(0, QUICK_LIMIT)
  const askPlace =
    place === 'louisiana' || (place && tracked.includes(place))
      ? place
      : undefined
  const question = useRef<HTMLInputElement>(null)
  useThemeColor(BAND_TOP)

  const pick = (next: JurisdictionSlug | undefined) =>
    show({ place: next, topic: activeTopic })

  return (
    <section aria-label="Introduction" className="hero-band">
      <div aria-hidden="true" className="hero-backdrop">
        <div className="hero-glow" />
        <div className="hero-dots" />
        <svg className="hero-state" viewBox="0 0 260 240">
          <path d={LOUISIANA_OUTLINE_PATH} />
        </svg>
      </div>
      <div className="hero">
        <h1 className="hero-title">
          Understand what Louisiana&rsquo;s government is deciding.
        </h1>
        <p className="hero-sub">
          Plain English. Every claim linked to the official PDF. Built by{' '}
          <ExternalLink href="https://www.varholdt.com">
            Layken Varholdt
          </ExternalLink>
          .
        </p>
        <div className="spotlight">
          <div className="chooser">
            <ParishPicker
              onPlace={pick}
              overview={overview}
              place={place}
              tracked={tracked}
            />
            <div aria-label="Jump to a place" className="quick" role="group">
              {quick.map((slug) => (
                <button
                  aria-pressed={slug === place}
                  className="quick-item"
                  key={slug}
                  // A shortcut that is already on turns the filter back off.
                  onClick={() => pick(slug === place ? undefined : slug)}
                  type="button"
                >
                  {placeName(slug)}
                </button>
              ))}
            </div>
          </div>
          <form
            className="hero-ask"
            onSubmit={(event) => {
              event.preventDefault()
              const asked = question.current?.value.trim() ?? ''
              if (!asked) {
                question.current?.focus()
                return
              }
              void navigate({
                to: '/ask',
                // A parish with no receipts has nothing to answer from, so
                // its question goes to all of Louisiana.
                search: { q: asked, ...(askPlace ? { place: askPlace } : {}) },
              })
            }}
            role="search"
          >
            <SearchIcon className="hero-ask-icon" />
            <input
              aria-label="Ask a question"
              autoComplete="off"
              className="hero-ask-input"
              enterKeyHint="search"
              maxLength={MAX_QUESTION}
              name="q"
              placeholder="Ask public records…"
              ref={question}
              type="search"
            />
            <button className="hero-ask-button" type="submit">
              Ask
            </button>
          </form>
          <p className="spotlight-note">
            Answers come only from official records on file.
          </p>
        </div>
      </div>
    </section>
  )
}

// The page shell is prerendered once for every path, so a route cannot set
// its own theme-color in the head. This sets it while the hero is mounted.
function useThemeColor(color: string) {
  useEffect(() => {
    const metas = [
      ...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    ]
    const before = metas.map((meta) => meta.content)
    for (const meta of metas) meta.content = color
    return () => {
      metas.forEach((meta, index) => {
        meta.content = before[index]
      })
    }
  }, [color])
}
