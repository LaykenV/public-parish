import { ExternalLink } from '../../components/external-link'
import { hostnameOf } from '../../lib/safe-url'
import type { PublicReceipt } from '../../lib/types'
import { plainQuote } from './plain-quote'

type Citation = PublicReceipt['citations'][number]

export function Proof({ citations }: { citations: Array<Citation> }) {
  return (
    <section
      aria-labelledby="proof-title"
      className="mt-12 border-t border-line pt-10"
    >
      <h2 className="title-section" id="proof-title">
        The proof
      </h2>
      <p className="mt-1 text-[16px] text-ink-soft">
        Quoted directly from the official record.
      </p>
      {citations.map((citation, index) => (
        <Quote citation={citation} index={index} key={index} />
      ))}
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

function Quote({ citation, index }: { citation: Citation; index: number }) {
  const locator =
    citation.pageOrSection.trim().toLowerCase() === 'not stated'
      ? null
      : citation.pageOrSection
  const host = hostnameOf(citation.url)
  return (
    <figure
      className="mt-6 scroll-mt-24 target:rounded-lg target:bg-violet-tint"
      id={`quote-${index + 1}`}
      tabIndex={-1}
    >
      <blockquote className="border-l-2 border-violet-line pl-5 text-[17px] leading-[1.6] [overflow-wrap:anywhere]">
        “{plainQuote(citation.quote)}”
      </blockquote>
      <figcaption className="flex min-h-11 flex-wrap items-center gap-x-2 pl-[22px] text-[14px] text-ink-soft [overflow-wrap:anywhere]">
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
