import { afterEach, expect, test, vi } from 'vitest'
import { discoverListing } from '../discovery'
import { SOURCES } from '../../sources/registry'
import { bodies, sources } from './schoolGaps'

const day = '2026-12-17'
const [rapides, monroe] = sources
const file = (i: number) => bodies[i].sampleUrls![0]
const link = (url: string) => '<a href="' + url + '"><span>HERE</span></a>'
const index = (year: number, url: string) =>
  '<span>The ' +
  year +
  ' Monroe City School Board Meeting Schedule is now available </span>' +
  link(url)

afterEach(() => vi.unstubAllGlobals())

test('private calendars stay out of the live registry and keep a district-specific host list', () => {
  for (const [i, source] of sources.entries()) {
    expect(SOURCES.some((s) => s.slug === source.slug)).toBe(false)
    expect(bodies[i].sourceSlugs).toEqual([source.slug])
    expect(bodies[i].parish).toBe(source.jurisdictionSlug)
    expect(source.allowedHosts).toContain(new URL(file(i)).hostname)
    expect(source.firecrawl).toBe('never')
    expect(source.listings).toEqual([])
  }
})

test('Monroe binds the HERE link to the current year and correct city board', async () => {
  const other = file(1).replace('ad8a', '1234')
  const html =
    link(other) +
    index(2025, other) +
    index(2026, file(1)) +
    index(2026, other.replace('www.mcschools.net', 'www.opsb.net')) +
    index(2026, other.replace('c49263', '111111'))
  const fetcher = vi.fn(async () => new Response(html))
  vi.stubGlobal('fetch', fetcher)
  expect(await discoverListing(monroe, 0, day)).toEqual({
    incomplete: false,
    documents: [
      {
        url: file(1),
        title: '2026 Monroe City School Board meeting schedule',
        recordKind: 'other',
      },
    ],
  })
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect((await discoverListing(monroe, 0, '2027-01-10')).incomplete).toBe(true)
})

const path = '/fs/resource-manager/view/d6fbeb45-16ce-4507-80f1-26c18f340a37'
const calendar =
  '<a href="' +
  path +
  '"><span>CLICK HERE FOR THE 2027-2028 PRINTABLE CALENDAR</span></a>'
test('Rapides resolves only the district calendar and keeps its versioned PDF once', async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url === rapides.rootUrl)
      return new Response(
        calendar +
          calendar
            .replace(path, path.replace('d6fb', '1111'))
            .replace('CALENDAR', 'BUDGET'),
      )
    if (url.endsWith(path))
      return new Response(null, { status: 302, headers: { Location: file(0) } })
    return new Response('PDF')
  })
  vi.stubGlobal('fetch', fetcher)
  const listing = await discoverListing(rapides, 0, day)
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(listing.incomplete).toBe(false)
  expect(listing.documents).toHaveLength(1)
  expect(listing.documents[0]).toMatchObject({
    url: file(0),
    recordKind: 'other',
  })
  expect(listing.documents[0]).not.toHaveProperty('postedDay')
  expect(listing.documents[0]).not.toHaveProperty('meetingDay')
})

test('a different Finalsite tenant or unavailable listing keeps only the checked file with a gap', async () => {
  for (const page of [
    new Response(calendar),
    new Response('', { status: 403 }),
  ]) {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === rapides.rootUrl) return page
      if (url.endsWith(path))
        return new Response(null, {
          status: 302,
          headers: { Location: file(0).replace('/rpsbus/', '/opsbnet/') },
        })
      return new Response('not a district file')
    })
    const listing = await discoverListing(rapides, 0, day)
    expect(listing.incomplete).toBe(true)
    expect(listing.documents.map((d) => d.url)).toEqual([file(0)])
  }
})
