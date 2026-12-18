import { afterEach, expect, test, vi } from 'vitest'
import { hostAllowed } from '../../sources/http'
import { SOURCES } from '../../sources/registry'
import { discoverListing } from '../discovery'
import { selectForBackfill } from '../policy'
import { candidateSources, configuration } from '../catalog'
import { bodies, sources } from './notices'

const asOf = '2026-12-17'
const cpsb = sources.find((s) => s.slug === 'calcasieu-school-news')!
const lpps = sources.find((s) => s.slug === 'livingston-school-news')!
const sbpsb = sources.find((s) => s.slug === 'st-bernard-school-charters')!
const news =
  'https://www.cpsb.org/news-page/news-details/~board/cpsb-news-feed/post/'
const cards = 'https://www.lpsb.org/l_p_p_s_news/'
const pdf = 'https://resources.finalsite.net/images/v12345/sbpsborg/newfile/'

function replies(...responses: (string | Response)[]) {
  const mock = vi.fn(async (_url: string, _init: RequestInit) => {
    const response = responses.shift()
    if (response === undefined) throw new Error('Unexpected request')
    return typeof response === 'string' ? new Response(response) : response
  })
  vi.stubGlobal('fetch', mock)
  return mock
}
afterEach(() => vi.unstubAllGlobals())

function feed(...entries: string[]) {
  return `<feed xmlns="http://www.w3.org/2005/Atom">
    <title>CPSB News Feed</title><updated>2026-12-17T13:00:00Z</updated>
    ${entries.join('')}</feed>`
}
function entry(href: string, date = '2026-12-11T01:30:00Z') {
  return `<entry><published>${date}</published><updated>2026-12-16T12:00:00Z</updated>
    <link rel="self" href="https://www.cpsb.org/"/>
    <link href="${href}" rel="alternate" type="text/html"/>
    <title>New agenda &amp; minutes from a final order</title>
    <content type="html">Summary only</content></entry>`
}
function card(id: string, date = '10/29/2026') {
  return `<div class="inner-news-content">
    <a class="title" href="/l_p_p_s_news/${id}">District plans new facilities</a>
    <div class="date">${date}</div>
    <a class="read-more" href="/l_p_p_s_news/${id}">Read more</a></div>`
}

test('adds only school notice channels and keeps the two existing sources separate', () => {
  expect(sources.map((s) => s.jurisdictionSlug).sort()).toEqual([
    'calcasieu-parish',
    'livingston-parish',
    'st-bernard-parish',
  ])
  expect(bodies.flatMap((b) => b.sourceSlugs)).toEqual(
    sources.map((s) => s.slug),
  )
  for (const source of sources) {
    expect(SOURCES.some((s) => s.slug === source.slug)).toBe(false)
    expect(
      candidateSources.filter(
        (s) => s.slug === source.slug || s.rootUrl === source.rootUrl,
      ),
    ).toEqual([source])
    expect(
      bodies.filter((b) => b.sourceSlugs.includes(source.slug)),
    ).toHaveLength(1)
    expect(source).toMatchObject({
      category: 'school_board',
      firecrawl: 'never',
      listings: [],
    })
    const body = bodies.find((b) => b.sourceSlugs.includes(source.slug))!
    expect(body).toMatchObject({
      parish: source.jurisdictionSlug,
      kind: 'school',
      channels: ['notice'],
      checkedOn: asOf,
    })
    expect(body.gaps.length).toBeGreaterThan(0)
    expect(body.fallback).toBeTruthy()
    for (const url of [body.officialUrl, ...body.sampleUrls!])
      expect(hostAllowed(url, source.allowedHosts)).toBe(true)
  }
})

test('the existing Bossier announcements listing finds the budget summary once as a release', async () => {
  const jury = configuration('bossier-jury-updates')
  const url =
    jury.rootUrl +
    '/2026/12/04/bossier-parish-police-jury-adopts-2027-budget--hears-tourism-report-and-approves-golf-cart-community'
  const headline =
    'Bossier Parish Police Jury Adopts 2027 Budget, Hears Tourism Report and Approves Golf-Cart Community'
  replies(`<a href="${url}"><img alt="Photo"></a><h3><a href="${url}">${headline}</a></h3>
    <a href="${url}">${headline}</a><a href="${jury.rootUrl}/2026/12/06/water">Boil Advisory</a>`)
  const { documents, incomplete } = await discoverListing(jury, 1, asOf)
  expect(incomplete).toBe(false)
  expect(documents).toHaveLength(1)
  expect(documents[0]).toMatchObject({
    url,
    title: headline,
    recordKind: 'other',
  })
  expect(documents[0].meetingDay).toBeUndefined()
})

