import {
  agendaPlace,
  citedParish,
  compact,
  directPlace,
  districtSite,
  endOf,
  projectPlace,
  words,
} from './historyLocalParish'
import type { Place, Selection } from './historyLocalParish'
import type { LocalRecord, Passage } from './historyLocalRecords'

type Request = Place & Pick<Selection, 'match'>
type Match = {
  raw: string
  reason: string
  bridge: Passage[]
}
const dayName = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: 'UTC',
})
const printed = (record: LocalRecord) => dayName.format(new Date(record.day))

function one(record: LocalRecord, test: (passage: Passage) => boolean) {
  const matches = record.passages.filter((p): p is Passage => !!p && test(p))
  return matches.length === 1 ? matches[0] : null
}
function commission(record: LocalRecord) {
  return (
    record.bodyKey === 'state-bond-commission' &&
    ['state-bond-commission', 'state-bond-commission-outcomes'].includes(
      record.sourceSlug,
    )
  )
}

// A phrase clipped out of an exception, a question, or a recap of an
// earlier vote is not the disposition. Only accept complete numbered
// sentences from these minutes and check the surrounding motion as well.
const exception =
  /\b(?:except|excluding|excluded|unless|if|not|previously|prior|instead|only|condition(?:al|ally)?|contingent|partial(?:ly)?|deferred|delayed|reconsidered|revisited|subject to|with (?:a |the )?(?:change|amendment|exception|reduction))\b/i
const BEFORE_OK_RE = /(?:without objection,|advised)$/
const AFTER_EXCEPT_RE = /^(?:except|excluding|subject to|however|but|unless|if)\b/i
const CASE_ID_RE = /^[LS]\d{2}-\d{3}[A-Z]?$/
const ITEM_NUM_RE = /^[1-9]\d{0,2}$/
const AGENDA_ITEM_HEAD_RE = /^\d{1,3}\. [LS]\d{2}-\d{3}[A-Z]? - /gm
const SECONDED_NO_OBJ_RE =
  /^The motion was seconded by [A-Za-z ]+, and without objection,$/
const MOVED_APPROVED_RE =
  /^[A-Za-z ]+ moved approval, seconded by [A-Za-z ]+, and without objection,$/
const ELECTIONS_LABEL_RE =
  /^LOCAL GOVERNMENTAL UNITS - ELECTIONS \([A-Z]+ \d{1,2}, 20\d{2}\)$/
const RANGE_MOTION_RE =
  /^(?:[A-Za-z ]+ was recused from Items? [0-9, and]+\. )?[A-Za-z ]+ moved approval, seconded by [A-Za-z ]+, and without objection,$/
const CERT_CASE_RE = /^\d{6}$/
const CERT_SEAL_RE = /\(SEAL\) \/s\/ [A-Za-z .]+$/
const CERT_PROJECT_RE = /^\d{6} \d{2}-[A-Z0-9]{3} /
const PROPOSAL_HEAD_RE = /^Proposal:\s*([^\n]+)$/gm
const PROPOSAL_HEADER_RE =
  /^Proposal:[^\n]+\nParish(\(es\))?:[ \t]*([^\n]+)\n(?:Route\(s\):[^\n]+\n)?Description:([^\n]+)/
const PROPOSAL_DISQUAL_RE =
  /\b(?:rejected|withdrawn|cancelled|no apparent low bidder)\b/i
const LETTING_ID_RE = /^H\.\d{6}\.\d+$/
const LOW_BIDDER_RE = /^Low Bidder:([^\n]+)\nAmount:(\$[\d,]+\.\d{2})$/gm
const RANKED_FIRST_RE =
  /^Rank License Bidder Construction Bid\n1 \d+ ([^\n]+) (\$[\d,]+\.\d{2})$/m

function disposition(p: Passage) {
  const before = compact(p.primary.slice(0, p.offset))
  const after = compact(p.primary.slice(endOf(p)))
  const sentence = before.split('. ').at(-1) ?? ''
  return (
    (!before || before.endsWith('.') || BEFORE_OK_RE.test(before)) &&
    !exception.test(sentence) &&
    !AFTER_EXCEPT_RE.test(after)
  )
}

