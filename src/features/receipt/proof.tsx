import { ExternalLink } from '../../components/external-link'
import { Section } from '../../components/section'
import { hostnameOf } from '../../lib/safe-url'
import type { PublicReceipt } from '../../lib/types'

type Citation = PublicReceipt['citations'][number]

const SHOWN_FIRST = 2

export function Proof({ citations }: { citations: Array<Citation> }) {
  const first = citations.slice(0, SHOWN_FIRST)
  const rest = citations.slice(SHOWN_FIRST)
  return (
    <Section title="The proof">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="stamp">Verified</span>
        <p className="max-w-[36ch] text-[15px] leading-snug font-semibold text-verified">
          Extracted by AI, independently fact-checked against source PDF
        </p>
      </div>
      {first.map((citation, index) => (
        <Quote citation={citation} key={index} />
      ))}
      {rest.length > 0 ? (
        <details className="mt-5">
          <summary className="inline-flex min-h-11 items-center font-bold text-violet underline">
            Show all {citations.length} quotes
          </summary>
          {rest.map((citation, index) => (
            <Quote citation={citation} key={index} />
          ))}
        </details>
      ) : null}
      {citations[0] ? (
        <ExternalLink
          className="btn btn-primary press mt-7 w-full sm:w-auto"
          href={citations[0].url}
        >
          Open Official PDF
        </ExternalLink>
      ) : null}
    </Section>
  )
}

function Quote({ citation }: { citation: Citation }) {
  const locator =
    citation.pageOrSection.trim().toLowerCase() === 'not stated'
      ? null
      : citation.pageOrSection
  const host = hostnameOf(citation.url)
  return (
    <figure className="mt-6">
      <blockquote className="border-l-[3px] border-ink pl-4 font-serif text-[18px] leading-[1.55] italic [overflow-wrap:anywhere]">
        “{citation.quote}”
      </blockquote>
      <figcaption className="flex min-h-11 flex-wrap items-center gap-x-2 pl-[19px] font-mono text-[15px] text-ink-soft [overflow-wrap:anywhere]">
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