test('Calcasieu uses each release’s local publication day and ignores the feed update and misleading headline', async () => {
  const url = news + 'new-transfer-policy'
  const request = replies(
    feed(
      entry(url),
      entry(url),
      entry(news + 'another', '2026-07-03T05:30:00Z'),
    ),
  )
  const result = await discoverListing(cpsb, 0, asOf)
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0][0]).toBe(
    'https://www.cpsb.org/fs/post-manager/boards/7/posts/feed',
  )
  expect(result.incomplete).toBe(false)
  expect(result.documents).toHaveLength(2)
  expect(result.documents[0]).toEqual({
    url,
    title: 'New agenda & minutes from a final order',
    recordKind: 'other',
    postedDay: '2026-12-10',
    publishedDate: '2026-12-10',
  })
  expect(result.documents[1].postedDay).toBe('2026-07-03')
  expect(selectForBackfill(result.documents[0], asOf)).toBe('current')
})

test('Calcasieu keeps a usable release when a sibling points off board or has an impossible date', async () => {
  replies(
    feed(
      entry(news + 'ok'),
      entry(news + 'unknown', '2026-02-30T00:10:00Z'),
      entry(news.replace('cpsb-news-feed', 'other-board') + 'wrong'),
      entry('https://www.cpsb.org@unrelated.example/news'),
      entry(news + 'unsafe?redirect=1'),
      entry(news + 'no-zone', '2026-10-01T07:30:00'),
    ),
  )
  const result = await discoverListing(cpsb, 0, asOf)
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.url)).toEqual([
    news + 'ok',
    news + 'unknown',
    news + 'no-zone',
  ])
  expect(result.documents[1].postedDay).toBeUndefined()
  expect(result.documents[2].postedDay).toBeUndefined()
})

test('a blocked Calcasieu feed falls back to short news cards without claiming a date or a complete check', async () => {
  const url = news + 'changed-program'
  const request = replies(
    '<title>Just a moment...</title>' + feed(entry(news + 'challenge')),
    `<a class="fsPostLink" href="${url}">Update on signed order</a>
      <a href="https://www.cpsb.org/our-district">Menu</a>`,
  )
  const result = await discoverListing(cpsb, 0, asOf)
  expect(request.mock.calls.map(([target]) => target)).toEqual([
    'https://www.cpsb.org/fs/post-manager/boards/7/posts/feed',
    cpsb.rootUrl,
  ])
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(1)
  expect(result.documents[0]).toMatchObject({ url, recordKind: 'other' })
  expect(result.documents[0].postedDay).toBeUndefined()
})

test('Livingston uses dated cards instead of earlier navigation links and keeps context outside the public window', async () => {
  const request =
    replies(`<nav><a href="/l_p_p_s_news/new_program">Menu</a></nav>
    ${card('new_program')}${card('second', '11/19/2026')}${card('new_program')}`)
  const result = await discoverListing(lpps, 0, asOf)
  expect(request).toHaveBeenCalledOnce()
  expect(result.incomplete).toBe(false)
  expect(result.documents).toHaveLength(2)
  expect(result.documents[0]).toEqual({
    url: cards + 'new_program',
    title: 'District plans new facilities',
    postedDay: '2026-10-29',
    publishedDate: '2026-10-29',
    recordKind: 'other',
  })
  expect(result.documents[1].postedDay).toBe('2026-11-19')
  expect(selectForBackfill(result.documents[0], asOf)).toBe('context')
})

test('Livingston does not borrow dates from other cards or follow unrelated links', async () => {
  replies(
    card('bad_date', '02/29/2026') +
      card('correct', '12/03/2026') +
      card('outside').replace(
        '/l_p_p_s_news/outside',
        'https://other.example/l_p_p_s_news/outside',
      ),
  )
  const result = await discoverListing(lpps, 0, asOf)
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.postedDay)).toEqual([
    undefined,
    '2026-12-03',
  ])
})

