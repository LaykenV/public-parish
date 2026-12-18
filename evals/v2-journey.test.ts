// @vitest-environment node
// RUN_V2_JOURNEY=1 replays the privately saved government PDFs and drafts.
// No live model transport, dev client or deployable import function.
import { writeFile, readFile } from 'node:fs/promises'
import type { ReplayInput } from '../scripts/v2-release-fixture'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { convexTest } from 'convex-test'
import { afterEach, test, expect, vi } from 'vitest'
import { api, internal } from '../convex/_generated/api'
import { configuration, listingInfo } from '../convex/pipeline/catalog'
import { modelIdentityAtLimit } from '../convex/pipeline/modelCalls'
import type { ModelReceipt } from '../convex/pipeline/modelSchema'
import { appearsInRecord, locateQuote } from '../convex/receipts/locators'
import schema from '../convex/schema'
import { modules } from '../convex/test.setup'
import { receiptDisplay } from '../src/lib/receipt-display'
import { RecordStatus } from '../src/features/receipt/decision-history'
import { QuestionFollow } from '../src/features/receipt/question-follow'
import { RecordReview } from '../src/features/studio/pipeline-preview'
import { configure } from './v2-model-recordings'
import { cache, fixtures } from './v2-model-fixtures'
import { ROLES } from './v2-model-budget'

const { mail } = vi.hoisted(() => ({
  mail: vi.fn(() => {
    throw new Error('No deliveries during replay')
  }),
}))
vi.mock('convex/react', () => ({
  useQuery: () => false,
  useAction: () => mail,
  useMutation: () => mail,
}))
const meetingDays = new Map([
  ['nola-dec', '2026-12-01'],
  ['lpsc-aug', '2026-08-12'],
  ['lpsc-dec', '2026-12-16'],
])
const asOf = Date.parse('2026-12-17T18:00:00Z')
const generation = 'read-only-pilot'
const args = { generation }
const p = internal.pipeline
const day = '2026-12-17'
type Observed = Pick<
  ModelReceipt,
  | 'headline'
  | 'plainEnglishSummary'
  | 'tldrBullets'
  | 'status'
  | 'citations'
  | 'extractionModel'
  | 'reviewModel'
  | 'reviewState'
  | 'reviewNotes'
>
type Report = {
  settings: {
    roles: typeof ROLES
    extraction: { version: string; tokens: 8000 | 24000 }
    review: { version: string }
  }
  observations: Array<{
    packet: string
    url: string
    sha: string
    title: string
    readerVersion: string
    candidate: Array<{
      id: string
      label: string
      itemFingerprint?: string
      disposition: string
      reason: string
      identity: Awaited<ReturnType<typeof modelIdentityAtLimit>>
      receipts: Observed[]
    }>
  }>
}

async function readReport(name: string): Promise<Report> {
  const report = JSON.parse(
    await readFile(join(cache, 'models', name + '.json'), 'utf8'),
  ) as Report
  expect(report.settings.roles).toEqual(ROLES)
  return report
}

