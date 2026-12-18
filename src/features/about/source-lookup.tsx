import { useNavigate, useSearch } from '@tanstack/react-router'

import { useQueries } from 'convex/react'
import type { RequestForQueries } from 'convex/react'
import { useEffect, useMemo } from 'react'
import type { FunctionReturnType } from 'convex/server'

import { api } from '../../../convex/_generated/api'
import { SOURCES } from '../../../convex/sources/registry'
import { ExternalLink } from '../../components/external-link'
import { Icon } from '../../components/icon'
import { PLACES, PLACE_LABELS, parsePlace } from '../../lib/labels'
import { useFeedPlace } from '../home/feed-navigation'
import type { JurisdictionSlug } from '../../../convex/validators'

// Keep these examples in sync with the source checklist in the pipeline guide.
const gaps: Partial<Record<JurisdictionSlug, string>> = {
  'orleans-parish': 'We don’t check NOLA Public Schools records yet.',
  'east-baton-rouge-parish':
    'We don’t check the Baker, Central or Zachary city councils yet.',
  'lafayette-parish':
    'The council’s meeting site can time out. Some items may be missing.',
  'calcasieu-parish': 'We don’t check the Calcasieu Parish School Board yet.',
  'bossier-parish':
    'Check the original minutes to confirm that a meeting was for the City Council. Older records can include a different council.',
  'tangipahoa-parish': 'We don’t check the Hammond City Council yet.',
  'ascension-parish': 'We don’t check the Ascension Parish School Board yet.',
  'ouachita-parish':
    'We don’t check the Monroe City Council or Ouachita Parish School Board yet.',
  'rapides-parish':
    'We don’t check the Pineville City Council or Rapides Parish School Board yet.',
  'livingston-parish':
    'We don’t check the Livingston Parish School Board or Denham Springs City Council yet.',
  'st-bernard-parish':
    'We don’t check the St. Bernard Parish School Board yet.',
  'plaquemines-parish':
    'We don’t check the Plaquemines Parish School Board yet.',
  'vermilion-parish': 'We don’t check the Vermilion Parish School Board yet.',
}

// These sources fetch meeting records through an API. Link to the public archive.
const meetingPortals: Partial<Record<string, string>> = {
  'lafayette-parish': 'https://apps.lafayettela.gov/obcouncil/',
  'orleans-parish': 'https://council.nola.gov/meetings/',
}

const localTime = { timeZone: 'America/Chicago' }
const calendarYear = new Intl.DateTimeFormat('en-US', {
  ...localTime,
  year: 'numeric',
})
const checkDate = new Intl.DateTimeFormat('en-US', {
  ...localTime,
  dateStyle: 'medium',
})
type Checks = FunctionReturnType<typeof api.sources.store.publicChecks>

export const localParishCount = new Set(
  SOURCES.map((source) => source.jurisdictionSlug).filter(
    (key) => key !== 'louisiana',
  ),
).size

function checkSummary(checks: Checks | Error | undefined, slug: string) {
  if (checks === undefined) return 'Loading check date…'
  if (checks instanceof Error) return 'Check date unavailable.'
  const check = checks.find((item) => item.slug === slug)
  if (!check) return 'No check history available.'
  const summary =
    check.lastSuccessAt === undefined
      ? 'No check with results on file.'
      : `Last check with full or partial results on ${checkDate.format(check.lastSuccessAt)}.`
  return [
    summary,
    check.failed && 'The latest check failed.',
    check.partial && 'We couldn’t finish every part of the latest check.',
    !check.released && !check.scheduled && 'Automatic checks are off.',
  ]
    .filter(Boolean)
    .join(' ')
}

