import { useLocation } from '@tanstack/react-router'

import { ExternalLink } from '../../components/external-link'
import { Icon } from '../../components/icon'
import { hostnameOf } from '../../lib/safe-url'
import type { PublicReceipt } from '../../lib/types'
import { plainQuote } from './plain-quote'

type Citation = PublicReceipt['citations'][number]
export function Proof({
  citations,
  sourceName,
  itemized,
}: Pick<PublicReceipt, 'citations' | 'sourceName'> & { itemized: boolean }) {
  const hash = useLocation({ select: (location) => location.hash })
  const first = citations[0]
  const single =
    citations.length > 0 && citations.every((c) => c.url === first.url)
  // Every source and every target in a spending list stays in view.
  const compact = single && !itemized && citations.length > 3
  const quotes = citations.map((citation, index) => (
    <Quote citation={citation} key={index} index={index} showLink={!single} />
  ))
  return (
    <section aria-labelledby="proof-title" className="receipt-evidence">
      <div className="evidence-heading">
        <div>
          <h2 className="title-section" id="proof-title">
            Evidence
          </h2>
          <p className="mt-1 text-[15px] font-medium text-ink-soft">
            {sourceName}
          </p>
        </div>
        {single && (
          <ExternalLink className="paper-link shrink-0" href={first.url}>
            Open official record <Icon name="arrow" />
          </ExternalLink>
        )}
      </div>
      {compact ? (
        <>
          {quotes[0]}
          <details
            open={citations.some(
              (_, i) => i > 0 && hash === 'quote-' + (i + 1),
            )}
            className="group mt-3"
          >
            <summary className="paper-link">
              <span className="group-open:hidden">
                Show {quotes.length - 1} more quotes
              </span>
              <span className="hidden group-open:inline">
                Show fewer quotes
              </span>
              <Icon name="down" />
            </summary>
            {quotes.slice(1)}
          </details>
        </>
      ) : (
        quotes
      )}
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