function matchAgenda(
  request: Request,
  minutes: LocalRecord,
  vote: Passage,
  agenda: LocalRecord,
  effect: Passage,
): Match | null {
  const { match } = request
  const minutesOpening = compact(minutes.opening)
  const agendaOpening = compact(agenda.opening)
  if (
    (match.kind !== 'case' && match.kind !== 'agenda') ||
    !commission(minutes) ||
    !commission(agenda) ||
    minutes.recordKind !== 'minutes' ||
    agenda.recordKind !== 'agenda' ||
    !['proposed', 'scheduled'].includes(agenda.action) ||
    !minutesOpening
      .replace(/^Page 1 of \d+ /, '')
      .startsWith('MINUTES STATE BOND COMMISSION ' + printed(minutes) + ' ') ||
    !agendaOpening
      .replace(/^1 /, '')
      .startsWith(
        'FINAL AGENDA STATE BOND COMMISSION ' + printed(agenda) + ' ',
      ) ||
    !CASE_ID_RE.test(match.caseId) ||
    !disposition(vote) ||
    !ITEM_NUM_RE.test(agenda.label)
  )
    return null
  const item = Number(agenda.label)
  const prefix = agenda.label + '. ' + match.caseId + ' - '
  const heading = one(
    agenda,
    (p) => p.offset === 0 && words(p).startsWith(prefix),
  )
  if (
    !heading ||
    [...heading.primary.matchAll(AGENDA_ITEM_HEAD_RE)].length !== 1
  )
    return null
  const raw = agendaPlace(request, effect, heading)
  const name = words(heading).slice(prefix.length).split(' - ')[0]
  if (
    match.kind === 'agenda' &&
    match.item === item &&
    match.first === item &&
    match.last === item &&
    minutes.action === 'approved' &&
    effect === heading &&
    words(vote) === 'Item ' + item + ' was conditionally approved.'
  ) {
    const site = districtSite(request, effect)
    const condition = one(
      minutes,
      (p) =>
        p.primary === vote.primary &&
        p.citation.pageOrSection === vote.citation.pageOrSection &&
        words(p) ===
          'approval of Item ' +
            item +
            ' contingent upon receipt of a commitment letter for the financing.' &&
        endOf(p) <= vote.offset,
    )
    const work = one(
      agenda,
      (p) =>
        p.primary === effect.primary &&
        p.citation.pageOrSection === effect.citation.pageOrSection &&
        p.offset >= endOf(effect) &&
        words(p) ===
          'installation of site and road improvements, pads, structures, utilities',
    )
    if (
      !site ||
      !condition ||
      !work ||
      !/\bconditional(?:ly)?\b/i.test(minutes.headline) ||
      !/\bcommitment letter\b/i.test(minutes.headline) ||
      !compact(vote.primary.slice(0, condition.offset)).includes(
        'synopsis on Item ' + item + ', ' + name + '.',
      ) ||
      !SECONDED_NO_OBJ_RE.test(
        compact(vote.primary.slice(endOf(condition), vote.offset)),
      ) ||
      !compact(effect.primary.slice(0, work.offset)).endsWith(
        'construction, equipping, and',
      )
    )
      return null
    return {
      raw: site,
      bridge: [condition, work],
      reason: `The commission required a financing commitment letter for the site work in item ${item} (${match.caseId}).`,
    }
  }
  if (!raw) return null
  const bridge = heading === effect ? [] : [heading]
  if (match.kind === 'case') {
    if (
      minutes.action !== 'approved' ||
      words(vote) !== 'Application ' + match.caseId + ' was approved.'
    )
      return null
  } else {
    const { first, last } = match
    if (
      item !== match.item ||
      ![first, last].every(
        (n) => Number.isSafeInteger(n) && n >= 1 && n <= 999,
      ) ||
      first > item ||
      last < item ||
      !minutesOpening.includes(
        'The items listed on the Agenda are incorporated and considered to be a part of the minutes herein.',
      )
    )
      return null
    if (first === last) {
      const subject = 'Item ' + item
      if (minutes.action === 'withdrawn') {
        if (words(vote) !== subject + ' was being withdrawn at the meeting.')
          return null
      } else {
        if (
          minutes.action !== 'approved' ||
          words(vote) !== subject + ' was approved.'
        )
          return null
        const before = compact(vote.primary.slice(0, vote.offset))
        const parts = before.split(
          'synopsis on ' + subject + ', ' + name + '. ',
        )
        if (parts.length !== 2 || !MOVED_APPROVED_RE.test(parts[1])) return null
      }
    } else {
      const range = 'Items ' + first + ' through ' + last
      if (
        minutes.action !== 'approved' ||
        words(vote) !== range + ' were approved.'
      )
        return null
      const scope = one(
        minutes,
        (p) =>
          p.primary === vote.primary &&
          p.citation.pageOrSection === vote.citation.pageOrSection &&
          words(p).startsWith(
            range + ', Local Governmental Units - Elections (',
          ) &&
          words(p).endsWith(').') &&
          endOf(p) <= vote.offset,
      )
      if (!scope) return null
      const label = words(scope)
        .slice(range.length + 2, -1)
        .toUpperCase()
      const motion = compact(vote.primary.slice(endOf(scope), vote.offset))
      if (
        !agendaOpening.includes(label) ||
        !ELECTIONS_LABEL_RE.test(label) ||
        !RANGE_MOTION_RE.test(motion) ||
        exception.test(motion)
      )
        return null
      bridge.unshift(scope)
    }
  }
  return {
    raw,
    bridge,
    reason: `The meeting agenda identifies this parish in item ${item} (${match.caseId}).`,
  }
}

