// These are offline readers for two media types the packet worker cannot use.
// They accept only frozen public records. No scripts, URLs or cookies run here.
import { strict as assert } from 'node:assert'
import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { object } from '../convex/pipeline/coverage/riverFetch'
import { publicMeetings } from '../convex/pipeline/coverage/riverSchools'
import type records from '../evals/school-gaps.json'

export type Example = (typeof records)[number]
type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node

export const clean = (s: string) => s.replace(/\s+/g, ' ').trim()

export function passage(record: Example, text: string) {
  const start = text.indexOf(record.quote)
  assert(start >= 0, 'Missing passage in ' + record.id)
  if (record.result) {
    const rest = text.slice(start + record.quote.length)
    assert(rest.includes(record.result), 'Missing result in ' + record.id)
  }
}

const attr = (e: Element, name: string) =>
  e.attrs.find((a) => a.name === name)?.value
const has = (e: Element, name: string) =>
  attr(e, 'class')?.split(/\s+/).includes(name) === true

function children(n: Node) {
  if (!('childNodes' in n)) return []
  return n.childNodes.filter(
    (c) =>
      !('tagName' in c) ||
      (!['head', 'style', 'template', 'script', 'noscript', 'svg'].includes(
        c.tagName,
      ) &&
        attr(c, 'hidden') === undefined &&
        attr(c, 'aria-hidden') !== 'true' &&
        !/(?:display:\s*none|visibility:\s*hidden)/i.test(
          attr(c, 'style') ?? '',
        )),
  )
}
function content(n: Node): string {
  return n.nodeName === '#text' && 'value' in n
    ? n.value
    : clean(children(n).map(content).join(' '))
}
function elements(n: Node, collapsed = false): Element[] {
  const nodes = collapsed && 'childNodes' in n ? n.childNodes : children(n)
  return nodes.flatMap((c) =>
    'tagName' in c ? [c, ...elements(c, collapsed)] : [],
  )
}
function one(nodes: Element[], predicate: (n: Element) => boolean) {
  const found = nodes.filter(predicate)
  assert.equal(found.length, 1, 'Missing or ambiguous public item.')
  return found[0]
}

// Each final resolution has its own motion and roll call. A tally from the
// first vote on item 9 would change the result reported for the fourth.
export function checkBoardDocs(record: Example, html: string) {
  const url =
    /^https:\/\/go\.boarddocs\.com\/la\/(rpsb|apsb)\/Board\.nsf\/goto\?open&id=([A-Z0-9]{12})$/.exec(
      record.url,
    )
  assert(url)
  assert.equal(record.schoolSystem, url[1] === 'rpsb' ? '040' : '003')
  const page = parse(html)
  const nodes = elements(page)
  // The public Meetings tab collapses when a user opens an agenda item.
  // Only use that tab for meeting identity and the displayed posting label.
  const meetings = elements(
    one(elements(page, true), (n) => attr(n, 'id') === 'tab-meetings'),
    true,
  )
  const meeting = one(
    meetings,
    (n) => has(n, 'meeting') && has(n, 'active') && !!attr(n, 'datenumber'),
  )
  assert.equal(attr(meeting, 'datenumber'), record.date.replaceAll('-', ''))
  assert.equal(attr(meeting, 'href'), record.url + '#')
  const view = one(meetings, (n) => attr(n, 'id') === 'view-meeting')
  const description = content(
    one(elements(view), (n) => has(n, 'meeting-description')),
  )
  if (record.stage === 'notice') {
    assert(nodes.includes(view))
    assert.equal(attr(meeting, 'unique'), url[2])
    assert.equal(record.locator, 'Meeting notice')
    return passage(record, description)
  }
  one(
    nodes,
    (n) =>
      n.tagName === 'li' &&
      has(n, 'active') &&
      has(n, 'public') &&
      has(n, 'item') &&
      attr(n, 'unique') === url[2],
  )
  const detail = one(
    nodes,
    (n) =>
      attr(n, 'id') === 'view-agenda-item' && attr(n, 'security') === 'public',
  )
  const parts = elements(detail)
  one(
    parts,
    (n) =>
      attr(n, 'name') === 'agenda-item-unique' && attr(n, 'value') === url[2],
  )
  const subject = content(one(parts, (n) => attr(n, 'id') === 'ai-name'))
  const motions = parts.filter(
    (n) => has(n, 'motion') && has(n, 'finalresolution'),
  )
  if (record.stage === 'agenda') {
    assert.equal(record.locator, 'Item C.9, subject')
    assert(
      subject.startsWith('9. ') &&
        content(detail).includes('C. Consent Agenda'),
    )
    assert(description.includes('Posted: Monday, November 30, 2026 - 4:23P.M.'))
    assert.equal(record.postedAt, '2026-11-30T16:23:00-06:00')
    assert.equal(motions.length, 0)
    return passage(record, subject)
  }
  const locator = /^Item (\d+), motion (\d+)$/.exec(record.locator)
  assert(
    record.stage === 'roll_call' &&
      locator &&
      subject.startsWith('*' + locator[1] + '.'),
  )
  const motion = motions[Number(locator[2]) - 1]
  assert(motion, 'No such final resolution.')
  const lines = children(motion)
    .filter((n) => n.nodeName === 'div')
    .map(content)
  passage(record, lines[0])
  assert(lines.includes('Final Resolution: Motion Carries'))
  const seen = new Set<string>()
  function count(label: string) {
    const rows = lines.filter((s) => s.startsWith(label))
    assert(rows.length <= 1)
    const names = rows.length ? rows[0].slice(label.length).split(', ') : []
    for (const name of names) {
      assert(name && !seen.has(name), 'Missing or duplicated voter.')
      seen.add(name)
    }
    return names.length
  }
  assert.equal(count('Aye: '), record.ayes)
  assert.equal(count('Nay: '), record.nays)
}

