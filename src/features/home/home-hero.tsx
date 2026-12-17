import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { Icon } from '../../components/icon'
import { PLACE_LABELS } from '../../lib/labels'
import boundaries from './boundaries.json'
import { ChooseButton, useChoosePlace } from './parish-picker'
import { coverageCounts } from './overview'

type Parish = keyof typeof boundaries
const parishes = Object.keys(boundaries) as Array<Parish>
const shape = Object.values(boundaries).join('')
const MUTED_SHADE_COUNT = 6
const COVERED_SHADE_COUNT = 4

const Paper = memo(function PaperMap({
  covered,
}: {
  covered?: ReadonlySet<Parish>
}) {
  return (
    <>
      <defs>
        {Array.from({ length: MUTED_SHADE_COUNT }, (_, j) => (
          <linearGradient key={'shade' + j} id={'shade' + j} x2=".35" y2="1">
            <stop stopColor={`var(--map-muted-top-${j})`} />
            <stop offset="1" stopColor={`var(--map-muted-bot-${j})`} />
          </linearGradient>
        ))}
        {Array.from({ length: COVERED_SHADE_COUNT }, (_, j) => (
          <linearGradient
            key={'covered' + j}
            id={'covered' + j}
            x2=".35"
            y2="1"
          >
            <stop stopColor={`var(--map-covered-top-${j})`} />
            <stop offset="1" stopColor={`var(--map-covered-bot-${j})`} />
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
      <path className="map-base" transform="translate(1 7)" d={shape} />
      {parishes.map((p, j) => {
        const isCovered = covered?.has(p) ?? false
        return (
          <path
            key={p}
            className={isCovered ? 'tile covered' : 'tile'}
            data-covered={isCovered ? 'true' : undefined}
            fill={
              isCovered
                ? 'url(#covered' + (j % COVERED_SHADE_COUNT) + ')'
                : 'url(#shade' +
                  ((j * 17 + Math.floor(j / 6)) % MUTED_SHADE_COUNT) +
                  ')'
            }
            d={boundaries[p]}
          />
        )
      })}
      <g pointerEvents="none" clipPath="url(#shape)">
        <rect width="530" height="480" filter="url(#texture)" opacity=".24" />
      </g>
    </>
  )
})

function describeParishCoverage(
  count: number | undefined,
  isCovered: boolean,
  capped: boolean,
  mode: 'hover' | 'expanded',
): string {
  if (count !== undefined && count > 0) {
    const suffix = count === 1 ? 'receipt' : 'receipts'
    return mode === 'expanded'
      ? `${count}${capped ? '+' : ''} ${suffix} live`
      : `${count}${capped ? '+' : ''} ${suffix}`
  }
  if (isCovered) {
    return mode === 'expanded' ? 'Receipts live' : 'Receipts available'
  }
  return mode === 'expanded'
    ? 'No receipts yet · Sign up for alerts'
    : 'No receipts yet · Get alerts'
}

export function HomeHero() {
  const choose = useChoosePlace()
  const overview = useQuery(api.receipts.public.overview)
  const coverage = useMemo(() => coverageCounts(overview), [overview])
  const coveredSet = useMemo(() => {
    if (!overview) return undefined
    const set = new Set<Parish>()
    for (const p of parishes) {
      if (coverage.coveredPlaces.has(p)) set.add(p)
    }
    return set
  }, [overview, coverage])
  const [big, expand] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const wasBig = useRef(false)
  useLayoutEffect(() => {
    if (big !== wasBig.current) toggle.current?.focus({ preventScroll: true })
    wasBig.current = big
  }, [big])
  const [pending, select] = useState<Parish>()
  const [hover, setHover] = useState<{ parish: Parish; rect: DOMRect }>()
  const raised = hover?.parish ?? pending
  const hoverCount =
    hover && overview ? coverage.byPlace.get(hover.parish) : undefined
  const hoverCovered = hover ? (coveredSet?.has(hover.parish) ?? false) : false
  const pendingCount =
    pending && overview ? coverage.byPlace.get(pending) : undefined
  const pendingCovered = pending ? (coveredSet?.has(pending) ?? false) : false
  function navigateMap(event: React.KeyboardEvent) {
    const index = pending ? parishes.indexOf(pending) : -1
    const last = parishes.length - 1
    const keys: Record<string, number> = {
      Home: 0,
      End: last,
      ArrowUp: index <= 0 ? last : index - 1,
      ArrowDown: index === last ? 0 : index + 1,
    }
    if (pending && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      choose(pending)
    } else if (Object.hasOwn(keys, event.key)) {
      event.preventDefault()
      setHover(undefined)
      select(parishes[keys[event.key]])
    }
  }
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
          <button
            ref={toggle}
            className="paper-icon"
            onClick={reset}
            aria-label="Close map"
          >
            <Icon name="close" />
          </button>
          <strong className="text-lg tracking-tight">Choose a parish</strong>
          <ChooseButton className="choose-by-name">By name</ChooseButton>
        </div>
      )}
      <div className="parish-map">
        <div className="parish-map-frame">
          <svg
            role={big ? 'listbox' : 'img'}
            tabIndex={big ? 0 : undefined}
            onKeyDown={big ? navigateMap : undefined}
            aria-activedescendant={
              big && pending ? 'map-' + pending : undefined
            }
            aria-label="Louisiana parish map"
            viewBox="-5 -7 530 482"
            className="atlas"
            onPointerLeave={() => setHover(undefined)}
          >
            <Paper covered={coveredSet} />
            {raised && <path className="raised" d={boundaries[raised]} />}
            {parishes.map((p) => (
              <path
                className="hit"
                key={p}
                data-parish={p}
                data-covered={coveredSet?.has(p) ? 'true' : undefined}
                id={'map-' + p}
                role={big ? 'option' : undefined}
                aria-label={big ? PLACE_LABELS[p] : undefined}
                aria-selected={big ? p === pending : undefined}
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
                  const pointer =
                    'pointerType' in e.nativeEvent
                      ? e.nativeEvent.pointerType
                      : ''
                  const mouse = pointer
                    ? pointer === 'mouse'
                    : matchMedia('(hover:hover) and (pointer:fine)').matches
                  if (
                    pending === p ||
                    (mouse && !matchMedia('(max-width:850px)').matches)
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
              ref={toggle}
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
        </div>
        {coverage.coveredParishes > 0 && (
          <p className="map-legend">
            <span className="map-swatch" aria-hidden="true" />
            {coverage.coveredParishes}{' '}
            {coverage.coveredParishes === 1 ? 'parish' : 'parishes'} live
          </p>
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
            {overview && (
              <small>
                {describeParishCoverage(
                  hoverCount,
                  hoverCovered,
                  overview.capped,
                  'hover',
                )}
              </small>
            )}
          </div>
        )}
      </div>
      {big ? (
        <div
          className="mt-6 flex min-h-14 flex-col items-center justify-center gap-2"
          aria-live="polite"
        >
          {pending ? (
            <>
              <button
                className="btn btn-primary w-full"
                onClick={() => choose(pending)}
              >
                View {PLACE_LABELS[pending]}
                <Icon name="go" />
              </button>
              {overview && (
                <span className="text-sm text-ink-soft">
                  {describeParishCoverage(
                    pendingCount,
                    pendingCovered,
                    overview.capped,
                    'expanded',
                  )}
                </span>
              )}
            </>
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
