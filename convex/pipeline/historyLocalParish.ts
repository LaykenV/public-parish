import type { Infer } from 'convex/values'
import { PARISH_SLUGS } from '../validators'
import type { localSelection } from './historySchema'
import type { Passage } from './historyLocalRecords'

export type Selection = Infer<typeof localSelection>
export type Place = Pick<Selection, 'parish' | 'role'>
export const compact = (s: string) => s.trim().replace(/\s+/g, ' ')
export const words = (p: Passage) => compact(p.citation.quote)
export const endOf = (p: Passage) => p.offset + p.end - p.start

// Parse the whole field first. "Jefferson" in "Jefferson Davis", a town
// in a project title and a fragment of an unknown name are not matches.
function parishName(raw: string) {
  if (!/^[A-Za-z. ]+$/.test(compact(raw))) return undefined
  const slug =
    compact(raw)
      .toLowerCase()
      .replace(/^st\. /, 'st ')
      .replaceAll(' ', '-') + '-parish'
  return PARISH_SLUGS.find((p) => p === slug)
}

export function districtSite(place: Place, p: Passage) {
  const named =
    /^\d+\. L\d{2}-\d{3}[A-Z]? - ([A-Za-z. ]+?) Parish, [A-Za-z ]+ Economic and Industrial Development District - Not exceeding \$[\d,]+ Lease Revenue Bonds$/.exec(
      words(p),
    )
  return named && place.role === 'site' && parishName(named[1]) === place.parish
    ? named[1] + ' Parish'
    : null
}
export function parishList(text: string) {
  if (!text.trim() || text.length > 1200 || /[^a-z,.\s]/i.test(text))
    return null
  const parts = text.trim().split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)
  const result = new Map<Selection['parish'], string>()
  for (const raw of parts) {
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
      !/[.!?]$/.test(before) &&
      !/\n\s*$/.test(p.primary.slice(0, p.offset))) ||
    /^(?:except|but|subject to|unless|if|excluding|contingent|however|instead)\b/i.test(
      after,
    )
  )
    return null
  const quote = words(p)
  const result =
    /^The (?:commission|board|department|state) (?:voted to approve|approved) (?:a |an |the )?(?:new |proposed )?(?:water (?:plant|system|line)|sewer (?:plant|system|line)|drainage (?:work|project)|road (?:work|repairs|project)|bridge (?:repairs|project)|power plant|school|hospital|project) (.+)\.$/i.exec(
      quote,
    )
  if (!result) return null
  if (place.role === 'site') {
    const site = /^(?:in|located in) (.+) Parish$/i.exec(result[1])
    return site && parishName(site[1]) === place.parish
      ? site[1] + ' Parish'
      : null
  }
  const service =
    /^(?:to serve|serving) (?:customers in |residents of )?(?:the )?Parishes of (.+)$/i.exec(
      result[1],
    )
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
  const named =
    /^\d+\. [LS]\d{2}-\d{3}[A-Z]? - ([A-Za-z. ]+?) Parish(.*)$/i.exec(title)
  if (named && parishName(named[1]) === place.parish) {
    const district =
      /^(?: Council| School Board| Police Jury)?, (?:[A-Za-z -]+, )?[A-Za-z -]*District(?:,? Sub-District)? No\. \d+[A-Z]? - (?:\d+(?:\.\d+)? mills tax|Not exceeding \$[\d,]+ General Obligation Bonds)\b/i
    const school =
      /^ School Board - Not exceeding \$[\d,]+ Revenue Anticipation Notes\b/i
    if (
      effect === heading &&
      (district.test(named[2]) || school.test(named[2]))
    ) {
      return named[1] + ' Parish'
    }
  }
  if (
    !/^\d+\. S\d{2}-\d{3}[A-Z]? - [A-Za-z ]+ Finance Authority - Not exceeding \$[\d,]+ Single Family Mortgage Revenue Bonds\b/.test(
      title,
    )
  )
    return null
  const lists = [
    ...effect.primary.matchAll(
      /\bfinance loans to homebuyers within the jurisdictional\s+parishes of [A-Z]{2,10} \(Parishes of ([^()]+)\)/g,
    ),
  ]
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
    !/^\d{6}$/.test(caseId) ||
    !/\bProject\s+ID\s+Agency\s+Number\s+Agency Project Title Parish\s+FY 20\d{2}\b/.test(
      text,
    ) ||
    !/\bExhibit A\s*$/.test(text)
  )
    return null
  const heads = [...text.matchAll(/^(\d{6}) [0-9]{2}-[0-9A-Z]{3} [A-Z]/gm)]
  const at = heads.findIndex((h) => h[1] === caseId)
  if (
    at === -1 ||
    heads.filter((h) => h[1] === caseId).length !== 1 ||
    project.offset !== heads[at].index ||
    !/^\d{6} \d{2}-[A-Z0-9]{3} [A-Z].{5,}/.test(words(project))
  )
    return null
  const first = heads[at].index
  const row = text
    .slice(first, heads.at(at + 1)?.index)
    .split(/\n(?:TOTAL\b|Page \d+ of \d+)/)[0]
    .trimEnd()
  if (
    endOf(project) > first + row.length ||
    effect.offset < first ||
    endOf(effect) > first + row.length ||
    /\n\d{6}\b/.test(row)
  )
    return null
  const amounts = /\s+\d{1,3}(?:,\d{3})+\s+\d{1,3}(?:,\d{3})+$/.exec(row)
  if (!amounts) return null
  const before = row.slice(0, amounts.index)
  let column: number | undefined
  for (const boundary of before.matchAll(/\n/g)) {
    if (parishList(before.slice(boundary.index + 1))) {
      column = boundary.index + 1
      break
    }
  }
  if (!column || /(?:,|\band|\bor|\bof)\s*$/i.test(before.slice(0, column)))
    return null
  return citedParish(place, effect, first + column, first + amounts.index)
}
