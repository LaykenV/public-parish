import type { Boundary, PacketPage } from './segments'

export function boundary(page: number, label: string): Boundary {
  return { page, start: 0, label, kind: 'unstructured', context: [] }
}

// The Metro Council separates proceedings with a printed row of dots.
// A single ordinance often spans pages with three different numbered
// lists before its tally, so those internal numbers cannot start a vote.
export function metroProceedings(
  pages: PacketPage[],
  source: string,
): Boundary[] | null {
  const opening = pages[0].text
  const separator = /^(?:\.\s*){10,}$/
  if (
    !['ebr-metro', 'east-baton-rouge-parish'].includes(source) ||
    !/^METROPOLITAN COUNCIL\n/.test(opening) ||
    !/\n(?:\. ){10,}/.test(opening)
  )
    return null
  const head = boundary(1, 'Meeting opening')
  head.kind = 'context'
  const cuts = [head]
  let headerEnd = 0,
    next = false
  for (const page of pages) {
    if (page.method === 'blocked') {
      cuts.push(boundary(page.number, page.locator))
      next = true
      continue
    }
    const lines = page.text.split('\n')
    let offset = 0
    for (const [i, line] of lines.entries()) {
      const start = offset
      offset += line.length + 1
      if (separator.test(line)) {
        if (!headerEnd && page.number === 1 && start <= 1400) headerEnd = start
        next = true
        continue
      }
      if (!next || !line.trim()) continue
      const section = lines
        .slice(i, i + 10)
        .join('\n')
        .replace(/^(?:[A-Z][a-z]+ \d+, \d{4}\n\d+\n)/, '')
      const label =
        /^(?:(?:ORDINANCE|RESOLUTION) \d+|CITY OF BATON ROUGE CONDEMNATION PROCEEDING NO\. \d+|(?:CASE |MCUP-)\d+-\d+)/m.exec(
          section,
        )?.[0] ?? section.split('\n')[0].slice(0, 90)
      const cut = boundary(page.number, label)
      cut.kind = 'item'
      cut.start = start
      if (headerEnd)
        cut.context.push({ page: 1, start: 0, end: headerEnd, role: 'context' })
      cuts.push(cut)
      if (cuts.length > 4096) return cuts
      next = false
    }
  }
  return cuts
}

// A chapter title and a fund number are printed evidence. A guessed fiscal
// year from a filename is not. Keep the adoption resolution separate from
// the hundreds of accounts and two-year comparisons on either side.
export function schoolBudget(
  pages: PacketPage[],
  source: string,
): Boundary[] | null {
  if (
    source !== 'ascension-school-budget' ||
    !pages
      .slice(0, 4)
      .some((p) => /ANNUAL (?:BUDGET AND )?OPERATING PLAN/i.test(p.text))
  )
    return null
  const cuts: Boundary[] = []
  let title = ''
  for (const { text, number, method, locator } of pages) {
    if (method === 'blocked') {
      cuts.push(boundary(number, locator))
      title = ''
      continue
    }
    const fund =
      /^(?:ASCENSION PARISH SCHOOL BOARD\n)?([^\n]{1,110}\(FUND \d+\))/i.exec(
        text,
      )
    const resolution = /^BUDGET AMENDMENT AND ADOPTION RESOLUTION/i.exec(text)
    const heading =
      resolution?.[0] ??
      fund?.[1] ??
      /^AscensionSchools\.org\n([^\n]{1,80})/.exec(text)?.[1] ??
      /^(?:[A-Z] )?PROJECTION OF (?:REVENUES|EXPENDITURES)$/m.exec(text)?.[0] ??
      /^(?:_+\s*)?(?:\d+|[ivx]+)\n([A-Z &–-]{4,90})/m.exec(text)?.[1]
    if (!title || (heading && heading !== title)) {
      const cut = boundary(number, heading ?? locator)
      if (resolution) cut.kind = 'item'
      if (heading && /^([A-Z] )?PROJECTION OF /.test(heading)) {
        const at = text.indexOf(heading)
        const year = /\d{4}-\d{4}\n$/.exec(text.slice(0, at))
        cut.start = year?.index ?? at
      }
      if (!title) cut.start = 0
      cuts.push(cut)
      title = cut.label
    }
  }
  return cuts
}