function certificate(
  place: Place,
  record: LocalRecord,
  decision: Passage,
  effect: Passage,
  caseId: string,
): Match | null {
  if (
    !commission(record) ||
    record.action !== 'approved' ||
    record.recordKind !== 'other' ||
    !CERT_CASE_RE.test(caseId)
  )
    return null
  const head = compact(decision.primary)
  const date = printed(record)
  const credit =
    'lines of credit are hereby granted and approved at its meeting on ' + date
  const rescind =
    'Rescission of a Line of Credit is hereby approved at its meeting on ' +
    date
  const cut = words(decision) === rescind
  const grant = cut
    ? 'a ' + rescind + ', for the project'
    : credit + ', for each of the Priority 2 projects'
  if (
    !head.startsWith('Certificate I, ') ||
    (!cut && words(decision) !== credit) ||
    !head.includes(
      'Director/Secretary, State Bond Commission, do hereby certify that ' +
        grant +
        ' described on Exhibit A attached hereto, identified herewith and made a part hereof' +
        (cut ? '.' : ','),
    ) ||
    !CERT_SEAL_RE.test(head)
  )
    return null
  const exhibit = compact(effect.primary)
  const month = date.split(' ')[0] + ' ' + record.day.slice(0, 4)
  if (
    !exhibit.includes(month + ' Meeting of the State Bond Commission') ||
    !exhibit.startsWith(
      'Act 4 of ' +
        record.day.slice(0, 4) +
        (cut
          ? ' P1 Cash Line of Credit Rescission - '
          : ' P2 Cash Line of Credit - '),
    )
  )
    return null
  const project = one(record, (p) => CERT_PROJECT_RE.test(words(p)))
  if (!project) return null
  const raw = projectPlace(place, effect, project, caseId)
  return raw
    ? {
        raw,
        bridge: project === effect ? [] : [project],
        reason: `The commission lists this parish for project ${caseId} in Exhibit A.`,
      }
    : null
}

