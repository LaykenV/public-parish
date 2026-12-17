import { afterEach, expect, test, vi } from 'vitest'
import { sourceConfig } from '../../sources/registry'
import { discoverListing } from '../discovery'
import { officialKey, selectForBackfill } from '../policy'
import { bodies, sources } from './stateOutcomes'

const [sbc, dotd] = sources
const day = '2026-12-17'
const files = 'https://example.usrfiles.com/ugd/'
const packet = '<a href="' + files + 'book.pdf">Packet</a>'

function replies(...pages: (string | Response | Error)[]) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
    const page = pages.shift()
    if (page === undefined) throw new Error('Unplanned request')
    if (page instanceof Error) throw page
    return typeof page === 'string' ? new Response(page) : page
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test('keeps the existing packets and commissions under one statewide body and DOTD under another', () => {
  expect(bodies.map((b) => [b.parish, b.sourceSlugs])).toEqual([
    ['louisiana', ['state-bond-commission', 'state-bond-commission-outcomes']],
    ['louisiana', ['dotd-lettings']],
  ])
  for (const source of sources) {
    expect(sourceConfig(source.slug)).toBeNull()
    expect(source).toMatchObject({
      jurisdictionSlug: 'louisiana',
      listings: [],
      firecrawl: 'never',
      cadenceHours: 6,
    })
  }
  expect(dotd.allowedHosts).toEqual(['wwwapps.dotd.la.gov'])
})

function table(...rows: string[]) {
  return (
    '<table><tr><th>Meeting Date</th><th>Applications Due</th><th>10 Day Deadline</th><th>Election Date</th><th>1 Week Prior</th><th>24 Hours Prior</th><th>Post Meeting</th><th>LOC Certificates of Approval</th></tr>' +
    rows.join('') +
    '</table>'
  )
}

function row(
  date: string,
  post = '',
  certs = '',
  preliminary = '',
  posted = '',
) {
  const cells = [
    date,
    '11/01/2026',
    '11/17/2026',
    '04/17/2027',
    preliminary,
    posted,
    post,
    certs,
  ]
  return (
    '<tr>' +
    cells.map((c) => '<td><div>' + c + '</div></td>').join('') +
    '</tr>'
  )
}

function pdf(name: string, label: string) {
  return (
    '<a href="' + files + name + '.pdf#page=1"><span>' + label + '</span></a>'
  )
}

const earlier = row('07/07/2026', pdf('first', 'Minutes'))

test('reads nested meeting rows and skips the separate packet, video, deadlines and footer', async () => {
  const record = row(
    '12/09/2026',
    pdf('book', 'Final') +
      pdf('sap', '(*SAP)') +
      pdf('minutes', 'Minutes') +
      '<a href="https://senate.la.gov/video">➲</a>',
    pdf('loc', 'LOC 2') + pdf('res', 'RES1'),
    pdf('pre', 'Preliminary'),
    pdf('notice', 'Posted'),
  )
  const mock = replies(table(earlier, record) + pdf('other', 'Minutes'), packet)
  const result = await discoverListing(sbc, 0, day)
  expect(result.incomplete).toBe(false)
  expect(mock.mock.calls.map(([url]) => url)).toEqual([
    sbc.rootUrl,
    sourceConfig('state-bond-commission')!.rootUrl,
  ])
  const docs = result.documents.filter((d) => d.meetingDay === '2026-12-09')
  expect(docs.map((d) => d.recordKind)).toEqual([
    'agenda',
    'agenda',
    'agenda',
    'minutes',
    'other',
    'other',
  ])
  expect(docs.map((d) => d.url)).toEqual(
    ['pre', 'notice', 'sap', 'minutes', 'loc', 'res'].map(
      (name) => files + name + '.pdf',
    ),
  )
  expect(docs.at(-1)?.title).toContain('rescission')
  expect(docs.every((d) => !d.postedDay && !d.revisedDay)).toBe(true)
  expect(
    new Set(docs.map((d) => officialKey(d, 'state-bond-commission'))).size,
  ).toBe(6)
  expect(result.documents).toHaveLength(7)
})