// Keep the shared link in sync without changing the saved parish.
export function SourceLookup() {
  const { place } = useSearch({ from: '/about' })
  const year = calendarYear.format(new Date())
  const navigate = useNavigate({ from: '/about' })
  const current = useFeedPlace()
  useEffect(() => {
    if (!place && current) {
      void navigate({
        search: { place: current },
        hash: true,
        replace: true,
        resetScroll: false,
      })
    }
  }, [current, navigate, place])
  const sources = SOURCES.filter((source) => source.jurisdictionSlug === place)
  const queries = useMemo(() => {
    const requests: RequestForQueries = {}
    if (place && sources.length) {
      requests.checks = {
        query: api.sources.store.publicChecks,
        args: { place },
      }
    }
    return requests
  }, [place, sources.length])
  const { checks }: { checks?: Checks | Error } = useQueries(queries)
  const published = Array.isArray(checks)
    ? checks.flatMap((row) =>
        row.released ? [{ ...row.released, slug: row.slug }] : [],
      )
    : []
  const knownGaps = Array.isArray(checks)
    ? checks.flatMap((row) =>
        'gap' in row && row.gap
          ? [
              {
                slug: row.slug,
                name: ('gapName' in row && row.gapName) || row.slug,
                reason: row.gap,
              },
            ]
          : [],
      )
    : []
  return (
    <div className="mt-5">
      <label className="block font-semibold" htmlFor="source-place">
        Look up sources by parish or state
      </label>
      <select
        className="field mt-2 w-full"
        id="source-place"
        onChange={(event) => {
          const selected = parsePlace(event.target.value)
          if (!selected) return
          void navigate({
            search: { place: selected },
            hash: 'coverage',
            replace: true,
            resetScroll: false,
            hashScrollIntoView: false,
          })
        }}
        value={place ?? ''}
      >
        <option disabled value="">
          Choose a place
        </option>
        {PLACES.map((slug) => (
          <option key={slug} value={slug}>
            {PLACE_LABELS[slug]}
          </option>
        ))}
      </select>
      <div aria-live="polite">
        {place &&
          (published.length ? (
            <>
              <ul className="mt-2 divide-y divide-line">
                {published.map((source) => (
                  <li className="py-3" key={source.slug}>
                    <ExternalLink
                      className="inline-flex items-center gap-1 font-semibold"
                      href={source.url}
                    >
                      {source.name}
                      <Icon name="arrow" />
                    </ExternalLink>
                    <p className="mt-1 text-[15px] text-ink-soft">
                      {checkSummary(checks, source.slug)}
                    </p>
                  </li>
                ))}
              </ul>
              <p className="mt-2 border-l-2 border-violet-line pl-3 text-ink-soft">
                These dates cover the published records. We may miss later
                changes, attachments or minutes. Check the agency site before a
                hearing.
              </p>
              {knownGaps.length > 0 && (
                <div className="mt-3 border-l-2 border-amber pl-3 text-[15px] text-ink-soft">
                  <p className="font-semibold text-ink">
                    Known coverage gaps in {PLACE_LABELS[place]}
                  </p>
                  <ul className="mt-1 space-y-1">
                    {knownGaps.map((item) => (
                      <li key={item.slug}>
                        <span className="font-medium text-ink">
                          {item.name}:
                        </span>{' '}
                        {item.reason}.
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : sources.length ? (
            <ul className="mt-2 divide-y divide-line">
              {sources.map((source) => (
                <li className="py-3" key={source.slug}>
                  <p className="font-semibold">{source.name}</p>
                  <p className="mt-1 text-[15px] text-ink-soft">
                    {checkSummary(checks, source.slug)}
                  </p>
                  {source.listings.map((listing) => (
                    <ExternalLink
                      className="mt-1 flex w-fit items-center gap-1 text-[15px]"
                      key={listing.label}
                      href={
                        listing.kind === 'html'
                          ? listing.url.replaceAll('{year}', year)
                          : (meetingPortals[source.slug] ?? source.rootUrl)
                      }
                    >
                      {listing.label}
                      {listing.kind === 'html' && listing.url.includes('{year}')
                        ? ` (${year})`
                        : ''}{' '}
                      <Icon name="arrow" />
                    </ExternalLink>
                  ))}
                  {source.listings.some(
                    (listing) =>
                      listing.kind === 'html' && listing.url.includes('{year}'),
                  ) && (
                    <ExternalLink
                      className="mt-1 flex w-fit items-center gap-1 text-[15px]"
                      href={source.rootUrl}
                    >
                      Agency site for other dates <Icon name="arrow" />
                    </ExternalLink>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="reading mt-3">
              We have no local sources listed for {PLACE_LABELS[place]} yet.
              State records may still mention the parish.
            </p>
          ))}
        {place && !published.length && gaps[place] && (
          <p className="mt-2 border-l-2 border-violet-line pl-3 text-ink-soft">
            {gaps[place]}
          </p>
        )}
      </div>
    </div>
  )
}
