// Shared offline test factories for convex/pipeline/*.test.ts.
// Web-API-only (no vitest, node:crypto, or Buffer) because convex/test.setup.ts
// globs all non-*.test.ts files for edge-runtime tests.
import type { TestConvex } from 'convex-test'
import { internal } from '../_generated/api'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import { sha256HexOfText } from '../lib/hashing'
import { enforceHeatBand } from '../receipts/heat'
import { reviewedFields } from '../receipts/pipeline'
import { cleanDraft } from '../receipts/testDocument.fixture'
import type schema from '../schema'
import type { JurisdictionSlug, ReceiptStatus } from '../validators'

export type PipelineHarness = TestConvex<typeof schema>

const { queue, archive, worker, results, historyLegacy } = internal.pipeline
const encoder = new TextEncoder()

export function decisionResponse(
  lane: 'standard' | 'high_heat' | 'archive_only' = 'standard',
  cost = true,
) {
  return Response.json({
    answers: {
      has_consequential_impact: {
        noul: lane === 'archive_only' ? 0.01 : 0.81,
        confidence: 0.99,
      },
      is_routine_or_ceremonial_only: {
        noul: lane === 'archive_only' ? 0.99 : 0.01,
      },
      lane: { choice: lane, confidence: 0.9 },
    },
    ...(cost && { usage: { total_input_tokens: 1000 } }),
  })
}

export function chatResponse(model: string, reply: unknown) {
  return Response.json({
    model,
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify(reply) } },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 1000 },
  })
}

export async function storeTextRaw(
  t: PipelineHarness,
  text: string,
  url: string,
) {
  const [storageId, digest] = await Promise.all([
    t.run((ctx) => ctx.storage.store(new Blob([text]))),
    sha256HexOfText(text),
  ])
  return {
    storageId,
    digest,
    bytes: encoder.encode(text).byteLength,
    contentType: 'text/plain',
    finalUrl: url,
  }
}

export async function claimStage(
  t: PipelineHarness,
  generation: string,
  stage: Doc<'pipelineJobs'>['stage'],
) {
  const ticket = await t.mutation(queue.claimNext, { generation })
  if (!ticket) throw new Error('No ' + stage + ' ticket.')
  const job = await t.run((ctx) => ctx.db.get('pipelineJobs', ticket.jobId))
  if (job?.stage !== stage)
    throw new Error(`Expected ${stage} job, got ${job?.stage ?? 'missing'}.`)
  return { ticket, job }
}

type DraftPatch = Parameters<typeof cleanDraft>[0]
export type HeatSignal = Doc<'receipts'>['heatSignals'][number]

export async function patchWithUndo<TTable extends TableNames>(
  t: PipelineHarness,
  table: TTable,
  id: Id<TTable>,
  patch: Record<string, unknown>,
): Promise<() => Promise<void>> {
  const keys = Object.keys(patch)
  const prev = await t.run(async (ctx) => {
    const row = (await ctx.db.get(table, id)) as Record<string, unknown> | null
    if (!row) throw new Error(`Missing ${table} row for patch.`)
    const saved: Record<string, unknown> = {}
    for (const key of keys) if (row[key] !== undefined) saved[key] = row[key]
    await ctx.db.patch(table, id, patch as never)
    return saved
  })
  return async () => {
    await t.run((ctx) => {
      const restore: Record<string, unknown> = {}
      for (const key of keys) restore[key] = prev[key]
      return ctx.db.patch(table, id, restore as never)
    })
  }
}

export function verifiedReceipt(
  document: {
    url: string
    title: string
    sourceName?: string
    jurisdictionSlug?: JurisdictionSlug
    recordKind?: 'agenda' | 'minutes' | 'other'
    meetingDay?: string
    postedDay?: string
  },
  text: string,
  draft: DraftPatch,
  opts?: {
    heatScore?: number
    heatSignals?: HeatSignal[]
    reviewNotes?: string
    extractionModel?: string
    reviewModel?: string
  },
) {
  const signals: readonly HeatSignal[] = opts?.heatSignals ??
    draft?.heatSignals ?? ['budget']
  return reviewedFields(
    {
      ...document,
      sourceName: document.sourceName ?? 'Synthetic board',
      jurisdictionSlug: document.jurisdictionSlug ?? 'louisiana',
      text,
    },
    cleanDraft(draft),
    opts?.extractionModel ?? 'gemini-4-neon',
    {
      reviewModel: opts?.reviewModel ?? 'meta/muse-ember-1.1',
      decision: {
        reviewState: 'verified',
        reviewNotes: opts?.reviewNotes ?? 'Fixture.',
        heat: enforceHeatBand(opts?.heatScore ?? 65, signals),
      },
    },
  )
}