// A Lafayette OnBase download can contain a resolution followed by the
// full policy, questionnaire and submission form. A numbered condition
// or a checkbox in the exhibits is not another resolution.
export function onBasePacket(
  pages: PacketPage[],
  source: string,
): Boundary[] | null {
  if (
    source !== 'lafayette-parish' ||
    !/^ITEM NO\. [A-Z]\d+/i.test(pages[0].text)
  )
    return null
  const governing =
    /^(?:(?:CITY|PARISH|JOINT) )?(?:RESOLUTION|ORDINANCE) NO\. ([JCP][OR]-\d{3}-\d{4})$/im.exec(
      pages[0].text,
    )
  if (!governing) return null
  const record = boundary(1, governing[0])
  record.kind = 'item'
  const cuts = [record]
  let afterRecord = false
  for (const page of pages.slice(1)) {
    const { text, number, method, locator } = page
    if (method === 'blocked') {
      cuts.push(boundary(number, locator))
      continue
    }
    if (!afterRecord && text.startsWith(governing[1])) continue
    const title =
      /^(?:LOUISIANA COMPLIANCE QUESTIONNAIRE|AGENDA ITEM SUBMITTAL FORM|SECTION \d+: [A-Z ]{5,80})$/im.exec(
        text,
      )?.[0]
    if (!afterRecord || title) {
      const cut = boundary(number, title ?? locator)
      if (afterRecord && title?.startsWith('SECTION '))
        cut.start = text.indexOf(title)
      cuts.push(cut)
    }
    afterRecord = true
  }
  return cuts
}

