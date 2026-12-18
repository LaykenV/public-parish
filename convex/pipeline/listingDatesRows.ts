import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

import { isCalendarDay } from '../../src/lib/chicago-day'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  hostAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../sources/http'
import type { Listing, SourceConfig } from '../sources/registry'
import { listingFilename } from './listingDates'
import type { ListingRow } from './listingDates'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element
type Html = Extract<Listing, { kind: 'html' }>

const SKIP_TAGS = new Set(['script', 'style', 'template', 'noscript', 'svg'])
const INLINE_TAGS = new Set([
  'a',
  'b',
  'em',
  'i',
  'span',
  'strong',
  'sup',
  'time',
])

function attr(node: Element, name: string) {
  return node.attrs.find((a) => a.name === name)?.value ?? ''
}

function hasClass(node: Element, name: string) {
  return attr(node, 'class').split(/\s+/).includes(name)
}

function* walk(root: Node) {
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    if (SKIP_TAGS.has(node.nodeName)) continue
    yield node
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        stack.push(node.childNodes[i])
    }
  }
}

function text(node?: Node) {
  if (!node) return ''
  const parts: string[] = []
  for (const child of walk(node)) if ('value' in child) parts.push(child.value)
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function closest(link: Element, tag: string, cls?: string) {
  let parent = link.parentNode
  while (parent && 'tagName' in parent) {
    if (parent.tagName === tag && (!cls || hasClass(parent, cls))) return parent
    parent = parent.parentNode
  }
  return undefined
}

function heading(parent: Node | null | undefined, tag: string, cls?: string) {
  if (!parent) return ''
  let value = ''
  for (const child of walk(parent)) {
    if (
      'tagName' in child &&
      child.tagName === tag &&
      (!cls || hasClass(child, cls))
    ) {
      if (value) return ''
      value = text(child)
    }
  }
  return value
}

// The French Quarter puts several meetings in one paragraph split by <br>.
// Keep just the text before the links on this line.
function line(link: Element) {
  const nodes = link.parentNode?.childNodes ?? []
  const parts: string[] = []
  for (let i = nodes.indexOf(link) - 1; i >= 0; i--) {
    const node = nodes[i]
    if ('tagName' in node && !INLINE_TAGS.has(node.tagName)) break
    if (node.nodeName !== 'a') parts.unshift(text(node))
  }
  return parts.join(' ').trim()
}

function firstCell(link: Element) {
  const row = closest(link, 'tr')
  return text(row?.childNodes.find((n) => n.nodeName === 'td'))
}

function carencro(link: Element) {
  const year = /^(\d{4}) Meetings$/i.exec(
    heading(closest(link, 'li'), 'span', 'accordion-title-wrap'),
  )
  const date = /^([a-z]+ \d{1,2})(?:\s*[–-]|\s*$)/i.exec(line(link))
  return year && date ? date[1] + ' ' + year[1] : ''
}

function harbor(link: Element) {
  const year = heading(
    closest(link, 'div', 'panel-default'),
    'span',
    'fusion-toggle-heading',
  )
  const month = firstCell(link)
  return /^20\d\d$/.test(year) && /^[a-z]+(?: \d\d?)?$/i.test(month)
    ? month + ' ' + year
    : ''
}

function batonRouge(link: Element) {
  const section = closest(link, 'div', 'rptr_item-accordion')
  const year = heading(section, 'h2')
  const date = /^(?:Agenda|Minutes) ([a-z]+ \d{1,2})$/i.exec(text(link))
  return date && /^20\d\d$/.test(year) ? date[1] + ' ' + year : ''
}

function algiers(link: Element) {
  const section = heading(
    closest(link, 'div', 'x-col'),
    'span',
    'x-text-content-text-primary',
  )
  const month = /^([a-z]+) (20\d\d)$/i.exec(section)
  const date = /^(?:[a-z]+ )?([a-z]+) (\d{1,2})(?:st|nd|rd|th)?\b/i.exec(
    text(link),
  )
  if (!month || !date || month[1].toLowerCase() !== date[1].toLowerCase())
    return section
  return month[1] + ' ' + date[2] + ' ' + month[2]
}

function sewerBoard(link: Element) {
  const card = closest(link, 'div', 'blog-card-large')
  const title = heading(card, 'h5', 'blog-heading')
  if (!card || !/^board meeting\b/i.test(title)) return ''
  // The location and meeting time have the same CSS class. Only the
  // timestamp corroborates a meeting heading. Some cards disagree.
  const times: string[] = []
  for (const node of walk(card)) {
    if ('tagName' in node && hasClass(node, 'heading-extra-small')) {
      const value = text(node)
      if (/\b\d{1,2}:\d{2}\s*[ap]m\b/i.test(value)) times.push(value)
    }
  }
  return [title, ...times].join(' / ')
}

function downloadCard(link: Element) {
  const card = link.parentNode
  if (!card || card.nodeName !== 'div') return ''
  for (const node of walk(card)) {
    if (node.nodeName === 'a' && node !== link) return ''
  }
  return heading(card, 'p')
}

function frenchMarket(link: Element) {
  const files = closest(link, 'ul')
  const item = files?.parentNode
  if (item?.nodeName !== 'li') return ''
  // Only the date heading immediately above this list of attachments.
  // Another meeting can share the month and the committee.
  const children = item.childNodes.filter((n) => 'tagName' in n)
  return children.length === 2 &&
    children[0].nodeName === 'strong' &&
    children[1] === files
    ? text(children[0])
    : ''
}

// An agenda can include a link to the minutes of an earlier meeting.
// Only accept a short stamp on those minutes if the same committee has
// that exact event on the calendar. The approval date is not evidence.
const committees = new Map([
  ['capital-region-planning', /\bCRPC Commission\b/i],
  ['capital-region-tac', /\b(?:TAC|Technical Advisory Committee)\b/i],
  ['capital-region-tpc', /\b(?:TPC|Transportation Policy Committee)\b/i],
])

function calendarLabels(root: Node, committee: RegExp) {
  const events = new Map<string, string>()
  const belongs = (article?: Element) =>
    committee.test(heading(article, 'h1', 'eventlist-title'))
  for (const node of walk(root)) {
    if (
      !('tagName' in node) ||
      node.tagName !== 'time' ||
      !hasClass(node, 'event-date')
    )
      continue
    const date = attr(node, 'datetime')
    if (
      isCalendarDay(date) &&
      belongs(closest(node, 'article', 'eventlist-event'))
    )
      events.set(
        date.slice(5, 7) + date.slice(8) + date.slice(2, 4),
        text(node) + ' / ' + date,
      )
  }
  return (link: Element) => {
    const article = closest(link, 'article', 'eventlist-event')
    if (!belongs(article)) return ''
    const href = attr(link, 'href')
    if (/minutes/i.test(href)) {
      const stamp = /(?:^|[-_/])(\d{6})(?=[-_.])/i.exec(href)
      return stamp ? (events.get(stamp[1]) ?? '') : ''
    }
    return /agenda/i.test(text(link))
      ? heading(article, 'time', 'event-date')
      : ''
  }
}

// Only the portals with a known row structure opt in. No search for a
// nearby date, which could come from another committee or the upload time.
const labels = new Map<string, (link: Element) => string>([
  ['baker-school-board', (link) => text(link)],
  ['vermilion-gueydan', firstCell],
  ['calcasieu-drainage-2', firstCell],
  [
    'calcasieu-tourism',
    (link) => {
      const item = text(closest(link, 'li'))
      return /^([\u200b\s]*[a-z]+ \d{1,2}, 20\d\d)\s*:/i.exec(item)?.[1] ?? ''
    },
  ],
  ['ebr-downtown', batonRouge],
  [
    'ebr-housing',
    (link) => {
      const title = heading(
        closest(link, 'div', 'resources_item_wrap'),
        'h3',
        'resources_copy_title',
      )
      return /\bboard meeting\b/i.test(title) &&
        /agenda/i.test(attr(link, 'href'))
        ? title
        : ''
    },
  ],
  ['livingston-library', firstCell],
  ['lafayette-carencro', carencro],
  ['orleans-algiers', algiers],
  ['orleans-quarter-management', line],
  ['orleans-french-market', frenchMarket],
  ['orleans-yacht-harbor', harbor],
  ['orleans-downtown', (link) => heading(closest(link, 'article'), 'h3')],
  [
    'orleans-redevelopment',
    (link) =>
      heading(
        closest(link, 'div', 'eb-event-container'),
        'span',
        'eb-event-date-info',
      ),
  ],
  ['ouachita-library', downloadCard],
  [
    'ouachita-workforce',
    (link) => heading(closest(link, 'tr'), 'span', 'agenda-date'),
  ],
  ['bossier-benton', downloadCard],
  ['tangipahoa-sewer-1', sewerBoard],
  [
    'calcasieu-lake-charles-port',
    (link) => {
      const card = closest(link, 'div', 'elementor-icon-box-wrapper')
      return (
        heading(card, 'h5', 'elementor-icon-box-title') +
        ' ' +
        heading(card, 'p', 'elementor-icon-box-description')
      )
    },
  ],
])

export function hasMeetingRows(slug: string, index: number) {
  if (
    slug === 'orleans-redevelopment' ||
    slug === 'livingston-library' ||
    slug === 'ouachita-workforce'
  )
    return index === 0
  return labels.has(slug) || committees.has(slug)
}

// Visit Lake Charles uses the regional yearFiles loader, which owns the
// file filter and sort. It returns no HTML. Read the board calendar once
// more to attach dates only to the URLs that loader already selected.
export async function tourismCalendar(
  source: SourceConfig,
  rows: ListingRow[],
) {
  const page = await readMeetingRows(source, {
    kind: 'html',
    label: 'Board calendar',
    url: source.rootUrl,
    match: /\.pdf (?:Agenda|Minutes)$/i,
  })
  const dates = new Map(page.map((row) => [row.url, row.meetingLabels]))
  return rows.map((row) => {
    const meetingLabels = dates.get(row.url)
    return meetingLabels ? { ...row, meetingLabels } : row
  })
}

// Read the page once. These are plain HTML series only. Retain the listing's
// own host and link filters, first title per URL, query, and requested order.
// In Baker the second anchor (same URL) names the meeting behind "Download File".
export async function readMeetingRows(source: SourceConfig, listing: Html) {
  const { response } = await fetchAllowed(
    listing.url,
    { headers: { 'User-Agent': USER_AGENT } },
    source.allowedHosts,
  )
  if (!response.ok || response.status === 206) {
    await response.body?.cancel()
    throw new Error('Meeting listing returned HTTP ' + response.status)
  }
  const html = new TextDecoder().decode(
    await readBoundedBytes(response, listing.url, 4 * 1024 * 1024),
  )
  if (BLOCKED_PAGE.test(html.slice(0, 5000)))
    throw new Error('Meeting listing returned an access check.')
  const root = parse(html)
  const committee = committees.get(source.slug)
  const getLabel = committee
    ? calendarLabels(root, committee)
    : labels.get(source.slug)!
  const found = new Map<string, ListingRow>()
  let base = listing.url
  for (const node of walk(root)) {
    if (!('tagName' in node) || !['a', 'base'].includes(node.tagName)) continue
    const href = attr(node, 'href')
    if (!href || href.startsWith('#')) continue
    let url: URL
    try {
      url = new URL(href, base)
    } catch {
      continue
    }
    url.hash = ''
    if (!hostAllowed(url.href, source.allowedHosts)) continue
    if (node.tagName === 'base') {
      base = url.href
      continue
    }
    const title = text(node)
    if (!listing.match.test(url.href + ' ' + title)) continue
    let row = found.get(url.href)
    if (!row) {
      const file = listingFilename(url.href)
      row = {
        url: url.href,
        title: !title
          ? file || url.href
          : title.length >= 25 || !file
            ? title
            : title + ' (' + file + ')',
      }
      found.set(url.href, row)
    }
    const label = getLabel(node).trim()
    if (label) (row.meetingLabels ??= []).push(label)
  }
  const rows = [...found.values()]
  return listing.order === 'desc' ? rows.reverse() : rows
}
