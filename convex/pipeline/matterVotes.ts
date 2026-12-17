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

function listedMembers(row: string, numbered: boolean) {
  if (row === (numbered ? '0' : 'None')) return []
  const count = / - (\d{1,2})$/.exec(row)
  if (numbered !== Boolean(count)) return null
  const names = row
    .replace(/ - \d+$/, '')
    .replace(/^Council Members? /, '')
    .split(/, (?:and )?| and /)
  if (count && Number(count[1]) !== names.length) return null
  if (
    !names.every((n) =>
      /^\p{Lu}[\p{L}.'-]*(?: [\p{Lu}][\p{L}.'-]*){0,5}$/u.test(n),
    )
  )
    return null
  return names
}

function roster(layout: Layout, quote: string): Roster | null {
  if (quote.length > LIMITS.maxQuote) return null
  const parsed = layout.block.exec(foldForMatch(quote))
  if (!parsed) return null
  const yeas = listedMembers(parsed[1], layout.numbered)
  const nays = listedMembers(parsed[2], layout.numbered)
  const absent = listedMembers(parsed[3], layout.numbered)
  if (!yeas || !nays || !absent || yeas.length <= nays.length) return null
  const all = [...yeas, ...nays, ...absent].map((name) =>
    name.replace(/^(?:Mr|Mrs|Ms|Dr)\. /, '').toLowerCase(),
  )
  if (new Set(all).size !== all.length) return null
  return { yeas, nays, absent }
}

function printedBallot(layout: Layout, itemText: string) {
  const primary = parseRecord(itemText).segments.filter((s) => s.folded)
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
  if (
    [
      ...itemText.matchAll(
        /^(?:\d{1,3}[.)]\s+[\p{Lu}]|(?:ORDINANCE|RESOLUTION|MOTION|R E S O L U T I O N) (?:- )?NO\. )/gmu,
      ),
    ].length !== 1
  )
    return null
  const pages = primary.filter((s) => s.text.includes(layout.start))
  if (pages.length !== 1 || !/^Page [1-9]\d*$/.test(pages[0].locator))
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
  return [
    /\b(?:YEAS|AYES):/gi,
    /\bNAYS:/gi,
    /\bABSENT:/gi,
    /\bACTION:/gi,
    /\bAND THE MOTION (?:PASSED|FAILED)\b/gi,
  ].some((re) => [...text.matchAll(re)].length > 1)
}

function anchors(c: Citation, ballot: Citation) {
  return (
    c.pageOrSection === ballot.pageOrSection &&
    c.url === ballot.url &&
    /(?:\b(?:AYES|YEAS):\s+\S|\bACTION: ADOPTED\b|\b(?:foregoing )?Ordinance was adopted\b|\bwas adopted on a motion by\b)/i.test(
      c.quote,
    ) &&
    appearsVerbatim(c.quote, ballot.quote)
  )
}

