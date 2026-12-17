// @vitest-environment node
// Four pinned PDFs, two archived OCR files and ten saved model decisions.
// New items in each packet remain queued. This rehearsal never starts a
// live generation or substitutes a fresh provider reply for a missing one.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { convexTest } from 'convex-test'
import { afterEach, expect, test, vi } from 'vitest'

import { internal } from '../convex/_generated/api'
import { hasIndependentReview } from '../convex/ai/models'
import { configuration, listingInfo } from '../convex/pipeline/catalog'
import { modelIdentityAtLimit } from '../convex/pipeline/modelCalls'
import { MAX_PACKET_ITEMS } from '../convex/pipeline/segments'
import { appearsInRecord, locateQuote } from '../convex/receipts/locators'
import schema from '../convex/schema'
import { modules } from '../convex/test.setup'
import { fixtures as originals } from '../scripts/v2-read-fixtures'
import { digest, ROLES } from './v2-model-budget'
import { cache, fixtures } from './v2-model-fixtures'
import { configure, loadRecording } from './v2-model-recordings'

const generation = 'read-only-extended'
const asOfDay = '2026-12-17'
const asOf = Date.parse(asOfDay + 'T18:00:00Z')
const pipeline = internal.pipeline
const meetings = new Map([
  ['bossier', '2026-12-01'],
  ['plaquemines', '2026-12-10'],
  ['gonzales', '2026-12-14'],
])
const expected = new Map([
  ['BOS-160', '5-1'],
  ['PLAQ-26-193', '7-0'],
  ['LAF-SA1', 'denied'],
])
const held = [
  'BOS-158',
  'GON-17',
  'GON-18',
  'LAF-1GA',
  'LAF-52GA',
  'PLAQ-26-353',
  'PLAQ-9a1',
]