// The first run retained the text, status and evidence only. Give the test
// renderer neutral fields. No heat, money or classification result is scored.
function firstRunDisplay(row: Observed, report: Report): ModelReceipt {
  return {
    ...row,
    jurisdictionSlug: 'orleans-parish',
    category: 'other',
    // The production query excludes zero. Use its minimum eligible test score.
    citizenHeatScore: 1,
    heatSignals: [],
    heatReason: 'Unscored test',
    heatModelScore: 0,
    heatModelSignals: [],
    moneyImpact: { summary: '' },
    nextDeadline: {},
    videoBrief: { hook: '', beats: [] },
    promptVersions: {
      extraction: report.settings.extraction.version,
      review: report.settings.review.version,
    },
    searchText: [row.headline, ...row.tldrBullets].join(' '),
  }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test.runIf(process.env.RUN_V2_JOURNEY === '1')(
  'the five real pilot items reach private history, proof, search, Ask and no-send mail and stay separate',
  async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(asOf)
    configure()
    vi.stubEnv('PUBLIC_SITE_URL', 'https://live.example.invalid')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('No network during an offline replay')
      }),
    )
    const t = convexTest(schema, modules)
    const publicCopy = convexTest(schema, modules)
    const packets = await fixtures()
    await t.mutation(p.queue.start, {
      generation,
      mode: 'replay',
      asOfDay: day,
      sourceSlugs: ['lpsc', 'orleans-parish'],
    })
    const exported: ReplayInput[] = []
    const primary = await readReport('pilot-01')
    const tail = await readReport('psc-02')
    const expected = new Map<
      string,
      { slug: string; page: number; sha: string; url: string; id: string }
    >()
    for (const packet of packets) {
      const { sourceSlug, title, url, recordKind, bytes, sha, readerVersion } =
        packet
      const source = configuration(sourceSlug)
      const report = sourceSlug === 'lpsc' ? tail : primary
      const saved = report.observations.find((o) => o.packet === packet.packet)!
      expect(saved).toMatchObject({ url, sha, title, readerVersion })
      const meetingDay = meetingDays.get(packet.packet)!
      const storageId = await t.run((ctx) =>
        ctx.storage.store(new Blob([bytes!], { type: 'application/pdf' })),
      )
      const scanId = await t.mutation(p.archive.stage, {
        generation,
        listingKey: listingInfo(source)[0].listingKey,
        document: { url, title, recordKind, meetingDay },
        raw: {
          storageId,
          bytes: bytes!.length,
          contentType: 'application/pdf',
          digest: sha,
          finalUrl: url,
        },
      })
      await t.action(p.worker.step, args)
      const scan = await t.run((ctx) => ctx.db.get('pipelineScans', scanId))
      expect(scan, packet.packet).toMatchObject({
        pages: packet.pages,
        held: 0,
        failed: 0,
        versions: 1,
      })
      // Prioritize the captured targets. Leave unmeasured work queued and
      // unverified. This does not claim a complete source check.
      const jobs = await t.run(async (ctx) => {
        const rows = await ctx.db
          .query('pipelineJobs')
          .withIndex('by_scanId_and_state', (q) =>
            q.eq('scanId', scanId).eq('state', 'queued'),
          )
          .take(500)
        const result = []
        for (const job of rows) {
          await ctx.db.patch('pipelineJobs', job._id, { dueAt: asOf + 60_000 })
          const item = await ctx.db.get('pipelineItems', job.itemId!)
          if (
            item &&
            packet.items.some((i) => i.itemFingerprint === item.fingerprint)
          )
            result.push({ jobId: job._id, item })
        }
        return result
      })
      expect(jobs).toHaveLength(packet.items.length)
      for (const target of packet.items) {
        const capture = saved.candidate.find((c) => c.id === target.id)!
        expect(capture.disposition).toBe('verified')
        expect(capture.receipts).toHaveLength(1)
        const { item, jobId } = jobs.find(
          (j) => j.item.fingerprint === target.itemFingerprint,
        )!
        expect(item.label).toBe(capture.label)
        const identity = await modelIdentityAtLimit(
          {
            url,
            title,
            sourceSlug,
            sourceName: source.name,
            sourceCategory: source.category,
            jurisdictionSlug: source.jurisdictionSlug,
            recordKind,
            readerVersion,
            text: item.evidence,
            itemText: item.itemText,
            itemFingerprint: item.fingerprint,
          },
          report.settings.extraction.tokens,
        )
        expect(identity, target.id).toEqual(capture.identity)
        const row = capture.receipts[0]
        expect(row.reviewState).toBe('verified')
        expect(row.citations.length).toBeGreaterThan(0)
        for (const c of row.citations) {
          expect(c.url).toBe(url)
          expect(appearsInRecord(c.quote, item.evidence), target.id).toBe(true)
          expect(locateQuote(c.quote, item.evidence)).toBe(c.pageOrSection)
        }
        const receipt =
          report === primary
            ? firstRunDisplay(row, report)
            : (row as ModelReceipt)
        await t.run((ctx) =>
          ctx.db.patch('pipelineJobs', jobId, { dueAt: asOf }),
        )
        const ticket = await t.mutation(p.queue.claimNext, args)
        expect(ticket?.jobId).toBe(jobId)
        const result = {
          disposition: 'verified' as const,
          reason: capture.reason,
          fingerprint: identity.fingerprint,
          verified: [receipt],
          flagged: [],
        }
        exported.push({
          title,
          url,
          recordKind,
          sha,
          meetingDay,
          itemFingerprint: item.fingerprint,
          evidenceDigest: item.digest,
          result,
        })
        expect(await t.mutation(p.results.accept, { ...ticket!, result })).toBe(
          true,
        )
        expect(await t.mutation(p.results.accept, { ...ticket!, result })).toBe(
          false,
        )
        const current = await t.run(async (ctx) =>
          (await ctx.db.query('pipelineDrafts').take(6)).find(
            (d) => d.itemId === item._id,
          ),
        )
        const view = await t.query(p.preview.inspectDetail, {
          generation,
          draftId: current!._id,
          asOf,
        })
        expect(
          view,
          target.id + ' ' + (current?.displayHold ?? current?.status),
        ).toBeTruthy()
        if (target.id === 'PSC-37882-subpoena') {
          expect(view!.omittedBullets).toEqual([2])
          expect(
            view!.citations.some(
              (c) =>
                c.pageOrSection === 'Page 1' &&
                c.quote.includes('FOSTER CAMPBELL'),
            ),
          ).toBe(true)
          expect(current!.receipt.tldrBullets[2]).toContain('23 residents')
          expect(current!.searchText).not.toContain('23 residents')
          expect(JSON.stringify(view)).not.toContain('23 residents')
        }
        const slug = target.id.toLowerCase()
        expected.set(receipt.headline, {
          id: target.id,
          slug,
          url,
          sha,
          page: target.page,
        })
        // A second in-memory test instance exercises the production query
        // shapes. No mutation in the real app can publish this projection.
        await publicCopy.run(async (ctx) => {
          const {
            slug: agency,
            name,
            jurisdictionSlug,
            category,
            rootUrl,
            allowedHosts,
            cadenceHours,
          } = source
          const found = await ctx.db
            .query('sources')
            .withIndex('by_slug', (q) => q.eq('slug', agency))
            .unique()
          const sourceId =
            found?._id ??
            (await ctx.db.insert('sources', {
              slug: agency,
              name,
              jurisdictionSlug,
              category,
              rootUrl,
              allowedHosts,
              cadenceHours,
              adapterType: 'fixture',
              status: 'active',
            }))
          const existing = await ctx.db
            .query('sourceDocuments')
            .filter((q) => q.eq(q.field('url'), url))
            .first()
          const documentId =
            existing?._id ??
            (await ctx.db.insert('sourceDocuments', {
              sourceId,
              url,
              title,
              publishedDate: meetingDay,
              contentHash: sha,
              extractedText: packet.items.map((i) => i.text).join('\n'),
              extractedTextTruncated: false,
              status: 'extracted',
              fetchedAt: asOf,
            }))
          await ctx.db.insert('receipts', {
            ...receipt,
            citations: view!.citations,
            tldrBullets: view!.bullets,
            searchText: current!.searchText,
            slug,
            sourceId,
            documentId,
            publishedAt: asOf,
            trackerIds: [],
            filmedStatus: 'unfilmed',
          })
        })
      }
    }
    const held = await t.run(async (ctx) =>
      (
        await ctx.db
          .query('pipelineJobs')
          .withIndex('by_generation_and_state_and_expiresAt', (q) =>
            q.eq('generation', generation).eq('state', 'held'),
          )
          .take(10)
      ).map((j) => j.reason),
    )
    expect(held).toEqual([])
    const feed = await t.query(p.preview.inspectFeed, { generation, asOf })
    expect(feed.held).toBe(0)
    expect(feed.cards).toHaveLength(5)
    expect(new Set(feed.cards.map((c) => c.matterKey)).size).toBe(5)
    const publicItems = await publicCopy.query(api.receipts.public.rankedFeed, {
      today: day,
      limit: 20,
    })
    expect(new Set(publicItems.items.map((r) => r.headline))).toEqual(
      new Set(expected.keys()),
    )
    for (const card of feed.cards) {
      const target = expected.get(card.headline)!
      const details = await t.query(p.preview.inspectDetail, {
        generation,
        asOf,
        draftId: card.draftId,
      })
      expect(details).toBeTruthy()
      expect(details!.originalDigest).toBe(target.sha)
      expect(details!.mail).toMatchObject({
        instantHold: 'not_live',
        weeklyHold: 'not_live',
      })
      expect(details!.mail.instant).not.toContain('live.example.invalid')
      expect(details!.mail.weekly).not.toContain('live.example.invalid')
      expect(details!.askExcerpt.length).toBeGreaterThan(20)
      expect(
        details!.citations.some(
          (c) => c.pageOrSection === 'Page ' + target.page,
        ),
      ).toBe(true)
      const html = renderToStaticMarkup(
        createElement(RecordReview, { view: details! }),
      )
      expect(html).toContain(target.url)
      expect(html).toContain('Page ' + target.page)
      expect(html).toContain('No delivery')
      const bySlug = await publicCopy.query(api.receipts.public.bySlug, {
        slug: target.slug,
      })
      expect(bySlug?.headline).toBe(card.headline)
      expect(bySlug?.citations).toEqual(details!.citations)
      if (target.id.startsWith('NOLA')) {
        expect(
          details!.citations.some(
            (c) => /NAYS:.*0/i.test(c.quote) && /Hughes/.test(c.quote),
          ),
        ).toBe(true)
      }
      const display = receiptDisplay(bySlug!, day)
      expect(card.status).toBe(display.status)
      if (
        target.id.includes('settlement') ||
        target.id.includes('intervention')
      ) {
        expect(display.historical).toBe(true)
        expect(card.note).toContain("haven't verified the result")
        expect(details!.nextCheck).toBeDefined()
      } else {
        expect
          .soft(details!.actions[0].tally ?? 'missing', target.id)
          .toMatch(target.id.includes('PSC') ? /3\D+1/ : /5\D+0/)
      }
    }
    const docket = await t.query(p.preview.inspectFeed, {
      generation,
      asOf,
      search: 'U-37882',
    })
    expect(docket.cards).toHaveLength(3)
    const local = await t.query(p.preview.inspectFeed, {
      generation,
      asOf,
      parish: 'orleans-parish',
    })
    expect(local.cards).toHaveLength(2)
    const arts = await publicCopy.query(api.receipts.public.search, {
      text: 'Arts Council',
    })
    expect(arts.some((r) => r.slug === 'nola-54')).toBe(true)
    const answer = await publicCopy.query(internal.ask.retrieve, {
      question:
        'What did the New Orleans City Council decide about public art?',
    })
    expect(answer.receipts.some((r) => r.headline === arts[0].headline)).toBe(
      true,
    )
    // The same records now pass through the real public queries. This
    // release is deliberately incomplete and must never escape the fixture.
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:8081')
    vi.stubEnv('PUBLIC_SITE_URL', 'https://restore.invalid')
    vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
    for (const key of ['PIPELINE_SHADOW_ENABLED', 'SOURCE_MONITORING_ENABLED'])
      vi.stubEnv(key, 'false')
    for (const key of [
      'GEMINI_API_KEY',
      'OPENROUTER_API_KEY',
      'OPENAI_API_KEY',
      'PIPELINE_RELEASE_SHA256',
    ])
      vi.stubEnv(key, undefined)
    await t.mutation(p.queue.setState, { generation, state: 'paused' })
    let row = await t.mutation(p.releaseBuild.begin, {
      generation,
      rehearsal: true,
    })
    const publicReads = api.receipts.public
    const readFeed = () =>
      t.query(publicReads.rankedFeed, { today: day, limit: 20 })
    const read = (key: string) =>
      t.query(publicReads.bySlug, { slug: 'decision-' + key })
    for (let n = 0; n < 10 && row.state === 'building'; n++) {
      expect((await readFeed()).items).toHaveLength(0)
      row = await t.mutation(p.releaseBuild.advance, {
        generation,
        digest: row.digest,
      })
    }
    expect(row).toMatchObject({
      state: 'ready',
      phase: 'done',
      scanned: 5,
      problems: [],
    })
    expect(row.visible + row.archived).toBe(5)
    const reason =
      'Check the local council and commission against saved originals.'
    expect(
      await t.mutation(p.release.activate, {
        generation,
        epoch: 0,
        expectedDigest: row.digest,
        reason,
      }),
    ).toMatchObject({ epoch: 1, sender: 'paused' })
    const head = await readFeed()
    expect(head.items).toHaveLength(row.visible)
    expect(new Set(head.items.map((r) => r.slug)).size).toBe(row.visible)
    const ps = await t.query(publicReads.search, { text: 'U-37882' })
    const proposals = feed.cards.filter(
      (c) => c.jurisdictionSlug === 'louisiana' && c.note?.includes('verified'),
    )
    expect(proposals).toHaveLength(2)
    expect(ps.map((r) => r.slug)).toEqual(
      expect.arrayContaining(proposals.map((c) => 'decision-' + c.matterKey)),
    )
    const hits = await t.query(publicReads.search, { text: 'Arts Council' })
    expect(hits.some((r) => r.headline === arts[0].headline)).toBe(true)
    const byQuestion = await t.query(internal.ask.retrieve, {
      question:
        'What did the New Orleans City Council decide about public art?',
      jurisdictionSlug: 'orleans-parish',
    })
    expect(
      byQuestion.receipts.some((r) => r.headline === hits[0].headline),
    ).toBe(true)
    for (const card of feed.cards) {
      const r = await read(card.matterKey)
      expect(r?.headline).toBe(card.headline)
      expect(
        r?.citations.some((c) => c.url === expected.get(card.headline)?.url),
      ).toBe(true)
      expect(r?.decision?.matterKey).toBe(card.matterKey)
      if (!r!.decision!.archived) {
        const detail = await t.query(internal.ask.receiptContext, {
          slug: r!.slug,
        })
        expect(detail?.recordUrl).toBe(expected.get(card.headline)?.url)
        expect(detail?.recordText.length).toBeGreaterThan(20)
      }
      const status = renderToStaticMarkup(
        createElement(RecordStatus, { receipt: r!, today: day }),
      )
      if (card.note?.includes('verified'))
        expect(r?.decision?.nextCheck).toBeDefined()
      if (r?.decision?.tally) expect(status).toContain(r.decision.tally)
      if (!r?.decision?.archived) {
        const follow = renderToStaticMarkup(
          createElement(QuestionFollow, {
            matterKey: card.matterKey,
            question: r!.decision!.question,
          }),
        )
        expect(follow).toContain('Follow this question')
        expect(follow).toContain('Question alerts are paused.')
      }
    }
    expect(
      await t.mutation(p.release.rollback, { generation, epoch: 1, reason }),
    ).toMatchObject({ epoch: 2, sender: 'paused' })
    expect((await readFeed()).items).toHaveLength(0)
    for (const card of feed.cards)
      expect((await read(card.matterKey))?.decision?.archived).toBe(true)
    expect(await t.run((ctx) => ctx.db.query('receipts').first())).toBeNull()
    expect(
      await t.run((ctx) => ctx.db.query('emailSubscribers').first()),
    ).toBeNull()
    const scratch = process.env.V2_EXPORT_FOR_RESTORE
    if (scratch) {
      expect(scratch).toMatch(/^drill-[a-z0-9]{8}$/i)
      expect(exported).toHaveLength(5)
      await writeFile(
        join(cache, scratch, 'captured.json'),
        JSON.stringify(exported),
        { mode: 0o600, flag: 'wx' },
      )
    }
    expect(mail).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  },
  120_000,
)
