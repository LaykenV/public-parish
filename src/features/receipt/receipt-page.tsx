import { Link, useRouter } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useEffect } from 'react'

import { api } from '../../../convex/_generated/api'
import { ExternalLink } from '../../components/external-link'
import { BackLink } from '../../components/back-link'
import { Bookmark } from '../../components/bookmarks'
import { Icon } from '../../components/icon'
import { useAsk } from '../ask/ask-provider'
import { Headline, Stamp } from '../../components/receipt-entry'
import { PageTitle } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import { contextNoteFor } from '../../lib/context-notes'
import type { ContextNote } from '../../lib/context-notes'
import { noticeHeadline, receiptDisplay } from '../../lib/receipt-display'
import { useChicagoDay } from '../../lib/use-chicago-day'
import type { PublicReceipt } from '../../lib/types'
import { missingAmount } from './receipt-amount'
import { summaryParagraphs } from './summary-paragraphs'
import { distinctBullets } from './distinct-bullets'
import { QuestionFollow } from './question-follow'
import {
  ArchiveNotice,
  DecisionHistory,
  RecordStatus,
} from './decision-history'
import { Proof } from './proof'
import { ShareActions } from './share-actions'

export function ReceiptPage({
  slug,
  initial,
}: {
  slug: string
  initial: PublicReceipt | null | undefined
}) {
  const router = useRouter()
  const cutover = useQuery(api.v3.public.getCutoverConfig)
  const isV3 = cutover?.readerMode === 'v3'
  const legacyRedirect = useQuery(
    api.v3.public.resolveLegacyReceiptSlug,
    isV3 ? { legacySlug: slug } : 'skip',
  )
  const awaitingCutover =
    (cutover === undefined && initial == null) ||
    (isV3 && legacyRedirect === undefined)
  const redirectSlug = isV3 ? legacyRedirect?.matterSlug : undefined
  useEffect(() => {
    if (!redirectSlug || typeof router.navigate !== 'function') return
    void router.navigate({
      to: '/matter/$slug',
      params: { slug: redirectSlug },
      replace: true,
    })
  }, [redirectSlug, router])
  const live = useQuery(
    api.receipts.public.bySlug,
    awaitingCutover || redirectSlug ? 'skip' : { slug },
  )
  if (awaitingCutover) return <ReceiptPlaceholder />
  if (redirectSlug) {
    return (
      <div className="py-4" data-testid="v3-legacy-redirect">
        <PageTitle>Moving to the updated record…</PageTitle>
        <p className="lede mt-4">
          This link now lives at the updated matter page.{' '}
          <Link params={{ slug: redirectSlug }} to="/matter/$slug">
            Open the updated record
          </Link>
          .
        </p>
      </div>
    )
  }
  const receipt = live === undefined ? initial : live
  if (receipt === undefined) return <ReceiptPlaceholder />
  if (receipt === null) {
    return (
      <>
        <PageTitle>This receipt is not here.</PageTitle>
        <p className="lede mt-4">
          It may have been removed after a correction.{' '}
          <Link to="/">Go to the home page</Link>.
        </p>
      </>
    )
  }
  return <ReceiptBody receipt={receipt} />
}

