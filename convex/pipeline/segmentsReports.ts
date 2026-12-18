import type { Boundary, PacketPage } from './segments'

const DOT_SEPARATOR_RE = /^(?:\.\s*){10,}$/
const METRO_HEAD_RE = /^METROPOLITAN COUNCIL\n/
const METRO_DOTS_RE = /\n(?:\. ){10,}/
const METRO_DATE_PAGE_RE = /^(?:[A-Z][a-z]+ \d+, \d{4}\n\d+\n)/
const METRO_LABEL_RE =
  /^(?:(?:ORDINANCE|RESOLUTION) \d+|CITY OF BATON ROUGE CONDEMNATION PROCEEDING NO\. \d+|(?:CASE |MCUP-)\d+-\d+)/m
const OPERATING_PLAN_RE = /ANNUAL (?:BUDGET AND )?OPERATING PLAN/i
const ASCENSION_FUND_RE =
  /^(?:ASCENSION PARISH SCHOOL BOARD\n)?([^\n]{1,110}\(FUND \d+\))/i
const BUDGET_RES_RE = /^BUDGET AMENDMENT AND ADOPTION RESOLUTION/i
const ASCENSION_ORG_RE = /^AscensionSchools\.org\n([^\n]{1,80})/
const PROJECTION_RE = /^(?:[A-Z] )?PROJECTION OF (?:REVENUES|EXPENDITURES)$/m
const SECTION_NUM_HEAD_RE = /^(?:_+\s*)?(?:\d+|[ivx]+)\n([A-Z &–-]{4,90})/m
const PROJECTION_PREFIX_RE = /^([A-Z] )?PROJECTION OF /
const FISCAL_YEAR_TAIL_RE = /\d{4}-\d{4}\n$/
const ONBASE_ITEM_RE = /^ITEM NO\. [A-Z]\d+/i
const ONBASE_GOV_RE =
  /^(?:(?:CITY|PARISH|JOINT) )?(?:RESOLUTION|ORDINANCE) NO\. ([JCP][OR]-\d{3}-\d{4})$/im
const ONBASE_ANNEX_RE =
  /^(?:LOUISIANA COMPLIANCE QUESTIONNAIRE|AGENDA ITEM SUBMITTAL FORM|SECTION \d+: [A-Z ]{5,80})$/im
const FINANCE_SOURCE_RE = /(?:^|-)(?:budget|finances?|audits?)$/
const WS_RE = /\s+/g
const ACFR_RE =
  /(?:ANNUAL COMPREHENSIVE|COMPREHENSIVE ANNUAL) FINANCIAL REPORT/i
const FINANCE_TITLE_RE =
  /\b(?:(?:ANNUAL|OPERATING|ORIGINAL|ADOPTED|AMENDED|APPROVED|PROPOSED|FINAL|EXECUTIVE) BUDGETS?|PRIMARY GOVERNMENT FINANCIAL STATEMENTS|REPORT ON AUDIT OF BASIC FINANCIAL STATEMENTS|CAPITAL IMPROVEMENT PLAN)\b/i
const LLA_FINANCE_RE = /\bFINANCIAL (?:REPORT|STATEMENTS)\b/i
const ORLEANS_TOC_RE =
  /^TABLE OF CONTENTS\b.*\bSummaries of Capital Improvement Funding Sources and Recommended Expenditures\b/i