test('Livingston can recover a dated announcement from the home page after the news directory fails', async () => {
  const request = replies(
    new Response(null, { status: 403 }),
    `<a class="newsItem" href="/l_p_p_s_news/another" title="Notice about a board agenda">
     <div class="newsContent"><div class="date">Posted on\n    12/04/2026</div></div></a>`,
  )
  const result = await discoverListing(lpps, 0, asOf)
  expect(request.mock.calls.map(([target]) => target)).toEqual([
    lpps.rootUrl,
    'https://www.lpsb.org/',
  ])
  expect(result.incomplete).toBe(true)
  expect(result.documents).toEqual([
    {
      url: cards + 'another',
      title: 'Notice about a board agenda',
      postedDay: '2026-12-04',
      publishedDate: '2026-12-04',
      recordKind: 'other',
    },
  ])
})

test('conflicting posting dates leave one undated record and a partial check', async () => {
  replies(
    card('changed', '12/01/2026') +
      card('changed', '12/03/2026') +
      card('changed', '12/01/2026'),
  )
  const result = await discoverListing(lpps, 0, asOf)
  expect(result.incomplete).toBe(true)
  expect(result.documents).toEqual([
    {
      url: cards + 'changed',
      title: 'District plans new facilities',
      recordKind: 'other',
    },
  ])
})

test('a truncated feed keeps the readable release and marks the listing incomplete', async () => {
  replies(feed(entry(news + 'first')).replace('</feed>', ''))
  const result = await discoverListing(cpsb, 0, asOf)
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.url)).toEqual([news + 'first'])
})

test('St. Bernard keeps only canonical district charter PDFs and never treats the school year as a posting date', async () => {
  const url = pdf + '2027-2028CharterApplicationSchedule.pdf'
  const request =
    replies(`<a data-file-name="Charter.pdf" href="/fs/resource-manager/view/123">Charter application</a>
    <a href="${url}"><img></a><a href="${url}#page=1">Download</a>
    <a href="${pdf}SemiAnnualBudget.pdf">Budget</a>
    <a href="${pdf}CharterBusContract.pdf">Unrelated charter</a>
    <script>const old = '<a href="${pdf}CharterApplication2025.pdf">Prior cycle</a>'</script>
    <a href="${url.replace('sbpsborg', 'cpsborg')}">Other district</a>
    <a href="${url.replace('resources.finalsite.net', 'resources.finalsite.net.example')}">Lookalike</a>`)
  const result = await discoverListing(sbpsb, 0, asOf)
  expect(request).toHaveBeenCalledOnce()
  expect(result.incomplete).toBe(false)
  expect(result.documents).toEqual([
    {
      url,
      title: '2027-2028CharterApplicationSchedule.pdf',
      recordKind: 'other',
    },
  ])
  expect(selectForBackfill(result.documents[0], asOf)).toBe('undated')
})

test('St. Bernard resolves an updated public card after a blocked listing and keeps that check partial', async () => {
  const url = pdf + 'RevisedCharterTimeline.pdf'
  const request = replies(
    new Response(null, { status: 403 }),
    `<a href="${url}">Revised charter timeline</a>`,
  )
  const result = await discoverListing(sbpsb, 0, asOf)
  expect(request.mock.calls.map(([target]) => target)).toEqual([
    sbpsb.rootUrl,
    'https://www.sbpsb.org/fs/elements/34522?element_id=34522&page_id=2509',
  ])
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.url)).toEqual([url])
})

test('keeps incomplete responses and an unavailable alternate from becoming successful checks', async () => {
  const request = replies(
    new Response(card('partial'), { status: 206 }),
    new Response(null, {
      status: 302,
      headers: { Location: 'https://outside.example/' },
    }),
  )
  await expect(discoverListing(lpps, 0, asOf)).rejects.toThrow(/outside/)
  expect(request).toHaveBeenCalledTimes(2)
  expect(
    request.mock.calls.every(
      ([, init]) => init.redirect === 'manual' && init.signal,
    ),
  ).toBe(true)
})

test('limits the listing bytes and the number of unique releases and reports incomplete discovery', async () => {
  const request = replies(
    new Response(card('fake'), { headers: { 'content-length': '1048577' } }),
    '',
  )
  expect(await discoverListing(lpps, 0, asOf)).toEqual({
    documents: [],
    incomplete: true,
  })
  expect(request).toHaveBeenCalledTimes(2)
  replies(card('a') + card('a') + card('b') + card('c'))
  const result = await discoverListing({ ...lpps, maxDocsPerRun: 2 }, 0, asOf)
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.url)).toEqual([cards + 'a', cards + 'b'])
})
