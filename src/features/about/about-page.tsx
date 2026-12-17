import { Link } from '@tanstack/react-router'

import { PageTitle } from '../../components/section'
import { CONTACT_EMAIL } from '../../lib/labels'
import { SourceLookup, localParishCount } from './source-lookup'

export function AboutPage() {
  return (
    <article>
      <PageTitle>How Public Parish works</PageTitle>
      <p className="lede mt-4">
        Did your parish approve a road contract? Has it paid the contractor?
        Each question takes a different record to answer. We call our plain
        English summary of a public record a receipt.
      </p>
      <nav
        aria-label="On this page"
        className="mt-3 flex flex-wrap gap-x-5 border-b border-line pb-2"
      >
        <Link className="paper-link" to="/about" search={true} hash="coverage">
          Sources
        </Link>
        <Link
          className="paper-link"
          to="/about"
          search={true}
          hash="corrections"
        >
          Corrections
        </Link>
        <Link className="paper-link" to="/about" search={true} hash="funding">
          Who runs it
        </Link>
      </nav>

      <section className="mt-8 scroll-mt-5" id="coverage">
        <h2 className="title-section">What do we cover?</h2>
        <p className="reading mt-3">
          You can follow all 64 Louisiana parishes. We’re set up to check local
          records in {localParishCount} of them, plus state records. Each date
          covers a source as a whole. Even a successful check can miss a vote or
          a later payment.
        </p>
        <SourceLookup />
      </section>

      <section className="mt-8">
        <h2 className="title-section">What shows up first?</h2>
        <div className="reading mt-3 space-y-3">
          <p>
            We look for changes to your bills, taxes and public services. AI
            helps pick which records get a receipt. We may keep routine items,
            like meeting cancellations, on file for Ask without writing a
            receipt.
          </p>
          <p>
            The feed gives more weight to utility rate hikes, large tax breaks
            and audit findings. Upcoming votes and final decisions can move up.
            We also group repeat items and mix in different parishes.
          </p>
        </div>
      </section>

      <section className="mt-8">
        <h2 className="title-section">Who checks a receipt?</h2>
        <div className="reading mt-3 space-y-3">
          <p>
            One AI model drafts the receipt. A different model checks names,
            dates, amounts and quotes against the record. Software also checks
            the citations. Flagged drafts stay off the site.
          </p>
          <p>
            A receipt can go live without a person reading it first. Both models
            can make mistakes. Look under <strong>Evidence</strong> on the
            receipt to compare the quotes with the official record.
          </p>
          <p className="border-l-2 border-violet-line pl-4 text-ink-soft">
            For that road contract, the minutes can show how the council voted.
            To say the contractor got paid, we need a payment record.
          </p>
        </div>
      </section>

      <section className="mt-8 scroll-mt-5" id="corrections">
        <h2 className="title-section">
          Did we miss something or get it wrong?
        </h2>
        <div className="reading mt-3 space-y-3">
          <p>
            Choose <strong>Report an error</strong> at the bottom of a receipt.
            You can flag a wrong amount, a broken link or a newer record. Your
            email address is optional on the form.
          </p>
          <p>
            For a missing decision or source, email{' '}
            <a
              className="[overflow-wrap:anywhere]"
              href={`mailto:${CONTACT_EMAIL}`}
            >
              {CONTACT_EMAIL}
            </a>
            . Include the parish, agency, date and a link to the record if you
            have one.
          </p>
          <p>
            The form sends your report to Layken Varholdt. He checks the
            original record. Our rule is to explain corrections where the
            error appeared and keep the source available. Replies to email
            alerts go to Ask, our automated service.
          </p>
        </div>
      </section>

      <section className="mt-8 scroll-mt-5" id="funding">
        <h2 className="title-section">Who runs Public Parish?</h2>
        <div className="reading mt-3 space-y-3">
          <p>
            Layken Varholdt built and runs Public Parish. He uses Google Cloud
            credits to help cover the cost of reading records with AI.
          </p>
          <p>
            Public Parish is free and nonpartisan. Layken shares his personal
            views on his own accounts. Public Parish never recommends a vote or
            uses your information for sales or campaigns. Read our{' '}
            <Link to="/privacy">privacy policy</Link>.
          </p>
        </div>
      </section>
    </article>
  )
}
