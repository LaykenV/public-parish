// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import {
  boards,
  meetingDay,
  publicUrl,
  recordedVote,
} from '../convex/pipeline/coverage/boarddocs'
import type { Board } from '../convex/pipeline/coverage/boarddocs'
import {
  featuredMeetings,
  readAgenda,
  readAgendaItem,
} from '../convex/pipeline/coverage/boarddocsHtml'
import { hash } from './v2-evidence'
import { boardDocs } from './v2-boarddocs-lib'
import { parseRendered, MAX_RENDER } from './v2-boarddocs-local'

const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  spawnSync: run,
}))

// Synthetic IDs, labels and voters. Discovery has no access to a benchmark.
const root = boards.rpsb.index
const meetingId = 'MEETING12345'
const meetingUrl = publicUrl('rpsb', meetingId)
const itemId = 'DECISION1234'
const consentId = 'CONSENT12345'
const itemUrl = publicUrl('rpsb', itemId)
const consentUrl = publicUrl('rpsb', consentId)
const attachmentUrl =
  'https://go.boarddocs.com/la/rpsb/Board.nsf/pfiles/DOCUMENT1234/$file/Two%20options.pdf'
const plan = { board: 'rpsb', meetings: 1, items: 2 } as const
const title = 'Regular meeting'
const longDate = 'Tuesday, December 1, 2026'
const shortDate = 'Dec 1, 2026 (Tue)'

function page(body: string, board: Board = 'rpsb') {
  return (
    '<html><body><div id="SiteTitle1">' +
    boards[board].name +
    '</div>' +
    '<input id="is-anonymous" value="true"><input id="info-username" value="Anonymous">' +
    body +
    '</body></html>'
  )
}

const feature =
  '<div class="block meeting"><a class="meeting" id="' +
  meetingId +
  '" unique="' +
  meetingId +
  '" href="' +
  root +
  '#"><div class="date">' +
  longDate +
  '</div><div class="name">' +
  title +
  '</div><div class="committeename">Board of Education</div></a></div>'
const index = page(
  '<div id="tab-welcome" aria-hidden="false">' + feature + '</div>',
)

function row(id: string, caption: string, active = false) {
  return (
    '<a class="meeting' +
    (active ? ' active' : '') +
    '" id="' +
    id +
    '" unique="' +
    id +
    '" status="active" datenumber="20261201"><div><strong>' +
    shortDate +
    '</strong></div><div>' +
    caption +
    '</div></a>'
  )
}

const listing =
  '<div id="meeting-accordion">' +
  row(meetingId, title, true) +
  row(meetingId, title) +
  row('WORKSHOP1234', 'Workshop') +
  '</div><div id="wrap-meeting"><button class="url" data-clipboard-text="' +
  meetingUrl +
  '"></button><div id="view-meeting"><div class="meeting-name">' +
  title +
  '</div><div class="meeting-date">' +
  longDate +
  '</div><div class="meeting-description">Date of Notice: 11/30/26<br>Details</div>' +
  '<a class="btn-view-minutes" key="' +
  meetingId +
  '">View minutes</a></div></div>'

function entry(
  id: string,
  n: number,
  subject: string,
  type: string,
  active: boolean,
) {
  return (
    '<li class="item agendaorder public' +
    (active ? ' active' : '') +
    '" orderwithincategory="' +
    n +
    '" id="' +
    id +
    '" unique="' +
    id +
    '"><div class="actiontype">' +
    type +
    '</div><span class="order">' +
    n +
    '. </span><span class="title">' +
    subject +
    '</span>' +
    (id === itemId ? '<i class="fa-file-text-o"></i>' : '') +
    '</li>'
  )
}

function agenda(active: string) {
  return (
    '<div id="agenda"><dl class="wrap-category" categoryorder="1">' +
    '<dt class="category">A. Business</dt><dd><ul class="bd-agenda-items">' +
    entry(
      consentId,
      1,
      'Approve policy',
      'Action (Consent)',
      active === consentId,
    ) +
    entry(itemId, 2, 'Calendar options', 'Action', active === itemId) +
    entry('PERSONAL1234', 3, 'Student discipline appeal', 'Action', false) +
    '</ul></dd></dl></div>'
  )
}

const meetingPage = page(
  listing +
    '<div id="tab-agenda" aria-hidden="true">' +
    agenda(consentId) +
    '</div>',
)
const lines = [
  'Substitute Motion - choose option two',
  'Motion by Lee Green, second by Sam Brown.',
  'Final Resolution: Motion Carries',
  'Aye: Lee Green, Sam Brown',
  'Nay: Pat Jones',
]