export async function acceptNextModelItem(
  t: PipelineHarness,
  generation: string,
  document: {
    url: string
    title: string
    sourceName?: string
    jurisdictionSlug?: JurisdictionSlug
    recordKind?: 'agenda' | 'minutes' | 'other'
    meetingDay?: string
    postedDay?: string
  },
  draft: DraftPatch,
  opts?: {
    heatScore?: number
    heatSignals?: HeatSignal[]
    reviewNotes?: string
  },
) {
  const { ticket, job } = await claimStage(t, generation, 'model')
  const item = await t.run(async (ctx) =>
    job.itemId ? await ctx.db.get('pipelineItems', job.itemId) : null,
  )
  if (!item) throw new Error('Missing sealed item.')
  const receipt = verifiedReceipt(document, item.evidence, draft, opts)
  const accepted = await t.mutation(results.accept, {
    ...ticket,
    result: {
      disposition: 'verified',
      reason: 'Fixture.',
      fingerprint: item.fingerprint,
      verified: [receipt],
      flagged: [],
    },
  })
  if (!accepted) throw new Error('Draft was not accepted.')
  const loaded = await t.run(async (ctx) => {
    const draftRow = await ctx.db
      .query('pipelineDrafts')
      .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
      .first()
    const evidence = await ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_itemKey', (q) =>
        q.eq('generation', generation).eq('itemKey', item.itemKey),
      )
      .first()
    return { draftRow, evidence }
  })
  if (
    !loaded.draftRow?.eventKey ||
    !loaded.draftRow.matterKey ||
    !loaded.evidence
  )
    throw new Error('Missing stored draft or history evidence.')
  return {
    draftId: loaded.draftRow._id,
    jobId: ticket.jobId,
    eventKey: loaded.draftRow.eventKey,
    matterKey: loaded.draftRow.matterKey,
    evidenceId: loaded.evidence._id,
    evidence: loaded.evidence,
    versionId: loaded.draftRow.versionId,
    generation,
    item,
    receipt,
  }
}

export type SyntheticMotionOptions = {
  generation: string
  number: number
  amount?: number
  postedDay?: string
  meetingDay?: string
  upcoming?: boolean
  status?: ReceiptStatus
  statement?: string
  footer?: string
  url?: string
  sourceSlug?: string
  via?: 'stage' | 'stage-raw' | 'discover'
  heatScore?: number
  heatSignals?: HeatSignal[]
  headline?: string
  deadline?: string | null
}

// Stage a synthetic resolution/minutes packet through real archive, reader,
// model claim, and history verification paths without live network calls.
export async function stageSyntheticMotion(
  t: PipelineHarness,
  opts: SyntheticMotionOptions,
) {
  const {
    generation,
    number,
    amount = 5_000_000,
    postedDay = '2026-12-21',
    upcoming = false,
    sourceSlug = 'lpsc',
    via = 'stage',
  } = opts
  const status: ReceiptStatus =
    opts.status ?? (upcoming ? 'upcoming_vote' : 'approved')
  const isAgenda = upcoming || status === 'upcoming_vote'
  const recordKind = isAgenda ? ('agenda' as const) : ('minutes' as const)
  const heading = 'RESOLUTION NO. 2026-' + number
  const statement =
    opts.statement ??
    (isAgenda
      ? 'The board will vote on the school roof budget on December 22, 2026.'
      : `The board approved a $${amount.toLocaleString('en-US')} budget for the school roof. The motion passed 4:1.`)
  const text = [
    heading,
    'School facilities committee. The following item concerns the district budget.',
    statement,
    opts.footer,
  ]
    .filter(Boolean)
    .join('\n')
  const url =
    opts.url ??
    `https://lpsc.louisiana.gov/docs/test-only/${recordKind}-${number}-${amount}.txt`
  const document = {
    title: isAgenda ? 'Synthetic agenda' : 'Synthetic minutes',
    url,
    recordKind,
    postedDay,
    meetingDay: opts.meetingDay ?? (isAgenda ? '2026-12-22' : '2026-12-21'),
  }
  const raw = await storeTextRaw(t, text, url)
  if (via === 'discover') {
    await t.mutation(queue.refresh, { generation, sourceSlug })
    const { ticket: discover } = await claimStage(t, generation, 'discover')
    await t.mutation(archive.discoverBatch, {
      ...discover,
      documents: [document],
      last: true,
      incomplete: false,
    })
    const { ticket: fetchJob } = await claimStage(t, generation, 'fetch')
    await t.mutation(archive.acceptFetch, { ...fetchJob, raw })
  } else if (via === 'stage-raw') {
    await t.mutation(archive.stage, {
      generation,
      listingKey: sourceSlug + ':0',
      document,
      raw,
    })
  } else {
    await t.mutation(archive.stage, {
      generation,
      listingKey: sourceSlug + ':0',
      document,
    })
    const { ticket: fetchJob } = await claimStage(t, generation, 'fetch')
    await t.mutation(archive.acceptFetch, { ...fetchJob, raw })
  }
  const { ticket: read } = await claimStage(t, generation, 'read')
  await t.action(worker.process, read)
  const heatSignals: HeatSignal[] = opts.heatSignals ?? ['budget']
  const stored = await acceptNextModelItem(
    t,
    generation,
    document,
    {
      headline: opts.headline ?? statement,
      plainEnglishSummary: statement,
      tldrBullets: [statement],
      category: 'utilities',
      status,
      whoIsAffected: null,
      heatSignals,
      heatReason: 'Roof budget.',
      moneyImpact: {
        summary:
          isAgenda || status === 'proposed' ? 'No amount stated.' : statement,
        amountUsd: isAgenda || status === 'proposed' ? null : amount,
      },
      nextDeadline: {
        date:
          opts.deadline !== undefined
            ? opts.deadline
            : isAgenda
              ? document.meetingDay
              : null,
        action: null,
      },
      citations: [{ quote: heading }, { quote: statement }],
    },
    { heatScore: opts.heatScore ?? 68, heatSignals },
  )
  return {
    ...stored,
    url,
    heading,
    statement,
    text,
    document,
  }
}

