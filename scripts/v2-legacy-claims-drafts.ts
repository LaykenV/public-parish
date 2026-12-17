// Read only previously recorded, independently reviewed candidates. Paid
// replay, raw model responses and the old-draft portion never enter a report.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { hasIndependentReview } from '../convex/ai/models'
import { claims } from '../convex/pipeline/historyLegacy'
import { deriveEvent } from '../convex/pipeline/matterEvidence'
import { authority } from '../convex/pipeline/policy'
import { present } from '../convex/pipeline/presentation'
import { primaryEvidence, READER_VERSION } from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import type { ModelReceipt } from '../convex/pipeline/modelSchema'
import { paymentDetailPages } from '../convex/pipeline/segmentsSensitive'
import {
  appearsVerbatim,
  boundaryMatches,
  foldForMatch,
} from '../convex/receipts/quotes'
import { hash } from './v2-evidence'
import { fixtures } from './v2-read-fixtures'
import type { Hit } from './v2-legacy-claims-cache'
import type { OldReceipt, Citation } from './v2-legacy-claims-archive'
import { readLocal, cache, ensure } from './v2-legacy-claims-files'

const pins = {
  'pilot-01':
    '2cd63e4a54d28391d2d0cdb27d2d2d7d58dd5095ca965c9c2a6e6d4b82e1dc92',
  'psc-02': 'a7f50c7efa3b13be19f5cc8a92839caff47c384e2d9f8bd0f774f5ba30d78faf',
  'extended-01':
    'f0d4823d37deb0f55762dbeb3c4dffd2e6c144fa7cc4d5c7c1f6b5f63e4f0f4f',
}
type Observation = {
  sourceSlug?: string
  url: string
  sha: string
  readerVersion: string
  candidate: Array<{
    id: string
    label: string
    itemFingerprint?: string
    identity?: { evidenceDigest: string }
    disposition: string
    receipts: ModelReceipt[]
  }>
}
export type Capture = { name: string; observation: Observation }
export function captures() {
  const loaded: Capture[] = [],
    unavailable: string[] = []
  for (const [name, pin] of Object.entries(pins)) {
    const path = join(cache, 'models', name + '.json')
    if (!existsSync(path)) {
      unavailable.push(name)
      continue
    }
    const bytes = readLocal(path, 2 * 1024 * 1024, true)
    ensure(hash(bytes) === pin, 'changed_model_fixture')
    const data = JSON.parse(bytes.toString('utf8')) as {
      observations: Observation[]
    }
    for (const observation of data.observations)
      loaded.push({ name, observation })
  }
  return { loaded, unavailable, pins }
}

