import { boundary } from './segmentsReports'
import type { Boundary, PacketPage, PacketSpan } from './segments'

// Docket filings are briefs, rulings and evidence lists. Exhibit numbers in
// testimony, footnotes and numbered paragraphs are references. They do not
// denote new Commission votes. Keep the printed caption with each section.
const hearingSection =
  /^(?:Procedural History|Pre-Filed Direct Testimony|Contested Issues|Hearing|Post-Hearing Briefing Schedule|Conclusion)$/gm
const LPSC_SOURCE_RE = /^lpsc-[a-z]-\d{5}$/
const ALJ_REPORT_RE =
  /^REPORT OF PROCEEDINGS\s+BY THE ADMINISTRATIVE LAW JUDGE$/im
const CAPTION_RE =
  /\b(?:DOCKET|ORDER) (?:NO\.?|NUMBER)[: ]+\s*\b[A-Z]-\d{5}(?:-[A-Z])?\b/i
const BEFORE_THE_RE = /\bBEFORE THE\b/i
const LPSC_TITLE_RE = /LOUISIANA PUBLIC SERVICE COMMISSION/i
const FILING_RE =
  /^(?:MOTION FOR APPROVAL OF SETTLEMENT[^\n]{0,90}|NOTICE OF SETTLEMENT|ORDER NUMBER [A-Z]-\d{5}(?:-[A-Z])?)$/im
const EXHIBIT_MAIN_RE =
  /^(?:FINAL STIPULATED SETTLEMENT TERM SHEET|ATTACHMENT [1-9]|Attachment [1-9] to the Final Stipulated Settlement Term Sheet[^\n]{0,100})$/m
const EXHIBIT_ALT_RE =
  /^(?:Exhibit [A-Z](?:\s*[-–]\s*Final Stipulated Settlement)?|CERTIFICATE OF SERVICE|Service List for [A-Z]-\d{5})/i
const EXHIBIT_PREFIX_RE = /^Exhibit /i

export function docketOutline(
  pages: PacketPage[],
  source: string,
): Boundary[] | null {
  if (!LPSC_SOURCE_RE.test(source)) return null
  const cuts: Boundary[] = []
  let caption: PacketSpan | undefined
  let heading = '',
    inReport = false
  const add = (
    number: number,
    start: number,
    label: string,
    kind: Boundary['kind'] = 'unstructured',
  ) => {
    const cut = boundary(number, label)
    cut.kind = kind
    cut.start = start
    if (caption && (caption.page !== number || caption.end <= start))
      cut.context.push(caption)
    cuts.push(cut)
    heading = label
  }

  for (const { number, text, method, locator } of pages) {
    if (method === 'blocked') {
      cuts.push(boundary(number, locator))
      heading = ''
      continue
    }
    const top = text.slice(0, 600)
    const report = ALJ_REPORT_RE.test(top)
    const captionText = CAPTION_RE.exec(top)
    const captioned = BEFORE_THE_RE.test(top) && LPSC_TITLE_RE.test(top)
    if (report || captioned || !heading) {
      inReport = report
      if (captionText) {
        caption = {
          page: number,
          start: captionText.index,
          end: captionText.index + captionText[0].length,
          role: 'context',
        }
      }
    }
    const filing = FILING_RE.exec(top)
    const exhibit =
      EXHIBIT_MAIN_RE.exec(top)?.[0] ?? EXHIBIT_ALT_RE.exec(top)?.[0]
    if (report) {
      add(number, 0, 'Report of Proceedings', 'item')
    } else if (filing) {
      add(number, 0, filing[0], 'item')
    } else if (exhibit) {
      inReport = false
      // A cover sheet can contain both "Exhibit A" and the full title.
      // Subsequent pages often repeat only the running exhibit heading.
      if (
        heading !== exhibit &&
        !(
          heading === 'FINAL STIPULATED SETTLEMENT TERM SHEET' &&
          EXHIBIT_PREFIX_RE.test(exhibit)
        )
      ) {
        add(number, 0, exhibit)
      }
    } else if (captioned || !heading) {
      add(number, 0, captioned ? (captionText?.[0] ?? locator) : locator)
    }
    if (inReport) {
      for (const part of text.matchAll(hearingSection)) {
        if (part.index === 0 && cuts[cuts.length - 1].page === number) continue
        add(number, part.index, part[0])
        if (cuts.length > 4096) return cuts
      }
    }
  }
  return cuts
}
