import { parseFragment } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

import { chicagoDay, isCalendarDay } from '../../../src/lib/chicago-day'
import { extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  readBoundedBytes,
} from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import type { ExtraSource } from './types'

type Discover = NonNullable<ExtraSource['discover']>
type Report = Parameters<Discover>[2]
type Listing = (root: Parent, report: Report) => FoundDocument[]
type Element = DefaultTreeAdapterTypes.Element
type Parent = DefaultTreeAdapterTypes.ParentNode

async function read(
  source: SourceConfig,
  path: string,
  parse: Listing,
  report: Report,
) {
  const root = new URL(source.rootUrl)
  const url = new URL(path, root).href
  // Only the district serves the listing. A CDN may host its documents.
  const { response } = await fetchAllowed(
    url,
    {
      headers: {
        'User-Agent': 'PublicParish/1.0 (+https://www.publicparish.com/)',
        Accept: 'text/html,application/xhtml+xml,application/atom+xml',
      },
    },
    [root.hostname],
    12_000,
  )
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new Error('District listing returned HTTP ' + response.status)
  }
  const html = new TextDecoder().decode(
    await readBoundedBytes(response, url, 1024 * 1024),
  )
  if (BLOCKED_PAGE.test(html.slice(0, 8000)))
    throw new Error('District listing blocked.')
  // parse5 also accepts an unclosed feed. Keep a short response partial.
  if (/<feed\b/i.test(html) && !/<\/feed>\s*$/i.test(html))
    report('Truncated district feed.')
  return parse(parseFragment(html), report)
}

// A short home-page list or a single file card can rescue a document, but
// cannot show whether the district replaced or expanded the full listing.
function listing(
  primary: [string, Listing],
  fallback: [string, Listing],
): Discover {
  return async (source, _now, report) => {
    let docs: FoundDocument[] = []
    try {
      docs = await read(source, ...primary, report)
    } catch {
      // Report the missing primary even if the alternate succeeds.
    }
    if (!docs.length) {
      report(
        'Could not verify the full district listing. Checking its alternate.',
      )
      docs = await read(source, ...fallback, report)
    }
    const unique = new Map<string, FoundDocument>()
    for (const doc of docs) {
      const prior = unique.get(doc.url)
      if (prior) {
        if (
          prior.postedDay &&
          doc.postedDay &&
          prior.postedDay !== doc.postedDay
        ) {
          report('The district gives two posting dates for one release.')
          unique.set(doc.url, {
            url: doc.url,
            title: prior.title,
            recordKind: 'other',
            dateConflict: true,
          })
        }
        continue
      }
      if (unique.size >= source.maxDocsPerRun) {
        report('More district records than the listing limit.')
        break
      }
      // The headline can mention an agenda, minutes or a court order.
      unique.set(doc.url, { ...doc, recordKind: 'other' })
    }
    return [...unique.values()]
  }
}

function children(node: Parent) {
  return node.childNodes.filter((child): child is Element => 'tagName' in child)
}

function* descendants(root: Parent, tag: string) {
  const stack = children(root).reverse()
  while (stack.length) {
    const node = stack.pop()!
    if (node.tagName === tag) yield node
    for (const child of children(node).reverse()) stack.push(child)
  }
}

function attr(node: Element, name: string) {
  return node.attrs.find((a) => a.name === name)?.value ?? ''
}

function hasClass(node: Element, name: string) {
  return attr(node, 'class').split(/\s+/).includes(name)
}

function label(node?: Element) {
  return (
    node?.childNodes
      .map((n) => ('value' in n ? n.value : ''))
      .join('')
      .replace(/\s+/g, ' ')
      .trim() ?? ''
  )
}

const article =
  /^https:\/\/www\.cpsb\.org\/news-page\/news-details\/~board\/cpsb-news-feed\/post\/[a-z0-9_-]+\/?$/i

function publishedDay(stamp: string) {
  // Date.parse can roll February 30 into March or use the server's zone.
  if (
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
      stamp,
    ) ||
    !isCalendarDay(stamp.slice(0, 10))
  )
    return undefined
  const ms = Date.parse(stamp)
  return Number.isFinite(ms) ? chicagoDay(ms) : undefined
}