function block(rows = lines) {
  return (
    '<div class="motion finalresolution ui-corner-all">' +
    rows.map((s) => '<div>' + s + '</div>').join('\n') +
    '</div>'
  )
}

const voting =
  '<section><h2>Motion &amp; Voting</h2></section><div class="row"><div class="motions">' +
  block() +
  block([
    'Table the question',
    lines[1],
    'Final Resolution: Motion Fails',
    'Aye: Pat Jones',
    'Nay: Lee Green, Sam Brown',
  ]) +
  '</div></div>'

function detail(id = itemId, votes = voting) {
  const subject = id === itemId ? '2. Calendar options' : '1. Approve policy'
  const file =
    id === itemId
      ? '<div filetype="public" parentid="' +
        id +
        '"><a class="public-file" unique="DOCUMENT1234" href="' +
        attachmentUrl +
        '">Two options</a></div>'
      : ''
  return page(
    listing +
      '<div id="tab-agenda" aria-hidden="false">' +
      agenda(id) +
      '<div id="wrap-agenda-item"><button class="url" data-clipboard-text="' +
      publicUrl('rpsb', id) +
      '"></button><div id="view-agenda-item" security="public"><input name="agenda-item-unique" value="' +
      id +
      '"><section><h1>Agenda Item Details</h1></section>' +
      '<dl><dt>Meeting</dt><dd>Dec 01, 2026 - Regular meeting</dd></dl>' +
      '<dl><dt>Category</dt><dd>A. Business</dd></dl>' +
      '<dl><dt>Subject</dt><dd>' +
      subject +
      '</dd></dl>' +
      '<dl><dt>Recommended Action</dt><dd>Motion to approve the proposal.</dd></dl>' +
      file +
      votes +
      '<div id="agendaitemlastModified-' +
      id +
      '">§</div></div></div></div>',
  )
}

const [meeting] = featuredMeetings('rpsb', index)
const { items } = readAgenda('rpsb', meeting, meetingPage)
const read = (html: string) =>
  readAgendaItem('rpsb', meeting, items, items[1], html)