export type StagedMotion = Awaited<ReturnType<typeof stageSyntheticMotion>>

export async function seedLegacyLinkedReceipt(
  t: PipelineHarness,
  row: Pick<StagedMotion, 'url' | 'text' | 'receipt'>,
  opts?: { slug?: string; reviewer?: string; reason?: string },
) {
  const slug = opts?.slug ?? 'old-vote'
  const [contentHash, sourceId] = await Promise.all([
    sha256HexOfText(row.text),
    seedTestSource(t, {
      rootUrl: new URL(row.url).origin,
      allowedHosts: [new URL(row.url).hostname],
      adapterType: 'fixture',
    }),
  ])
  const receiptId = await t.run(async ({ db }) => {
    const documentId = await db.insert('sourceDocuments', {
      sourceId,
      url: row.url,
      title: 'Synthetic minutes',
      contentHash,
      extractedText: row.text,
      extractedTextTruncated: false,
      publishedDate: '2026-12-21',
      fetchedAt: Date.now(),
      status: 'extracted',
    })
    return db.insert('receipts', {
      ...row.receipt,
      slug,
      sourceId,
      documentId,
      publishedAt: Date.now(),
      trackerIds: [],
      filmedStatus: 'unfilmed',
    })
  })
  const link = async (event: Pick<StagedMotion, 'generation' | 'evidence'>) => {
    const key = { generation: event.generation, receiptSlug: slug }
    const original = await t.query(historyLegacy.byReceipt, key)
    if (!original) throw new Error('No original claim.')
    return t.mutation(historyLegacy.link, {
      ...key,
      reviewer: opts?.reviewer ?? 'test',
      reason: opts?.reason ?? 'Reviewed the synthetic stored motion.',
      citationIndex: 1,
      evidenceId: event.evidence._id,
      expectedDigest: original.digest,
      passage: event.evidence.citations[1].quote,
      legacyCitationIndex: 1,
      claimKeys: original.unlinked,
    })
  }
  const deliver = (
    subscriberId: Doc<'emailSubscribers'>['_id'],
    status: 'sent' | 'queued' | 'failed',
    week?: string,
  ) =>
    t.run((ctx) =>
      ctx.db.insert('emailDeliveries', {
        subscriberId,
        status,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        receiptIds: [receiptId],
        kind: week ? 'weekly_roundup' : 'instant_alert',
        idempotencyKey: week
          ? 'weekly:' + subscriberId + ':' + week
          : 'instant:' + subscriberId + ':' + receiptId,
      }),
    )
  return { receiptId, link, deliver }
}

export function seedTestSource(
  t: PipelineHarness,
  overrides: Partial<Omit<Doc<'sources'>, '_id' | '_creationTime'>> = {},
) {
  return t.run((ctx) =>
    ctx.db.insert('sources', {
      slug: 'lpsc',
      name: 'Test board',
      jurisdictionSlug: 'louisiana',
      category: 'utility',
      rootUrl: 'https://lpsc.louisiana.gov',
      allowedHosts: ['lpsc.louisiana.gov'],
      adapterType: 'html',
      cadenceHours: 24,
      status: 'active',
      ...overrides,
    }),
  )
}

export async function seedTestUser(
  t: PipelineHarness,
  email: string,
  now: number,
) {
  const subject = await t.run((ctx) =>
    ctx.db.insert('users', {
      email,
      googleAccountId: email,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
      lastSignedInAt: now,
    }),
  )
  return { subject, session: t.withIdentity({ subject }) }
}
