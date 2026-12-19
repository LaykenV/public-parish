// @vitest-environment node
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { scrapePortal } from './firecrawlLocal.js'
import { createFirecrawlPortalProbeFetcher } from './workflows/adapterFactory.js'
import { createFirecrawlOutcomeSourceFetcher } from './workflows/hunterLadder.js'

const portal = 'https://parish.example.gov/minutes/'
const page = {
  success: true,
  data: {
    html: '<a href="board_agenda.pdf">Meeting agenda</a><a href="board_minutes.pdf">Minutes</a>',
    links: ['board_minutes.pdf', 'attachment.pdf', '/AgendaCenter/ViewFile/Minutes/_05122026-1234'],
    metadata: { statusCode: 200 },
  },
}

it('uses v2 for both scouts and outcome checks and keeps unique links and document types', async () => {
  const fetchFn = vi.fn(async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
    Response.json(page),
  )
  const options = { firecrawlLocalUrl: 'http://localhost:3002/', fetchFn }
  const probe = await createFirecrawlPortalProbeFetcher(options).probe(portal)
  expect(probe.links).toHaveLength(2)
  const hunter = createFirecrawlOutcomeSourceFetcher(options)
  expect(
    (await hunter.pollOutcomeSource(portal)).map((x) => x.docKind),
  ).toEqual(['agenda', 'minutes', 'other', 'other'])
  expect(
    (await hunter.pollOutcomeSource(portal + 'packet.pdf'))[0].docKind,
  ).toBe('other')
  expect(fetchFn).toHaveBeenCalledTimes(2)
  for (const [url, init] of fetchFn.mock.calls) {
    expect(url).toBe('http://localhost:3002/v2/scrape')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      url: portal,
      onlyMainContent: false,
    })
  }
})

it('uses a private socket and a loopback Host without cloud authentication', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'local-'))
  const socket = join(dir, 'local.sock')
  const server = createServer((req, res) => {
    if (
      req.headers.host !== 'localhost' ||
      req.headers.authorization ||
      req.url !== '/v2/scrape' ||
      req.method !== 'POST'
    )
      res.statusCode = 400
    res.end(JSON.stringify(page))
  })
  try {
    server.listen(socket)
    await once(server, 'listening')
    expect(await scrapePortal('unix://' + socket, portal)).toEqual(page.data)
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('does not mark a failed, empty, blocked or cloud response as a successful check', async () => {
  for (const response of [
    new Response(null, { status: 503 }),
    Response.json({ success: false }),
    Response.json({ success: true, data: {} }),
    Response.json({ success: true, data: { html: '<p>Loading...</p>' } }),
    ...[
      { blocked: true },
      { source: 'firecrawl-cloud' },
      { metadata: { statusCode: 403 } },
    ].map((fields) =>
      Response.json({ success: true, data: { ...page.data, ...fields } }),
    ),
  ]) {
    const fetchFn = vi.fn(async () => response)
    await expect(
      createFirecrawlOutcomeSourceFetcher({
        firecrawlLocalUrl: 'http://localhost:3002',
        fetchFn,
      }).pollOutcomeSource(portal),
    ).rejects.toThrow()
    expect(fetchFn).toHaveBeenCalledTimes(1)
  }
})
