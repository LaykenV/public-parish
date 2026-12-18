import { afterEach, expect, test, vi } from 'vitest'
import {
  createCoverageHarness,
  expectValidCoverageSources,
  stubFetch,
  TEST_DAY as day,
} from '../../../evals/coverageTestHelpers'
import { sources } from './west'

const { source: config, list } = createCoverageHarness(sources, day)
const answer = stubFetch
afterEach(() => vi.unstubAllGlobals())

test('uses bounded west sources with distinct slugs on approved hosts', () => {
  expectValidCoverageSources(sources, [
    'lafayette-parish',
    'calcasieu-parish',
    'vermilion-parish',
  ])
})

test('keeps board and committee Diligent documents separate and retains both agenda and minutes', async () => {
  const meeting = (Id: number, MeetingTypeName: string) => ({
    Id,
    MeetingTypeName,
    MeetingDate: '2026-11-18T18:00:00',
    Published: true,
  })
  answer((url) => {
    if (url.includes('meetings?'))
      return JSON.stringify([
        meeting(1, 'Vermilion Parish School Board Regular Meeting'),
        meeting(2, 'Vermilion Parish School Board Special Meeting'),
        meeting(3, 'Insurance Committee Meeting'),
        { ...meeting(4, 'Insurance Committee Meeting'), Published: false },
      ])
    const id = Number(/meetings\/(\d+)\/documents/.exec(url)?.[1])
    return JSON.stringify([
      { Id: id * 10, MeetingId: id, Name: 'Meeting - Agenda - Pdf' },
      { Id: id * 10 + 1, MeetingId: id, Name: 'Meeting - Minutes - Pdf' },
      { Id: id * 10 + 2, MeetingId: id, Name: 'Meeting - Minutes - Html' },
    ])
  })
  const regular = await list('vermilion-school-board')
  expect(regular.documents.map((d) => new URL(d.url).pathname).sort()).toEqual([
    '/document/10',
    '/document/11',
    '/document/20',
    '/document/21',
  ])
  const committees = await list('vermilion-school-committees')
  expect(committees.documents.map((d) => d.recordKind).sort()).toEqual([
    'agenda',
    'minutes',
  ])
  expect(committees.documents.every((d) => d.url.includes('/document/3'))).toBe(
    true,
  )
})

const schoolPrefix =
  'https://resources.finalsite.net/images/v1796400490/cpsborg/'
function folder(id: string, term: string, kind: string) {
  return `<button data-collection-name="${term} ${kind}" data-resource-collection-id="${id}"></button>`
}

test('uses the right Finalsite school year and rejects other tenants, blocked folders and mismatched resource collections', async () => {
  const fetch = answer((url) => {
    if (url.endsWith('/boardmeetingagendas'))
      return (
        folder('7', '2027-2028', 'Agendas') +
        folder('22', '2026-2027', 'Agendas')
      )
    if (url.endsWith('/boardmeetingminutes'))
      return folder('24', '2026-2027', 'Minutes')
    if (url.endsWith('resource_collection=24'))
      return '<button data-resource-collection-id="23"></button>'
    if (url.endsWith('resource_collection=22'))
      return `<div data-resource-collection-id="22">
      <a href="${schoolPrefix}1/Agenda.pdf">2026-12-08 Agenda</a>
      <a href="https://resources.finalsite.net/images/v1/other/1/Board.pdf">Wrong school</a>
      <a href="https://outside.invalid/1/Agenda.pdf">Wrong host</a></div>`
    return new Response('Access blocked', { status: 403 })
  })
  const result = await list('calcasieu-school-board')
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(1)
  expect(result.documents[0]).toMatchObject({
    meetingDay: '2026-12-08',
    recordKind: 'agenda',
    url: schoolPrefix + '1/Agenda.pdf',
  })
  expect(fetch).toHaveBeenCalledTimes(4)
})

test('bounds the last known Finalsite fallback to the verified school year and surfaces failures', async () => {
  const fetch = answer((url) => {
    if (!url.includes('/fs/elements/')) return new Response('', { status: 403 })
    const id = new URL(url).searchParams.get('resource_collection')
    return `<div data-resource-collection-id="${id}"><a href="${schoolPrefix}x/${id}.pdf">2026-12-08</a></div>`
  })
  const result = await list('calcasieu-school-board')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.recordKind)).toEqual([
    'agenda',
    'minutes',
  ])
  expect(fetch).toHaveBeenCalledTimes(6)
  fetch.mockClear()
  expect(
    (await list('calcasieu-school-board', 0, '2027-07-02')).documents,
  ).toHaveLength(0)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('does not rediscover existing jury clip agendas or mix planning, committees and jury records', async () => {
  const row = (
    name: string,
    view: number,
    n: number,
  ) => `<tr class="listingRow">
    <td>Meeting, ${name}</td><td>12 / 15 / 2026</td>
    <td><a href="AgendaViewer.php?view_id=${view}&amp;clip_id=${n}">Agenda</a>
    <a href="https://d3n9y02raazwpg.cloudfront.net/calcasieuparishla/packet-${n}.pdf">Agenda Packet</a></td></tr>`
  answer(
    () =>
      row('Calcasieu Parish Police Jury', 3, 716) +
      row('Calcasieu Parish Planning and Zoning Board', 2, 717) +
      row('Calcasieu Parish Police Jury Finance Committee', 3, 780),
  )
  const jury = await list('calcasieu-jury-packets')
  expect(jury.documents.map((d) => d.url)).toEqual([
    'https://d3n9y02raazwpg.cloudfront.net/calcasieuparishla/packet-716.pdf',
  ])
  const planning = await list('calcasieu-planning')
  expect(planning.documents).toHaveLength(2)
  expect(
    planning.documents.every(
      (d) => d.url.includes('717') && d.meetingDay === '2026-12-15',
    ),
  ).toBe(true)
})

