import { ExternalLink } from '../../components/external-link'
import { Icon } from '../../components/icon'
import { hostnameOf } from '../../lib/safe-url'
import type { PublicReceipt } from '../../lib/types'
import { plainQuote } from './plain-quote'

type Citation = PublicReceipt['citations'][number]
export function Proof({
  citations,
  sourceName,
}: Pick<PublicReceipt, 'citations' | 'sourceName'>) {
  const first = citations[0]
  const single =
    citations.length > 0 && citations.every((c) => c.url === first.url)
  return (
    <section aria-labelledby="proof-title" className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="title-section" id="proof-title">
          Evidence
        </h2>
        {single && (
          <ExternalLink className="paper-link" href={first.url}>
            Open official record <Icon name="arrow" />
          </ExternalLink>
        )}
      </div>
      <p className="mt-1 font-medium text-ink-soft">{sourceName}</p>
      {citations.map((citation, index) => (
        <Quote
          citation={citation}
          key={index}
          index={index}
          showLink={!single}
        />
      ))}
    </section>
  )
}

export function Quote({
  citation,
  index,
  showLink = true,
}: {
  citation: Citation
  index?: number
  showLink?: boolean
}) {
  const locator =
    citation.pageOrSection.trim().toLowerCase() === 'not stated'
      ? ''
      : citation.pageOrSection
  const text = plainQuote(citation.quote).replace(
    /\[([^\]]+?) \(opens external page in a new window\)\]\(https?:\/\/[^)]+\)/g,
    '$1',
  )
  return (
    <figure
      className="record-quote"
      id={index === undefined ? undefined : 'quote-' + (index + 1)}
      tabIndex={-1}
    >
      <blockquote>
        “
        {text
          .split(/(\$[\d,]+(?:\.\d+)?(?: (?:million|billion)|[MB])?)/gi)
          .map((s, j) => (j % 2 ? <mark key={j}>{s}</mark> : s))}
        ”
      </blockquote>
      {(showLink || locator) && (
        <figcaption>
          {showLink ? (
            <ExternalLink className="paper-link" href={citation.url}>
              {locator || hostnameOf(citation.url) || 'Official record'}{' '}
              <Icon name="arrow" />
            </ExternalLink>
          ) : (
            locator
          )}
        </figcaption>
      )}
    </figure>
  )
}