test('retains the printed calendar once, advances through the year boundary and picks up a posted notice', async () => {
  const posted = pdf('same', 'Posted')
  const december = row(
    '12/09/2026',
    pdf('same', '(*SAP)') + pdf('minutes', 'Minutes'),
    '',
    '',
    posted,
  )
  const january = row('01/15/2027')
  const future = table(
    row('01/15/2027', '', '', pdf('new', 'Preliminary')),
    row('01/22/2027', pdf('stop', 'Cancellation Notice')),
    row('02/25/2027'),
  )
  const page = table(earlier, december, january) + future
  replies(page, packet, page, packet)
  const first = await discoverListing(sbc, 0, day)
  expect(first.incomplete).toBe(false)
  expect(
    first.documents.filter((d) => d.url === files + 'same.pdf'),
  ).toHaveLength(1)
  const upcoming = first.documents.filter(
    (d) => selectForBackfill(d, day) === 'upcoming',
  )
  expect(upcoming).toContainEqual(
    expect.objectContaining({
      meetingDay: '2027-01-15',
      url: sbc.rootUrl,
      recordKind: 'other',
    }),
  )
  expect(upcoming).toContainEqual(
    expect.objectContaining({
      meetingDay: '2027-01-15',
      url: files + 'new.pdf',
      recordKind: 'agenda',
    }),
  )
  const second = await discoverListing(sbc, 0, '2027-01-16')
  expect(second.documents.filter((d) => d.url === sbc.rootUrl)).toMatchObject([
    { meetingDay: '2027-02-25' },
  ])
})

test('checks the prior calendar at rollover and keeps only months in range from it', async () => {
  const mock = replies(
    table(row('01/20/2027')),
    packet,
    table(
      earlier,
      row('08/20/2026', pdf('august', 'Minutes')),
      row('12/10/2026', pdf('dec', 'Minutes')),
    ),
  )
  const result = await discoverListing(sbc, 0, '2027-01-02')
  expect(mock.mock.calls[2][0]).toBe(
    'https://www.treasury.la.gov/bond-commission-meetings-archive',
  )
  expect(result.documents.map((d) => d.meetingDay)).toEqual([
    '2026-12-10',
    '2026-08-20',
    '2027-01-20',
  ])
})

test('rejects untrusted or unknown links, flags impossible and conflicting meeting dates, and retains the uncontested record', async () => {
  const same = pdf('same', 'Minutes')
  replies(
    table(
      earlier,
      row('11/31/2026', pdf('bad', 'Minutes')),
      row('10/16/2026', same),
      row(
        '11/19/2026',
        same +
          pdf('new', 'Supplement') +
          '<a href="https://bad.usrfiles.com.example.org/ugd/foo.pdf">Minutes</a>',
      ),
    ),
    packet,
  )
  const result = await discoverListing(sbc, 0, day)
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(2)
  const conflict = result.documents.find((d) => d.url === files + 'same.pdf')
  expect(conflict).toBeDefined()
  expect(conflict).not.toHaveProperty('meetingDay')
  expect(conflict).not.toHaveProperty('publishedDate')
})

test('holds agendas when the packet check fails and keeps independently listed minutes', async () => {
  const mock = replies(
    table(row('12/09/2026', pdf('dec', 'Minutes') + pdf('a', 'Final'))),
    new Response(null, { status: 429 }),
  )
  const result = await discoverListing(sbc, 0, day)
  expect(mock).toHaveBeenCalledTimes(2)
  expect(result.incomplete).toBe(true)
  expect(result.documents).toMatchObject([
    { url: files + 'dec.pdf', recordKind: 'minutes' },
  ])
})

test('refuses a blocked, partial or oversized listing and redirects outside the index host', async () => {
  const mock = replies(
    'Additional Verification Required',
    new Response('', { status: 206 }),
    new Response('', {
      headers: { 'Content-Length': String(3 * 1024 * 1024 + 1) },
    }),
    new Response(null, {
      status: 302,
      headers: { Location: files + 'other.pdf' },
    }),
  )
  for (const reason of [
    'access check',
    '206',
    'download limit',
    'allowed hosts',
  ]) {
    await expect(discoverListing(sbc, 0, day)).rejects.toThrow(reason)
  }
  expect(mock).toHaveBeenCalledTimes(4)
})

function option(file: string, date: string, office = 'Headquarters') {
  return (
    '<option value="~/' + file + '.aspx">' + date + ' ' + office + '</option>'
  )
}
const groups = {
  NoticeToContractors: 'bidsadvn/an',
  Addenda: 'bidsadde/ad',
  LettingResults: 'bidsresl/br',
  BidTabs: 'bidstabs/bt',
}
function menus(
  rows: Partial<Record<keyof typeof groups, string>>,
  archive?: keyof typeof groups,
) {
  return Object.entries(groups)
    .map(
      ([key, prefix]) =>
        '<select id="ContentPlaceHolder2_' +
        key +
        '_ddlLettingDocuments">' +
        (rows[key as keyof typeof rows] ?? '') +
        (archive === key ? '' : option(prefix + 'hq20260610', '06/10/2026')) +
        '</select>',
    )
    .join('')
}

