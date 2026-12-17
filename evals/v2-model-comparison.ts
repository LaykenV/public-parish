// Paid execution is opt-in in v2-model.test.ts. These are the original PDFs
// and human checks in scripts/replay-pilot.ts, not fresh network downloads.
import { convexTest } from 'convex-test'

import { internal } from '../convex/_generated/api'
import type { Doc } from '../convex/_generated/dataModel'
import { modelIdentity } from '../convex/pipeline/modelCalls'
import { runItemModels } from '../convex/pipeline/models'
import type { ModelInput, ModelReceipt } from '../convex/pipeline/modelSchema'
import { EXTRACTION_PROMPT_VERSION } from '../convex/receipts/extractionPrompt'
import {
  processDocumentWith,
  EXTRACTION_REASONING_EFFORT,
  REVIEW_REASONING_EFFORT,
  EXTRACTION_MAX_COMPLETION_TOKENS,
  REVIEW_MAX_COMPLETION_TOKENS,
} from '../convex/receipts/pipeline'
import { REVIEW_PROMPT_VERSION } from '../convex/receipts/reviewPrompt'
import schema from '../convex/schema'
import { sourceConfig } from '../convex/sources/registry'
import { modules } from '../convex/test.setup'
import type { ComparisonMeter, Journal } from './v2-model-budget'
import { digest, LIMITS, ROLES } from './v2-model-budget'
import type { Packet, Target } from './v2-model-fixtures'
import { linkArchive } from './v2-model-seed'

export { cache, fixtures } from './v2-model-fixtures'
export type { Packet } from './v2-model-fixtures'

const generation = 'frozen-comparison'
const claimToken = 'local-comparison'

// This scores observables for manual inspection. It cannot decide whether
// every claim in an article is true or whether two stories were merged.
function assess(target: Target, rows: (ModelReceipt | Doc<'receipts'>)[]) {
  const matches = rows.flatMap((row) => {
    const text = [
      row.headline,
      row.plainEnglishSummary,
      ...row.tldrBullets,
    ].join(' ')
    if (!target.subject.test(text)) return []
    return [
      {
        status: row.status,
        review: row.reviewState,
        statusMatches:
          target.outcome === 'inspect'
            ? null
            : target.outcome === 'withdrawn'
              ? /withdraw/i.test(text)
              : target.outcome === 'denied'
                ? row.status === 'denied'
                : target.vote || target.outcome === 'approved'
                  ? row.status === 'approved'
                  : ['proposed', 'upcoming_vote'].includes(row.status),
        voteMatches:
          target.outcome && !target.vote
            ? null
            : target.vote
              ? target.vote.test(text)
              : !/\b(?:passed|approved|denied|adopted|voted to)\b|\d\s*[-–:]\s*\d\s*vote/i.test(
                  text,
                ),
        citesPage: row.citations.some(
          (c) => c.pageOrSection === 'Page ' + target.page,
        ),
        citesDocket: target.id.startsWith('PSC-')
          ? /U-37882/i.test(
              text + ' ' + row.citations.map((c) => c.quote).join(' '),
            )
          : null,
      },
    ]
  })
  return { target: target.id, expectedPage: target.page, matches }
}

function inspect(rows: (ModelReceipt | Doc<'receipts'>)[]) {
  return rows.map(
    ({
      headline,
      plainEnglishSummary,
      tldrBullets,
      status,
      citations,
      reviewState,
      reviewNotes,
      reviewModel,
      extractionModel,
    }) => ({
      headline,
      plainEnglishSummary,
      tldrBullets,
      status,
      citations,
      reviewState,
      reviewNotes,
      reviewModel,
      extractionModel,
    }),
  )
}

