import { afterEach, expect, test, vi } from 'vitest'
import { SOURCES } from '../../sources/registry'
import { discoverListing } from '../discovery'
import { officialKey } from '../policy'
import { bodies, sources } from './diligent'
import { meetingOutput } from './diligentHtml'

const board = sources[0]
const origin = new URL(board.rootUrl).origin
const asOf = '2026-12-17'
const earlier = '2026-11-20'
const service = '/Services/MeetingsService.svc/meetings'
const calendar = service + '?from=2026-10-12&to=2027-02-15'
const guid = 'a1234567-2222-3333-4444-555555555555'
const exhibit = 'b1234567-2222-3333-4444-555555555555'

function meeting(Id: number, MeetingDate = asOf) {
  return { Id, Published: true, MeetingDate, MeetingTypeName: 'School Board' }
}

function file(Id: number, MeetingId: number, kind = 'Agenda', format = 'Html') {
  return { Id, MeetingId, Name: 'Regular - ' + kind + ' - ' + format }
}

function page(
  documentId: number,
  meetingId: number,
  kind = 'Agenda',
  links = '',
) {
  return `<html><head><title>Regular - ${kind} - Html</title></head>
    <body><div class="document-meeting-output"><h1>${kind}</h1>${links}</div>
    <script>CivicWeb.Documents.MeetingOutputPage.load(${JSON.stringify({
      meetingId,
      documentId,
      localization: { show: 'Show' },
    })});</script></body></html>`
}

function portal(routes: Record<string, unknown>) {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    const target = new URL(url)
    const data = routes[target.pathname + target.search]
    if (target.origin !== origin || data === undefined)
      throw new Error('Unexpected request.')
    if (data instanceof Response) return data
    return typeof data === 'string' ? new Response(data) : Response.json(data)
  })
  return requests
}

afterEach(() => vi.unstubAllGlobals())

test('keeps the five board channels private and limits each to its own portal', () => {
  expect(sources).toHaveLength(5)
  expect(new Set(sources.map((s) => s.slug)).size).toBe(5)
  for (const source of sources) {
    expect(SOURCES.some((s) => s.slug === source.slug)).toBe(false)
    expect(source).toMatchObject({
      listings: [],
      firecrawl: 'never',
      category: 'school_board',
      allowedHosts: [new URL(source.rootUrl).hostname],
    })
    expect(
      bodies.find((b) => b.parish === source.jurisdictionSlug),
    ).toMatchObject({
      kind: 'school',
      sourceSlugs: [source.slug],
      channels: ['agenda', 'minutes', 'attachment'],
      officialUrl: source.rootUrl,
    })
  }
})

test('keeps an earlier PDF and all web versions but reads a linked copy of the prior minutes only once', async () => {
  const link = '/document/' + guid
  const attachment = '/document/' + exhibit
  const requests = portal({
    [calendar]: [
      meeting(1, earlier),
      meeting(2),
      meeting(2),
      { ...meeting(3), Published: false },
      meeting(4, '2026-10-11'),
    ],
    [service + '/2/documents']: [
      file(24, 2, 'Agenda', 'Pdf'),
      file(22, 2),
      file(21, 2, 'AGENDA', 'PDF'),
      file(23, 2),
    ],
    [service + '/1/documents']: [
      file(10, 1, 'Minutes'),
      file(11, 1, 'Minutes'),
      file(12, 1, 'Minutes', 'Pdf'),
    ],
    '/document/22': page(
      22,
      2,
      'Agenda',
      `<a href="${attachment}">Tab.pdf</a>`,
    ),
    '/document/23': page(
      23,
      2,
      'Agenda',
      `
      <a href="${link}">Regular - Nov 20 2026 - Minutes - Html</a>
      <a href="${attachment}">Tab.pdf</a>
      <a href="/document/24">Agenda packet</a>
      <a href="/document/23/print.docx?handle=${'F'.repeat(32)}">Print</a>`,
    ),
    [link]: page(10, 1, 'Minutes', `<a href="${attachment}">Tab.pdf</a>`),
    '/document/11': page(11, 1, 'Minutes'),
  })
  const { documents, incomplete } = await discoverListing(board, 0, asOf)
  expect(incomplete).toBe(false)
  expect(documents.map((d) => d.url).sort()).toEqual(
    [
      '/document/21',
      '/document/22',
      '/document/23',
      link,
      '/document/11',
      attachment,
    ]
      .map((path) => origin + path)
      .sort(),
  )
  expect(new Set(documents.map((d) => officialKey(d, board.slug))).size).toBe(6)
  expect(documents.find((d) => d.url === origin + link)).toMatchObject({
    recordKind: 'minutes',
    meetingDay: earlier,
    officialId: 'diligent:1:10',
  })
  expect(documents.find((d) => d.url === origin + attachment)).toMatchObject({
    recordKind: 'other',
    meetingDay: asOf,
    title: 'Tab.pdf',
    officialId: 'diligent:attachment:' + exhibit,
  })
  expect(documents.every((d) => !d.postedDay && !d.revisedDay)).toBe(true)
  expect(requests).toHaveLength(7)
  expect(requests).not.toContain(origin + '/document/10')
  expect(requests).not.toContain(origin + attachment)
})