function details(
  dayLabel: string,
  links: string,
  office = 'LA DOTD Headquarters',
  notice = false,
) {
  return (
    '<span id="PageTitle_lblTitle">' +
    (notice ? '' : 'Bid Tabulations for the ') +
    'Letting of ' +
    dayLabel +
    ' ' +
    office +
    '</span><table><tr><td>' +
    links +
    '</td></tr></table>'
  )
}
function bid(letId: string, proposal: string) {
  return (
    '<a href="tabulations/btitems.aspx?LetId=' +
    letId +
    '&amp;propid=' +
    proposal +
    '">' +
    proposal +
    '</a>'
  )
}

test('keeps notices, addenda, results, tabulations and future proposal quantities separate', async () => {
  const root = menus({
    NoticeToContractors: option(
      'bidsadvn/an6220270107',
      '01/07/2027',
      'Hammond',
    ),
    Addenda: option('bidsadde/adhq20261209', '12/09/2026'),
    LettingResults: option('bidsresl/brhq20261209', '12/09/2026'),
    BidTabs: option('bidstabs/bthq20261209', '12/09/2026'),
  })
  const item = 'includes/ntcItems.aspx?Let=62270107&Prop=4400012345.6&Purp=P'
  const mock = replies(
    root,
    details(
      '1/7/2027',
      '<a href="' + item + '">Proposal: 4400012345.6</a>',
      'in District 62 - Hammond',
      true,
    ),
    details('12/9/2026', bid('20261209', 'H.000001.6-R1').repeat(2)),
  )
  const { documents, incomplete } = await discoverListing(dotd, 0, day)
  expect(incomplete).toBe(false)
  expect(documents).toHaveLength(6)
  expect(
    documents.every(
      (d) =>
        d.recordKind === 'other' && !d.postedDay && !/award/i.test(d.title),
    ),
  ).toBe(true)
  expect(
    documents.filter((d) => selectForBackfill(d, day) === 'upcoming'),
  ).toHaveLength(2)
  expect(documents.map((d) => d.url)).toContain(
    dotd.rootUrl + 'bidsadvn/' + item,
  )
  expect(documents.at(-1)).toMatchObject({
    url:
      dotd.rootUrl +
      'bidstabs/tabulations/btitems.aspx?LetId=20261209&propid=H.000001.6-R1',
    officialId: 'dotd:bt:hq:2026-12-09:H.000001.6-R1',
    meetingDay: '2026-12-09',
  })
  expect(mock).toHaveBeenCalledTimes(3)
})

test('uses district and section IDs and does not invent links when the agency reports a rejection or no low bidder', async () => {
  const root = menus({
    BidTabs:
      option('bidstabs/bt0320261123', '11/23/2026', 'Lafayette') +
      option('bidstabs/bt0220261117', '11/17/2026', 'New Orleans') +
      option('bidstabs/bt5120260922', '09/22/2026', 'HQ(Section 51)'),
  })
  const noLink = '<a id="Content_tabsLink_0">4400099999</a>'
  replies(
    root,
    details(
      '11/23/2026',
      noLink + 'All Bids Rejected',
      'in District 03 - Lafayette',
    ),
    details(
      '11/17/2026',
      noLink +
        'No Apparent Low Bidder For This Proposal' +
        bid('02261117', '4400000222R1'),
      'in District 02 - New Orleans',
    ),
    details(
      '9/22/2026',
      bid('51260922', 'H.000001-R1.6'),
      'LA DOTD Headquarters Section(51)',
    ),
  )
  const { documents, incomplete } = await discoverListing(dotd, 0, day)
  expect(incomplete).toBe(false)
  expect(documents).toHaveLength(5)
  expect(documents.slice(3).map((d) => d.officialId)).toEqual([
    'dotd:bt:02:2026-11-17:4400000222R1',
    'dotd:bt:51:2026-09-22:H.000001-R1.6',
  ])
})

