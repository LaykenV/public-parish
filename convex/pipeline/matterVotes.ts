import type { Doc } from '../_generated/dataModel'
import { parseRecord } from '../receipts/locators'
import {
  appearsVerbatim,
  boundaryMatches,
  foldForMatch,
} from '../receipts/quotes'
import { LIMITS } from '../receipts/validation'
import type { VerifiedHistoryInput, CitedSpan } from './matterEvidence'

type Proof = Doc<'historyEvidence'>
type Citation = Proof['citations'][number]
type RollCall = NonNullable<Proof['rollCall']>
type Roster = Pick<RollCall, 'yeas' | 'nays' | 'absent'>
type Claims = Partial<
  Pick<
    VerifiedHistoryInput['receipt'],
    | 'headline'
    | 'plainEnglishSummary'
    | 'tldrBullets'
    | 'whoIsAffected'
    | 'videoBrief'
    | 'heatReason'
    | 'moneyImpact'
    | 'nextDeadline'
  >
>

// A complete decision and its roll call must occupy one continuous run
// of the primary page. These clerks print the disposition in different
// places. Require their whole local format, including the closing row.
type Layout = {
  item: RegExp
  start: string
  end: RegExp
  block: RegExp
  numbered: boolean
}
const layouts = new Map<string, Layout>([
  [
    'orleans-parish',
    {
      item: /^\d{1,3}\.\s+(?:CAL\. NO\.|MOTION - NO\.)/gm,
      start: 'ACTION: ADOPTED',
      end: /^AND THE MOTION PASSED\.$/m,
      block:
        /^ACTION: ADOPTED YEAS: ([^:]{1,190}) NAYS: ([^:]{1,190}) ABSENT: ([^:]{1,190}) ABSTAIN: 0 RECUSED: 0 AND THE MOTION PASSED\.$/,
      numbered: true,
    },
  ],
  [
    'bossier-city',
    {
      item: /^(?:The following ordinance offered and adopted:\n)?ORDINANCE NO\. \d+ OF \d{4}\b/gm,
      start: 'The above and foregoing Ordinance was discussed',
      end: /^ABSTAIN: None$/m,
      block:
        /^The above and foregoing Ordinance was discussed and opened for public comment in open and legal session convened, was adopted on a motion by [\p{L}. '-]{2,60} and seconded by [\p{L}. '-]{2,60} and adopted on the \d{1,2} ?(?:st|nd|rd|th) day of [A-Za-z]+ 20\d\d, with the votes listed below\. (?:Further this Ordinance will publish on [A-Za-z]+ \d{1,2}, 20\d\d and become legal \d+ days following publication\. )?AYES: ([^:]{1,190}) NAYS: ([^:]{1,190}) ABSENT: ([^:]{1,190}) ABSTAIN: None$/u,
      numbered: false,
    },
  ],
  [
    'plaquemines-parish',
    {
      item: /^ORDINANCE NO\. \d{2}-\d+\b/gm,
      start: 'YEAS: Council Members ',
      end: /^And the Ordinance was adopted on this the \d{1,2}(?:st|nd|rd|th) day of [A-Za-z]+, 20\d\d\.$/m,
      block:
        /^YEAS: (Council Members [^:]{1,220}) NAYS: ([^:]{1,190}) ABSENT: ([^:]{1,190}) PRESENT BUT NOT VOTING: None And the Ordinance was adopted on this the \d{1,2}(?:st|nd|rd|th) day of [A-Za-z]+, 20\d\d\.$/,
      numbered: false,
    },
  ],
])

type ParsedSegment = ReturnType<typeof parseRecord>['segments'][number]

const MEMBER_COUNT_RE = / - (\d{1,2})$/
const MEMBER_NAME_RE = /^\p{Lu}[\p{L}.'-]*(?: [\p{Lu}][\p{L}.'-]*){0,5}$/u
const SPLIT_NAMES_RE = /, (?:and )?| and /
const HONORIFIC_RE = /^(?:Mr|Mrs|Ms|Dr)\. /
const SUBJECT_HEADING_RE =
  /^(?:\d{1,3}[.)]\s+[\p{Lu}]|(?:ORDINANCE|RESOLUTION|MOTION|R E S O L U T I O N) (?:- )?NO\. )/gmu