type Saved = ReturnType<typeof loadRecording>
function checkedCall(report: Saved, target: string) {
  const record = report.calls
    .map((call, i) => ({ call, reply: report.recordings[i] }))
    .filter(({ call }) => call.arm === 'item' && call.target === target)
  const reviews = record.filter(({ call }) => call.role === 'MODEL_REVIEW')
  const extractions = record.filter(
    ({ call }) => call.purpose === 'receipt_extraction',
  )
  expect(reviews.length, target).toBe(1)
  expect(extractions.length, target).toBeGreaterThan(0)
  for (const { call, reply } of record) {
    expect(call.outcome, target).toBe('success')
    expect(reply.wireDigest, target).toBe(call.wireDigest)
    expect(digest(JSON.stringify(reply.answer)), target).toBe(
      reply.answerDigest,
    )
  }
  return {
    extraction: extractions.at(-1)!.call.servedModel,
    review: reviews[0].call.servedModel,
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test.runIf(process.env.RUN_V2_MODEL_EXTENDED_JOURNEY === 'captures')(
  'stages four pinned documents and preserves three verified results and seven review holds without publication',
  async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(asOf)
    configure()
    vi.stubEnv('PUBLIC_SITE_URL', 'https://live.example.invalid')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('No network during a recorded rehearsal.')
      }),
    )
    const first = loadRecording('extended-01')
    const extraction = loadRecording('plaq-02')
    const repair = loadRecording('plaq-03')
    expect(extraction.first).toBe('extended-01')
    expect(repair.first).toBe('plaq-02')
    for (const report of [first, extraction, repair]) {
      expect(report.settings.roles).toEqual(ROLES)
      expect(report.settings.asOfDay).toBe(asOfDay)
      expect(report.settings.extraction.tokens).toBe(
        report === first ? 24000 : 8000,
      )
      expect(report.settings.review.tokens).toBe(16000)
    }
    const packets = await fixtures('extended')
    expect(packets.length).toBe(4)
    expect(packets.reduce((count, p) => count + p.pages, 0)).toBe(535)
    expect(packets.reduce((count, p) => count + (p.ocrPages ?? 0), 0)).toBe(93)
    const t = convexTest(schema, modules)
    await t.mutation(pipeline.queue.start, {
      generation,
      mode: 'replay',
      asOfDay,
      sourceSlugs: packets.map((p) => p.sourceSlug),
    })
    const verified: string[] = []
    const hidden: string[] = []
    for (const packet of packets) {
      const {
        sourceSlug,
        url,
        title,
        recordKind,
        bytes,
        sha,
        readerVersion,
        ocrDigest,
      } = packet
      if (!bytes) throw new Error('Missing original packet bytes.')
      const key = packet.packet
      const saved = first.observations.find((o) => o.packet === key)!
      expect(saved, key).toMatchObject({
        url,
        title,
        sourceSlug,
        recordKind,
        sha,
        readerVersion,
        pages: packet.pages,
        ocrPages: packet.ocrPages,
      })
      expect(saved.ocrDigest, key).toBe(ocrDigest)
      const source = configuration(sourceSlug)
      const meetingDay = meetings.get(key)
      const selection = meetingDay ? 'current' : 'unresolved'
      const listing = listingInfo(source)[key === 'budget' ? 1 : 0]
      const storageId = await t.run((ctx) =>
        ctx.storage.store(new Blob([bytes], { type: 'application/pdf' })),
      )
      let ocrStorageId
      if (ocrDigest) {
        const original =
          key === 'budget' ? originals.budget : originals.gonzales
        const archive = await readFile(
          join(cache, 'read', original.name + '.ocr.json'),
        )
        expect(digest(archive), key).toBe(ocrDigest)
        ocrStorageId = await t.run((ctx) =>
          ctx.storage.store(
            new Blob([new Uint8Array(archive)], { type: 'application/json' }),
          ),
        )
      }
      const scanId = await t.mutation(pipeline.archive.stage, {
        generation,
        listingKey: listing.listingKey,
        document: { url, title, recordKind, meetingDay },
        raw: {
          storageId,
          bytes: bytes.length,
          digest: sha,
          contentType: 'application/pdf',
          finalUrl: url,
        },
        ocrStorageId,
      })
      await t.action(pipeline.worker.step, { generation })
      const version = await t.run((ctx) =>
        ctx.db
          .query('pipelineVersions')
          .withIndex('by_generation_and_digest', (q) =>
            q.eq('generation', generation).eq('digest', sha),
          )
          .unique(),
      )
      expect(version?.selection, key).toBe(selection)
      const reading = await t.run((ctx) =>
        ctx.db
          .query('pipelineReadings')
          .withIndex('by_versionId_and_readerVersion_and_ocrDigest', (q) =>
            q
              .eq('versionId', version!._id)
              .eq('readerVersion', readerVersion)
              .eq('ocrDigest', ocrDigest),
          )
          .unique(),
      )
      expect(reading?.sealedAt, key).toBe(asOf)
      expect(reading?.complete, key).toBe(true)
      expect(reading?.pages, key).toBe(packet.pages)
      // Read every page through the regular worker. Only release the
      // captured jobs to the queue for this test.
      await t.run(async (ctx) => {
        const waiting = await ctx.db
          .query('pipelineJobs')
          .withIndex('by_scanId_and_state', (q) =>
            q.eq('scanId', scanId).eq('state', 'queued'),
          )
          .take(MAX_PACKET_ITEMS)
        for (const job of waiting)
          await ctx.db.patch('pipelineJobs', job._id, { dueAt: asOf + 60_000 })
      })
      for (const target of packet.items) {
        const id = target.id
        const initial = saved.candidate.find((c) => c.id === id)!
        const repaired = id === 'PLAQ-26-353'
        const report = repaired ? repair : first
        const observation = report.observations.find((o) => o.packet === key)!
        const capture = observation.candidate.find((c) => c.id === id)!
        if (repaired) {
          const previous = extraction.observations[0].candidate[0]
          expect(initial.disposition).toBe('blocked')
          expect(initial.receipts.length).toBe(0)
          expect(previous.disposition).toBe('blocked')
          expect(previous.receipts.length).toBe(0)
          expect(previous.id).toBe(id)
          expect(previous.identity).toEqual(capture.identity)
          expect(previous.itemFingerprint).toBe(initial.itemFingerprint)
          expect(observation.sha).toBe(sha)
          expect(observation.readerVersion).toBe(readerVersion)
        }
        expect(capture.itemFingerprint, id).toBe(target.itemFingerprint)
        expect(capture.label, id).toBe(target.label)
        expect(capture.receipts.length, id).toBe(1)
        const item = await t.run((ctx) =>
          ctx.db
            .query('pipelineItems')
            .withIndex('by_readingId_and_ordinal', (q) =>
              q.eq('readingId', reading!._id).eq('ordinal', target.ordinal!),
            )
            .unique(),
        )
        if (!item) throw new Error('Missing staged item ' + id)
        expect(item.fingerprint, id).toBe(capture.itemFingerprint)
        expect(item.label, id).toBe(target.label)
        expect(item.itemText === target.itemText, id).toBe(true)
        expect(item.evidence === target.text, id).toBe(true)
        expect(isDeepStrictEqual(item.spans, target.spans), id).toBe(true)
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
          repaired ? 8000 : 24000,
        )
        expect(identity, id).toEqual(capture.identity)
        const receipt = capture.receipts[0]
        const call = checkedCall(report, id)
        expect(receipt.promptVersions, id).toEqual({
          extraction: report.settings.extraction.version,
          review: report.settings.review.version,
        })
        expect(receipt.extractionModel, id).toBe(call.extraction)
        expect(receipt.reviewModel, id).toBe(call.review)
        expect(receipt.reviewModel, id).toBe(ROLES.MODEL_REVIEW_ID)
        expect(
          hasIndependentReview(receipt.extractionModel, receipt.reviewModel),
          id,
        ).toBe(true)
        expect(receipt.citations.length, id).toBeGreaterThan(0)
        for (const c of receipt.citations) {
          expect(c.url === url, id).toBe(true)
          expect(appearsInRecord(c.quote, item.evidence), id).toBe(true)
          expect(locateQuote(c.quote, item.evidence), id).toBe(c.pageOrSection)
        }
        const approved = expected.has(id)
        const disposition = approved ? ('verified' as const) : ('held' as const)
        expect(capture.disposition, id).toBe(disposition)
        expect(receipt.reviewState, id).toBe(approved ? 'verified' : 'flagged')
        const jobId = await t.run(async (ctx) => {
          const job = await ctx.db
            .query('pipelineJobs')
            .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
            .unique()
          if (!job || job.state !== 'queued' || job.scanId !== scanId)
            throw new Error('Missing review job ' + id)
          await ctx.db.patch('pipelineJobs', job._id, { dueAt: asOf })
          return job._id
        })
        const ticket = await t.mutation(pipeline.queue.claimNext, {
          generation,
        })
        expect(ticket?.jobId, id).toBe(jobId)
        const result = {
          disposition,
          reason: capture.reason,
          fingerprint: identity.fingerprint,
          verified: approved ? [receipt] : [],
          flagged: approved ? [] : [receipt],
        }
        expect(
          await t.mutation(pipeline.results.accept, { ...ticket!, result }),
          id,
        ).toBe(true)
        expect(
          await t.mutation(pipeline.results.accept, { ...ticket!, result }),
          id,
        ).toBe(false)
        const row = await t.run(async (ctx) => ({
          draft: await ctx.db
            .query('pipelineDrafts')
            .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
            .unique(),
          item: await ctx.db.get('pipelineItems', item._id),
          job: await ctx.db.get('pipelineJobs', jobId),
        }))
        expect(row.job?.state, id).toBe(approved ? 'done' : 'held')
        expect(row.item?.disposition, id).toBe(disposition)
        expect(row.item?.modelFingerprint, id).toBe(identity.fingerprint)
        expect(row.draft?.status, id).toBe(approved ? 'verified' : 'flagged')
        expect(isDeepStrictEqual(row.draft?.receipt, receipt), id).toBe(true)
        const detail = await t.query(pipeline.preview.inspectDetail, {
          generation,
          asOf,
          draftId: row.draft!._id,
        })
        if (!approved) {
          expect(detail === null, id).toBe(true)
          expect(row.draft?.searchText.length, id).toBe(0)
          expect(row.draft?.eventKey, id).toBeUndefined()
          hidden.push(id)
          continue
        }
        expect(detail !== null, id).toBe(true)
        expect(detail!.originalDigest, id).toBe(sha)
        expect(detail!.readerVersion, id).toBe(readerVersion)
        expect(detail!.card.selection, id).toBe(selection)
        expect(detail!.omittedBullets, id).toEqual([])
        expect(
          detail!.citations.some(
            (c) => c.pageOrSection === 'Page ' + target.page,
          ),
          id,
        ).toBe(true)
        expect(detail!.mail.instantHold, id).toBe('not_live')
        expect(detail!.mail.weeklyHold, id).toBe('not_live')
        if (id === 'LAF-SA1') {
          expect(detail!.actions[0].action, id).toBe('denied')
          expect(
            detail!.citations.some(
              (c) =>
                /^FY 26\/27 General Amendments/.test(c.quote) &&
                c.pageOrSection === 'Page 493',
            ),
            id,
          ).toBe(true)
        } else expect(detail!.actions[0].tally, id).toBe(expected.get(id))
        verified.push(id)
      }
    }
    expect(verified.sort()).toEqual([...expected.keys()].sort())
    expect(hidden.sort()).toEqual(held)
    const feed = await t.query(pipeline.preview.inspectFeed, {
      generation,
      asOf,
    })
    expect(feed.cards.length).toBe(3)
    expect(new Set(feed.cards.map((c) => c.matterKey)).size).toBe(3)
    expect(await t.run((ctx) => ctx.db.query('receipts').first())).toBeNull()
    expect(
      await t.run((ctx) => ctx.db.query('emailSubscribers').first()),
    ).toBeNull()
    expect(await t.run((ctx) => ctx.db.query('aiUsageLogs').first())).toBeNull()
    expect(
      await t.run((ctx) => ctx.db.query('pipelineModelAttempts').first()),
    ).toBeNull()
    expect(
      await t.run((ctx) => ctx.db.query('aiSpendingAllowances').first()),
    ).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  },
  300_000,
)