// Restrict this sample to the deciding boards. Committees, EFID directors
// and school boards can appear in the same calendar on the same date.
const districts = [
  ['069', 'central-community-school-board', '180001', /^School Board Meeting$/],
  [
    '032',
    'livingston-school-board',
    '36031128',
    /^(Special|Regular) Board Meeting$/,
  ],
  [
    '044',
    'st-bernard-school-board',
    '36031969',
    /^Regular Monthly Board Meeting$/,
  ],
  [
    'R36',
    'orleans-school-calendar',
    '36031512',
    /^(Special )?Board Business Meeting$/,
  ],
] as const
const simbli = 'https://simbli.eboardsolutions.com/'

export function simbliRoutes(source: string, html: string) {
  const district = districts.find((d) => d[1] === source)
  assert(district)
  const [system, , siteId, board] = district
  const meetings = publicMeetings(html, siteId)
  // The regional loader discards the numeric meeting ID, publishing fields
  // and print flag. Join those back to the same unique, public row.
  const grid = 'ContentPlaceHolder1_MeetingGrid_newGrid.'
  const marker = grid + 'dataBuffer='
  const start = html.indexOf(marker) + marker.length
  const data: unknown = JSON.parse(
    html.slice(start, html.indexOf(';' + grid, start)),
  )
  assert(Array.isArray(data))
  const records = data.filter(object)
  return meetings.flatMap((m) => {
    if (!board.test(m.title)) return []
    const match = records.filter((r) => r.EncrMeetingId === m.meeting)
    assert.equal(match.length, 1, 'Ambiguous public meeting ID.')
    const row = match[0]
    const meetingId = row.Master_MeetingID
    if (
      typeof meetingId !== 'number' ||
      !Number.isSafeInteger(meetingId) ||
      meetingId <= 0 ||
      !html.includes(
        'ViewMeeting("' + siteId + '","' + meetingId + '","1","0","P",',
      )
    )
      return []
    const entry = {
      schoolSystem: system,
      gridUrl: simbli + 'SB_Meetings/SB_MeetingListing.aspx?S=' + siteId,
      meetingId,
      date: m.day,
      gridPublished: row.MM_PublishedDate,
    }
    const key = '/?sct=&endid=' + m.site + '&enmid=' + m.meeting + '&enuid=&'
    const api = simbli + 'Services/api/'
    const routes = [
      { ...entry, stage: 'agenda', url: api + 'GetAgendaTree' + key + 'v=' },
    ]
    if (row.MinutesStatus === 'PUBLISHED' && row.CanPrintMinutes === 1) {
      routes.push({
        ...entry,
        stage: 'published_minutes',
        url: api + 'GetMeetingMinutes' + key + 'enajs=&searchText=&matchType=',
      })
    }
    return routes
  })
}

export function checkSimbli(
  record: Example,
  gridUrl: string,
  html: string,
  body: unknown,
) {
  assert(record.sourceSlug)
  const matches = simbliRoutes(record.sourceSlug, html).filter(
    (r) => r.url === record.url,
  )
  assert.equal(
    matches.length,
    1,
    'No public meeting or printable minutes for this route.',
  )
  assert.deepEqual(matches[0], {
    schoolSystem: record.schoolSystem,
    gridUrl,
    date: record.date,
    meetingId: record.meetingId,
    stage: record.stage,
    gridPublished: record.gridPublished,
    url: record.url,
  })
  const agenda = record.stage === 'agenda'
  const rows: unknown = agenda ? body : object(body) && body.LstItemMinutes
  const where = /^(Agenda|Minutes) row (\d+), item ([a-z0-9.]+)$/.exec(
    record.locator,
  )
  assert(
    where &&
      where[1] === (agenda ? 'Agenda' : 'Minutes') &&
      Array.isArray(rows),
  )
  const item: unknown = rows[Number(where[2]) - 1]
  assert(object(item))
  let node = item
  const labels = where[3].split('.')
  while (labels.length) {
    assert(
      node.Visibility === 0 &&
        node.IsReady === true &&
        typeof node.Title === 'string',
    )
    assert(clean(node.Title).startsWith(labels.pop() + '. '))
    if (!agenda) break
    assert(node.Deleted === false && node.Level === labels.length)
    if (!labels.length) break
    const parents = rows.filter(
      (p: unknown) => object(p) && p.ID === node.ParentID,
    )
    assert(parents.length === 1 && object(parents[0]))
    node = parents[0]
    if (record.schoolSystem === '069' && node.Level === 1)
      assert(
        typeof node.Title === 'string' && node.Title.includes('1st Reading'),
      )
  }
  if (agenda) {
    assert(typeof item.Title === 'string')
    return passage(record, clean(item.Title))
  }
  assert(
    typeof item.Minutes === 'string' &&
      typeof item.EncrId === 'string' &&
      item.EncrId.length > 0 &&
      item.IsEdit === false &&
      record.result,
  )
  const text = [content(parse(item.Minutes))]
  if (Array.isArray(item.MeetingOnlineVotings)) {
    for (const vote of item.MeetingOnlineVotings) {
      if (
        object(vote) &&
        vote.IsDeleted === false &&
        object(vote.VotingComment) &&
        vote.VotingComment.EncrID === item.EncrId &&
        typeof vote.VotingComment.Comment === 'string'
      )
        text.push(content(parse(vote.VotingComment.Comment)))
    }
  }
  passage(record, clean(text.join(' ')))
}