// The district's RSS button serves Atom. Its summaries can omit the actual
// change. Use the entry's HTML link and its own publication time only.
const atom: Listing = (root, report) => {
  const feed = children(root).find((n) => n.tagName === 'feed')
  if (!feed || attr(feed, 'xmlns') !== 'http://www.w3.org/2005/Atom') return []
  const docs: FoundDocument[] = []
  for (const entry of children(feed)) {
    if (entry.tagName !== 'entry') continue
    const fields = children(entry)
    const link = fields.find(
      (n) =>
        n.tagName === 'link' &&
        attr(n, 'rel') === 'alternate' &&
        attr(n, 'type') === 'text/html',
    )
    const url = link && attr(link, 'href')
    const title = label(fields.find((n) => n.tagName === 'title'))
    if (!url || !article.test(url) || !title) {
      report('Unrecognized Calcasieu news entry.')
      continue
    }
    const postedDay = publishedDay(
      label(fields.find((n) => n.tagName === 'published')),
    )
    if (!postedDay) report('Missing Calcasieu publication date.')
    docs.push({
      url,
      title,
      ...(postedDay && { postedDay, publishedDate: postedDay }),
    })
  }
  return docs
}

const calcasieuCards: Listing = (root) => {
  const docs: FoundDocument[] = []
  for (const anchor of descendants(root, 'a')) {
    const url = attr(anchor, 'href')
    const title = label(anchor)
    if (hasClass(anchor, 'fsPostLink') && article.test(url) && title)
      docs.push({ url, title })
  }
  return docs
}

export const calcasieuNews = listing(
  ['/fs/post-manager/boards/7/posts/feed', atom],
  ['', calcasieuCards],
)

// Navigation repeats the same links in a different order. Only read the
// title and the date in the same news card, including on the home page.
const livingstonCards: Listing = (root, report) => {
  const docs: FoundDocument[] = []
  for (const anchor of descendants(root, 'a')) {
    const home = hasClass(anchor, 'newsItem')
    const card = home ? anchor : anchor.parentNode
    if (
      !card ||
      !('tagName' in card) ||
      (!home &&
        (!hasClass(anchor, 'title') || !hasClass(card, 'inner-news-content')))
    )
      continue
    const href = attr(anchor, 'href')
    const title = home
      ? attr(anchor, 'title').replace(/\s+/g, ' ').trim()
      : label(anchor)
    if (
      !/^(?:https:\/\/www\.lpsb\.org)?\/l_p_p_s_news\/[a-z0-9_-]+\/?$/i.test(
        href,
      ) ||
      !title
    ) {
      report('Unrecognized Livingston news card.')
      continue
    }
    const stamp = label(
      [...descendants(card, 'div')].find((n) => hasClass(n, 'date')),
    )
    const postedDay = /^(?:Posted on )?\d{1,2}\/\d{1,2}\/20\d\d$/i.test(stamp)
      ? extractPublishedDate('', stamp)
      : undefined
    if (!postedDay) report('Missing Livingston publication date.')
    docs.push({
      url: new URL(href, 'https://www.lpsb.org').href,
      title,
      ...(postedDay && { postedDay, publishedDate: postedDay }),
    })
  }
  return docs
}

export const livingstonNews = listing(
  ['', livingstonCards],
  ['/', livingstonCards],
)

// The compliance page links a UUID redirect and a direct PDF for the
// same notice. Its other cards include contracts and budgets.
const charterFiles: Listing = (root) => {
  const docs: FoundDocument[] = []
  for (const anchor of descendants(root, 'a')) {
    const url = attr(anchor, 'href').split('#')[0]
    const file =
      /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/sbpsborg\/[a-z0-9_-]+\/([a-z0-9_%().-]+\.pdf)$/i.exec(
        url,
      )?.[1]
    if (
      !file ||
      !/charter/i.test(file) ||
      !/application|proposal|schedule|timeline|process|notice|deadline|request|guideline/i.test(
        file,
      )
    )
      continue
    docs.push({ url, title: label(anchor) || file })
  }
  return docs
}

export const bernardCharters = listing(
  ['', charterFiles],
  ['/fs/elements/34522?element_id=34522&page_id=2509', charterFiles],
)