test('reports off-site menus, conflicting dates, wrong district headings and mismatched proposal IDs', async () => {
  const root = menus({
    BidTabs:
      option('https://example.com/bthq20261201', '12/01/2026') +
      option('bidstabs/bthq20261209', '12/08/2026') +
      option('bidstabs/bt0320261209', '12/09/2026', 'Lafayette') +
      option('bidstabs/bthq20261202', '12/02/2026'),
  })
  const mock = replies(
    root,
    details('12/9/2026', bid('20261209', 'H.000222.6')),
    details(
      '12/2/2026',
      bid('20261201', 'H.000123.6') +
        bid('20261202', '4400011111').replace('>4400011111', '>4400022222') +
        bid('20261202', 'H.000010.6').replace(
          'tabulations/',
          'https://untrusted.example.org/',
        ) +
        bid('20261202', '4400088888'),
    ),
  )
  const { documents, incomplete } = await discoverListing(dotd, 0, day)
  expect(incomplete).toBe(true)
  expect(documents).toHaveLength(3)
  expect(documents.at(-1)?.url).toContain('propid=4400088888')
  expect(mock).toHaveBeenCalledTimes(3)
})

function grid(file: string, date: string, next?: number) {
  const link = next
    ? `<a href="javascript:__doPostBack('ctl00$ContentPlaceHolder2$gvConstructionArchive','Page$${next}')">${next}</a>`
    : ''
  return (
    '<input type="hidden" name="__VIEWSTATE" value="opaque+state"><input type="hidden" name="__EVENTVALIDATION" value="validation">' +
    '<input type="hidden" name="irrelevant" value="ignored"><table id="ContentPlaceHolder2_gvConstructionArchive"><tr><td><a href="bidsadvn/' +
    file +
    '.aspx">' +
    date +
    ' Headquarters</a>' +
    link +
    '</td></tr></table>'
  )
}
const shortMenu = menus(
  { NoticeToContractors: option('bidsadvn/anhq20261209', '12/09/2026') },
  'NoticeToContractors',
)

test('follows public archive pagination, deduplicates the menu and stops at the lower date boundary', async () => {
  const mock = replies(
    shortMenu,
    grid('anhq20261209', '12/09/2026', 2),
    grid('anhq20260708', '07/08/2026', 3),
    grid('anhq20260620', '06/20/2026', 4),
  )
  const result = await discoverListing(dotd, 0, day)
  expect(result.incomplete).toBe(false)
  expect(result.documents.map((d) => d.meetingDay)).toEqual([
    '2026-12-09',
    '2026-07-08',
  ])
  expect(mock).toHaveBeenCalledTimes(4)
  for (const [i, [url, init]] of mock.mock.calls.slice(2).entries()) {
    expect(url).toBe(
      dotd.rootUrl + 'constructionArchive.aspx?folder=~%2Fbidsadvn',
    )
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' })
    expect(init.signal).toBeDefined()
    const form = new URLSearchParams(String(init.body))
    expect(form.get('__EVENTARGUMENT')).toBe('Page$' + (i + 2))
    expect(form.get('__VIEWSTATE')).toBe('opaque+state')
    expect(form.has('irrelevant')).toBe(false)
  }
})

test('retains the menu and earlier archive rows on a repeated page or an interrupted postback', async () => {
  for (const second of [
    grid('anhq20260812', '08/12/2026', 3),
    new Response(null, { status: 500 }),
    new DOMException('timeout', 'TimeoutError'),
  ]) {
    const mock = replies(
      shortMenu,
      grid('anhq20260812', '08/12/2026', 2),
      second,
    )
    const result = await discoverListing(dotd, 0, day)
    expect(result.incomplete).toBe(true)
    expect(result.documents).toHaveLength(2)
    expect(mock).toHaveBeenCalledTimes(3)
  }
})

test('retries a single timed-out archive GET and never follows a fifth page', async () => {
  const mock = replies(
    shortMenu,
    new DOMException('timeout', 'TimeoutError'),
    ...[1, 2, 3, 4].map((i) =>
      grid('anhq2026100' + i, '10/0' + i + '/2026', i + 1),
    ),
  )
  const report = vi.fn()
  const result = await discoverListing(dotd, 0, day, report)
  expect(mock).toHaveBeenCalledTimes(6)
  expect(result.documents).toHaveLength(5)
  expect(result.incomplete).toBe(true)
  expect(report).toHaveBeenCalledWith(expect.stringContaining('page limit'))
})

test('stops the scan on a rate limit and preserves both already listed tabulations', async () => {
  const root = menus({
    BidTabs:
      option('bidstabs/bthq20261202', '12/02/2026') +
      option('bidstabs/bthq20261111', '11/11/2026'),
  })
  const report = vi.fn()
  const mock = replies(
    root,
    new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
  )
  const result = await discoverListing(dotd, 0, day, report)
  expect(mock).toHaveBeenCalledTimes(2)
  expect(report).toHaveBeenCalledWith(expect.stringContaining('429'))
  expect(result.documents).toHaveLength(2)
  expect(result.incomplete).toBe(true)
})