const PAGE_LOCATOR_RE = /^Page [1-9]\d*$/
const AMBIGUOUS_PATTERNS = [
  /\b(?:YEAS|AYES):/gi,
  /\bNAYS:/gi,
  /\bABSENT:/gi,
  /\bACTION:/gi,
  /\bAND THE MOTION (?:PASSED|FAILED)\b/gi,
]
const ANCHOR_CUE_RE =
  /(?:\b(?:AYES|YEAS):\s+\S|\bACTION: ADOPTED\b|\b(?:foregoing )?Ordinance was adopted\b|\bwas adopted on a motion by\b)/i
const NAMED_SPLIT_RE = /,\s*(?:and\s+)?|\s+and\s+/i
const NAMED_NONE_RE = /^(none|0)$/i
const NAMED_PERSON_RE = /^(?:Mr|Mrs|Ms|Dr)\.\s+[\p{L} '.-]+$/u
const TALLY_VERB_RE =
  /\b(?:motion (?:passed|failed)|voted|vote of|approved|rejected|denied|adopted)\s+(?:by\s+)?(\d{1,2})\s*(?:[:–-]|\bto\b)\s*(\d{1,2})\b(?![:/-]\d)/gi
const SPLIT_RATIO_RE =
  /^\s+(?:split of|division of|allocation|ratio|distribution)\b/i
const YEAS_NAYS_BLOCK_RE =
  /\b(?:YEAS|AYES):\s*([^:]{1,300}?)\s+NAYS:\s*(.{1,300}?)(?=\s+(?:ABSENT|ABSTAIN|RECUSED):|$)/gi
const DIGITS_1_2_RE = /^\d{1,2}$/
const DASH_COUNT_RE = / - \d+$/
const STATED_YEAS_NAYS_RE =
  /\b(\d{1,2}) (?:yeas?|ayes?|yes(?: votes?)?),? (?:and )?(\d{1,2}) (?:nays?|no(?: votes?)?)\b/gi
const STATED_RATIO_RE = /(?<![\w$./:-])(\d{1,2})\s*(?:[:-]|\bto\b)\s*(\d{1,2})(?![\d%/:-])/gi
const RATIO_BEFORE_RE =
  /\b(?:votes?|voted|tally|approved|passed|adopted|rejected|denied|failed|defeated|carried|roll call|margin)\b[^.;!?]{0,36}$/i
const RATIO_AFTER_RE =
  /^\s+(?:vote|margin|tally|roll call|decision|split|approval|rejection|in favor|against)\b/i
const TIME_UNIT_RE =
  /^\s*(?:am|pm|a\.m\.|p\.m\.|hours?|minutes?|days?|years?|months?)\b/i
const PLAIN_TITLE_RE =
  /^(?:(?:Mr|Mrs|Ms|Dr)\.|Commissioner|Councilmembers?|Council Members?) /i
const ABSENT_WORD_RE = /\babsent\b/gi
const ABSENT_VERB_RE = / (?:was|were|being|is|are)$/i
const ABSENT_COUNT_RE =
  /\b(\d+|no|one|two|three|four|five|six|seven|eight|nine|ten) (?:council ?members?|members?|commissioners?)$/i
const ABSENT_NONE_RE = /\bABSENT: (?:None|0)\b/i
const ABSENT_PEOPLE_RE = /((?:\p{Lu}[\p{L}.'-]*(?:,? (?:and )?|$)){1,12})$/u
const NUMBER_WORDS = new Map(
  'no one two three four five six seven eight nine ten'
    .split(' ')
    .map((w, i) => [w, i]),
)

function listedMembers(row: string, numbered: boolean) {
  if (row === (numbered ? '0' : 'None')) return []
  const count = MEMBER_COUNT_RE.exec(row)
  if (numbered !== Boolean(count)) return null
  const names = row
    .replace(/ - \d+$/, '')
    .replace(/^Council Members? /, '')
    .split(SPLIT_NAMES_RE)
  if (count && Number(count[1]) !== names.length) return null
  return names.every((n) => MEMBER_NAME_RE.test(n)) ? names : null
}

function roster(layout: Layout, quote: string): Roster | null {
  if (quote.length > LIMITS.maxQuote) return null
  const parsed = layout.block.exec(foldForMatch(quote))
  if (!parsed) return null
  const yeas = listedMembers(parsed[1], layout.numbered)
  const nays = listedMembers(parsed[2], layout.numbered)
  const absent = listedMembers(parsed[3], layout.numbered)
  if (!yeas || !nays || !absent || yeas.length <= nays.length) return null
  const seen = new Set<string>()
  for (const group of [yeas, nays, absent]) {
    for (const name of group) {
      const key = name.replace(HONORIFIC_RE, '').toLowerCase()
      if (seen.has(key)) return null
      seen.add(key)
    }
  }
  return { yeas, nays, absent }
}

function hasMoreThanOne(text: string, re: RegExp) {
  re.lastIndex = 0
  return re.exec(text) !== null && re.exec(text) !== null
}

function printedBallot(
  layout: Layout,
  itemText: string,
  itemSegments?: ParsedSegment[],
) {
  const primary = (itemSegments ?? parseRecord(itemText).segments).filter(
    (s) => s.folded,
  )
  const first = primary.at(0)
  const headers = [...itemText.matchAll(layout.item)]
  if (
    !first ||
    headers.length !== 1 ||
    !first.text.trimStart().startsWith(headers[0][0])
  )
    return null
  if (ambiguousBallot(itemText)) return null
  // A second subject heading can appear without a second result. The
  // one complete result could then belong only to the second subject.
  if ([...itemText.matchAll(SUBJECT_HEADING_RE)].length !== 1) return null
  const pages = primary.filter((s) => s.text.includes(layout.start))
  if (pages.length !== 1 || !PAGE_LOCATOR_RE.test(pages[0].locator))
    return null
  const { text, locator } = pages[0]
  const start = text.indexOf(layout.start)
  if (start !== 0 && text[start - 1] !== '\n') return null
  const section = text.slice(start, start + LIMITS.maxQuote + 1)
  const end = layout.end.exec(section)
  if (!end) return null
  const quote = section.slice(0, end.index + end[0].length)
  if (
    quote.length > LIMITS.maxQuote ||
    boundaryMatches(pages[0].folded, foldForMatch(quote)).length !== 1
  )
    return null
  return { quote, pageOrSection: locator }
}

function ambiguousBallot(text: string) {
  return AMBIGUOUS_PATTERNS.some((re) => hasMoreThanOne(text, re))
}

function anchors(c: Citation, ballot: Citation) {
  return (
    c.pageOrSection === ballot.pageOrSection &&
    c.url === ballot.url &&
    ANCHOR_CUE_RE.test(c.quote) &&
    appearsVerbatim(c.quote, ballot.quote)
  )
}

export function supplementalBallot(
  input: VerifiedHistoryInput,
  reviewed: CitedSpan[],
  citationIndex: number,
  evidenceSegments?: ParsedSegment[],
  itemSegments?: ParsedSegment[],
) {
  const layout = layouts.get(input.sourceSlug)
  if (
    !layout ||
    input.receipt.status !== 'approved' ||
    !input.itemText ||
    input.bodyKey === 'plaquemines-port' ||
    input.bodyKey === 'bossier-administrative'
  )
    return undefined
  const ballot = printedBallot(layout, input.itemText, itemSegments)
  if (!ballot) return undefined
  const citation = { ...ballot, url: input.url }
  const anchorIndex = reviewed.findIndex(
    (s) => s.inItem && anchors(s.citation, citation),
  )
  if (anchorIndex < 0) return undefined
  const parsed = roster(layout, citation.quote)
  if (!parsed) return undefined
  // The primary segment and the stored reading must contain the same
  // passage once. Context from the packet may repeat a vote on this page.
  const foldedQuote = foldForMatch(citation.quote)
  let matchCount = 0
  for (const s of evidenceSegments ?? parseRecord(input.evidenceText).segments) {
    if (s.locator !== citation.pageOrSection) continue
    matchCount += boundaryMatches(s.folded, foldedQuote).length
    if (matchCount > 1) return undefined
  }
  if (matchCount !== 1) return undefined
  const rollCall = { ...parsed, anchorIndex, citationIndex }
  const span: CitedSpan = {
    citation,
    inItem: true,
    prefix: '',
    suffix: '',
    folded: foldedQuote,
  }
  return { rollCall, span }
}

export function matchesBallot(proof: Proof, count: number, itemText?: string) {
  const call = proof.rollCall
  if (!call) return true
  if (
    call.citationIndex !==
      count + Number(proof.headingCitationIndex !== undefined) ||
    !Number.isSafeInteger(call.anchorIndex) ||
    call.anchorIndex < 0 ||
    call.anchorIndex >= count ||
    proof.status !== 'approved' ||
    proof.bodyKey === 'plaquemines-port' ||
    proof.bodyKey === 'bossier-administrative'
  )
    return false
  const citation = proof.citations.at(call.citationIndex)
  const layout = layouts.get(proof.sourceSlug)
  if (
    !layout ||
    !citation ||
    citation.url !== proof.url ||
    !PAGE_LOCATOR_RE.test(citation.pageOrSection) ||
    proof.citations.slice(0, count).findIndex((c) => anchors(c, citation)) !==
      call.anchorIndex
  )
    return false
  if (itemText !== undefined) {
    const original = printedBallot(layout, itemText)
    if (
      !original ||
      original.quote !== citation.quote ||
      original.pageOrSection !== citation.pageOrSection
    )
      return false
  }
  const parsed = roster(layout, citation.quote)
  return (
    !!parsed &&
    (['yeas', 'nays', 'absent'] as const).every(
      (k) =>
        parsed[k].length === call[k].length &&
        parsed[k].every((name, i) => name === call[k][i]),
    )
  )
}

function namedVotes(text: string): number | null {
  const parts = text.trim().replace(/[.;]$/, '').split(NAMED_SPLIT_RE)
  if (parts.length === 1 && NAMED_NONE_RE.test(parts[0])) return 0
  return parts.every((name) => NAMED_PERSON_RE.test(name)) ? parts.length : null
}

// Avoid mistaking a docket suffix, exhibit number or prior vote for a
// tally. If the record has several tallies, require a narrower item.
function tallyOf(text: string): string[] {
  const tallies = new Set<string>()
  for (const match of text.matchAll(TALLY_VERB_RE)) {
    if (SPLIT_RATIO_RE.test(text.slice(match.index + match[0].length))) continue
    tallies.add(Number(match[1]) + '-' + Number(match[2]))
  }
  for (const match of text.matchAll(YEAS_NAYS_BLOCK_RE)) {
    const count = (raw: string) => {
      const s = raw.trim()
      if (DIGITS_1_2_RE.test(s)) return Number(s)
      if (DASH_COUNT_RE.test(s)) return listedMembers(s, true)?.length ?? null
      return namedVotes(raw)
    }
    const yes = count(match[1])
    const no = count(match[2])
    if (yes !== null && no !== null) tallies.add(yes + '-' + no)
  }
  return [...tallies]
}

// The original model fields remain unchanged. Cross-check the numbers
// actually asserted to readers, including a count given only in a bullet.
function voteStatements(receipt: Claims) {
  return [
    receipt.headline,
    receipt.plainEnglishSummary,
    ...(receipt.tldrBullets ?? []),
    receipt.whoIsAffected,
    receipt.heatReason,
    receipt.moneyImpact?.summary,
    receipt.nextDeadline?.action,
    receipt.videoBrief?.hook,
    receipt.videoBrief?.angle,
    ...(receipt.videoBrief?.beats.map((b) => b.text) ?? []),
  ]
    .filter((v): v is string => !!v)
    .map(foldForMatch)
}

function statedTallies(text: string) {
  const counts = new Set<string>()
  for (const m of text.matchAll(STATED_YEAS_NAYS_RE))
    counts.add(Number(m[1]) + '-' + Number(m[2]))
  for (const match of text.matchAll(STATED_RATIO_RE)) {
    const before = text.slice(Math.max(0, match.index - 60), match.index)
    const after = text.slice(match.index + match[0].length)
    // The same tax ordinance can have a 70-30 allocation and a 7-0 vote.
    if (
      SPLIT_RATIO_RE.test(after) ||
      (!RATIO_BEFORE_RE.test(before) && !RATIO_AFTER_RE.test(after)) ||
      TIME_UNIT_RE.test(after)
    )
      continue
    counts.add(Number(match[1]) + '-' + Number(match[2]))
  }
  return counts
}

function plainName(name: string) {
  return name.replace(PLAIN_TITLE_RE, '').toLowerCase()
}

function absentClaimSupported(
  statement: string,
  absentNames: Set<string>,
  absentCount: number,
  citedLower: string[],
  hasAbsentNone: boolean,
) {
  for (const match of statement.matchAll(ABSENT_WORD_RE)) {
    const left = statement
      .slice(0, match.index)
      .trim()
      .replace(ABSENT_VERB_RE, '')
    const count = ABSENT_COUNT_RE.exec(left)
    if (count) {
      const mapped = NUMBER_WORDS.get(count[1].toLowerCase())
      if (
        (!absentCount && !hasAbsentNone) ||
        (mapped ?? Number(count[1])) !== absentCount
      )
        return false
      continue
    }
    const people = ABSENT_PEOPLE_RE.exec(left)
    if (!people) continue
    for (const raw of people[1].split(SPLIT_NAMES_RE)) {
      const name = plainName(raw)
      if (absentNames.has(name)) continue
      const surname = name.split(' ').at(-1)
      // The PSC often prints a role and surname where the summary
      // supplies a first name as well. Keep the exact printed passage.
      if (
        !surname ||
        !citedLower.some((c) => c.includes('commissioner ' + surname + ' absent'))
      )
        return false
    }
  }
  return true
}

export function checkedVotes(
  receipt: Claims,
  citations: Citation[],
  call?: Roster,
  itemText?: string,
  itemSegments?: ParsedSegment[],
) {
  const source =
    itemSegments ?? (itemText ? parseRecord(itemText).segments : undefined)
  const cited = citations
    .filter(
      (c) =>
        !source ||
        source.some(
          (s) =>
            s.locator === c.pageOrSection && appearsVerbatim(c.quote, s.text),
        ),
    )
    .map((c) => foldForMatch(c.quote))
  const tallies = new Set(cited.flatMap(tallyOf))
  if (call) tallies.add(call.yeas.length + '-' + call.nays.length)
  const statements = voteStatements(receipt)
  const claims = new Set(statements.flatMap((s) => [...statedTallies(s)]))
  if ((claims.size || tallies.size) && itemText && ambiguousBallot(itemText))
    return { hold: 'multiple_tallies' }
  if (tallies.size > 1) return { hold: 'multiple_tallies' }
  const tally = [...tallies][0]
  // A second printed count can disprove the selected passage, but an
  // uncited passage can never supply a missing count by itself.
  if (
    source &&
    tally &&
    source.some((s) => tallyOf(s.folded).some((n) => n !== tally))
  )
    return { hold: 'multiple_tallies' }
  if ([...claims].some((c) => c !== tally))
    return { hold: 'tally_needs_evidence' }
  const absent = call?.absent ?? []
  const absentNames = new Set(absent.map(plainName))
  const citedLower = cited.map((c) => c.toLowerCase())
  const hasAbsentNone = cited.some((c) => ABSENT_NONE_RE.test(c))
  if (
    statements.some(
      (s) =>
        !absentClaimSupported(
          s,
          absentNames,
          absent.length,
          citedLower,
          hasAbsentNone,
        ),
    )
  )
    return { hold: 'absence_needs_evidence' }
  return { tally }
}