const MONROE_FIN_RE = /^MONROE CITY SCHOOLS .*? BUDGET SUMMARY\b/i
const PLAQUEMINES_FIN_RE = /^Budget vs\. Actual\b.{0,50}\bFinancial Update\b/i
const MONROE_BOARD_RE = /MONROE CITY SCHOOLS BUDGET|^BUDGET SUMMARY\b/i
const FINANCE_HEADING_RE =
  /^(?:INDEPENDENT AUDITOR(?:['’]S|S['’]) REPORT|MANAGEMENT['’]S DISCUSSION AND ANALYSIS|[A-Z -]{3,55} SECTION|STATEMENT OF [A-Z & -]{3,70}|SCHEDULE OF [A-Z & -]{3,70}|NOTES TO (?:THE )?FINANCIAL STATEMENTS|TABLE OF CONTENTS|BUDGET (?:MESSAGE|SUMMARY)|EXECUTIVE SUMMARY|ALL MAJOR FUNDS|GENERAL FUND|FUND \d{1,4}(?: - [^\n]{1,70})?|[A-Z][A-Z &-]{1,65} - FUND \d{1,4})$/im
const SCHOOL_MINUTES_RE =
  /^(?:DATE, TIME, PLACE OF MEETING\n|Calcasieu Parish School Board\n[^\n]{1,85} Committee Minutes\n)/i
const SCHOOL_POLICY_RE =
  /^(?:[^\n]{1,80} Legislative Update [^\n]+\n)?([A-Z]{2,7})\n([^\n]{3,100})\nREDLINE\b/
const SCHOOL_PRINTED_RE =
  /^(?:TO: Members, Calcasieu Parish School Board|Lake Charles, Louisiana\n[A-Z][a-z]+ \d{1,2}, \d{4}|The following resolution was thereupon introduced|EXHIBIT [A-Z]\nFORM OF BOND|LEGAL OPINION CERTIFICATE|STATE OF LOUISIANA Line\/Project Identification:|ITEM \d{1,3}\.[A-Z]\.|Funding Agreement between|TO: [^\n]{1,70} ITEMS \d+ [A-Z]& [A-Z]|REQUEST FOR PERMISSION TO ADVERTISE|Support and Admin Step Increases|JR, Student Records)/i
const SCHOOL_MEMO_RE =
  /(?:Calcasieu Parish School Board\n(?:[^\n]{1,70}\n)?(?:TO: [^\n]{1,70}|Memorandum)|Job Description\n[^\n]{1,80})/i
const SWBNO_RES_RE = /^(R-\d{1,4}-\d{4})\nPage \d+ of \d+\b/i
const SWBNO_ATTACH_RE =
  /^(?:PRIME SUBS BID ACTUAL|DBE PARTICIPATION|GENERAL SUPERINTENDENT RECOMMENDATIONS|(?:\d+\n)?BY-LAWS\nOF THE\nSEWERAGE AND WATER BOARD|(?:\d+\n)?SWBNO MONTHLY FINANCIAL REPORT)/i
const SWBNO_END_RE = /^R-\d{1,4}-\d{4}\nPage (\d+) of \1\b/i
const LEADING_DIGITS_NL_RE = /^\d+\n/
const EXH_RES_RE = /^(Resolution \d{4}\.\d+)\n/i
const EXH_CEA_RE = /^(?:[^\n]{1,48}\n)?COOPERATIVE ENDEAVOR AGREEMENT\n/i
const EXH_SIG_RE = /^\[Cooperative Endeavor Agreement . Signature Page\]/i
const JURY_COVER_RE = /^(AGENDA ITEM NO\. [\d.]+[A-Z]?)\nItem Cover Page\n/i
const JURY_BUDGET_RE =
  /^\(E\) Exp\. Line Current As\n\(R\) Rev\. Item Description Budget Amended Change/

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
  if (
    (source !== 'ebr-metro' && source !== 'east-baton-rouge-parish') ||
    !METRO_HEAD_RE.test(opening) ||
    !METRO_DOTS_RE.test(opening)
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
      if (DOT_SEPARATOR_RE.test(line)) {
        if (!headerEnd && page.number === 1 && start <= 1400) headerEnd = start
        next = true
        continue
      }
      if (!next || !line.trim()) continue
      const section = lines
        .slice(i, i + 10)
        .join('\n')
        .replace(METRO_DATE_PAGE_RE, '')
      const label =
        METRO_LABEL_RE.exec(section)?.[0] ?? section.split('\n')[0].slice(0, 90)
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
    !pages.slice(0, 4).some((p) => OPERATING_PLAN_RE.test(p.text))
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
    const resolution = BUDGET_RES_RE.exec(text)
    const heading =
      resolution?.[0] ??
      ASCENSION_FUND_RE.exec(text)?.[1] ??
      ASCENSION_ORG_RE.exec(text)?.[1] ??
      PROJECTION_RE.exec(text)?.[0] ??
      SECTION_NUM_HEAD_RE.exec(text)?.[1]
    if (!title || (heading && heading !== title)) {
      const cut = boundary(number, heading ?? locator)
      if (resolution) cut.kind = 'item'
      if (heading && PROJECTION_PREFIX_RE.test(heading)) {
        const at = text.indexOf(heading)
        const year = FISCAL_YEAR_TAIL_RE.exec(text.slice(0, at))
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
  if (source !== 'lafayette-parish' || !ONBASE_ITEM_RE.test(pages[0].text))
    return null
  const governing = ONBASE_GOV_RE.exec(pages[0].text)
  if (!governing) return null
  const record = boundary(1, governing[0])
  record.kind = 'item'
  const cuts = [record]
  let afterRecord = false
  for (let i = 1; i < pages.length; i++) {
    const { text, number, method, locator } = pages[i]
    if (method === 'blocked') {
      cuts.push(boundary(number, locator))
      continue
    }
    if (!afterRecord && text.startsWith(governing[1])) continue
    const title = ONBASE_ANNEX_RE.exec(text)?.[0]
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
  if (pages.length < 8) return null
  const financeSource = FINANCE_SOURCE_RE.test(source)
  const first = pages.slice(0, 4).some((p) => {
    if (p.method === 'blocked') return false
    const start = p.text.slice(0, 600).replace(WS_RE, ' ')
    return (
      ACFR_RE.test(start) ||
      (financeSource && FINANCE_TITLE_RE.test(start)) ||
      (source.startsWith('lla-') && LLA_FINANCE_RE.test(start)) ||
      (source === 'orleans-budget' && ORLEANS_TOC_RE.test(start)) ||
      (source === 'monroe-city-school-finances' && MONROE_FIN_RE.test(start)) ||
      (source === 'plaquemines-school-board' &&
        PLAQUEMINES_FIN_RE.test(start)) ||
      (source === 'monroe-city-school-board' && MONROE_BOARD_RE.test(start))
    )
  })
  if (!first) return null
  const cuts: Boundary[] = []
  let title = ''
  for (const { text, number, method, locator } of pages) {
    if (method === 'blocked') {
      cuts.push(boundary(number, locator))
      title = ''
      continue
    }
    const heading = FINANCE_HEADING_RE.exec(text.slice(0, 360))?.[0]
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
  const minutes = SCHOOL_MINUTES_RE.exec(opening)
  if (minutes)
    return { label: minutes[0].trim().replaceAll('\n', ' '), minutes: true }
  const policy = SCHOOL_POLICY_RE.exec(opening)
  if (policy) return { label: policy[1] + ' ' + policy[2] }
  const heading = SCHOOL_PRINTED_RE.exec(opening) ?? SCHOOL_MEMO_RE.exec(opening)
  return heading
    ? { label: heading[0].replaceAll('\n', ' ').slice(0, 100) }
    : null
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
    const resolution = SWBNO_RES_RE.exec(text)
    if (resolution) return { label: resolution[1], action: true }
    const attachment = SWBNO_ATTACH_RE.exec(text)
    if (attachment)
      return {
        label: attachment[0]
          .replace(LEADING_DIGITS_NL_RE, '')
          .replaceAll('\n', ' '),
      }
    if (previous && SWBNO_END_RE.test(previous.text))
      return { label: page.locator }
  }
  if (source === 'orleans-exhibition-parcel') {
    const resolution = EXH_RES_RE.exec(text)
    if (resolution) return { label: resolution[1], action: true }
    if (EXH_CEA_RE.test(text)) return { label: 'Cooperative Endeavor Agreement' }
    if (EXH_SIG_RE.test(text)) return { label: 'Signature page' }
  }
  if (source === 'calcasieu-jury-packets') {
    const cover = JURY_COVER_RE.exec(text)
    if (cover) return { label: cover[1], action: true }
    if (JURY_BUDGET_RE.test(text))
      return { label: 'Item Description Budget Amended Change' }
  }
  return null
}