export function supplementalBallot(
  input: VerifiedHistoryInput,
  reviewed: CitedSpan[],
  citationIndex: number,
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
  const ballot = printedBallot(layout, input.itemText)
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
  const matches = parseRecord(input.evidenceText).segments.flatMap((s) =>
    s.locator === citation.pageOrSection
      ? boundaryMatches(s.folded, foldForMatch(citation.quote))
      : [],
  )
  if (matches.length !== 1) return undefined
  const rollCall = { ...parsed, anchorIndex, citationIndex }
  const span: CitedSpan = { citation, inItem: true, prefix: '', suffix: '' }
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
    !/^Page [1-9]\d*$/.test(citation.pageOrSection) ||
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
  const parts = text
    .trim()
    .replace(/[.;]$/, '')
    .split(/,\s*(?:and\s+)?|\s+and\s+/i)
  if (parts.length === 1 && /^(none|0)$/i.test(parts[0])) return 0
  if (parts.every((name) => /^(?:Mr|Mrs|Ms|Dr)\.\s+[\p{L} '.-]+$/u.test(name)))
    return parts.length
  return null
}

// Avoid mistaking a docket suffix, exhibit number or prior vote for a
// tally. If the record has several tallies, require a narrower item.
function tallyOf(text: string): string[] {
  const tallies = new Set<string>()
  for (const match of text.matchAll(
    /\b(?:motion (?:passed|failed)|voted|vote of|approved|rejected|denied|adopted)\s+(?:by\s+)?(\d{1,2})\s*(?:[:–-]|\bto\b)\s*(\d{1,2})\b(?![:/-]\d)/gi,
  )) {
    if (
      /^\s+(?:split of|division of|allocation|ratio|distribution)\b/i.test(
        text.slice(match.index + match[0].length),
      )
    )
      continue
    tallies.add(Number(match[1]) + '-' + Number(match[2]))
  }
  for (const match of text.matchAll(
    /\b(?:YEAS|AYES):\s*([^:]{1,300}?)\s+NAYS:\s*(.{1,300}?)(?=\s+(?:ABSENT|ABSTAIN|RECUSED):|$)/gi,
  )) {
    const count = (s: string) => {
      if (/^\d{1,2}$/.test(s.trim())) return Number(s.trim())
      if (/ - \d+$/.test(s.trim()))
        return listedMembers(s.trim(), true)?.length ?? null
      return namedVotes(s)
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
  for (const m of text.matchAll(
    /\b(\d{1,2}) (?:yeas?|ayes?|yes(?: votes?)?),? (?:and )?(\d{1,2}) (?:nays?|no(?: votes?)?)\b/gi,
  )) {
    counts.add(Number(m[1]) + '-' + Number(m[2]))
  }
  for (const match of text.matchAll(
    /(?<![\w$./:-])(\d{1,2})\s*(?:[:-]|\bto\b)\s*(\d{1,2})(?![\d%/:-])/gi,
  )) {
    const before = text.slice(Math.max(0, match.index - 60), match.index)
    const after = text.slice(match.index + match[0].length)
    // The same tax ordinance can have a 70-30 allocation and a 7-0 vote.
    if (
      /^\s+(?:split of|division of|allocation|ratio|distribution)\b/i.test(
        after,
      )
    )
      continue
    if (
      !/\b(?:votes?|voted|tally|approved|passed|adopted|rejected|denied|failed|defeated|carried|roll call|margin)\b[^.;!?]{0,36}$/i.test(
        before,
      ) &&
      !/^\s+(?:vote|margin|tally|roll call|decision|split|approval|rejection|in favor|against)\b/i.test(
        after,
      )
    )
      continue
    if (
      /^\s*(?:am|pm|a\.m\.|p\.m\.|hours?|minutes?|days?|years?|months?)\b/i.test(
        after,
      )
    )
      continue
    counts.add(Number(match[1]) + '-' + Number(match[2]))
  }
  return counts
}

function plainName(name: string) {
  return name
    .replace(
      /^(?:(?:Mr|Mrs|Ms|Dr)\.|Commissioner|Councilmembers?|Council Members?) /i,
      '',
    )
    .toLowerCase()
}

function absentClaimSupported(
  statement: string,
  absent: string[],
  cited: string[],
) {
  for (const match of statement.matchAll(/\babsent\b/gi)) {
    const left = statement
      .slice(0, match.index)
      .trim()
      .replace(/ (?:was|were|being|is|are)$/i, '')
    const count =
      /\b(\d+|no|one|two|three|four|five|six|seven|eight|nine|ten) (?:council ?members?|members?|commissioners?)$/i.exec(
        left,
      )
    if (count) {
      const index = [
        'no',
        'one',
        'two',
        'three',
        'four',
        'five',
        'six',
        'seven',
        'eight',
        'nine',
        'ten',
      ].indexOf(count[1].toLowerCase())
      if (
        (!absent.length &&
          !cited.some((c) => /\bABSENT: (?:None|0)\b/i.test(c))) ||
        (index < 0 ? Number(count[1]) : index) !== absent.length
      )
        return false
      continue
    }
    const people = /((?:\p{Lu}[\p{L}.'-]*(?:,? (?:and )?|$)){1,12})$/u.exec(
      left,
    )
    if (!people) continue
    const names = people[1].split(/, (?:and )?| and /)
    for (const raw of names) {
      const name = plainName(raw)
      const surname = name.split(' ').at(-1)
      if (absent.some((member) => plainName(member) === name)) continue
      // The PSC often prints a role and surname where the summary
      // supplies a first name as well. Keep the exact printed passage.
      if (
        !surname ||
        !cited.some((c) =>
          c.toLowerCase().includes('commissioner ' + surname + ' absent'),
        )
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
) {
  const source = itemText ? parseRecord(itemText).segments : undefined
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
  if (
    statements.some((s) => !absentClaimSupported(s, call?.absent ?? [], cited))
  )
    return { hold: 'absence_needs_evidence' }
  return { tally }
}