function response(url: string = root, html = index) {
  return {
    success: true,
    data: {
      source: 'local',
      html,
      metadata: {
        engine: 'local-browser',
        creditsUsed: 0,
        statusCode: 200,
        sourceURL: url,
        url,
        title: 'Featured - ' + boards.rpsb.name + ' BoardDocs® Plus',
        contentType: 'text/html',
      },
    },
  }
}
function reply(payload: unknown, status = 0) {
  run.mockReturnValueOnce({
    status,
    stdout: Buffer.from(JSON.stringify(payload)),
  })
}
function fixture() {
  reply(response())
  reply(response(meetingUrl, meetingPage))
  reply(response(itemUrl, detail()))
  reply(response(consentUrl, detail(consentId, '')))
}
const roots: string[] = []
function storage() {
  const home = mkdtempSync(join(tmpdir(), 'boarddocs-test-'))
  roots.push(home)
  vi.stubEnv('HOME', home)
  const parent = join(home, '.cache/public-parish-v2')
  mkdirSync(join(parent, 'tmp'), { recursive: true, mode: 0o700 })
  const dir = join(parent, 'boarddocs', 'test')
  const reportFile = join(dir, 'report.json')
  return {
    home,
    dir,
    reportFile,
    report: () => JSON.parse(readFileSync(reportFile, 'utf8')),
  }
}
afterEach(() => {
  vi.unstubAllEnvs()
  run.mockReset()
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

test('uses printed calendar dates and separate meeting keys even on the same day', () => {
  expect(meeting).toEqual({
    id: meetingId,
    url: meetingUrl,
    day: '2026-12-01',
    title,
  })
  expect(meetingDay('Feb 29, 2024 (Thu)')).toBe('2024-02-29')
  for (const bad of [
    'Feb 29, 2026',
    'Nov 31, 2026',
    'Monday, December 1, 2026',
    'Dec 1, 2026 (Mon)',
    '20261201',
  ])
    expect(() => meetingDay(bad)).toThrow()
  const result = readAgenda('rpsb', meeting, meetingPage)
  expect(result.meetings.map((m) => m.title)).toEqual([title, 'Workshop'])
  expect(result.notice).toBe('Date of Notice: 11/30/26')
  expect(result.minutesButton).toBe(true)
  expect(result.items.map((i) => i.subject)).toEqual([
    '1. Approve policy',
    '2. Calendar options',
    '3. Student discipline appeal',
  ])
  expect(
    featuredMeetings(
      'rpsb',
      index.replace('Board of Education', 'Finance Committee'),
    ),
  ).toEqual([])
})

test('rejects mixed boards, changed meetings, contradictory rows and broken order', () => {
  for (const bad of [
    index.replace('Anonymous', 'someone'),
    index.replace('value="true"', 'value="false"'),
    index.replace(boards.rpsb.name, boards.apsb.name),
    index.replace(meetingId, 'OTHER1234567'),
    index.replace(root, boards.apsb.index),
    index.replace('Board of Education', 'Verify you are human'),
    index.replace('<body>', '<body>routing number: 000000001'),
  ])
    expect(() => featuredMeetings('rpsb', bad)).toThrow()
  for (const bad of [
    meetingPage.replace('datenumber="20261201"', 'datenumber="20261130"'),
    meetingPage.replace(row(meetingId, title), row(meetingId, 'Different')),
    meetingPage.replace(meetingUrl, consentUrl),
    meetingPage.replace(longDate, 'Monday, December 1, 2026'),
    meetingPage.replace('agendaorder public', 'agendaorder private'),
    meetingPage.replace('orderwithincategory="2"', 'orderwithincategory="9"'),
    meetingPage.replaceAll(consentId, itemId),
  ])
    expect(() => readAgenda('rpsb', meeting, bad)).toThrow()
})

test('isolates each motion, its roll call and exact rendered offsets from its recommendation', () => {
  const html = detail()
  const result = read(html)
  expect(result.recommendation).toBe('Motion to approve the proposal.')
  expect(result.attachments).toEqual([
    { id: 'DOCUMENT1234', url: attachmentUrl },
  ])
  expect(result.motions.map((m) => m.vote)).toEqual([
    {
      motion: lines[0],
      resolution: 'Motion Carries',
      counts: { Aye: 2, Nay: 1 },
    },
    {
      motion: 'Table the question',
      resolution: 'Motion Fails',
      counts: { Aye: 1, Nay: 2 },
    },
  ])
  const [first, second] = result.motions
  expect(first.quote).toBe(lines.join('\n'))
  expect(html.slice(first.start, first.end)).toBe(block())
  expect(first.end).toBeLessThanOrEqual(second.start)
  expect(second.quote).not.toContain(lines[0])
  expect(
    read(
      detail(itemId, '').replace(
        'the proposal.',
        'the proposal. Final Resolution: Motion Carries',
      ),
    ).motions,
  ).toEqual([])
  const missing = read(html.replace(lines[2], 'Under discussion'))
  expect(missing.motions[0].vote).toBeNull()
  expect(missing.motions[1].vote?.resolution).toBe('Motion Fails')
})

test('never counts missing, repeated or ambiguous names, labels, resolutions or tallies as a vote', () => {
  for (const values of [
    lines.slice(0, 3),
    [...lines, lines[3]],
    [...lines, lines[2]],
    [...lines, 'Absent: Lee Green'],
    [...lines, 'Not Voting: 2'],
    [...lines, 'Abstain: LEE GREEN'],
    [...lines, 'Yeas: Max B'],
    [...lines.slice(0, 3), 'Aye: 10', 'Nay: 3'],
    [...lines.slice(0, 3), 'Aye: Jane Doe, Jr., Max Hill'],
    [lines[0], lines[1], 'Final Resolution: Approved', lines[3]],
  ])
    expect(recordedVote(values)).toBeNull()
  expect(
    recordedVote([...lines, 'Abstain: Pat Blue', 'Absent: Lin Gray'])?.counts,
  ).toEqual({ Aye: 2, Nay: 1, Abstain: 1, Absent: 1 })
  expect(recordedVote(lines.slice(0, 4))?.counts).toEqual({ Aye: 2 })
})

test('fails closed on wrong, stale, private, hidden or missing item views and hostile links', () => {
  const html = detail()
  for (const bad of [
    meetingPage,
    html.replace('security="public"', 'security="private"'),
    html.replace('value="' + itemId + '"', 'value="' + consentId + '"'),
    html.replace(itemUrl, consentUrl),
    html.replace('Dec 01, 2026', 'Dec 02, 2026'),
    html.replace('dd>A. Business', 'dd>B. Business'),
    html.replace('2. Calendar options', '2. Other'),
    html.replace('Approve policy', 'Revised subject'),
    html.replace('agendaitemlastModified-', 'loading-'),
    html.replace('class="motions"', 'class="motions" style="display:none"'),
    html.replace(
      'class="motion finalresolution',
      'aria-hidden="true" class="motion finalresolution',
    ),
    html.replace('class="motions"', 'class="other"'),
    html.replace('Motion &amp; Voting', 'Suggested motion'),
    html.replace('filetype="public"', 'filetype="private"'),
    html.replace(attachmentUrl, attachmentUrl.replace('/rpsb/', '/apsb/')),
    html.replace(
      attachmentUrl,
      attachmentUrl.replace('Two%20options', '..%2Fother'),
    ),
    html.replace(attachmentUrl, attachmentUrl + '?token=bad'),
    html.replace(
      attachmentUrl,
      attachmentUrl.replace('go.boarddocs.com', 'go.boarddocs.com.example.org'),
    ),
  ])
    expect(() => read(bad)).toThrow()
})

test('requires local zero-credit rendered HTML, matching canonical identity and a bounded body', () => {
  const base = response()
  const parse = (payload: unknown) => parseRendered('rpsb', root, payload)
  expect(parse(base).file).toMatchObject({
    mechanism: 'firecrawl-local:html',
    engine: 'local-browser',
    httpArchive: false,
    digest: hash(index),
    bytes: Buffer.byteLength(index),
  })
  for (const change of [
    { source: 'cloud' },
    { warning: 'partial' },
    { html: undefined, rawHtml: index },
    { blocked: true },
    { html: index.slice(0, -9) },
    { html: index + '\u0000' },
    { html: '%PDF-' + index },
    { html: index + 'é'.repeat(MAX_RENDER / 2) },
    { html: index.replace('<body>', '<body>Additional Verification Required') },
  ])
    expect(() =>
      parse({ ...base, data: { ...base.data, ...change } }),
    ).toThrow()
  for (const change of [
    { statusCode: 206 },
    { statusCode: '200' },
    { creditsUsed: 1 },
    { engine: 'local-fetch' },
    { url: itemUrl },
    { sourceURL: itemUrl },
    { redirected: true },
    { canonical: itemUrl },
    { title: 'Different district' },
    { contentType: 'application/pdf' },
  ])
    expect(() =>
      parse({
        ...base,
        data: { ...base.data, metadata: { ...base.data.metadata, ...change } },
      }),
    ).toThrow()
  for (const url of [
    boards.apsb.index,
    root + '#foo',
    root + '?secret',
    itemUrl + '/more',
    root.replace('.com/', '.com:443/'),
    root.replace('go.', 'user@go.'),
    'https://localhost/',
  ])
    expect(() => parseRendered('rpsb', url, response(url))).toThrow()
})

test('replays a bounded private run offline and verifies packet and HTML provenance', async () => {
  const { home, dir, report } = storage()
  vi.stubEnv('HTTPS_PROXY', 'synthetic')
  vi.stubEnv('FIRECRAWL_API_KEY', 'synthetic')
  fixture()
  const result = await boardDocs('test', plan)
  expect(result).toMatchObject({
    listedMeetings: 2,
    agendas: 1,
    listedItems: 3,
    attempts: 4,
    failures: 0,
    manual: 1,
    recordedVotes: 2,
    primaryVotes: 2,
    renderedItems: 2,
    completePackets: 1,
    noRecordedMotion: 1,
    attachments: 1,
    coverageComplete: false,
    releasable: false,
  })
  expect(run).toHaveBeenCalledTimes(4)
  for (const [i, url] of [root, meetingUrl, itemUrl, consentUrl].entries()) {
    const [binary, args, options] = run.mock.calls[i]
    expect(binary).toBe(join(home, '.cargo/bin/firecrawl-local'))
    expect(args).toEqual([
      'scrape',
      '--public-only',
      '--browser',
      'always',
      '--timeout',
      '18000',
      '--full-page',
      '--format',
      'html',
      url,
    ])
    expect(options.env).toEqual({
      HOME: options.cwd,
      TMPDIR: join(home, '.cache/public-parish-v2/tmp'),
      FIRECRAWL_CLOUD: 'off',
    })
    expect(options.cwd.startsWith(dir + '/empty-home-')).toBe(true)
    expect(existsSync(options.cwd)).toBe(false)
    expect(options).toMatchObject({
      timeout: 26000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 * MAX_RENDER,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  }
  const data = report()
  expect(data.result.historyDigest).toBe(hash(meetingPage))
  expect(data.result.indexDigest).toBe(hash(index))
  const rows = data.result.agendas[0].items
  expect(rows.map((i: { status: string }) => i.status)).toEqual([
    'no_recorded_motion',
    'recorded',
    'manual',
  ])
  expect(rows[2].subject).toBeUndefined()
  expect(rows[1].detail.packet).toMatchObject({
    complete: false,
    issues: ['linked_attachment'],
  })
  expect(rows[1].detail.motions[0].key).not.toBe(rows[1].detail.motions[1].key)
  expect(rows[1].detail.motions[0].primary.locator).toMatch(/^Section /)
  for (const p of [dir, join(dir, 'objects')])
    expect(statSync(p).mode & 0o777).toBe(0o700)
  for (const p of [
    'report.json',
    'report.sha256',
    ...readdirSync(join(dir, 'objects')).map((f) => 'objects/' + f),
  ])
    expect(statSync(join(dir, p)).mode & 0o777).toBe(0o600)
  expect(readdirSync(dir).sort()).toEqual([
    'objects',
    'report.json',
    'report.sha256',
  ])
  run.mockReset()
  expect(await boardDocs('test')).toEqual(result)
  await expect(boardDocs('test', plan)).rejects.toThrow()
  writeFileSync(
    join(dir, 'objects', hash(detail())),
    detail().replace('Table', 'Label'),
  )
  await expect(boardDocs('test')).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
})

test('does not reuse tampered report facts or follow a symlink', async () => {
  const { dir, report, reportFile } = storage()
  fixture()
  await boardDocs('test', plan)
  const original = readFileSync(reportFile)
  const data = report()
  data.result.summary.releasable = true
  const tampered = JSON.stringify(data) + '\n'
  writeFileSync(reportFile, tampered)
  await expect(boardDocs('test')).rejects.toThrow()
  writeFileSync(join(dir, 'report.sha256'), hash(tampered))
  await expect(boardDocs('test')).rejects.toThrow()
  writeFileSync(reportFile, original)
  writeFileSync(join(dir, 'report.sha256'), hash(original))
  const object = join(dir, 'objects', hash(index))
  rmSync(object)
  symlinkSync(reportFile, object)
  await expect(boardDocs('test')).rejects.toThrow()
  expect(run).toHaveBeenCalledTimes(4)
})

test('stops all remaining requests on rate limits or access refusals, without saving diagnostics', async () => {
  const { dir, reportFile } = storage()
  reply(response())
  reply(response(meetingUrl, meetingPage))
  reply({ success: false, error: '429 synthetic diagnostic' }, 1)
  const summary = await boardDocs('test', plan)
  expect(summary).toMatchObject({
    attempts: 3,
    failures: 1,
    rateLimited: true,
    unverified: 2,
    renderedItems: 0,
  })
  expect(readdirSync(join(dir, 'objects'))).toHaveLength(2)
  expect(readFileSync(reportFile, 'utf8')).not.toContain('synthetic diagnostic')
  expect(await boardDocs('test')).toEqual(summary)
  expect(run).toHaveBeenCalledTimes(3)
  reply(response())
  reply(response(meetingUrl, meetingPage))
  reply(
    response(
      itemUrl,
      '<html><body>Additional Verification Required</body></html>',
    ),
  )
  expect(await boardDocs('blocked', plan)).toMatchObject({
    attempts: 3,
    unverified: 2,
    failures: 1,
  })
  expect(run).toHaveBeenCalledTimes(6)
})

test('an old portal without featured board meetings stays open and never takes a seeded URL', async () => {
  storage()
  const url = boards.sbpsb.index
  const envelope = response(
    url,
    page('<div id="tab-welcome" aria-hidden="false">Meetings</div>', 'sbpsb'),
  )
  envelope.data.metadata.title = boards.sbpsb.name + ' BoardDocs® Pro'
  reply(envelope)
  expect(await boardDocs('archive', { ...plan, board: 'sbpsb' })).toMatchObject(
    {
      archiveOnly: true,
      agendas: 0,
      listedMeetings: 0,
      coverageComplete: false,
      releasable: false,
    },
  )
  expect(run).toHaveBeenCalledOnce()
})

test('rejects unbounded samples or paths before retrieval', async () => {
  storage()
  for (const name of ['../x', '/tmp/out', 'a/b', '.', root, ''])
    await expect(boardDocs(name, plan)).rejects.toThrow()
  for (const [i, opts] of [
    { meetings: 0 },
    { meetings: 5 },
    { items: NaN },
    { items: 51 },
    { meetings: 4, items: 21 },
  ].entries())
    await expect(boardDocs('cap' + i, { ...plan, ...opts })).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
})