function ReceiptBody({ receipt }: { receipt: PublicReceipt }) {
  const { openAsk } = useAsk()
  const today = useChicagoDay()
  const display = receiptDisplay(receipt, today)
  const archived = receipt.decision?.archived || !!receipt.archive
  const reviewing =
    receipt.decision?.underReview ||
    receipt.archive?.state === 'review' ||
    receipt.archive?.state === 'revoked' ||
    !!receipt.archive?.notices.length
  const note = contextNoteFor(receipt)
  const { items, summary } = receipt.moneyImpact
  const paragraphs = summaryParagraphs(receipt.plainEnglishSummary)
  const bullets = distinctBullets(
    [
      receipt.plainEnglishSummary,
      receipt.headline,
      items?.length ? summary : '',
    ].join(' '),
    !items?.length && summary && !receipt.tldrBullets.includes(summary)
      ? [...receipt.tldrBullets, summary]
      : receipt.tldrBullets,
  )
  const evidence = (
    <Proof
      citations={receipt.citations}
      sourceName={receipt.sourceName}
      itemized={!!items?.length}
    />
  )
  return (
    <article className="paper-receipt">
      <div className="mb-5 flex items-center justify-between [&_.back-link]:mb-0">
        <BackLink />
        <Bookmark slug={receipt.slug} />
      </div>
      {receipt.decision?.underReview && (
        <p className="mb-3 text-alert">
          We found conflicting records for this decision. The earlier report
          below is under review.
        </p>
      )}
      {receipt.archive && <ArchiveNotice archive={receipt.archive} />}
      {reviewing && <p className="receipt-stamp mb-2">Original report</p>}
      <Stamp
        receipt={receipt}
        status={archived ? 'Archived' : display.status}
        amount={
          reviewing
            ? undefined
            : missingAmount(
                receipt.moneyImpact.amountUsd,
                receipt.headline,
                ...paragraphs,
                ...bullets,
                ...(items?.map((item) => item.amount) ?? []),
                items?.length || (!paragraphs.length && !bullets.length)
                  ? summary
                  : '',
              )
        }
      />
      <h1 className="receipt-title">
        <Headline text={noticeHeadline(receipt.headline, display)} />
      </h1>
      {receipt.decision && <RecordStatus receipt={receipt} today={today} />}
      {!archived && display.deadline && (
        <p
          className={
            display.deadline.kind === 'upcoming'
              ? 'my-4 font-semibold text-amber'
              : 'my-4 text-ink-soft'
          }
        >
          {display.note}
          {display.inactive && (
            <>
              {' '}
              <Link
                className="paper-link"
                to="/receipt/$slug"
                params={{ slug: receipt.slug }}
                hash="proof-title"
              >
                See evidence
              </Link>
              {' · '}
              <Link
                className="paper-link"
                to="/receipt/$slug"
                params={{ slug: receipt.slug }}
                hash="correction"
              >
                Report an error
              </Link>
            </>
          )}
        </p>
      )}
      {!archived && display.inactive && (
        <h2 className="title-section mt-7">From the original record</h2>
      )}
      {items?.length ? (
        <>
          <p className="reading">{summary}</p>
          <section className="my-7">
            <h2 className="title-section">Items in the record</h2>
            <ul className="spending-list">
              {items.map(({ amount, label, citationIndex }, j) => (
                <li key={j}>
                  <Link
                    to="/receipt/$slug"
                    params={{ slug: receipt.slug }}
                    hash={'quote-' + (citationIndex + 1)}
                    activeOptions={{ includeHash: true }}
                    onClick={(event) => {
                      if (
                        !event.metaKey &&
                        !event.ctrlKey &&
                        !event.shiftKey &&
                        !event.altKey
                      )
                        document
                          .getElementById('quote-' + (citationIndex + 1))
                          ?.focus({ preventScroll: true })
                    }}
                    replace
                  >
                    <span>{label}</span>
                    <b>
                      {amount}
                      <Icon name="down" />
                      <span className="sr-only">
                        See source quote {citationIndex + 1}
                      </span>
                    </b>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
          {evidence}
          {(paragraphs.length > 0 || bullets.length > 0) && (
            <h2 className="title-section mt-8">More from the record</h2>
          )}
        </>
      ) : null}
      <div className="receipt-prose">
        {paragraphs.map((p, j) => (
          <p key={j}>{p}</p>
        ))}
        {bullets.length === 1 && <p>{bullets[0]}</p>}
        {bullets.length > 1 && (
          <ul className="dot-list">
            {bullets.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        )}
        {!items?.length && !paragraphs.length && !bullets.length && (
          <p>{summary}</p>
        )}
      </div>
      {receipt.whoIsAffected && (
        <section className="mt-7">
          <h2 className="title-section">Who this affects</h2>
          <p className="reading mt-2">{receipt.whoIsAffected}</p>
        </section>
      )}
      {receipt.decision && !archived && (
        <QuestionFollow
          matterKey={receipt.decision.matterKey}
          question={
            receipt.decision.question === receipt.headline
              ? 'Get updates on this record'
              : receipt.decision.question
          }
        />
      )}
      {receipt.history && <DecisionHistory history={receipt.history} />}
      {!items?.length && evidence}
      {!archived && (
        <button
          className="paper-link mt-3"
          onClick={() => openAsk({ receiptSlug: receipt.slug })}
        >
          <Icon name="chat" />
          Ask about this record
        </button>
      )}
      {note && <HowItWorks note={note} />}
      <PartOf trackerIds={receipt.trackerIds} />
      <ShareActions receipt={receipt} />
    </article>
  )
}

// General background on the process, picked by plain rules and written by
// hand. It never speaks about this receipt, so a rule on its left sets it
// apart from the checked copy above.
function HowItWorks({ note }: { note: ContextNote }) {
  return (
    <aside
      aria-labelledby="how-it-works"
      className="mt-12 border-l-2 border-line-strong pl-5"
      data-testid="context-note"
    >
      <p className="eyebrow">How this works in Louisiana</p>
      <h2
        className="mt-1 text-[18px] font-[650] tracking-[-0.015em]"
        id="how-it-works"
      >
        {note.title}
      </h2>
      <div className="mt-3 grid gap-3 text-[16px] leading-[1.6] text-ink-soft">
        {note.paragraphs.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
      {note.source ? (
        <ExternalLink
          className="mt-2 inline-flex min-h-11 items-center text-[15px] font-[600]"
          href={note.source.href}
        >
          {note.source.label}
        </ExternalLink>
      ) : null}
    </aside>
  )
}

function PartOf({ trackerIds }: { trackerIds: PublicReceipt['trackerIds'] }) {
  const trackers = useQuery(
    api.trackers.byIds,
    trackerIds.length > 0 ? { ids: trackerIds } : 'skip',
  )
  const linked = trackers ?? []
  if (linked.length === 0) return null
  return (
    <section className="mt-12">
      <h2 className="title-section">Part of</h2>
      <ul className="mt-5">
        {linked.map((tracker) => (
          <li className="border-t border-line" key={tracker._id}>
            <Link
              className="row-link flex items-center gap-4 py-4"
              params={{ slug: tracker.slug }}
              to="/tracker/$slug"
            >
              <TrackerArt
                category={tracker.category}
                className="w-20 flex-none rounded-[8px]"
                coverUrl={tracker.coverUrl}
                sizes="80px"
                slug={tracker.slug}
              />
              <span className="min-w-0 flex-1 text-[17px] leading-snug font-[650] tracking-[-0.01em]">
                {tracker.title}
              </span>
              <span aria-hidden="true" className="row-link-arrow flex-none">
                →
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

function ReceiptPlaceholder() {
  return (
    <div aria-busy="true" aria-label="Loading receipt">
      <div className="skeleton h-7 w-48 rounded-full" />
      <div className="skeleton mt-5 h-10 w-full" />
      <div className="skeleton mt-2 h-10 w-2/3" />
      <div className="skeleton mt-8 h-52 w-full rounded-(--radius-card)" />
    </div>
  )
}