test('picks up a committee PDF left out of the board feed without duplicating a regular packet', async () => {
  portal({
    [calendar]: [
      meeting(1),
      { ...meeting(2), MeetingTypeName: 'Committee: Transportation' },
    ],
    [service + '/1/documents']: [file(10, 1, 'Minutes', 'Pdf')],
    [service + '/2/documents']: [file(20, 2, 'Minutes', 'Pdf')],
  })
  const { documents, incomplete } = await discoverListing(board, 0, asOf)
  expect(incomplete).toBe(false)
  expect(documents).toMatchObject([
    { url: origin + '/document/20', recordKind: 'minutes' },
  ])
})

test('finds minutes referenced only from a later agenda and preserves two exhibits with the same label', async () => {
  const requests = portal({
    [calendar]: [meeting(2), meeting(1, earlier)],
    [service + '/2/documents']: [file(20, 2)],
    [service + '/1/documents']: [file(9, 1, 'Agenda', 'Pdf')],
    '/document/20': page(
      20,
      2,
      'Agenda',
      `
      <a href="/document/${guid}">Regular Meeting - Nov 20 2026 - Minutes</a>
      <a href="/document/81">Amendment.pdf</a><a href="/document/82">Amendment.pdf</a>
      <a href="/document/83">Minutes of Board Meetings.pdf</a>
      <a href="/document/84">November 20, 2026 Committee Minutes_Revised.pdf</a>`,
    ),
    ['/document/' + guid]: page(10, 1, 'Minutes'),
  })
  const { documents, incomplete } = await discoverListing(board, 0, asOf)
  expect(incomplete).toBe(false)
  expect(
    documents
      .filter((d) => d.recordKind === 'minutes')
      .map((d) => d.meetingDay),
  ).toEqual([earlier, earlier])
  expect(documents.filter((d) => d.title === 'Amendment.pdf')).toHaveLength(2)
  expect(documents.find((d) => d.url.endsWith('/83'))?.recordKind).toBe('other')
  expect(requests).toHaveLength(5)
})

test('skips wrong meeting IDs, mismatched linked dates, errors and bot checks without losing siblings', async () => {
  portal({
    [calendar]: [
      meeting(1, earlier),
      meeting(2),
      meeting(3),
      meeting(0),
      meeting(4, '2026-11-31'),
    ],
    [service + '/3/documents']: new Response('', { status: 503 }),
    [service + '/2/documents']: [
      file(19, 1),
      file(20, 2),
      file(21, 2),
      file(22, 2),
      file(23, 2),
      file(24, 2),
    ],
    [service + '/1/documents']: [file(11, 1, 'Minutes')],
    '/document/20': page(
      20,
      2,
      'Agenda',
      `<a href="/document/${guid}">Regular - Nov 19 2026 - Minutes</a>`,
    ),
    '/document/21': page(21, 1),
    '/document/22': page(23, 2),
    '/document/23': 'Additional Verification Required',
    '/document/24': new Response(page(24, 2), { status: 206 }),
    ['/document/' + guid]: page(11, 1, 'Minutes'),
    '/document/11': page(11, 1, 'Minutes'),
  })
  const problems: string[] = []
  const { documents, incomplete } = await discoverListing(board, 0, asOf, (m) =>
    problems.push(m),
  )
  expect(incomplete).toBe(true)
  expect(problems.length).toBeGreaterThanOrEqual(7)
  expect(documents.map((d) => d.officialId)).toEqual([
    'diligent:2:20',
    'diligent:1:11',
  ])
})

