import { memo, useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { Icon } from '../../components/icon'
import { PLACE_LABELS } from '../../lib/labels'
import boundaries from './boundaries.json'
import { ChooseButton, useChoosePlace } from './parish-picker'
import { summarize } from './overview'

type Parish = keyof typeof boundaries
const parishes = Object.keys(boundaries) as Array<Parish>
const shape = Object.values(boundaries).join('')
const shades = [
  ['#c9b4ef', '#ac8cd8'],
  ['#ddcbf8', '#bca1e5'],
  ['#bba3e4', '#a987d8'],
  ['#b49ada', '#997bcd'],
  ['#d2bff2', '#b496dc'],
  ['#ecdefe', '#d3bdec'],
]

const Paper = memo(function PaperMap() {
  return (
    <>
      <defs>
        {shades.map(([top, bottom], j) => (
          <linearGradient key={top} id={'shade' + j} x2=".35" y2="1">
            <stop stopColor={top} />
            <stop offset="1" stopColor={bottom} />
          </linearGradient>
        ))}
        <filter id="texture">
          <feTurbulence
            baseFrequency=".64"
            numOctaves={3}
            stitchTiles="stitch"
          />
        </filter>
        <clipPath id="shape">
          <path d={shape} />
        </clipPath>
      </defs>
      <path fill="#75549e" transform="translate(1 7)" d={shape} />
      {parishes.map((p, j) => (
        <path
          key={p}
          className="tile"
          fill={'url(#shade' + ((j * 17 + Math.floor(j / 6)) % 6) + ')'}
          d={boundaries[p]}
        />
      ))}
      <g pointerEvents="none" clipPath="url(#shape)">
        <rect width="530" height="480" filter="url(#texture)" opacity=".24" />
      </g>
    </>
  )
})

export function HomeHero() {
  const choose = useChoosePlace()
  const overview = useQuery(api.receipts.public.overview)
  const [big, expand] = useState(false)
  const [pending, select] = useState<Parish>()
  const [hover, setHover] = useState<{ parish: Parish; rect: DOMRect }>()
  const raised = hover?.parish ?? pending
  const count =
    hover && overview ? summarize(overview, hover.parish).receipts : undefined
  function reset() {
    select(undefined)
    expand(false)
    setHover(undefined)
  }
  useEffect(() => {
    function clear() {
      setHover(undefined)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) reset()
    }
    window.addEventListener('scroll', clear, { passive: true })
    window.addEventListener('resize', clear)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('scroll', clear)
      window.removeEventListener('resize', clear)
      window.removeEventListener('keydown', escape)
    }
  }, [])
  return (
    <section
      aria-label="Introduction"
      className={'parish-hero' + (big ? ' expanded' : '')}
    >
      <h1 className={big ? 'sr-only' : ''}>
        What’s happening <br />
        in your parish?
      </h1>
      {big && (
        <div className="flex items-center justify-between gap-2">
          <button className="paper-icon" onClick={reset} aria-label="Close map">
            <Icon name="close" />
          </button>
          <strong className="text-lg tracking-tight">Choose a parish</strong>
          <ChooseButton className="choose-by-name">By name</ChooseButton>
        </div>
      )}
      <div className="parish-map">
        <svg
          role="img"
          aria-label="Louisiana parish map"
          viewBox="-5 -7 530 482"
          className="atlas"
          onPointerLeave={() => setHover(undefined)}
        >
          <Paper />
          {raised && <path className="raised" d={boundaries[raised]} />}
          {parishes.map((p) => (
            <path
              className="hit"
              key={p}
              data-parish={p}
              d={boundaries[p]}
              onPointerEnter={(e) => {
                if (e.pointerType === 'mouse')
                  setHover({
                    parish: p,
                    rect: e.currentTarget.getBoundingClientRect(),
                  })
              }}
              onPointerLeave={() => setHover(undefined)}
              onClick={(e) => {
                if (
                  pending === p ||
                  (!matchMedia('(max-width:850px)').matches &&
                    ((e.nativeEvent instanceof PointerEvent &&
                      e.nativeEvent.pointerType === 'mouse') ||
                      matchMedia('(hover:hover) and (pointer:fine)').matches))
                )
                  choose(p)
                else {
                  expand(true)
                  select(p)
                }
              }}
            />
          ))}
        </svg>
        {!big && (
          <button
            aria-label="Enlarge parish map"
            className="paper-icon enlarge"
            onClick={() => {
              setHover(undefined)
              expand(true)
            }}
          >
            <Icon name="expand" />
          </button>
        )}
        {hover && (
          <div
            className="parish-hint"
            style={{
              left: Math.min(
                innerWidth - 112,
                Math.max(112, hover.rect.left + hover.rect.width / 2),
              ),
              top:
                hover.rect.top > 84
                  ? hover.rect.top - 22
                  : hover.rect.bottom + 76,
            }}
          >
            {PLACE_LABELS[hover.parish]}
            {count !== undefined && (
              <small>
                {count}
                {overview?.capped ? '+' : ''}{' '}
                {count === 1 ? 'receipt' : 'receipts'}
              </small>
            )}
          </div>
        )}
      </div>
      {big ? (
        <div
          className="mt-6 flex min-h-14 items-center justify-center"
          aria-live="polite"
        >
          {pending ? (
            <button
              className="btn btn-primary w-full"
              onClick={() => choose(pending)}
            >
              View {PLACE_LABELS[pending]}
              <Icon name="go" />
            </button>
          ) : (
            <span className="text-ink-soft">Select a parish on the map</span>
          )}
        </div>
      ) : (
        <ChooseButton className="find-parish">
          <Icon name="ask" />
          Find your parish
        </ChooseButton>
      )}
    </section>
  )
}
