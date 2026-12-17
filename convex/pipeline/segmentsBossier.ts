import type { Boundary, PacketPage, PacketSpan } from './segments'
import { boundary } from './segmentsReports'

// The council prints the actual page range beside each motion. It can
// bind the preceding meeting's signed minutes, administrative approvals
// and several unsigned ordinances into a single agenda PDF.
export function bossierAgenda(
  pages: PacketPage[],
  source: string,
  outline: (pages: PacketPage[], source: string) => Boundary[],
): Boundary[] | null {
  if (
    source !== 'bossier-city-agendas' ||
    !/^AGENDA\n(?:Regular|Special) Council Meeting\b/i.test(pages[0].text)
  )
    return null
  function unknownRanges() {
    const fallback = outline(pages, 'bossier-city')
    for (const cut of fallback)
      cut.issues = [...(cut.issues ?? []), 'ambiguous_attachment']
    return fallback
  }
  const head = boundary(1, 'Meeting agenda')
  head.kind = 'context'
  const cuts = [head]
  const ranges: {
    first: number
    last: number
    link: PacketSpan
    label: string
  }[] = []
  let heading = ''
  let title: PacketSpan | undefined
  for (const page of pages) {
    if (ranges.length && page.number >= ranges[0].first) break
    if (page.method === 'blocked') return unknownRanges()
    let offset = 0
    for (const line of page.text.split('\n')) {
      const start = offset
      offset += line.length + 1
      const part = /^([IVXL]+)\. [A-Z]/.exec(line)
      const row = /^(\d{1,4}) +(?:[-–] +(\d{1,4}) +)?(\d{1,3})\. /.exec(line)
      if (!part && !row) continue
      if (!title && page.number === 1 && start > 0 && start <= 640)
        title = { page: 1, start: 0, end: start, role: 'context' }
      if (part) heading = part[1]
      const label = row ? heading + '.' + row[3] : line.slice(0, 90)
      const cut = boundary(page.number, label)
      cut.kind = row ? 'item' : 'context'
      cut.start = start
      if (title) cut.context.push(title)
      cuts.push(cut)
      if (!row) continue
      const first = Number(row[1]),
        last = Number(row[2] || row[1])
      const prior = ranges.at(-1)
      if (
        first <= page.number ||
        last < first ||
        last > pages.length ||
        (prior && first !== prior.last + 1)
      ) {
        // Fall back to the ordinary outline and keep the gaps visible.
        return unknownRanges()
      }
      const link: PacketSpan = {
        page: page.number,
        start,
        end: start + Math.min(440, line.length),
        role: 'context',
      }
      ranges.push({ first, last, link, label })
    }
  }
  if (!ranges.length || ranges.at(-1)!.last !== pages.length)
    return unknownRanges()
  for (const { first, last, link, label } of ranges) {
    const start = pages[first - 1]
    if (
      /^PROCEEDINGS OF THE CITY COUNCIL OF BOSSIER CITY\b/i.test(start.text)
    ) {
      // Decode this meeting with its own title, date and action numbers,
      // then map the local offsets back to the original packet locators.
      const minutes = pages
        .slice(first - 1, last)
        .map((p, i) => ({ ...p, number: i + 1 }))
      for (const cut of outline(minutes, 'bossier-city')) {
        cuts.push({
          ...cut,
          page: cut.page + first - 1,
          context: cut.context.map((span) => ({
            ...span,
            page: span.page + first - 1,
          })),
        })
      }
      continue
    }
    let continuation = false
    let factSheet = false
    let engineeringAgreement = false
    for (let number = first; number <= last; number++) {
      const p = pages[number - 1]
      const blocked = p.method === 'blocked'
      const sheet = /^City of Bossier City\nITEM FACT SHEET\b/i.test(p.text)
      const form = /^The following (?:Ordinance|Resolution) offered\b/i.test(
        p.text,
      )
      const agreement = /^EJCDC®? E-\d+, Short Form of Agreement\b/i.test(
        p.text,
      )
      if (
        blocked ||
        (agreement && !engineeringAgreement) ||
        continuation ||
        number === first ||
        factSheet ||
        sheet ||
        form
      ) {
        const suffix = sheet
          ? 'Fact sheet'
          : form
            ? 'Proposed text'
            : 'Attachment'
        const cut = boundary(number, label + ' ' + suffix)
        if (form) cut.kind = 'item'
        cut.context.push(link)
        if (blocked && number > first && !continuation)
          cuts[cuts.length - 1].context.push({
            page: number,
            start: 0,
            end: 0,
            role: 'context',
          })
        if (continuation)
          cut.context.push({
            page: number - 1,
            start: 0,
            end: 0,
            role: 'context',
          })
        if (
          form &&
          /^(?:ORDINANCE|RESOLUTION)(?: NO\.?)? *(?:_{2,}|OF \d{4})/im.test(
            p.text.slice(0, 260),
          )
        ) {
          cut.issues = ['unfilled_vote_template']
        }
        cuts.push(cut)
      }
      if (sheet && !blocked) {
        // Department approvals concern the submission. They cannot
        // establish council action on the ordinance printed afterward.
        const signoff = /^Reviewed By:/im.exec(p.text)
        if (signoff) {
          const cut = boundary(number, label + ' Staff review')
          cut.kind = 'context'
          cut.start = signoff.index
          cut.issues = ['staff_signoff']
          cuts.push(cut)
        }
      }
      factSheet = sheet
      engineeringAgreement = agreement
      continuation = blocked
    }
  }
  return cuts
}