test('binds the new state board folder and the legacy numeric prefix to the same authority', async () => {
  const path = '/Files/Entity/E62FE234-D7A6-4152-B226-247A1D6ECBAA/Notice'
  const old =
    'https://wwwcfprd.doa.louisiana.gov/boardsandcommissions/MeetingMinutes/'
  const fetch = answer((url) => {
    const paths = url.endsWith('Notices_JSON')
      ? [
          path + '/agenda.pdf',
          path + '/../other/notice.pdf',
          '/Files/Entity/wrong/Notice/file.pdf',
        ]
      : [
          old + '134_8.4.26.pdf',
          old + '1340_port.pdf',
          'https://example.com/m.pdf',
        ]
    return JSON.stringify(
      JSON.stringify(paths.map((fpath) => ({ date: '2026-11-03', fpath }))),
    )
  })
  const out = await list('calcasieu-west-port')
  expect(
    fetch.mock.calls.every(
      ([, init]) => init.method === 'POST' && init.body === 'id=88',
    ),
  ).toBe(true)
  expect(out.incomplete).toBe(true)
  expect(out.documents.map((d) => d.recordKind)).toEqual(['agenda', 'minutes'])
  expect(out.documents[1].url).toBe(old + '134_8.4.26.pdf')
})

test('separates dated minutes, undated minutes and the current zoning agenda on a shared calendar', async () => {
  const parent =
    '/default/Detail/2026-12-21-1730-City-Zoning-Commission-Public-Meeting'
  const other = parent.replace('City-Zoning', 'City-Planning')
  const file = (id: string, title: string, root = parent) =>
    `<a href="${root}/00000000-0000-0000-0000-00000000000${id}">${title}</a>`
  const fetch = answer((url) =>
    url.includes('StartDate=')
      ? `<a href="${parent}">Zoning</a><a href="${other}">Planning</a>`
      : file('1', 'Minutes_11_16_2026.pdf') +
        file('2', 'Minutes') +
        file('3', 'Agenda') +
        file('4', 'Agenda', other) +
        file('5', 'Annual schedule'),
  )
  const out = await list('lafayette-city-zoning')
  expect(fetch).toHaveBeenCalledTimes(5)
  expect(out.documents.map((d) => d.meetingDay)).toEqual([
    '2026-11-16',
    undefined,
    '2026-12-21',
  ])
  expect(out.documents[1].publishedDate).toBeUndefined()
  expect(out.documents.map((d) => d.recordKind)).toEqual([
    'minutes',
    'minutes',
    'agenda',
  ])
})

test('stops after six matching calendar events and reports a partial listing', async () => {
  const fetch = answer((url) =>
    url.includes('StartDate=')
      ? Array.from(
          { length: 10 },
          (_, i) =>
            `<a href="/default/Detail/2026-12-${i + 10}-1700-Parish-Planning-Commission">Event</a>`,
        ).join('')
      : '<p>Nothing attached</p>',
  )
  const out = await list('lafayette-parish-planning')
  expect(fetch).toHaveBeenCalledTimes(10)
  expect(out.incomplete).toBe(true)
})

test('supplements the Sulphur council agenda with minutes and resolutions only', async () => {
  const row = (n: string, title: string, kind = 'Agenda') =>
    `<tr><td><a href="/AgendaCenter/ViewFile/${kind}/_12212026-${n}">${title}</a></td></tr>`
  answer(
    () =>
      row('267', 'Regular council agenda') +
      row('270', 'Resolutions and Ordinances') +
      row('260', 'Minutes', 'Minutes'),
  )
  const council = await list('calcasieu-sulphur-minutes')
  expect(council.documents.map((d) => d.recordKind)).toEqual([
    'other',
    'minutes',
  ])
})

test('requires a meeting-specific label before assigning a CivicClerk one-time event', async () => {
  answer(() =>
    JSON.stringify({
      value: [
        {
          id: 3,
          eventName: 'One Time Event',
          startDateTime: '2026-12-15T17:20:00',
          publishedFiles: [
            {
              fileId: 3,
              type: 'Agenda',
              name: 'Supplemental City Council Agenda',
            },
            { fileId: 4, type: 'Agenda', name: 'Other Hearing' },
          ],
        },
      ],
    }),
  )
  const out = await list('calcasieu-lake-charles-supplement')
  expect(out.documents).toHaveLength(1)
  expect(out.documents[0].url).toContain('fileId=3,')
})

test('keeps a multi-date LDEQ register undated and rejects search results for another applicant', async () => {
  const row = (
    name: string,
  ) => `<tr><td>${name} - Solid Waste Plant</td><td>AI 148</td><td>PER20200002</td><td>P-0030-R1</td>
    <td>FINAL SOLID WASTE PERMIT RENEWAL</td><td>Solid Waste</td><td>12/12/2025</td><td>-</td><td>-</td><td>11/17/2025</td></tr>`
  answer(() => row('Vermilion Parish Police Jury'))
  const out = await list('vermilion-jury-permits')
  expect(out.documents).toHaveLength(1)
  expect(out.documents[0].url).toBe(config('vermilion-jury-permits').rootUrl)
  expect(out.documents[0].recordKind).toBe('other')
  expect(out.documents[0].meetingDay).toBeUndefined()
  expect(out.documents[0].publishedDate).toBeUndefined()
  answer(() => row('Vermilion Parish Police Jury') + row('Different applicant'))
  await expect(list('vermilion-jury-permits')).rejects.toThrow(
    /mixed applicant/,
  )
})