// A numbered account, note or statement in an audit is not an agenda item.
// Preserve entire financial schedules and any separately printed opinions.
export function financialBook(
  pages: PacketPage[],
  source: string,
): Boundary[] | null {
  const financeSource = /(?:^|-)(?:budget|finances?|audits?)$/.test(source)
  const first = pages.slice(0, 4).find((p) => {
    if (p.method === 'blocked') return false
    const start = p.text.slice(0, 600).replace(/\s+/g, ' ')
    return (
      /(?:ANNUAL COMPREHENSIVE|COMPREHENSIVE ANNUAL) FINANCIAL REPORT/i.test(
        start,
      ) ||
      (financeSource &&
        /\b(?:(?:ANNUAL|OPERATING|ORIGINAL|ADOPTED|AMENDED|APPROVED|PROPOSED|FINAL|EXECUTIVE) BUDGETS?|PRIMARY GOVERNMENT FINANCIAL STATEMENTS|REPORT ON AUDIT OF BASIC FINANCIAL STATEMENTS|CAPITAL IMPROVEMENT PLAN)\b/i.test(
          start,
        )) ||
      (source.startsWith('lla-') &&
        /\bFINANCIAL (?:REPORT|STATEMENTS)\b/i.test(start)) ||
      (source === 'orleans-budget' &&
        /^TABLE OF CONTENTS\b.*\bSummaries of Capital Improvement Funding Sources and Recommended Expenditures\b/i.test(
          start,
        )) ||
      (source === 'monroe-city-school-finances' &&
        /^MONROE CITY SCHOOLS .*? BUDGET SUMMARY\b/i.test(start)) ||
      (source === 'plaquemines-school-board' &&
        /^Budget vs\. Actual\b.{0,50}\bFinancial Update\b/i.test(start)) ||
      (source === 'monroe-city-school-board' &&
        /MONROE CITY SCHOOLS BUDGET|^BUDGET SUMMARY\b/i.test(start))
    )
  })
  if (!first || pages.length < 8) return null
  const cuts: Boundary[] = []
  let title = ''
  for (const page of pages) {
    const { text, number, method, locator } = page
    if (method === 'blocked') {
      cuts.push(boundary(number, locator))
      title = ''
      continue
    }
    const heading =
      /^(?:INDEPENDENT AUDITOR(?:['’]S|S['’]) REPORT|MANAGEMENT['’]S DISCUSSION AND ANALYSIS|[A-Z -]{3,55} SECTION|STATEMENT OF [A-Z & -]{3,70}|SCHEDULE OF [A-Z & -]{3,70}|NOTES TO (?:THE )?FINANCIAL STATEMENTS|TABLE OF CONTENTS|BUDGET (?:MESSAGE|SUMMARY)|EXECUTIVE SUMMARY|ALL MAJOR FUNDS|GENERAL FUND|FUND \d{1,4}(?: - [^\n]{1,70})?|[A-Z][A-Z &-]{1,65} - FUND \d{1,4})$/im.exec(
        text.slice(0, 360),
      )?.[0]
    if (!title || (heading && heading !== title)) {
      const cut = boundary(number, heading ?? locator)
      cuts.push(cut)
      title = cut.label
    }
  }
  return cuts
}

// Calcasieu prints board and committee minutes between its agenda and
// annexes. A policy redline, a bond form and an empty roll call all have
// numbered paragraphs. Keep each with its own printed subject.
export function schoolAnnex(page: PacketPage) {
  const opening = page.text.slice(0, 320)
  const minutes =
    /^(?:DATE, TIME, PLACE OF MEETING\n|Calcasieu Parish School Board\n[^\n]{1,85} Committee Minutes\n)/i.exec(
      opening,
    )
  const policy =
    /^(?:[^\n]{1,80} Legislative Update [^\n]+\n)?([A-Z]{2,7})\n([^\n]{3,100})\nREDLINE\b/.exec(
      opening,
    )
  if (minutes)
    return { label: minutes[0].trim().replace(/\n/g, ' '), minutes: true }
  if (policy) return { label: policy[1] + ' ' + policy[2] }
  const printed =
    /^(?:TO: Members, Calcasieu Parish School Board|Lake Charles, Louisiana\n[A-Z][a-z]+ \d{1,2}, \d{4}|The following resolution was thereupon introduced|EXHIBIT [A-Z]\nFORM OF BOND|LEGAL OPINION CERTIFICATE|STATE OF LOUISIANA Line\/Project Identification:|ITEM \d{1,3}\.[A-Z]\.|Funding Agreement between|TO: [^\n]{1,70} ITEMS \d+ [A-Z]& [A-Z]|REQUEST FOR PERMISSION TO ADVERTISE|Support and Admin Step Increases|JR, Student Records)/i.exec(
      opening,
    )
  const memo =
    /(?:Calcasieu Parish School Board\n(?:[^\n]{1,70}\n)?(?:TO: [^\n]{1,70}|Memorandum)|Job Description\n[^\n]{1,80})/i.exec(
      opening,
    )
  const heading = printed ?? memo
  if (heading) return { label: heading[0].replace(/\n/g, ' ').slice(0, 100) }
  return null
}

// A repeated resolution number identifies continuation sheets. An annex
// heading ends the action even if the next page starts another numbered list.
export function printedAnnex(
  page: PacketPage,
  source: string,
  previous?: PacketPage,
) {
  const text = page.text.slice(0, 300)
  if (source === 'orleans-swbno-records') {
    const resolution = /^(R-\d{1,4}-\d{4})\nPage \d+ of \d+\b/i.exec(text)
    if (resolution) return { label: resolution[1], action: true }
    const attachment =
      /^(?:PRIME SUBS BID ACTUAL|DBE PARTICIPATION|GENERAL SUPERINTENDENT RECOMMENDATIONS|(?:\d+\n)?BY-LAWS\nOF THE\nSEWERAGE AND WATER BOARD|(?:\d+\n)?SWBNO MONTHLY FINANCIAL REPORT)/i.exec(
        text,
      )
    if (attachment)
      return { label: attachment[0].replace(/^\d+\n/, '').replace(/\n/g, ' ') }
    if (previous && /^R-\d{1,4}-\d{4}\nPage (\d+) of \1\b/i.test(previous.text))
      return { label: page.locator }
  }
  if (source === 'orleans-exhibition-parcel') {
    const resolution = /^(Resolution \d{4}\.\d+)\n/i.exec(text)
    if (resolution) return { label: resolution[1], action: true }
    if (/^(?:[^\n]{1,48}\n)?COOPERATIVE ENDEAVOR AGREEMENT\n/i.test(text))
      return { label: 'Cooperative Endeavor Agreement' }
    if (/^\[Cooperative Endeavor Agreement . Signature Page\]/i.test(text))
      return { label: 'Signature page' }
  }
  if (source === 'calcasieu-jury-packets') {
    const cover = /^(AGENDA ITEM NO\. [\d.]+[A-Z]?)\nItem Cover Page\n/i.exec(
      text,
    )
    if (cover) return { label: cover[1], action: true }
    if (
      /^\(E\) Exp\. Line Current As\n\(R\) Rev\. Item Description Budget Amended Change/.test(
        text,
      )
    )
      return { label: 'Item Description Budget Amended Change' }
  }
  return null
}