// One DOTD summary contains many bids. Check the low bidder *inside* the
// named proposal, then compare the first ranked bidder on the detail page.
function proposal(p: Passage, id: string, detail: boolean) {
  const text = p.primary
  const heads = [...text.matchAll(PROPOSAL_HEAD_RE)]
  const index = heads.findIndex((h) => h[1] === id)
  if (
    index < 0 ||
    heads.filter((h) => h[1] === id).length !== 1 ||
    (detail && heads.length !== 1) ||
    p.offset !== heads[index].index
  )
    return null
  const end = heads.at(index + 1)?.index ?? text.length
  const row = text.slice(p.offset, end)
  const header = PROPOSAL_HEADER_RE.exec(row)
  if (
    !header ||
    Boolean(header[1]) === detail ||
    words(p) !== compact(header[0]) ||
    PROPOSAL_DISQUAL_RE.test(row)
  )
    return null
  const start = p.offset + row.indexOf(':', row.indexOf('\n')) + 1
  return {
    row,
    end,
    start,
    fieldEnd: text.indexOf('\n', start),
    description: header[3],
  }
}
function letting(
  place: Place,
  bids: LocalRecord,
  low: Passage,
  detail: LocalRecord,
  effect: Passage,
  id: string,
): Match | null {
  if (
    place.role !== 'site' ||
    !LETTING_ID_RE.test(id) ||
    ![bids, detail].every(
      (r) =>
        r.sourceSlug === 'dotd-lettings' &&
        r.action === 'ongoing' &&
        r.recordKind === 'other',
    )
  )
    return null
  const [year, month, day] = bids.day.split('-')
  const root = 'https://wwwapps.dotd.la.gov/engineering/lettings/bidstabs/'
  const date = year + month + day
  const banner = `Bid Tabulations for the Letting of ${month}/${day}/${year} LA DOTD Headquarters\n`
  if (
    bids.url !== root + 'bthq' + date + '.aspx' ||
    detail.url !== `${root}tabulations/btitems.aspx?LetId=${date}&propid=${id}` ||
    !low.primary.includes(banner) ||
    !effect.primary.includes(banner)
  )
    return null
  const header = one(bids, (p) => words(p).startsWith('Proposal:'))
  if (
    !header ||
    low.primary !== header.primary ||
    low.citation.pageOrSection !== header.citation.pageOrSection
  )
    return null
  const summary = proposal(header, id, false)
  const local = proposal(effect, id, true)
  if (
    !summary ||
    !local ||
    summary.description !== local.description ||
    low.offset < endOf(header) ||
    endOf(low) > summary.end ||
    compact(header.primary.slice(summary.start, summary.fieldEnd)) !==
      compact(effect.primary.slice(local.start, local.fieldEnd))
  )
    return null
  const winner = [...summary.row.matchAll(LOW_BIDDER_RE)]
  if (winner.length !== 1 || words(low) !== compact(winner[0][0])) return null
  const ranked = RANKED_FIRST_RE.exec(local.row)
  if (!ranked || ranked[1] !== winner[0][1] || ranked[2] !== winner[0][2])
    return null
  const first = one(
    detail,
    (p) =>
      p.primary === effect.primary &&
      p.citation.pageOrSection === effect.citation.pageOrSection &&
      p.offset ===
        effect.offset + ranked.index + ranked[0].indexOf(ranked[1]) &&
      words(p) === ranked[1] + ' ' + ranked[2],
  )
  const raw = citedParish(place, effect, local.start, local.fieldEnd)
  return first && raw
    ? {
        raw,
        bridge: [header, first],
        reason: `DOTD lists this parish for proposal ${id}. The record shows a low bid.`,
      }
    : null
}

export function matchLocal(
  request: Request,
  decision: LocalRecord,
  vote: Passage,
  local: LocalRecord,
  effect: Passage,
): Match | null {
  const { match } = request
  if (
    decision.bodyKey !== local.bodyKey ||
    decision.day !== local.day ||
    !decision.passages.includes(vote) ||
    !local.passages.includes(effect) ||
    vote.citation.url !== decision.url ||
    effect.citation.url !== local.url ||
    (decision !== local && decision.url === local.url)
  )
    return null
  switch (match.kind) {
    case 'agenda':
    case 'case':
      return matchAgenda(request, decision, vote, local, effect)
    case 'certificate':
      return decision === local
        ? certificate(request, decision, vote, effect, match.caseId)
        : null
    case 'letting':
      return letting(request, decision, vote, local, effect, match.caseId)
    case 'direct': {
      if (
        decision !== local ||
        vote !== effect ||
        decision.action !== 'approved' ||
        decision.recordKind !== 'minutes' ||
        commission(decision) ||
        decision.sourceSlug === 'dotd-lettings' ||
        !compact(decision.opening).includes(printed(decision))
      )
        return null
      const raw = directPlace(request, effect)
      return raw
        ? {
            raw,
            bridge: [],
            reason:
              request.role === 'site'
                ? 'The vote names a project site in this parish.'
                : 'The vote lists this parish in the service area.',
          }
        : null
    }
  }
}
