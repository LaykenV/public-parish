// The only words eligible for display are reviewed words. A printed roster
// in the same evidence bundle can spell out surnames in the primary vote.
// It cannot turn an attendance list into a roll call or a headcount.
import { parseRecord } from '../receipts/locators'
import { LIMITS } from '../receipts/validation'
import { reviewedProjection } from './modelProjection'
import type { ModelReceipt } from './modelSchema'

type Citations = ModelReceipt['citations']
export function meetingRoster(
  sourceSlug: string,
  url: string,
  evidence: string,
): Citations[number] | undefined {
  if (sourceSlug !== 'lpsc') return
  const first = parseRecord(evidence).segments.find((s) => s.folded)
  if (
    first?.locator !== 'Page 1' ||
    !first.text.startsWith('-1- Minutes of ') ||
    !/LOUISIANA PUBLIC SERVICE COMMISSION\s+MINUTES FROM\b/.test(first.text)
  )
    return
  const roster =
    /\bPRESENT WERE (?:CHAIRMAN|CHAIRWOMAN|COMMISSIONER) [A-Z\s.,'-]{30,430}?\b(?:WAS|WERE) ABSENT\./g
  const runs = [...first.text.matchAll(roster)]
  if (
    runs.length !== 1 ||
    runs[0].index > 450 ||
    runs[0][0].length > LIMITS.maxQuote
  )
    return
  return { url, pageOrSection: first.locator, quote: runs[0][0] }
}

export function fiscalHeader(
  sourceSlug: string,
  url: string,
  evidence: string,
  itemText: string,
): Citations[number] | undefined {
  if (sourceSlug !== 'lafayette-parish') return
  const primary = parseRecord(itemText).segments.find((s) => s.folded)
  if (!primary || !/^Page [0-9]+$/.test(primary.locator)) return
  const page = parseRecord(evidence).segments
  const headers = page.filter(
    (s) =>
      s.locator === primary.locator &&
      /Lafayette Consolidated Government \(LCG\)/.test(s.text),
  )
  if (headers.length !== 1) return
  const header = headers[0]
  const match =
    /^FY (\d{2})\/(\d{2}) General Amendments and Separate Amendments \(Final Adoption\)$/m.exec(
      header.text,
    )
  if (
    !match ||
    (Number(match[1]) + 1) % 100 !== Number(match[2]) ||
    header.text.indexOf('Lafayette Consolidated Government (LCG)') >
      match.index ||
    !page.some(
      (p, i) =>
        i > page.indexOf(header) &&
        p.locator === primary.locator &&
        p.folded === primary.folded,
    )
  )
    return
  return { url, quote: match[0], pageOrSection: header.locator }
}

export function present(
  receipt: ModelReceipt,
  citations: Citations,
  sourceSlug: string,
  item: { itemText: string; evidence: string },
  url: string,
) {
  const contextCitation =
    meetingRoster(sourceSlug, url, item.evidence) ??
    fiscalHeader(sourceSlug, url, item.evidence, item.itemText)
  const proof =
    contextCitation &&
    !citations.some(
      (c) =>
        c.pageOrSection === contextCitation.pageOrSection &&
        c.quote === contextCitation.quote,
    )
      ? [...citations, contextCitation]
      : citations
  const reviewed = reviewedProjection(
    receipt,
    proof,
    item.itemText,
    item.evidence,
  )
  return { ...reviewed, citations: proof, contextCitation }
}
