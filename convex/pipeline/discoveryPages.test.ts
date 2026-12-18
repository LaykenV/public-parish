import { afterEach, describe, expect, test, vi } from 'vitest'

import { listDocuments } from '../sources/adapters'
import { sourceConfig } from '../sources/registry'
import { discoverListing } from './discovery'
import { authority, selectForBackfill } from './policy'

const asOf = '2026-12-17'
const now = new Date(asOf + 'T12:00:00Z')

function replies(...pages: unknown[]) {
  const request = vi.fn(async (_url: string, _init: RequestInit) => {
    const reply = pages.shift()
    if (reply === undefined) throw new Error('Unexpected request')
    if (reply instanceof Error) throw reply
    return reply instanceof Response ? reply : Response.json(reply)
  })
  vi.stubGlobal('fetch', request)
  return request
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const ascension = sourceConfig('ascension-parish')!
const orleans = sourceConfig('orleans-parish')!
const lafayette = sourceConfig('lafayette-parish')!

function event(id: number) {
  return {
    id,
    eventName: 'Regular Council Meeting',
    startDateTime: '2026-12-10T18:00:00Z',
    publishedFiles: [
      {
        fileId: 1000 + id,
        type: 'Agenda',
        name: 'Council Agenda',
        publishOn: '2026-12-09T10:55:14Z',
      },
    ],
  }
}

describe('private event pages', () => {
  test('preserves a migrated file’s event label without crossing into another body’s category', async () => {
    const tangipahoa = sourceConfig('tangipahoa-parish')!
    const migrated = {
      ...event(617),
      eventName: '2026-10-26 TP Council',
      startDateTime: '2026-10-26T17:00:00Z',
      publishedFiles: [
        {
          fileId: 1104,
          type: 'Minutes',
          name: 'MEET-Minutes-d3dbeeb59a5749c39fc1017516669d79',
          publishOn: '2026-11-11T09:25:41Z',
        },
      ],
    }
    const value = [
      migrated,
      {
        ...event(618),
        eventName: '2026-10-26 TP Rural Fire No. 2',
        categoryName: 'Regular Fire Protection District',
      },
    ]
    replies({ value }, { value })
    const result = await discoverListing(tangipahoa, 0, asOf)
    expect(result.documents).toMatchObject([
      {
        title: '2026-10-26 TP Council Minutes',
        meetingDay: '2026-10-26',
        postedDay: '2026-11-11',
        recordKind: 'minutes',
        officialId: expect.stringContaining('civicclerk:617:minutes:meet-'),
      },
    ])
    expect(
      await listDocuments(tangipahoa, tangipahoa.listings[0], now),
    ).toMatchObject([{ title: expect.stringContaining('MEET-Minutes-') }])
  })

  test('keeps valid CivicClerk files when an event or file is malformed', async () => {
    replies({
      value: [
        null,
        event(2),
        { ...event(3), publishedFiles: {} },
        { ...event(4), publishedFiles: [null, { fileId: -1 }] },
      ],
    })
    const result = await discoverListing(ascension, 0, asOf)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toHaveLength(1)
  })

  test('follows a short CivicClerk page with a cursor and honors a full window split across two pages', async () => {
    const endpoint = 'https://ascensionparishla.api.civicclerk.com/v1/Events'
    const cursor =
      '?$top=15&$skiptoken=startDateTime-2026-11-05T18%3A00%3A00Z,id-1835'
    const first = {
      value: Array.from({ length: 15 }, (_, i) => event(i + 1)),
      '@odata.nextLink': endpoint + cursor,
    }
    const second = {
      value: Array.from({ length: 15 }, (_, i) => event(i + 16)),
    }
    const last = {
      value: [
        { ...event(31), publishedFiles: [{ fileId: 1031, type: 'Minutes' }] },
      ],
    }
    const request = replies(first, second, last, first)
    const result = await discoverListing(ascension, 0, asOf)
    expect(result.incomplete).toBe(false)
    expect(result.documents).toHaveLength(31)
    expect(result.documents[0]).toMatchObject({
      postedDay: '2026-12-09',
      meetingDay: '2026-12-10',
      recordKind: 'agenda',
    })
    expect(result.documents[30]).toMatchObject({
      meetingDay: '2026-12-10',
      recordKind: 'minutes',
    })
    expect(result.documents[30]).not.toHaveProperty('postedDay')
    expect(request.mock.calls[1][0]).toEqual(endpoint + cursor)
    expect(new URL(request.mock.calls[2][0]).searchParams.get('$skip')).toBe(
      '30',
    )
    const live = await listDocuments(ascension, ascension.listings[0], now)
    expect(live).toHaveLength(15)
    expect(live[0]).not.toHaveProperty('meetingDay')
    expect(request).toHaveBeenCalledTimes(4)
    for (const [, init] of request.mock.calls) {
      expect(init.redirect).toBe('manual')
      expect(init.signal).toBeDefined()
    }
  })

  test.each([
    'https://example.org/v1/Events?$skiptoken=secret',
    'https://ascensionparishla.portal.civicclerk.com/v1/Events?$skiptoken=1',
    'https://user@ascensionparishla.api.civicclerk.com/v1/Events?$skiptoken=1',
    '/v1/OtherEndpoint',
  ])(
    'keeps a valid page but refuses changes to the cursor endpoint (%s)',
    async (next) => {
      const request = replies({ value: [event(1)], '@odata.nextLink': next })
      const result = await discoverListing(ascension, 0, asOf)
      expect(request).toHaveBeenCalledTimes(1)
      expect(result.incomplete).toBe(true)
      expect(result.documents).toHaveLength(1)
    },
  )

  test('rejects a disallowed redirect from a valid continuation and reports the check as partial', async () => {
    const request = replies(
      { value: [event(1)], '@odata.nextLink': '?$skiptoken=2' },
      new Response('', {
        status: 302,
        headers: { location: 'https://example.org/not-allowed' },
      }),
    )
    const result = await discoverListing(ascension, 0, asOf)
    expect(request).toHaveBeenCalledTimes(2)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toHaveLength(1)
  })

  test('does not treat valid-looking partial HTTP responses as complete pages', async () => {
    replies(
      { value: [event(1)], '@odata.nextLink': '?$skiptoken=2' },
      Response.json({ value: [event(2)] }, { status: 206 }),
    )
    const result = await discoverListing(ascension, 0, asOf)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toHaveLength(1)
  })

  test('stops on a repeated cursor and caps distinct cursors even when pages never end', async () => {
    const page = (id: number, token = id) => ({
      value: [event(id)],
      '@odata.nextLink': '?$skiptoken=' + token,
    })
    const loop = replies(page(1), page(2, 1))
    const cycled = await discoverListing(ascension, 0, asOf)
    expect(loop).toHaveBeenCalledTimes(2)
    expect(cycled.incomplete).toBe(true)
    expect(cycled.documents).toHaveLength(2)
    const endless = replies(
      ...Array.from({ length: 17 }, (_, i) => page(i + 1)),
    )
    const limited = await discoverListing(ascension, 0, asOf)
    expect(endless).toHaveBeenCalledTimes(16)
    expect(limited.incomplete).toBe(true)
    expect(limited.documents).toHaveLength(16)
  })

  test('keeps the first Legistar page after a malformed second page. UTC revisions use Chicago days', async () => {
    const agenda = {
      EventBodyName: 'City Council',
      EventId: 1051,
      EventDate: '2026-12-01T00:00:00',
      EventAgendaLastPublishedUTC: '2026-11-26T04:02:21.06',
      EventAgendaFile:
        'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_A.pdf',
      EventMinutesFile:
        'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M.pdf',
    }
    const first = [
      agenda,
      ...Array.from({ length: 39 }, (_, i) => ({
        EventId: i + 1,
        EventBodyName: 'Other',
      })),
    ]
    const request = replies(first, { message: 'maintenance' })
    const result = await discoverListing(orleans, 0, asOf)
    expect(result.incomplete).toBe(true)
    expect(new URL(request.mock.calls[1][0]).searchParams.get('$skip')).toBe(
      '40',
    )
    expect(result.documents).toMatchObject([
      {
        recordKind: 'agenda',
        meetingDay: '2026-12-01',
        revisedDay: '2026-11-25',
        officialId: 'legistar:1051',
      },
      {
        recordKind: 'minutes',
        meetingDay: '2026-12-01',
        officialId: 'legistar:1051',
      },
    ])
    expect(result.documents[0]).not.toHaveProperty('postedDay')
    expect(result.documents[1]).not.toHaveProperty('revisedDay')
  })

  test('retains the matched result after a full page of nonmatching Legistar events', async () => {
    const page = Array.from({ length: 40 }, (_, i) => ({
      EventId: i + 1,
      EventBodyName: 'Other',
    }))
    replies(page, [
      {
        EventId: 41,
        EventBodyName: 'City Council',
        EventDate: asOf,
        EventAgendaFile: 'https://cityofno.legistar1.com/a.pdf',
      },
    ])
    const result = await discoverListing(orleans, 0, asOf)
    expect(result.incomplete).toBe(false)
    expect(result.documents).toMatchObject([{ officialId: 'legistar:41' }])
  })

  test('stops an endpoint that ignores $skip and repeats the first page', async () => {
    const first = Array.from({ length: 40 }, (_, i) => ({
      EventId: i + 1,
      EventBodyName: 'City Council',
      EventDate: asOf,
      EventAgendaFile: 'https://cityofno.legistar1.com/' + (i + 1) + '.pdf',
    }))
    const request = replies(first, first)
    const result = await discoverListing(orleans, 0, asOf)
    expect(request).toHaveBeenCalledTimes(2)
    expect(result.documents).toHaveLength(40)
    expect(result.incomplete).toBe(true)
  })

  test('caps total paging time and keeps earlier records', async () => {
    let time = now.getTime()
    vi.spyOn(Date, 'now').mockImplementation(() => time)
    const request = vi.fn(async () => {
      time += 91_000
      return Response.json({
        value: [event(1)],
        '@odata.nextLink': '?$skiptoken=2',
      })
    })
    vi.stubGlobal('fetch', request)
    const result = await discoverListing(ascension, 0, asOf)
    expect(request).toHaveBeenCalledTimes(1)
    expect(result.documents).toHaveLength(1)
    expect(result.incomplete).toBe(true)
  })

  test('keeps a successful Diligent meeting when the next document list fails', async () => {
    const bossier = sourceConfig('bossier-school-board')!
    const request = replies(
      [
        { Id: 568, Name: 'School Board', MeetingDate: '2026-12-10' },
        { Id: 550, Name: 'School Board', MeetingDate: '2026-11-10' },
      ],
      [
        {
          Id: 16638,
          MeetingId: 568,
          Name: 'Bossier School Board - Minutes - Pdf',
        },
      ],
      new Response('unavailable', { status: 503 }),
    )
    const result = await discoverListing(bossier, 0, asOf)
    expect(request).toHaveBeenCalledTimes(3)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toMatchObject([
      { meetingDay: '2026-12-10', recordKind: 'minutes' },
    ])
    expect(result.documents[0]).not.toHaveProperty('postedDay')
  })

  test('will not assign Diligent minutes to the wrong meeting', async () => {
    replies(
      [{ Id: 568, Name: 'School Board', MeetingDate: '2026-12-10' }],
      [
        {
          Id: 16638,
          MeetingId: 567,
          Name: 'Bossier School Board - Minutes - Pdf',
        },
        {
          Id: 16639,
          MeetingId: 568,
          Name: 'Bossier School Board - Agenda - Pdf',
        },
      ],
    )
    const result = await discoverListing(
      sourceConfig('bossier-school-board')!,
      0,
      asOf,
    )
    expect(result.incomplete).toBe(true)
    expect(result.documents).toMatchObject([
      { recordKind: 'agenda', meetingDay: '2026-12-10' },
    ])
  })

  test('keeps valid Diligent meetings when another row has no usable ID', async () => {
    const request = replies(
      [
        null,
        { Id: -99 },
        { Id: 568, Name: 'School Board', MeetingDate: '2026-12-10' },
      ],
      [{ Id: 16639, MeetingId: 568, Name: 'School Board - Agenda - Pdf' }],
    )
    const result = await discoverListing(
      sourceConfig('bossier-school-board')!,
      0,
      asOf,
    )
    expect(request).toHaveBeenCalledTimes(2)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toMatchObject([
      { recordKind: 'agenda', meetingDay: '2026-12-10' },
    ])
  })

  test('limits listing downloads before parsing an oversized response', async () => {
    replies(
      new Response('[]', {
        headers: { 'Content-Length': String(5 * 1024 * 1024) },
      }),
    )
    await expect(discoverListing(orleans, 0, asOf)).rejects.toThrow(
      /download limit/,
    )
  })

  test('fails a missing first page and a listing that no longer exists', async () => {
    const request = replies(new Response('maintenance', { status: 503 }))
    await expect(discoverListing(orleans, 0, asOf)).rejects.toThrow('503')
    await expect(discoverListing(orleans, 1, asOf)).rejects.toThrow(
      'no longer exists',
    )
    await expect(discoverListing(orleans, -1, asOf)).rejects.toThrow(
      'no longer exists',
    )
    await expect(discoverListing(orleans, 0, '2026-02-30')).rejects.toThrow(
      'Invalid reference day',
    )
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('Lafayette OnBase archive', () => {
  const item = {
    ID: '2611992',
    Name: 'Agenda Item No. A04 - PR-012-2026 for Council Meeting of 12/22/2026',
  }
  const keywords = (dates: string[]) => ({
    Data: [{ ID: '102', Dataset: dates }],
  })

  test('keeps both full councils, special minutes and numbered attachments distinct', async () => {
    const files = [
      'PC Minutes for Council Meeting of 12/8/2026',
      'CC Special Minutes for Council Meeting of 12/8/2026',
      'Agenda Item No. 01 - PC Agendas for Council Meeting of 12/8/2026',
      'Agenda Item No. 02 - CC Agendas for Council Meeting of 12/8/2026',
      'LPPA Minutes for Council Meeting of 12/8/2026',
      'Presentation on CC Minutes for Council Meeting of 12/8/2026',
      'Agenda Item No. A04 - CR-012-2026 for Council Meeting of 12/8/2026',
    ]
    const records = {
      Data: files.map((Name, i) => ({ Name, ID: String(12345 + i) })),
    }
    replies(keywords(['12/8/2026']), records)
    const { documents, incomplete } = await discoverListing(lafayette, 0, asOf)
    expect(incomplete).toBe(false)
    expect(
      documents.map((doc) => [
        authority(lafayette.slug, 'lafayette-parish:0', doc),
        doc.recordKind,
      ]),
    ).toEqual([
      ['lafayette-parish-council', 'minutes'],
      ['lafayette-city', 'minutes'],
      ['lafayette-parish-council', 'agenda'],
      ['lafayette-city', 'agenda'],
      ['lafayette-city', 'agenda'],
    ])
    expect(
      documents.every((d) => d.meetingDay === '2026-12-08' && !d.postedDay),
    ).toBe(true)
    replies(keywords(['12/8/2026']), records)
    expect(
      await listDocuments(lafayette, lafayette.listings[0], now),
    ).toHaveLength(1)
  })
  test('an OnBase meeting date must agree with the caption', async () => {
    replies(keywords(['12/8/2026']), {
      Data: [
        { ID: '1123', Name: 'CC Minutes for Council Meeting of 12/1/2026' },
      ],
    })
    expect(await discoverListing(lafayette, 0, asOf)).toEqual({
      documents: [],
      incomplete: true,
    })
  })

  test('finds future items, ignores empty placeholders, deduplicates dates and includes both endpoints', async () => {
    const dates = [
      '2/16/2027',
      '2/15/2027',
      '1/5/2027',
      '12/22/2026',
      '12/22/2026',
      '10/12/2026',
      '10/11/2026',
    ]
    const request = replies(
      {
        Data: [{ ID: '103', Dataset: ['12/21/2026'] }, ...keywords(dates).Data],
      },
      { Data: [item, { ID: '115', Name: 'CC Presentations' }] },
      { Data: [] },
      { Data: [] },
      { Data: [] },
    )
    const result = await discoverListing(lafayette, 0, asOf)
    expect(result.incomplete).toBe(false)
    expect(result.documents).toMatchObject([
      {
        officialId: 'onbase:2611992',
        meetingDay: '2026-12-22',
        recordKind: 'agenda',
      },
    ])
    expect(result.documents[0]).not.toHaveProperty('postedDay')
    expect(selectForBackfill(result.documents[0], asOf)).toBe('upcoming')
    expect(
      request.mock.calls.slice(1).map(([, init]) => {
        const query = JSON.parse(String(init.body)) as {
          Keywords: { ID: string; Value: string }[]
        }
        expect(query.Keywords[0].ID).toBe('102')
        return query.Keywords[0].Value
      }),
    ).toEqual(['12/22/2026', '1/5/2027', '2/15/2027', '10/12/2026'])
  })

  test('keeps available items and reports a timed-out date without retrying it', async () => {
    const request = replies(
      keywords(['12/22/2026', '12/8/2026']),
      { Data: [item] },
      new DOMException('timed out', 'TimeoutError'),
    )
    const problems: string[] = []
    const result = await discoverListing(lafayette, 0, asOf, (m) =>
      problems.push(m),
    )
    expect(request).toHaveBeenCalledTimes(3)
    expect(result.incomplete).toBe(true)
    expect(problems.join(' ')).toContain('12/8/2026')
    expect(result.documents).toHaveLength(1)
  })

  test.each([
    { Data: [item], Truncated: true },
    { Data: [item, null] },
    { Data: Array(100).fill(item) },
  ])(
    'flags a truncated or malformed result while retaining valid items',
    async (payload) => {
      replies(keywords(['12/22/2026']), payload)
      const result = await discoverListing(lafayette, 0, asOf)
      expect(result.incomplete).toBe(true)
      expect(result.documents).toHaveLength(1)
    },
  )

  test('reports malformed and missing dates. Failed lookups cannot erase a later valid meeting', async () => {
    const request = replies(
      keywords(['2/30/2027', '12/22/2026', '12/18/2026']),
      {},
      { Data: [item] },
    )
    const result = await discoverListing(lafayette, 0, asOf)
    expect(request).toHaveBeenCalledTimes(3)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toMatchObject([{ meetingDay: '2026-12-22' }])
  })

  test('a date cap cannot leave the nearest upcoming meeting behind distant placeholders', async () => {
    const dates = Array.from({ length: 25 }, (_, i) => 25 - i + '/2027').map(
      (s) => '1/' + s,
    )
    const request = replies(
      keywords([...dates, '12/22/2026']),
      { Data: [item] },
      ...Array.from({ length: 23 }, () => ({ Data: [] })),
    )
    const result = await discoverListing(lafayette, 0, asOf)
    expect(request).toHaveBeenCalledTimes(25)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toMatchObject([{ meetingDay: '2026-12-22' }])
  })

  test('the public run still reads only its two most recent past dates', async () => {
    const request = replies(
      keywords(['12/22/2026', '12/8/2026', '11/24/2026', '11/10/2026']),
      { Data: [{ ID: '2', Name: 'CO-072-2026' }] },
      { Data: [{ ID: '1', Name: 'CO-071-2026' }] },
    )
    const result = await listDocuments(lafayette, lafayette.listings[0], now)
    expect(request).toHaveBeenCalledTimes(3)
    expect(result.map((d) => d.publishedDate)).toEqual([
      '2026-12-08',
      '2026-11-24',
    ])
    expect(result[0]).not.toHaveProperty('meetingDay')
    expect(result[0]).not.toHaveProperty('officialId')
  })
})
