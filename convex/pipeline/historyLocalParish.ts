import type { Infer } from 'convex/values'
import type { localSelection } from './historySchema'
import type { Passage } from './historyLocalRecords'
import { PARISH_SET } from './work'
import type { ParishSlug } from './work'

export type Selection = Infer<typeof localSelection>
export type Place = Pick<Selection, 'parish' | 'role'>
export const compact = (s: string) => s.trim().replace(/\s+/g, ' ')
export const words = (p: Passage) => compact(p.citation.quote)
export const endOf = (p: Passage) => p.offset + p.end - p.start

const PARISH_ALPHA_RE = /^[A-Za-z. ]+$/
const PARISH_LIST_BAD_RE = /[^a-z,.\s]/i
const PARISH_SPLIT_RE = /\s*,\s*(?:and\s+)?|\s+and\s+/i
const DISTRICT_SITE_RE =
  /^\d+\. L\d{2}-\d{3}[A-Z]? - ([A-Za-z. ]+?) Parish, [A-Za-z ]+ Economic and Industrial Development District - Not exceeding \$[\d,]+ Lease Revenue Bonds$/
const DIRECT_BEFORE_END_RE = /[.!?]$/
const DIRECT_BEFORE_NL_RE = /\n\s*$/
const DIRECT_AFTER_EXCEPT_RE =
  /^(?:except|but|subject to|unless|if|excluding|contingent|however|instead)\b/i
const DIRECT_ACTION_RE =
  /^The (?:commission|board|department|state) (?:voted to approve|approved) (?:a |an |the )?(?:new |proposed )?(?:water (?:plant|system|line)|sewer (?:plant|system|line)|drainage (?:work|project)|road (?:work|repairs|project)|bridge (?:repairs|project)|power plant|school|hospital|project) (.+)\.$/i
const DIRECT_SITE_RE = /^(?:in|located in) (.+) Parish$/i
const DIRECT_SERVICE_RE =
  /^(?:to serve|serving) (?:customers in |residents of )?(?:the )?Parishes of (.+)$/i
const AGENDA_NAMED_RE = /^\d+\. [LS]\d{2}-\d{3}[A-Z]? - ([A-Za-z. ]+?) Parish(.*)$/i
const AGENDA_DISTRICT_RE =
  /^(?: Council| School Board| Police Jury)?, (?:[A-Za-z -]+, )?[A-Za-z -]*District(?:,? Sub-District)? No\. \d+[A-Z]? - (?:\d+(?:\.\d+)? mills tax|Not exceeding \$[\d,]+ General Obligation Bonds)\b/i
const AGENDA_SCHOOL_RE =
  /^ School Board - Not exceeding \$[\d,]+ Revenue Anticipation Notes\b/i
const AGENDA_FINANCE_RE =
  /^\d+\. S\d{2}-\d{3}[A-Z]? - [A-Za-z ]+ Finance Authority - Not exceeding \$[\d,]+ Single Family Mortgage Revenue Bonds\b/
const AGENDA_PARISHES_RE =
  /\bfinance loans to homebuyers within the jurisdictional\s+parishes of [A-Z]{2,10} \(Parishes of ([^()]+)\)/g
const PROJECT_CASE_RE = /^\d{6}$/
const PROJECT_HEADER_RE =
  /\bProject\s+ID\s+Agency\s+Number\s+Agency Project Title Parish\s+FY 20\d{2}\b/
const PROJECT_EXHIBIT_END_RE = /\bExhibit A\s*$/
const PROJECT_HEADS_RE = /^(\d{6}) [0-9]{2}-[0-9A-Z]{3} [A-Z]/gm
const PROJECT_LINE_RE = /^\d{6} \d{2}-[A-Z0-9]{3} [A-Z].{5,}/
const PROJECT_STOP_RE = /\n(?:TOTAL\b|Page \d+ of \d+)/
const PROJECT_AMOUNTS_RE = /\s+\d{1,3}(?:,\d{3})+\s+\d{1,3}(?:,\d{3})+$/
const PROJECT_TRAIL_CONJ_RE = /(?:,|\band|\bor|\bof)\s*$/i

// Parse the whole field first. "Jefferson" in "Jefferson Davis", a town
// in a project title and a fragment of an unknown name are not matches.
function parishName(raw: string): ParishSlug | undefined {
  const clean = compact(raw)
  if (!PARISH_ALPHA_RE.test(clean)) return undefined
  const slug =
    clean
      .toLowerCase()
      .replace(/^st\. /, 'st ')
      .replaceAll(' ', '-') + '-parish'
  return PARISH_SET.has(slug) ? (slug as ParishSlug) : undefined
}

export function districtSite(place: Place, p: Passage) {
  const named = DISTRICT_SITE_RE.exec(words(p))
  return named && place.role === 'site' && parishName(named[1]) === place.parish
    ? named[1] + ' Parish'
    : null
}
export function parishList(text: string) {
  if (!text.trim() || text.length > 1200 || PARISH_LIST_BAD_RE.test(text))
    return null
  const result = new Map<Selection['parish'], string>()
  for (const raw of text.trim().split(PARISH_SPLIT_RE)) {
    const slug = parishName(raw)
    if (!slug || result.has(slug)) return null
    result.set(slug, compact(raw))
  }
  return result
}

