'use node'

// Inert parsing only. The operator command owns retrieval and storage.
import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { htmlSections } from '../readingHtml'
import { containsPaymentDetails } from '../segmentsSensitive'
import {
  boards,
  meetingDay,
  publicUrl,
  recordedVote,
  requireBoardDocs as check,
} from './boarddocs'
import type { AgendaItem, Board, Meeting } from './boarddocs'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

const SKIP_TAGS = new Set(['script', 'style', 'template', 'noscript', 'svg'])
const WHITESPACE = /\s+/g
const WHITESPACE_SPLIT = /\s+/
const UNIQUE_ID = /^[A-Z0-9]{12}$/
const BOARDDOCS_BLOCKED =
  /access denied|you have been blocked|403 forbidden|verify (?:that )?you(?:'re| are) (?:a )?human|(?:check|verify)ing your browser|security checkpoint|enable javascript and cookies|are you a robot|unusual traffic|just a moment(?:\.|…)|\b(?:h|re)?captcha\b/i
const NOTICE_LABEL =
  /^(?:Date of Notice: \d{1,2}\/\d{1,2}\/\d{2,4}|Posted: [A-Za-z]+, [A-Za-z]+ \d{1,2}, 20\d\d(?: - \d{1,2}:\d\d ?[AP]\.?M\.?)?)/i
const ATTACH_FILE = /^(?:[\w().,'~-]|%[\da-f]{2})+\.[a-z\d]{2,5}$/i
const BAD_FILE_CHARS = /[%/\\?#\p{Cc}]/u
const HIDDEN_STYLE = /(display\s*:\s*none|visibility\s*:\s*hidden)/i

function attr(el: Element, key: string) {
  return el.attrs.find((a) => a.name === key)?.value ?? ''
}

function matches(el: Element, selector: string) {
  if (selector.startsWith('#')) return attr(el, 'id') === selector.slice(1)
  if (selector.startsWith('.'))
    return attr(el, 'class').split(WHITESPACE_SPLIT).includes(selector.slice(1))
  return el.tagName === selector
}

function all(root: Node, selector: string) {
  const result: Element[] = []
  function walk(node: Node, depth: number) {
    check(depth < 128)
    if ('tagName' in node) {
      if (SKIP_TAGS.has(node.tagName)) return
      if (matches(node, selector)) result.push(node)
    }
    if ('childNodes' in node)
      for (const child of node.childNodes) walk(child, depth + 1)
  }
  walk(root, 0)
  return result
}

function one(root: Node, selector: string) {
  const rows = all(root, selector)
  check(rows.length === 1)
  return rows[0]
}

function value(el: Element) {
  function text(node: Node): string {
    if ('value' in node) return node.value
    if (node.nodeName === 'br') return '\n'
    if (!('childNodes' in node)) return ''
    return node.childNodes.map(text).join('')
  }
  return text(el).replace(WHITESPACE, ' ').trim()
}

function idOf(el: Element) {
  const id = attr(el, 'id')
  check(UNIQUE_ID.test(id) && attr(el, 'unique') === id)
  return id
}

function named(root: Node, selector: string) {
  const name = value(one(root, selector))
  check(name.length > 0 && name.length <= 4096)
  return name
}

function publicPage(board: Board, html: string) {
  const visible = htmlSections(html)
  const text = visible.sections.join(' ').replace(WHITESPACE, ' ')
  check(
    text &&
      !visible.issues.includes('html_limit') &&
      !containsPaymentDetails(text),
  )
  check(!BOARDDOCS_BLOCKED.test(text))
  const doc = parse(html, { sourceCodeLocationInfo: true })
  check(named(doc, '#SiteTitle1') === boards[board].name)
  check(attr(one(doc, '#is-anonymous'), 'value') === 'true')
  check(attr(one(doc, '#info-username'), 'value') === 'Anonymous')
  for (const view of all(doc, '#view-agenda-item'))
    check(attr(view, 'security') === 'public')
  return doc
}

export function featuredMeetings(board: Board, html: string) {
  const panel = one(publicPage(board, html), '#tab-welcome')
  check(attr(panel, 'aria-hidden') === 'false')
  const results: Meeting[] = []
  for (const block of all(panel, '.block').filter((e) =>
    matches(e, '.meeting'),
  )) {
    for (const link of all(block, 'a').filter((e) => matches(e, '.meeting'))) {
      const id = idOf(link)
      check(attr(link, 'href') === boards[board].index + '#')
      // Never switch from the board to a featured committee.
      if (named(link, '.committeename') !== 'Board of Education') continue
      const day = meetingDay(named(link, '.date'))
      results.push({
        id,
        url: publicUrl(board, id),
        day,
        title: named(link, '.name'),
      })
    }
  }
  check(new Set(results.map((r) => r.id)).size === results.length)
  return results.sort((a, b) => b.day.localeCompare(a.day))
}

function history(board: Board, doc: Node, expected: Meeting) {
  const rows = all(one(doc, '#meeting-accordion'), 'a').filter((a) =>
    matches(a, '.meeting'),
  )
  const active = rows.filter((a) => matches(a, '.active'))
  check(
    rows.length <= 1500 &&
      active.length === 1 &&
      idOf(active[0]) === expected.id,
  )
  const list = new Map<string, Meeting>()
  for (const row of rows) {
    const id = idOf(row)
    const fields = all(row, 'div')
    check(fields.length === 2 && attr(row, 'status') === 'active')
    const day = meetingDay(value(fields[0]))
    const title = value(fields[1])
    check(
      day.replaceAll('-', '') === attr(row, 'datenumber') &&
        title &&
        title.length <= 1024,
    )
    // The featured meeting often appears again under its year.
    const prior = list.get(id)
    check(!prior || (prior.day === day && prior.title === title))
    list.set(id, { id, day, title, url: publicUrl(board, id) })
  }
  const current = list.get(expected.id)
  check(current?.title === expected.title && current.day === expected.day)
  return [...list.values()].sort((a, b) => b.day.localeCompare(a.day))
}

function checkMeeting(board: Board, doc: Node, meeting: Meeting) {
  const wrap = one(doc, '#wrap-meeting')
  const view = one(wrap, '#view-meeting')
  check(meeting.url === publicUrl(board, meeting.id))
  check(attr(one(wrap, '.url'), 'data-clipboard-text') === meeting.url)
  check(named(view, '.meeting-name') === meeting.title)
  check(meetingDay(named(view, '.meeting-date')) === meeting.day)
  return view
}

function agendaRows(board: Board, doc: Node) {
  const agenda = one(doc, '#agenda')
  const items: AgendaItem[] = []
  const categories = all(agenda, '.wrap-category')
  for (const [section, group] of categories.entries()) {
    check(Number(attr(group, 'categoryorder')) === section + 1)
    const category = named(group, '.category')
    const rows = all(one(group, '.bd-agenda-items'), 'li')
    for (const [index, row] of rows.entries()) {
      check(
        matches(row, '.item') &&
          matches(row, '.agendaorder') &&
          matches(row, '.public'),
      )
      check(Number(attr(row, 'orderwithincategory')) === index + 1)
      const id = idOf(row)
      const order = value(one(row, '.order'))
      const title = named(row, '.title')
      items.push({
        id,
        url: publicUrl(board, id),
        category,
        subject: order ? order + ' ' + title : title,
        type: value(one(row, '.actiontype')),
        hasAttachment: all(row, '.fa-file-text-o').length > 0,
      })
    }
  }
  check(
    items.length &&
      items.length <= 500 &&
      items.length === all(agenda, 'li').length,
  )
  check(new Set(items.map((i) => i.id)).size === items.length)
  return items
}

export function readAgenda(board: Board, meeting: Meeting, html: string) {
  const doc = publicPage(board, html)
  const view = checkMeeting(board, doc, meeting)
  const meetings = history(board, doc, meeting)
  const description = value(one(view, '.meeting-description'))
  const notice = NOTICE_LABEL.exec(description)
  return {
    meetings,
    // Quote the label. A notice date alone doesn't prove a posting time.
    notice: notice?.[0] ?? null,
    minutesButton: all(view, '.btn-view-minutes').some(
      (el) => attr(el, 'key') === meeting.id,
    ),
    items: agendaRows(board, doc),
  }
}

function attachment(board: Board, itemId: string, link: Element) {
  const parent = link.parentNode
  check(parent && 'attrs' in parent && attr(parent, 'filetype') === 'public')
  check(attr(parent, 'parentid') === itemId && matches(link, '.public-file'))
  const id = attr(link, 'unique')
  const url = attr(link, 'href')
  const root = new URL('pfiles/' + id + '/$file/', boards[board].index).href
  check(UNIQUE_ID.test(id) && url.startsWith(root) && url.length <= 2048)
  const file = url.slice(root.length)
  check(ATTACH_FILE.test(file))
  check(!BAD_FILE_CHARS.test(decodeURIComponent(file)))
  return { id, url }
}

function motionBlock(html: string, block: Element, ordinal: number) {
  const loc = block.sourceCodeLocation
  check(loc?.endTag && matches(block, '.motion'))
  check(!block.attrs.some((a) => a.name !== 'class'))
  const { startOffset: start, endOffset: end } = loc
  const fragment = html.slice(start, end)
  const { sections, issues } = htmlSections(fragment)
  check(!issues.length && sections.length === 1)
  const quote = sections[0]
  // The public display uses one direct div per line. Keep an unfamiliar
  // layout as evidence for review without manufacturing a roll call.
  const plain = block.childNodes.every((n) =>
    'value' in n
      ? !n.value.trim()
      : 'tagName' in n &&
        ['div', 'br'].includes(n.tagName) &&
        !n.attrs.length &&
        n.childNodes.every((child) => 'value' in child),
  )
  const vote =
    plain && matches(block, '.finalresolution')
      ? recordedVote(quote.split('\n'))
      : null
  return { ordinal, start, end, quote, vote }
}

export function readAgendaItem(
  board: Board,
  meeting: Meeting,
  items: AgendaItem[],
  item: AgendaItem,
  html: string,
) {
  const doc = publicPage(board, html)
  checkMeeting(board, doc, meeting)
  const activeMeeting = all(one(doc, '#meeting-accordion'), '.active').filter(
    (a) => matches(a, '.meeting'),
  )
  check(activeMeeting.length === 1 && idOf(activeMeeting[0]) === meeting.id)
  // Reject a changed roster between index and detail, including reordering.
  check(JSON.stringify(agendaRows(board, doc)) === JSON.stringify(items))
  const tab = one(doc, '#tab-agenda')
  check(attr(tab, 'aria-hidden') === 'false')
  const selected = one(one(tab, '#agenda'), '.active')
  check(idOf(selected) === item.id && item.url === publicUrl(board, item.id))
  const wrap = one(tab, '#wrap-agenda-item')
  check(attr(one(wrap, '.url'), 'data-clipboard-text') === item.url)
  const view = one(wrap, '#view-agenda-item')
  const ids = all(view, 'input').filter(
    (el) => attr(el, 'name') === 'agenda-item-unique',
  )
  check(ids.length === 1 && attr(ids[0], 'value') === item.id)
  one(view, '#agendaitemlastModified-' + item.id)
  const fields = new Map<string, string>()
  for (const dl of all(view, 'dl')) {
    const key = named(dl, 'dt')
    check(!fields.has(key))
    fields.set(key, value(one(dl, 'dd')))
  }
  const date = fields.get('Meeting') ?? ''
  const label = ' - ' + meeting.title
  check(
    date.endsWith(label) &&
      meetingDay(date.slice(0, -label.length)) === meeting.day,
  )
  check(
    fields.get('Subject') === item.subject &&
      fields.get('Category') === item.category,
  )
  const links = all(view, '.public-file')
  const attachments = links.map((a) => attachment(board, item.id, a))
  check(!item.hasAttachment || attachments.length)
  const groups = all(view, '.motions')
  const blocks = all(view, '.motion')
  const headings = all(view, 'h2').filter((h) => value(h) === 'Motion & Voting')
  if (groups.length || headings.length || blocks.length) {
    check(groups.length === 1 && headings.length === 1 && blocks.length)
    check(blocks.every((b) => b.parentNode === groups[0]))
    check(
      groups[0].childNodes.every((n) =>
        'value' in n ? !n.value.trim() : 'tagName' in n && blocks.includes(n),
      ),
    )
    for (
      let node: Node | null = groups[0];
      node && 'attrs' in node;
      node = node.parentNode
    ) {
      check(
        !node.attrs.some((a) => a.name === 'hidden') &&
          attr(node, 'aria-hidden') !== 'true',
      )
      check(!HIDDEN_STYLE.test(attr(node, 'style')))
    }
  }
  return {
    recommendation: fields.get('Recommended Action') ?? null,
    attachments,
    motions: blocks.map((b, i) => motionBlock(html, b, i + 1)),
  }
}
