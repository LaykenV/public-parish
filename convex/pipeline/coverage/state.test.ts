import { afterEach, expect, test, vi } from 'vitest'

import { SOURCES } from '../../sources/registry'
import { discoverListing } from '../discovery'
import { authority, officialKey } from '../policy'
import { bodies, sources } from './state'

const portal = 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC'
const current = sources.find((source) => source.slug === 'lpsc-u-37882')!
const earlier = sources.find((source) => source.slug === 'lpsc-u-37425')!
const asOf = '2026-12-17'
const evest = { MatterId: 32728, MatterNumber: 'U-37882' }
const laidley = { MatterId: 32146, MatterNumber: 'U-37425' }

// Only the public grid fields the adapter reads. No service-list data.
function page(Data: unknown[], Total = Data.length) {
  return { Data, Total }
}

function filing(DocumentId: number, FileId: string, FileName = 'Motion.pdf') {
  return {
    DocumentId,
    DocumentType: 'Filing',
    DateFiled: '/Date(1797487200000)/',
    Files: [{ FileId, FileName }],
  }
}

function portalReplies(...replies: unknown[]) {
  const mock = vi.fn(async (_url: string, _init: RequestInit) => {
    const reply = replies.shift()
    if (reply === undefined) throw new Error('Unexpected request')
    return reply instanceof Response ? reply : Response.json(reply)
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test('keeps the live agenda source and the two private docket listings under one state body', () => {
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({
    parish: 'louisiana',
    sourceSlugs: ['lpsc', current.slug, earlier.slug],
  })
  for (const source of sources) {
    expect(SOURCES.some(({ slug }) => slug === source.slug)).toBe(false)
    expect(source).toMatchObject({
      listings: [],
      firecrawl: 'never',
      allowedHosts: [new URL(portal).hostname],
    })
    expect(
      authority(source.slug, source.slug + ':0', {
        url: source.rootUrl,
        title: source.name,
      }),
    ).toBe('lpsc')
  }
})

test('preserves filing, file and order identity even with a prior docket or the word proceedings in a title', async () => {
  const report = {
    ...filing(
      182562,
      'j0BgSEfQQco=',
      'Report of Proceedings citing U-37425.pdf',
    ),
    DateFiled: '/Date(1792386000000)/',
  }
  const order = {
    ...filing(182455, 'JD7FB7KaQnA=', 'Order No. U-37882-B.pdf'),
    DocumentType: 'Order',
    DateFiled: '/Date(1792126800000)/',
  }
  const mock = portalReplies(
    page([evest]),
    page([
      filing(183122, 'PU53+YI6BIY=', 'Opposition to late intervention.pdf'),
      report,
      order,
    ]),
    page([{ OrderId: 182455, Dockets: [evest] }]),
  )
  const { documents, incomplete } = await discoverListing(current, 0, asOf)
  expect(incomplete).toBe(false)
  expect(documents).toMatchObject([
    {
      recordKind: 'other',
      publishedDate: asOf,
      url: portal + '/ViewFile?fileId=PU53%2BYI6BIY%3D',
    },
    {
      recordKind: 'other',
      publishedDate: '2026-10-19',
      officialId: 'U-37882:182562:j0BgSEfQQco=',
      title: expect.stringMatching(/^U-37882 Filing 182562/),
    },
    {
      recordKind: 'order',
      publishedDate: '2026-10-16',
      officialId: 'U-37882:182455:JD7FB7KaQnA=',
    },
  ])
  expect(documents[0]).not.toHaveProperty('postedDay')
  expect(documents[0]).not.toHaveProperty('meetingDay')
  expect(mock.mock.calls.map(([url]) => url)).toEqual(
    ['DocketSearch', 'Docket_Documents', 'OrderSearch'].map(
      (name) => portal + '/' + name,
    ),
  )
  for (const [, init] of mock.mock.calls) {
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' })
    expect(init.signal).toBeDefined()
  }
  const forms = mock.mock.calls.map(
    ([, init]) => new URLSearchParams(String(init.body)),
  )
  expect(forms[0].get('paramSet[DocketNumber]')).toBe('U-37882')
  expect(forms[1].get('docketId')).toBe('32728')
  expect(forms[1].get('sort')).toBe('DateFiled-desc')
  expect(forms[2].get('paramSet[DocketNumber]')).toBe('U-37882')
})

test('escapes the earlier order’s opaque file ID once and keeps it under U-37425', async () => {
  const order = {
    ...filing(176967, 'nDWn/juc2+A=', 'U-37425 with Attachment A.pdf'),
    DocumentType: 'Order',
    DateFiled: '/Date(1756443600000)/',
  }
  portalReplies(
    page([laidley]),
    page([order]),
    page([{ OrderId: 176967, Dockets: [laidley] }]),
  )
  const result = await discoverListing(earlier, 0, asOf)
  expect(result.incomplete).toBe(false)
  expect(result.documents).toMatchObject([
    {
      url: portal + '/ViewFile?fileId=nDWn%2Fjuc2%2BA%3D',
      officialId: 'U-37425:176967:nDWn/juc2+A=',
      recordKind: 'order',
      publishedDate: '2025-08-29',
    },
  ])
})

test('keeps multiple files under one filing, removes repeated links and retains fileless session summaries', async () => {
  const petition = filing(182859, 'j8vUvHvSH4k=', 'Petition.pdf')
  const exhibits = { FileId: 'Q0uKr08YN+Y=', FileName: 'Exhibits.pdf' }
  const summary = {
    ...filing(179862, 'unused'),
    Description: 'Executive Minutes for LPSC Staff',
    Files: [],
  }
  portalReplies(
    page([evest]),
    page([
      { ...petition, Files: [...petition.Files, exhibits, exhibits] },
      summary,
    ]),
    page([]),
  )
  const { documents, incomplete } = await discoverListing(current, 0, asOf)
  expect(incomplete).toBe(false)
  expect(new Set(documents.map((doc) => officialKey(doc, 'lpsc'))).size).toBe(3)
  expect(documents.map((d) => d.officialId)).toEqual([
    'U-37882:182859:j8vUvHvSH4k=',
    'U-37882:182859:Q0uKr08YN+Y=',
    'U-37882:179862',
  ])
  expect(documents[2]).toMatchObject({
    recordKind: 'other',
    url: portal + '/DocumentDetails?documentId=179862',
  })
})

test('rejects a different docket ID before reading its documents', async () => {
  const mock = portalReplies(page([{ ...evest, MatterId: laidley.MatterId }]))
  await expect(discoverListing(current, 0, asOf)).rejects.toThrow('U-37882')
  expect(mock).toHaveBeenCalledTimes(1)
})

test('keeps valid files and reports malformed rows, missing dates, recordings and bad download IDs', async () => {
  const row = filing(201, 'AbcdEfghi+J=', 'Reply about December 2, 2026.pdf')
  portalReplies(
    page([evest]),
    page([
      { ...row, DateFiled: null },
      null,
      filing(205, 'a&evil=1234='),
      filing(206, 'https://elsewhere.invalid/file.pdf'),
      filing(207, 'h8vUvHvSH4k=', 'Meeting recording.mp4'),
      { ...filing(208, 'unused'), Files: [] },
    ]),
    page([]),
  )
  const { documents, incomplete } = await discoverListing(current, 0, asOf)
  expect(incomplete).toBe(true)
  expect(documents).toHaveLength(1)
  expect(documents[0]).not.toHaveProperty('publishedDate')
  expect(documents[0].url).toBe(portal + '/ViewFile?fileId=AbcdEfghi%2BJ%3D')
})

function hundred(start: number) {
  return Array.from({ length: 100 }, (_, i) =>
    filing(i + start, String(i + start).padStart(11, '0') + '='),
  )
}

test('finishes a short final page and keeps the Louisiana day across UTC midnight', async () => {
  const last = {
    ...filing(101, 'Z82OO5WXTAs=', 'Response about December 7, 2026.pdf'),
    DateFiled: '/Date(1797487199999)/',
  }
  portalReplies(
    page([evest]),
    page(hundred(1), 101),
    page([last], 101),
    page([]),
  )
  const { documents, incomplete } = await discoverListing(current, 0, asOf)
  expect(incomplete).toBe(false)
  expect(documents).toHaveLength(101)
  expect(documents[100].publishedDate).toBe('2026-12-16')
})

test('flags a moving inventory and a failed order search independently', async () => {
  const report = vi.fn()
  portalReplies(
    page([evest]),
    page(hundred(1), 101),
    page([filing(101, 'Z82OO5WXTAs=')], 102),
    new Response('unavailable', { status: 503 }),
  )
  const documents = await current.discover!(current, new Date(asOf), report)
  expect(documents).toHaveLength(101)
  expect(report).toHaveBeenCalledWith(
    expect.stringContaining('changed during paging'),
  )
  expect(report).toHaveBeenCalledWith(expect.stringContaining('order index'))
})

test('does not count repeated pages as a complete check', async () => {
  const duplicate = hundred(1)
  portalReplies(
    page([evest]),
    page(duplicate, 200),
    page(duplicate, 200),
    page([]),
  )
  const { documents, incomplete } = await discoverListing(current, 0, asOf)
  expect(incomplete).toBe(true)
  expect(documents).toHaveLength(100)
})

test('reads past page one and reports a later failure without losing earlier documents', async () => {
  const mock = portalReplies(
    page([evest]),
    page(hundred(1), 201),
    page(hundred(101), 201),
    new Response('unavailable', { status: 503 }),
    page([]),
  )
  const { documents, incomplete } = await discoverListing(current, 0, asOf)
  expect(incomplete).toBe(true)
  expect(documents).toHaveLength(200)
  expect(
    mock.mock.calls
      .slice(1, 4)
      .map(([, init]) => new URLSearchParams(String(init.body)).get('page')),
  ).toEqual(['1', '2', '3'])
})

test.each([346, 363])(
  'completes a docket with %i distinct documents across four pages',
  async (total) => {
    portalReplies(
      page([evest]),
      page(hundred(1), total),
      page(hundred(101), total),
      page(hundred(201), total),
      page(hundred(301).slice(0, total - 300), total),
      page([]),
    )
    const result = await discoverListing(current, 0, asOf)
    expect(result.incomplete).toBe(false)
    expect(result.documents).toHaveLength(total)
  },
)

test('stops at the page and attachment limits and marks partial results', async () => {
  const mock = portalReplies(
    page([evest]),
    ...[1, 101, 201, 301, 401].map((start) => page(hundred(start), 501)),
    page([]),
  )
  const first = await discoverListing(current, 0, asOf)
  expect(first.incomplete).toBe(true)
  expect(first.documents).toHaveLength(500)
  expect(mock).toHaveBeenCalledTimes(7)
  const Files = Array.from({ length: 501 }, (_, i) => ({
    FileName: 'Exhibit.pdf',
    FileId: String(i).padStart(11, '0') + '=',
  }))
  portalReplies(
    page([evest]),
    page([{ ...filing(99, 'unused'), Files }]),
    page([]),
  )
  const second = await discoverListing(current, 0, asOf)
  expect(second.incomplete).toBe(true)
  expect(second.documents).toHaveLength(500)
})

test('flags an unmatched order, keeps its official synopsis and rejects an unrelated order', async () => {
  portalReplies(
    page([evest]),
    page([filing(183122, 'PU53+YI6BIY=')]),
    page([
      { OrderId: 200001, OrderDate: '/Date(1797487200000)/', Dockets: [evest] },
      { OrderId: 176967, Dockets: [laidley] },
    ]),
  )
  const { documents, incomplete } = await discoverListing(current, 0, asOf)
  expect(incomplete).toBe(true)
  expect(documents).toHaveLength(2)
  expect(documents[1]).toMatchObject({
    recordKind: 'other',
    url: portal + '/DocumentDetails?documentId=200001',
    publishedDate: asOf,
  })
})

test('rejects a bot check, an oversized grid and a redirect off the exact portal host', async () => {
  const mock = portalReplies(
    new Response('Additional Verification Required'),
    new Response('{}', { headers: { 'Content-Length': '1048577' } }),
    new Response(null, {
      status: 302,
      headers: {
        Location: 'https://lpscpubvalence.lpsc.louisiana.gov.example.org/grid',
      },
    }),
  )
  await expect(discoverListing(current, 0, asOf)).rejects.toThrow('bot check')
  await expect(discoverListing(current, 0, asOf)).rejects.toThrow(
    'download limit',
  )
  await expect(discoverListing(current, 0, asOf)).rejects.toThrow(
    'allowed hosts',
  )
  expect(mock).toHaveBeenCalledTimes(3)
})