export async function compare(
  packets: Packet[],
  meter: ComparisonMeter,
  journal: Journal,
) {
  const t = convexTest(schema, modules)
  const now = Date.now()
  const asOfDay = '2026-12-17'
  const settings = {
    baseline: '6fc3978',
    experiment: meter.repairOnly
      ? 'plaq-repair-primary-8000'
      : meter.secondary
        ? packets[0].packet === 'plaquemines'
          ? 'plaq-cached-primary-8000'
          : 'psc-forced-primary-8000'
        : 'comparison',
    asOfDay,
    limits: LIMITS,
    roles: ROLES,
    extraction: {
      version: EXTRACTION_PROMPT_VERSION,
      effort: EXTRACTION_REASONING_EFFORT,
      tokens: EXTRACTION_MAX_COMPLETION_TOKENS,
    },
    review: {
      version: REVIEW_PROMPT_VERSION,
      effort: REVIEW_REASONING_EFFORT,
      tokens: REVIEW_MAX_COMPLETION_TOKENS,
    },
  }
  journal({ event: 'start', ...settings })
  await t.run(async (ctx) => {
    await ctx.db.insert('pipelineGenerations', {
      generation,
      mode: 'shadow',
      state: 'running',
      sourceSlugs: [...new Set(packets.map((p) => p.sourceSlug))],
      asOfDay,
      startedAt: now,
      updatedAt: now,
      allowPaid: true,
      automatic: false,
      cursor: 0,
    })
    await ctx.db.insert('aiSpendingAllowances', {
      scope: 'sources',
      enabled: true,
      chargedMicros: 0,
      allowanceMicros: LIMITS.totalMicros + LIMITS.liveReserveMicros,
      expiresAt: now + 86_400_000,
      updatedAt: now,
    })
  })
  await t.mutation(internal.pipeline.modelLedger.authorize, {
    generation,
    enabled: true,
  })
  const observations = []
  for (const {
    bytes,
    packet,
    url,
    title,
    sha,
    pages,
    sourceSlug,
    readerVersion,
    recordKind,
    ocrDigest,
    ocrPages,
    baseline,
    items,
  } of packets) {
    const source = sourceConfig(sourceSlug)
    if (!source) throw new Error('Source is missing from the registry.')
    const {
      name,
      category,
      jurisdictionSlug,
      rootUrl,
      allowedHosts,
      cadenceHours,
    } = source
    const ids = await t.run(async (ctx) => {
      const scanId = await ctx.db.insert('pipelineScans', {
        generation,
        sourceSlug,
        listingKey: packet,
        startedAt: now,
        found: 1,
        excluded: 0,
        unchanged: 0,
        versions: 1,
        pages,
        items: items.length,
        verified: 0,
        archived: 0,
        pending: items.length,
        held: 0,
        failed: 0,
      })
      const prior = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', sourceSlug))
        .unique()
      const sourceId =
        prior?._id ??
        (await ctx.db.insert('sources', {
          slug: sourceSlug,
          name,
          jurisdictionSlug,
          category,
          rootUrl,
          allowedHosts,
          adapterType: 'comparison',
          cadenceHours,
          status: 'active',
        }))
      const documentId = await ctx.db.insert('sourceDocuments', {
        sourceId,
        url,
        title,
        contentHash: sha,
        extractedText: baseline.text,
        extractedTextTruncated: baseline.truncated,
        fetchedAt: now,
        status: 'fetched',
      })
      return { scanId, documentId }
    })
    const { scanId, documentId } = ids
    const document = { packet, arm: 'document', target: 'all' } as const
    const frozen = {
      packet,
      sourceSlug,
      url,
      title,
      sha,
      pages,
      readerVersion,
      recordKind,
      ocrDigest,
      ocrPages,
      legacyPages: baseline.parsedPages,
      legacyDigest: digest(baseline.text),
      legacyTruncated: baseline.truncated,
    }
    journal({ event: 'packet', ...frozen })
    const result = meter.secondary
      ? { status: 'first_run_only' }
      : baseline.needsOcrFallback
        ? { status: 'held_ocr_required' }
        : await t.action(async (ctx) =>
            processDocumentWith(meter.wrap(ctx, document), documentId),
          )
    meter.check()
    const saved = await t.run(async (ctx) =>
      ctx.db
        .query('receipts')
        .withIndex('by_documentId', (q) => q.eq('documentId', documentId))
        .take(4),
    )
    const old = {
      status: result.status,
      assessments: items.map((item) => assess(item, saved)),
      receipts: inspect(saved),
    }
    journal({
      event: 'result',
      ...document,
      disposition: result.status,
      receipts: saved.length,
    })
    const candidate = []
    for (const {
      id,
      label,
      text,
      itemText,
      itemFingerprint,
      ...target
    } of items) {
      const location = { packet, arm: 'item', target: id } as const
      const started = Date.now()
      const jobId = await t.run(async (ctx) =>
        ctx.db.insert('pipelineJobs', {
          generation,
          sourceSlug,
          scanId,
          stage: 'model',
          lane: 'history',
          state: 'running',
          dueAt: started,
          createdAt: started,
          updatedAt: started,
          attempts: 1,
          claimToken,
          expiresAt: started + 12 * 60_000,
        }),
      )
      const input: ModelInput = {
        generation,
        jobId,
        claimToken,
        itemKey: id,
        versionKey: sha,
        sourceSlug,
        sourceName: name,
        sourceCategory: category,
        jurisdictionSlug,
        title,
        url,
        text,
        itemText,
        itemFingerprint,
        readerVersion,
        allowPaid: true,
        recordKind: recordKind ?? (target.vote ? 'minutes' : 'agenda'),
      }
      await linkArchive(t, input, {
        bytes,
        pages,
        label,
        ordinal: target.ordinal,
        spans: target.spans,
      })
      const identity = await modelIdentity(input)
      journal({ event: 'item', ...location, itemFingerprint, ...identity })
      const response = await t.action(async (ctx) =>
        runItemModels(meter.wrap(ctx, location), input),
      )
      meter.check()
      const rows = [...response.verified, ...response.flagged]
      const { reason, disposition } = response
      journal({
        event: 'result',
        ...location,
        disposition,
        verified: response.verified.length,
        flagged: response.flagged.length,
      })
      candidate.push({
        id,
        label,
        itemFingerprint,
        identity,
        disposition,
        reason,
        assessment: assess({ ...target, id, label }, rows),
        receipts: rows,
      })
    }
    observations.push({ ...frozen, old, candidate })
  }
  const summary = await t.query(internal.pipeline.modelLedger.status, {
    generation,
    state: 'cached',
    limit: 25,
  })
  const metrics = (arm: 'document' | 'item') => {
    const calls = meter.calls.filter((call) => call.arm === arm)
    return {
      calls: calls.length,
      reviews: calls.filter((c) => c.role === 'MODEL_REVIEW').length,
      billedMicros: calls.reduce(
        (total, c) => total + (c.chargedMicros ?? c.micros),
        0,
      ),
      promptTokens: calls.reduce(
        (total, c) => total + (c.promptTokens ?? 0),
        0,
      ),
      completionTokens: calls.reduce(
        (total, c) => total + (c.completionTokens ?? 0),
        0,
      ),
      capStops: meter.blocked.filter((c) => c.arm === arm).length,
    }
  }
  const totals = { document: metrics('document'), item: metrics('item') }
  if (summary.budget?.chargedMicros !== totals.item.billedMicros)
    throw new Error('Shadow charges did not reconcile.')
  const local = await t.run(async (ctx) =>
    ctx.db.query('aiSpendingAllowances').unique(),
  )
  if (
    local?.chargedMicros !==
    totals.document.billedMicros + totals.item.billedMicros
  )
    throw new Error('Source charges did not reconcile.')
  return {
    settings,
    observations,
    totals,
    prior: meter.prior,
    stages: summary.stages,
    calls: meter.calls,
    blocked: meter.blocked,
  }
}
