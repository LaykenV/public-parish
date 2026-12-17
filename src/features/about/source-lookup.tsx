import { useNavigate, useSearch } from '@tanstack/react-router'

import { SOURCES } from '../../../convex/sources/registry'
import { ExternalLink } from '../../components/external-link'
import { Icon } from '../../components/icon'
import { PLACES, PLACE_LABELS, parsePlace } from '../../lib/labels'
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

// This is the list of records we look for, not a live check of each site.
// Keep the shared link in sync without changing the saved parish.
export function SourceLookup() {
  const { place } = useSearch({ from: '/about' })
  const year = String(new Date().getUTCFullYear())
  const navigate = useNavigate({ from: '/about' })
  const sources = SOURCES.filter((source) => source.jurisdictionSlug === place)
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
          (sources.length ? (
            <ul className="mt-2 divide-y divide-line">
              {sources.map((source) => (
                <li className="py-3" key={source.slug}>
                  <p className="font-semibold">{source.name}</p>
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
                      {listing.label} <Icon name="arrow" />
                    </ExternalLink>
                  ))}
                </li>
              ))}
            </ul>
          ) : (
            <p className="reading mt-3">
              We have no local sources listed for {PLACE_LABELS[place]} yet.
              State records may still mention the parish.
            </p>
          ))}
        {place && gaps[place] && (
          <p className="mt-2 border-l-2 border-violet-line pl-3 text-ink-soft">
            {gaps[place]}
          </p>
        )}
      </div>
    </div>
  )
}