export type Draft = {
  id: string
  capture: string
  ordinal: number
  label: string
  fields: ReturnType<typeof claims>
  citations: Citation[]
  omittedBullets: number[]
}
export async function checkedDrafts(
  packet: PacketReading,
  hit: Hit,
  list: Capture[],
) {
  const drafts: Draft[] = []
  const excluded: { id: string; reason: string }[] = []
  const { entry, listing } = hit
  const flagged = paymentDetailPages(packet.pages)
  for (const { name, observation: o } of list) {
    if (o.url !== entry.url) continue
    const pin = Object.values(fixtures).find(
      (f) => f.url === o.url && f.digest === o.sha,
    )
    for (const c of o.candidate) {
      if (c.disposition !== 'verified') continue
      const reject = (reason: string) => excluded.push({ id: c.id, reason })
      if (
        !packet.complete ||
        o.readerVersion !== READER_VERSION ||
        o.sha !== packet.digest ||
        !pin ||
        pin.sourceSlug !== listing.sourceSlug ||
        (o.sourceSlug && o.sourceSlug !== listing.sourceSlug)
      ) {
        reject('different_or_incomplete_reading')
        continue
      }
      const items = packet.items.filter(
        (i) =>
          i.label === c.label &&
          i.status === 'ready' &&
          i.digest === c.identity?.evidenceDigest &&
          (!c.itemFingerprint || c.itemFingerprint === i.fingerprint),
      )
      const item = items[0]
      if (items.length !== 1 || item.spans.some((s) => flagged.has(s.page))) {
        reject('missing_item')
        continue
      }
      if (!c.itemFingerprint || !o.sourceSlug) {
        reject('abbreviated_capture')
        continue
      }
      if (c.receipts.length !== 1) {
        reject('multiple_drafts')
        continue
      }
      const receipt = c.receipts[0]
      if (
        receipt.reviewState !== 'verified' ||
        receipt.jurisdictionSlug !== listing.parish ||
        !hasIndependentReview(receipt.extractionModel, receipt.reviewModel)
      ) {
        reject('incomplete_review')
        continue
      }
      const itemText = primaryEvidence(item)
      const event = await deriveEvent({
        generation: 'local-legacy-check',
        sourceSlug: listing.sourceSlug,
        jurisdictionSlug: listing.parish,
        bodyKey: authority(listing.sourceSlug, listing.listingKey, entry),
        itemKey: item.fingerprint,
        versionKey: packet.digest,
        url: entry.url,
        title: entry.title,
        publishedDate: entry.publishedDate,
        meetingDate: entry.meetingDay,
        recordKind: entry.recordKind,
        verifiedAt: Date.parse(listing.checkedAt ?? listing.startedAt),
        receipt,
        evidenceText: item.evidence,
        itemText,
      })
      if (event.hold) {
        reject('history_hold')
        continue
      }
      const view = present(
        receipt,
        event.citations,
        listing.sourceSlug,
        { itemText, evidence: item.evidence },
        entry.url,
      )
      if (view.hold) {
        reject('presentation_hold')
        continue
      }
      const omittedBullets = view.omittedBullets
      const fields = claims(receipt).filter(
        (f) =>
          !f.key.startsWith('bullet.') ||
          !omittedBullets.includes(Number(f.key.slice(7))),
      )
      drafts.push({
        id: c.id,
        capture: name,
        ordinal: item.ordinal,
        label: item.label,
        fields,
        citations: receipt.citations,
        omittedBullets,
      })
    }
  }
  return { drafts, excluded }
}

// A heading, roll call, schedule or docket caption can recur in different
// motions. Require one distinctive passage in one ready primary item.
export function commonPassages(
  row: OldReceipt,
  packet: PacketReading,
  draft: Draft,
) {
  const matches: {
    oldIndex: number
    newIndex: number
    locator: string
    quote: string
    pageSha256: string
  }[] = []
  for (const [oldIndex, prior] of row.citations.entries()) {
    if (prior.url !== row.document?.url) continue
    for (const [newIndex, next] of draft.citations.entries()) {
      if (
        next.url !== prior.url ||
        (prior.pageOrSection !== 'Not stated' &&
          prior.pageOrSection !== next.pageOrSection)
      )
        continue
      const quote = appearsVerbatim(prior.quote, next.quote)
        ? prior.quote
        : appearsVerbatim(next.quote, prior.quote)
          ? next.quote
          : null
      if (!quote) continue
      const needle = foldForMatch(quote)
      if (
        needle.length < 24 ||
        needle.split(' ').length < 4 ||
        /^(?:Ex\. \d+ )?[A-Z]-\d{4,8} - .+ex parte\./i.test(needle) ||
        /^(?:ayes|nays|yeas|present|absent|minutes (?:from|of)|roll call|the motion (?:passed|failed))\b/i.test(
          needle,
        )
      )
        continue
      const page = packet.pages.find((p) => p.locator === next.pageOrSection)
      if (
        !page ||
        page.method === 'blocked' ||
        page.issues.length ||
        boundaryMatches(foldForMatch(page.text), needle).length !== 1
      )
        continue
      const primary = packet.items.filter((i) =>
        i.spans.some(
          (s) =>
            s.role === 'item' &&
            s.page === page.number &&
            appearsVerbatim(quote, page.text.slice(s.start, s.end)),
        ),
      )
      if (
        primary.length !== 1 ||
        primary[0].ordinal !== draft.ordinal ||
        primary[0].status !== 'ready'
      )
        continue
      if (
        packet.pages.some(
          (p) => p.number !== page.number && appearsVerbatim(quote, p.text),
        )
      )
        continue
      matches.push({
        oldIndex,
        newIndex,
        locator: page.locator,
        quote,
        pageSha256: page.digest,
      })
    }
  }
  return matches
}