test('accepts only exact same-tenant document links, without executing scripts or treating stylesheets as files', () => {
  const host = new URL(origin).hostname
  const html = page(
    2,
    1,
    'Agenda',
    `
    <script>const fake='<a href="/document/4">Not a link</a>'</script>
    <a href="//${host}.example.org/document/5">Offsite</a>
    <a href="https://user@${host}/document/6">Credentials</a>
    <a href="https://${host}:8888/document/7">Port</a>
    <a href="/document/9/css?d=123">CSS</a><a href="/document/0">Invalid</a>
    <a href="/document/8?redirect=evil">Query</a>
    <a href="http://${host}/document/${guid.toUpperCase()}/#page=2"><span>Bid &amp; tab</span></a>
    <a href="/document/${guid}">Repeated link</a>
    <a href="/document/44/Caption%20Here.docx?handle=${'a'.repeat(32)}">Print</a>`,
  )
  expect(meetingOutput(html, origin).links).toEqual([
    { url: origin + '/document/' + guid, title: 'Bid & tab' },
    { url: origin + '/document/44', title: 'Print' },
  ])
  expect(() => meetingOutput('<title>Portal</title>', origin)).toThrow()
})

test('caps the calendar, page size and attachments and reports incomplete listings', async () => {
  const docs = Array.from(
    { length: 165 },
    (_, i) => `<a href="/document/${1000 + i}">Item ${i}</a>`,
  ).join('')
  const requests = portal({
    [calendar]: Array.from({ length: 21 }, (_, i) => meeting(i + 1)),
    ...Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [
        service + '/' + (i + 1) + '/documents',
        [file(100 + i, i + 1, 'Agenda', 'Pdf')],
      ]),
    ),
    [service + '/21/documents']: [file(31, 21), file(32, 21)],
    '/document/31': page(31, 21, 'Agenda', docs),
    '/document/32': new Response(page(32, 21), {
      headers: { 'content-length': '1048577' },
    }),
  })
  const problems: string[] = []
  const { documents, incomplete } = await discoverListing(board, 0, asOf, (m) =>
    problems.push(m),
  )
  expect(incomplete).toBe(true)
  expect(documents).toHaveLength(161)
  expect(requests).toHaveLength(23)
  expect(problems.join()).toMatch(
    /meeting limit.*could not read.*attachment limit/i,
  )
})

test('rejects conflicting calendar days and a redirect outside the tenant', async () => {
  const requests = portal({
    [calendar]: [meeting(1), meeting(1, earlier), meeting(1), meeting(2)],
    [service + '/2/documents']: [file(20, 2), file(21, 2), file(22, 2)],
    '/document/20': new Response(null, {
      status: 302,
      headers: { Location: 'https://unrelated.example.org/document/999' },
    }),
    '/document/21': page(21, 2).replace(
      'Regular - Agenda',
      'November 20, 2026 - Agenda',
    ),
    '/document/22': page(22, 2),
  })
  const { documents, incomplete } = await discoverListing(board, 0, asOf)
  expect(incomplete).toBe(true)
  expect(documents.map((d) => d.url)).toEqual([origin + '/document/22'])
  expect(requests.every((url) => url.startsWith(origin + '/'))).toBe(true)
  expect(requests).not.toContain(origin + service + '/1/documents')
})

test('bounds HTML reads and reports when a meeting publishes too many versions', async () => {
  const records = Array.from({ length: 42 }, (_, index) =>
    file(10 + index, index < 21 ? 1 : 2),
  )
  const requests = portal({
    [calendar]: [meeting(1), meeting(2)],
    [service + '/1/documents']: records.slice(0, 21),
    [service + '/2/documents']: records.slice(21),
    ...Object.fromEntries(
      records.map((r) => ['/document/' + r.Id, page(r.Id, r.MeetingId)]),
    ),
  })
  const problems: string[] = []
  const { documents, incomplete } = await discoverListing(board, 0, asOf, (m) =>
    problems.push(m),
  )
  expect(incomplete).toBe(true)
  expect(requests).toHaveLength(39)
  expect(documents).toHaveLength(36)
  expect(problems.join()).toMatch(/file limit.*HTML or time limit/i)
})