// A citation may show only part of a long service list. Match the printed
// name inside the selected field as well as inside the selected quotation.
export function citedParish(
  place: Place,
  p: Passage,
  start: number,
  end: number,
) {
  const field = p.primary.slice(start, end)
  const raw = parishList(field)?.get(place.parish)
  if (!raw) return null
  const inside = compact(
    p.primary.slice(Math.max(start, p.offset), Math.min(end, endOf(p))),
  )
  const at = compact(field).indexOf(raw)
  const before = compact(p.primary.slice(start, Math.max(start, p.offset)))
  if (!inside.includes(raw) || at < before.length) return null
  return raw
}

// Direct placement requires a complete decision and its effect in one
// sentence. Keep this deliberately smaller than a place-name extractor.
export function directPlace(place: Place, p: Passage) {
  const before = p.primary.slice(0, p.offset).trimEnd()
  const after = p.primary.slice(endOf(p)).trimStart()
  if (
    (before &&
      !DIRECT_BEFORE_END_RE.test(before) &&
      !DIRECT_BEFORE_NL_RE.test(p.primary.slice(0, p.offset))) ||
    DIRECT_AFTER_EXCEPT_RE.test(after)
  )
    return null
  const result = DIRECT_ACTION_RE.exec(words(p))
  if (!result) return null
  if (place.role === 'site') {
    const site = DIRECT_SITE_RE.exec(result[1])
    return site && parishName(site[1]) === place.parish
      ? site[1] + ' Parish'
      : null
  }
  const service = DIRECT_SERVICE_RE.exec(result[1])
  return service ? (parishList(service[1])?.get(place.parish) ?? null) : null
}

// Financial applications name the taxing or borrowing district. This
// establishes a local question, never a bill for every parish resident.
export function agendaPlace(place: Place, effect: Passage, heading: Passage) {
  if (
    place.role !== 'service_area' ||
    effect.primary !== heading.primary ||
    effect.citation.pageOrSection !== heading.citation.pageOrSection
  )
    return null
  const title = words(heading)
  const named = AGENDA_NAMED_RE.exec(title)
  if (
    named &&
    parishName(named[1]) === place.parish &&
    effect === heading &&
    (AGENDA_DISTRICT_RE.test(named[2]) || AGENDA_SCHOOL_RE.test(named[2]))
  ) {
    return named[1] + ' Parish'
  }
  if (!AGENDA_FINANCE_RE.test(title)) return null
  const lists = [...effect.primary.matchAll(AGENDA_PARISHES_RE)]
  if (lists.length !== 1 || !/\bParishes of\b/.test(words(effect))) return null
  const hit = lists[0]
  const start = hit.index + hit[0].indexOf(hit[1])
  return citedParish(place, effect, start, start + hit[1].length)
}

// In these printed exhibits the parish column starts on its own line
// and ends at the two money columns. A city, road or agency in the title
// must never stand in for a damaged or missing parish column.
export function projectPlace(
  place: Place,
  effect: Passage,
  project: Passage,
  caseId: string,
) {
  const text = project.primary
  if (
    place.role !== 'site' ||
    project.citation.pageOrSection !== effect.citation.pageOrSection ||
    effect.primary !== text ||
    !PROJECT_CASE_RE.test(caseId) ||
    !PROJECT_HEADER_RE.test(text) ||
    !PROJECT_EXHIBIT_END_RE.test(text)
  )
    return null
  const heads = [...text.matchAll(PROJECT_HEADS_RE)]
  const at = heads.findIndex((h) => h[1] === caseId)
  if (
    at === -1 ||
    heads.filter((h) => h[1] === caseId).length !== 1 ||
    project.offset !== heads[at].index ||
    !PROJECT_LINE_RE.test(words(project))
  )
    return null
  const first = heads[at].index
  const row = text
    .slice(first, heads.at(at + 1)?.index)
    .split(PROJECT_STOP_RE)[0]
    .trimEnd()
  if (
    endOf(project) > first + row.length ||
    effect.offset < first ||
    endOf(effect) > first + row.length ||
    /\n\d{6}\b/.test(row)
  )
    return null
  const amounts = PROJECT_AMOUNTS_RE.exec(row)
  if (!amounts) return null
  const before = row.slice(0, amounts.index)
  let column: number | undefined
  for (let i = before.indexOf('\n'); i >= 0; i = before.indexOf('\n', i + 1)) {
    if (parishList(before.slice(i + 1))) {
      column = i + 1
      break
    }
  }
  if (!column || PROJECT_TRAIL_CONJ_RE.test(before.slice(0, column)))
    return null
  return citedParish(place, effect, first + column, first + amounts.index)
}
