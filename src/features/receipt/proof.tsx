import { ExternalLink } from '../../components/external-link'
import { hostnameOf } from '../../lib/safe-url'
import type { PublicReceipt } from '../../lib/types'

type Citation = PublicReceipt['citations'][number]

const SHOWN_FIRST = 2

export function Proof({ citations }: { citations: Array<Citation> }) {
  const first = citations.slice(0, SHOWN_FIRST)
  const rest = citations.slice(SHOWN_FIRST)
  return (
    <section aria-labelledby="proof-title" className="card mt-12 p-5 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="title-section" id="proof-title">
          The proof
        </h2>
        <span className="chip chip-verified">
          <svg
            aria-hidden="true"
            className="size-3.5"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2.5"
            viewBox="0 0 16 16"
          >
            <path d="M3 8.5l3.2 3L13 4.5" />
          </svg>
          Verified
        </span>
      </div>
      <p className="mt-2 text-[15px] text-ink-soft">
        AI pulled this from the record. A second model checked it against the
        source.
      </p>
      {first.map((citation, index) => (
        <Quote citation={citation} key={index} />
      ))}
      {rest.length > 0 ? (
        <details className="mt-4">
          <summary className="inline-flex min-h-11 items-center font-[600] text-violet">
            Show all {citations.length} quotes
          </summary>
          {rest.map((citation, index) => (
            <Quote citation={citation} key={index} />
          ))}
        </details>
      ) : null}
      {citations[0] ? (
        <ExternalLink
          className="btn btn-primary mt-6 w-full sm:w-auto"
          href={citations[0].url}
        >
          Open Official PDF
        </ExternalLink>
      ) : null}
    </section>
  )
}

// The stored quote is the scraped text, which marks bold type with
// asterisks. The official document has no asterisks, so they are not shown.
function plainQuote(quote: string) {
  return quote.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
}

function Quote({ citation }: { citation: Citation }) {
  const locator =
    citation.pageOrSection.trim().toLowerCase() === 'not stated'
      ? null
      : citation.pageOrSection
  const host = hostnameOf(citation.url)
  return (
    <figure className="mt-5">
      <blockquote className="rounded-r-[12px] border-l-[3px] border-violet-line bg-surface px-4 py-3 text-[17px] leading-[1.6] [overflow-wrap:anywhere]">
        “{plainQuote(citation.quote)}”
      </blockquote>
      <figcaption className="flex min-h-11 flex-wrap items-center gap-x-2 pl-4 text-[14px] text-ink-soft [overflow-wrap:anywhere]">
        {locator ? <span>{host ? `${locator} ·` : locator}</span> : null}
        {host ? (
          <ExternalLink
            className="inline-flex min-h-11 items-center"
            href={citation.url}
          >
            {host}
          </ExternalLink>
        ) : null}
      </figcaption>
    </figure>
  )
}
