// @vitest-environment node
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Doc, Id } from '../_generated/dataModel'
import { internal } from '../_generated/api'
import { enforceHeatBand } from '../receipts/heat'
import { reviewedFields } from '../receipts/pipeline'
import { cleanDraft } from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import { legacyNotice, legacyNoticeFor } from './historyLegacyReview'
import { supportsClaim } from './historyLegacyProof'

const {
  queue,
  archive,
  worker,
  results,
  historyReview,
  historyLegacy,
  historyLegacyReview: review,
} = internal.pipeline
const generation = 'candidate'
const operator = {
  reviewer: 'fixture-owner',
  reason: 'Matched the motion to the signed, dated minutes.',
}
const paginationOpts = { numItems: 20, cursor: null }
const now = Date.parse('2026-12-17T17:00:00Z')
const old = Date.parse('2026-09-10T16:00:00Z')
const original = 'The board approved a $5,000,000 budget for the school roof.'
const corrected = 'The board approved a $4,980,000 budget for the school roof.'
const proposal =
  'The board will vote on the school roof budget on December 16, 2026.'
type Decision = FunctionArgs<typeof review.decide>['decisions'][number]
type Registered = NonNullable<FunctionReturnType<typeof review.inspect>>
type Receipt = Doc<'receipts'>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Offline review only.')
    }),
  )
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function setup() {
  const t = convexTest(schema, modules)
  await t.mutation(queue.start, {
    generation,
    mode: 'replay',
    sourceSlugs: ['lpsc'],
  })
  const sourceId = await t.run((ctx) =>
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
    }),
  )
  const add = async (sentence = original, id = 1) => {
    const upcoming = sentence === proposal
    const url =
      'https://lpsc.louisiana.gov/docs/' +
      id +
      '-' +
      (upcoming ? 'agenda' : sentence === corrected ? 'corrected' : 'minutes') +
      '.txt'
    const document = {
      url,
      title: upcoming ? 'School roof agenda' : 'School roof minutes',
      meetingDay: '2026-12-16',
      recordKind: upcoming ? ('agenda' as const) : ('minutes' as const),
    }
    const heading = 'RESOLUTION NO. 2026-90' + id
    const text = [
      heading,
      'School facilities committee. The board discussed the school roof budget.',
      sentence,
    ].join('\n')
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])))
    const digest = createHash('sha256').update(text).digest('hex')
    await t.mutation(archive.stage, {
      generation,
      listingKey: 'lpsc:0',
      document,
      raw: {
        storageId,
        digest,
        bytes: Buffer.byteLength(text),
        contentType: 'text/plain',
        finalUrl: url,
      },
    })
    expect(await t.action(worker.step, { generation })).toBe(true)
    const ticket = await t.mutation(queue.claimNext, { generation })
    if (!ticket) throw new Error('No item job.')
    const item = await t.run(async (ctx) => {
      const job = await ctx.db.get('pipelineJobs', ticket.jobId)
      return job?.itemId ? ctx.db.get('pipelineItems', job.itemId) : null
    })
    if (!item) throw new Error('No sealed item.')
    const receipt = reviewedFields(
      {
        ...document,
        sourceName: 'Test board',
        text: item.evidence,
        jurisdictionSlug: 'louisiana',
      },
      cleanDraft({
        headline: upcoming
          ? 'School roof vote scheduled'
          : 'School roof budget approved',
        plainEnglishSummary: sentence,
        tldrBullets: [sentence],
        heatSignals: ['budget'],
        heatReason: 'School roof budget.',
        category: 'utilities',
        status: upcoming ? 'upcoming_vote' : 'approved',
        whoIsAffected: null,
        moneyImpact: {
          summary: upcoming ? 'No amount stated.' : sentence,
          amountUsd: upcoming
            ? null
            : sentence === corrected
              ? 4980000
              : 5000000,
        },
        nextDeadline: { date: upcoming ? '2026-12-16' : null, action: null },
        citations: [{ quote: heading }, { quote: sentence }],
      }),
      'gemini-4-neon',
      {
        reviewModel: 'meta/muse-ember-1.1',
        decision: {
          reviewState: 'verified',
          reviewNotes: 'Fixture.',
          heat: enforceHeatBand(60, ['budget']),
        },
      },
    )
    expect(
      await t.mutation(results.accept, {
        ...ticket,
        result: {
          fingerprint: item.fingerprint,
          verified: [receipt],
          flagged: [],
          reason: 'Verified.',
          disposition: 'verified',
        },
      }),
    ).toBe(true)
    const { evidence, draft } = await t.run(async (ctx) => ({
      evidence: await ctx.db
        .query('historyEvidence')
        .withIndex('by_generation_and_itemKey', (q) =>
          q.eq('generation', generation).eq('itemKey', item.itemKey),
        )
        .unique(),
      draft: await ctx.db
        .query('pipelineDrafts')
        .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
        .unique(),
    }))
    if (!evidence || !draft)
      throw new Error('No stored history. ' + draft?.displayHold)
    return { evidence, draft, item, jobId: ticket.jobId, digest }
  }
  type Entry = Awaited<ReturnType<typeof add>>
  const publish = async (entry: Entry, slug: string, at = old) => {
    return t.run(async (ctx) => {
      const documentId = await ctx.db.insert('sourceDocuments', {
        sourceId,
        url: entry.evidence.url,
        title: 'Retained source copy',
        contentHash: entry.digest,
        extractedText: entry.item.evidence,
        extractedTextTruncated: false,
        fetchedAt: at,
        status: 'extracted',
      })
      const id = await ctx.db.insert('receipts', {
        ...entry.draft.receipt,
        slug,
        sourceId,
        documentId,
        publishedAt: at,
        trackerIds: [],
        filmedStatus: 'unfilmed',
      })
      return (await ctx.db.get('receipts', id))!
    })
  }
  const link = async (row: Receipt, entry: Entry) => {
    const address = { generation, receiptSlug: row.slug }
    const before = await t.query(historyLegacy.byReceipt, address)
    if (!before) throw new Error('Missing old receipt.')
    return t.mutation(historyLegacy.link, {
      ...operator,
      ...address,
      expectedDigest: before.digest,
      claimKeys: before.unlinked,
      evidenceId: entry.evidence._id,
      citationIndex: 1,
      legacyCitationIndex: 1,
      passage: row.citations[1].quote,
    })
  }
  const replace = async (
    first: Entry,
    next: Entry,
    action: 'update' | 'correction',
  ) => {
    const audit = {
      ...operator,
      generation,
      evidenceId: next.evidence._id,
      citationIndex: 1,
    }
    await t.mutation(historyReview.reviewEvent, {
      ...audit,
      action,
      targetEventKey: first.evidence.eventKey,
    })
    if (next.draft.status === 'held')
      await t.mutation(historyReview.reconcileJob, {
        ...audit,
        jobId: next.jobId,
      })
  }
  const inspect = async (row: Receipt) => {
    const current = await t.query(review.inspect, { receiptId: row._id })
    if (!current?.digest) throw new Error('Receipt cannot be inspected.')
    return current
  }
  const inspectTarget = async (
    row: Receipt,
    linkId: Id<'historyLegacy'>,
    entry: Entry,
  ) => {
    const ids = {
      receiptId: row._id,
      linkId,
      evidenceId: entry.evidence._id,
      draftId: entry.draft._id,
    }
    const target = await t.query(review.inspectTarget, ids)
    if (!target) throw new Error('No candidate at that reviewed event.')
    return target
  }
  const decide = (r: Registered, decisions: Decision[]) =>
    t.mutation(review.decide, {
      ...operator,
      receiptId: r.receiptId,
      expectedDigest: r.digest!,
      decisions,
    })
  const notice = (row: Receipt) =>
    t.run((ctx) => legacyNoticeFor(ctx, { receiptId: row._id }))
  const slug = (row: Receipt) =>
    t.run((ctx) => legacyNoticeFor(ctx, { receiptSlug: row.slug }))
  return {
    t,
    add,
    publish,
    link,
    replace,
    inspect,
    inspectTarget,
    decide,
    notice,
    slug,
  }
}

function archiveDecisions(row: Registered): Decision[] {
  return row.claims.map((c) => ({
    kind: 'archive',
    claimKey: c.key,
    previous: c.text,
    source: { reading: 'extracted', citation: row.citations[1] },
  }))
}

function approved(
  row: Registered,
  target: NonNullable<FunctionReturnType<typeof review.inspectTarget>>,
): Decision[] {
  return archiveDecisions(row).map((d) => {
    const field = target.claims.find((c) => c.key === d.claimKey)
    if (target.kind !== 'replacement' && (!field || field.text === d.previous))
      return d
    if (!field) throw new Error('No target claim.')
    return {
      ...d,
      kind: target.kind,
      target: {
        linkId: target.linkId,
        evidenceId: target.evidenceId,
        draftId: target.draftId,
        digest: target.digest,
        claimKey: field.key,
        text: field.text,
        citationIndex: 1,
      },
    }
  })
}

test('a dated archive with no replacement needs a review for every claim and survives a generation switch', async () => {
  const { t, add, publish, inspect, decide, notice, slug } = await setup()
  const row = await publish(await add(), 'old-shared-link')
  expect(await notice(row)).toBeNull()
  const originalView = await inspect(row)
  const all = archiveDecisions(originalView)
  expect(originalView.missingOriginal).toBe(true)
  expect(originalView.claims.every((c) => c.state === 'unreviewed')).toBe(true)
  await decide(originalView, all.slice(0, 2))
  expect(await notice(row)).toEqual({
    state: 'review',
    notices: [],
    publishedAt: old,
  })
  expect((await inspect(row)).ready).toBe(false)
  const ids = await decide(originalView, all.slice(2))
  expect(await decide(originalView, all.slice(2))).toEqual(ids)
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  await t.mutation(queue.start, {
    generation: 'rollback',
    mode: 'replay',
    sourceSlugs: ['lpsc'],
  })
  const expected = { state: 'archive', notices: [], publishedAt: old }
  expect(await notice(row)).toEqual(expected)
  expect(await slug(row)).toEqual(expected)
  expect(await t.run((ctx) => legacyNotice(ctx, row))).toEqual(expected)
  expect((await inspect(row)).ready).toBe(true)
  expect(await t.run((ctx) => ctx.db.get('receipts', row._id))).toEqual(row)
  for (const version of [generation, 'rollback']) {
    const audit = await t.query(review.audit, {
      generation: version,
      paginationOpts,
    })
    expect(audit.page[0]).toMatchObject({
      receiptId: row._id,
      state: 'archive',
      mapping: 'unlinked',
      ready: true,
    })
    expect(audit.totals).toEqual({
      receipts: 1,
      claims: all.length,
      reviewed: all.length,
      unresolved: 0,
      blockedReceipts: 0,
      readyReceipts: 1,
    })
  }
})

test('a fully reviewed, exact replacement is the only redirect candidate', async () => {
  const { t, add, publish, link, inspect, inspectTarget, decide, notice } =
    await setup()
  const source = await add()
  const row = await publish(source, 'same-motion')
  const linkId = await link(row, source)
  const oldView = await inspect(row)
  const target = await inspectTarget(row, linkId, source)
  expect(target.exact).toBe(true)
  expect(await notice(row)).toBeNull()
  const decisions = approved(oldView, target)
  await decide(oldView, decisions.slice(0, -1))
  expect((await notice(row))?.redirectEventKey).toBeUndefined()
  await decide(oldView, decisions.slice(-1))
  expect(await notice(row)).toEqual({
    state: 'replacement',
    publishedAt: old,
    notices: [],
    redirectEventKey: source.evidence.eventKey,
  })
  await t.mutation(historyLegacy.revoke, { ...operator, generation, linkId })
  expect(await notice(row)).toEqual({
    state: 'review',
    publishedAt: old,
    notices: [],
  })
  expect((await inspect(row)).claims.every((c) => c.state === 'changed')).toBe(
    true,
  )
})

test('the same corrected dollar amount requires separate approval on both archived URLs and stays on rollback', async () => {
  const {
    t,
    add,
    publish,
    link,
    replace,
    inspect,
    inspectTarget,
    decide,
    notice,
    slug,
  } = await setup()
  const first = await add()
  const a = await publish(first, 'old-budget')
  const b = await publish(first, 'other-link')
  const aLink = await link(a, first)
  const bLink = await link(b, first)
  const next = await add(corrected)
  await replace(first, next, 'correction')
  const target = await inspectTarget(a, aLink, next)
  expect(target.kind).toBe('correction')
  const oldView = await inspect(a)
  const decisions = approved(oldView, target)
  const amount = decisions.find((d) => d.claimKey === 'amount')!
  await expect(
    decide(oldView, [
      { ...amount, target: { ...amount.target!, citationIndex: 0 } },
    ]),
  ).rejects.toThrow('target claim')
  await expect(
    decide(oldView, [
      { ...amount, target: { ...amount.target!, text: '9999999' } },
    ]),
  ).rejects.toThrow('target claim')
  await expect(
    decide(oldView, [{ ...amount, kind: 'superseded' }]),
  ).rejects.toThrow('approved replacement')
  await decide(oldView, [amount])
  expect(await notice(a)).toMatchObject({
    state: 'review',
    notices: [
      {
        kind: 'correction',
        claimKey: 'amount',
        previous: '5000000',
        text: '4980000',
        citation: next.evidence.citations[1],
      },
    ],
  })
  expect(await notice(b)).toBeNull()
  await decide(
    oldView,
    decisions.filter((d) => d.claimKey !== 'amount'),
  )
  const other = await inspect(b)
  await expect(decide(other, decisions)).rejects.toThrow('approved replacement')
  await decide(other, approved(other, await inspectTarget(b, bLink, next)))
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  await t.mutation(queue.start, {
    generation: 'rollback',
    mode: 'replay',
    sourceSlugs: ['lpsc'],
  })
  for (const row of [a, b]) {
    const current = await notice(row)
    expect(current?.state).toBe('correction')
    expect(current?.redirectEventKey).toBeUndefined()
    expect(await slug(row)).toEqual(current)
    expect(
      current?.notices.some(
        (n) => n.claimKey === 'amount' && n.text === '4980000',
      ),
    ).toBe(true)
    expect(JSON.stringify(current)).not.toContain(operator.reviewer)
    expect(await t.run((ctx) => ctx.db.get('receipts', row._id))).toEqual(row)
  }
  for (const mode of [generation, 'rollback']) {
    const summary = await t.query(review.audit, {
      generation: mode,
      paginationOpts,
    })
    expect(summary.totals.readyReceipts).toBe(2)
    expect(summary.page.every((r) => r.state === 'correction')).toBe(true)
  }
  await t.run((ctx) =>
    ctx.db.patch('pipelineVersions', next.draft.versionId, {
      digest: 'changed',
    }),
  )
  for (const row of [a, b]) {
    expect((await notice(row))?.state).toBe('review')
    expect((await notice(row))?.notices).toEqual([])
  }
})

test('a later result retains the proposal date and labels the change as an update', async () => {
  const {
    t,
    add,
    publish,
    link,
    replace,
    inspect,
    inspectTarget,
    decide,
    notice,
    slug,
  } = await setup()
  const prior = await add(proposal)
  const row = await publish(prior, 'roof-proposal')
  const linkId = await link(row, prior)
  const result = await add()
  await replace(prior, result, 'update')
  const view = await inspect(row)
  const next = await inspectTarget(row, linkId, result)
  expect(next.kind).toBe('superseded')
  await decide(view, approved(view, next))
  expect(await notice(row)).toMatchObject({
    state: 'superseded',
    publishedAt: old,
  })
  expect(
    (await notice(row))?.notices.find((d) => d.claimKey === 'status'),
  ).toMatchObject({
    kind: 'superseded',
    previous: 'upcoming_vote',
    text: 'approved',
  })
  expect((await notice(row))?.redirectEventKey).toBeUndefined()
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  await t.mutation(queue.start, {
    generation: 'previous',
    mode: 'replay',
    sourceSlugs: ['lpsc'],
  })
  expect(await slug(row)).toEqual(await notice(row))
  expect((await inspect(row)).ready).toBe(true)
  for (const version of [generation, 'previous']) {
    const check = await t.query(review.audit, {
      generation: version,
      paginationOpts,
    })
    expect(check.page[0]).toMatchObject({ state: 'superseded', ready: true })
  }
})

test('archive evidence can correct a transcription error without a new event, with a visible, reversible review trail', async () => {
  const { t, add, publish, inspect, decide, notice, slug } = await setup()
  const row = await publish(await add(), 'unmatched-wrong-amount')
  await t.run((ctx) =>
    ctx.db.patch('receipts', row._id, {
      moneyImpact: { ...row.moneyImpact, amountUsd: 5200000 },
    }),
  )
  const initial = await inspect(row)
  const retained = archiveDecisions(initial)
  const amount = retained.find((d) => d.claimKey === 'amount')!
  await expect(decide(initial, retained)).rejects.toThrow(
    'supporting archive evidence',
  )
  expect(await notice(row)).toBeNull()
  await expect(
    decide(initial, [
      { ...amount, kind: 'correction', correctedText: '4999999' },
    ]),
  ).rejects.toThrow('corrected figure')
  const fix = {
    ...amount,
    kind: 'correction' as const,
    correctedText: '5000000',
  }
  const [decisionId] = await decide(initial, [fix])
  await decide(
    initial,
    retained.filter((d) => d.claimKey !== 'amount'),
  )
  const projected = await notice(row)
  expect(projected).toMatchObject({
    state: 'correction',
    publishedAt: old,
    notices: [
      {
        kind: 'correction',
        claimKey: 'amount',
        previous: '5200000',
        text: '5000000',
        citation: row.citations[1],
      },
    ],
  })
  expect(projected).toEqual(await slug(row))
  await expect(
    decide(initial, [
      { ...fix, source: { ...fix.source, reading: 'reparsed' } },
    ]),
  ).rejects.toThrow('archived reading')
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  vi.setSystemTime(now + 60_000)
  const revoked = await t.mutation(review.revoke, { ...operator, decisionId })
  expect(await t.mutation(review.revoke, { ...operator, decisionId })).toBe(
    revoked,
  )
  const withdrawn = await notice(row)
  expect(withdrawn?.state).toBe('revoked')
  expect(withdrawn?.notices[0].kind).toBe('revoked')
  expect(JSON.stringify(withdrawn)).not.toContain('5000000')
  expect(JSON.stringify(withdrawn)).not.toContain(operator.reason)
  await expect(decide(initial, [fix])).rejects.toThrow('current revocation')
  const [restored] = await decide(initial, [{ ...fix, priorId: revoked }])
  expect((await slug(row))?.state).toBe('correction')
  const history = await t.query(review.history, {
    receiptId: row._id,
    claimKey: 'amount',
    paginationOpts,
  })
  expect(history.page.map((d) => [d._id, d.kind, d.current])).toEqual([
    [restored, 'correction', true],
    [revoked, 'revoked', false],
    [decisionId, 'correction', false],
  ])
  expect(history.page[2].source.citation).toEqual(row.citations[1])
  expect(history.page[1].priorId).toBe(decisionId)
  await expect(
    t.mutation(review.revoke, { ...operator, decisionId }),
  ).rejects.toThrow('current decision')
  expect(
    (await t.run((ctx) => ctx.db.get('receipts', row._id)))?.moneyImpact
      .amountUsd,
  ).toBe(5200000)
})

test('an exact, unique archived locator and a reviewer are mandatory for each claim', async () => {
  const { t, add, publish, inspect, decide, notice } = await setup()
  const row = await publish(await add(), 'evidence-test')
  const before = await inspect(row)
  const [choice] = archiveDecisions(before)
  await expect(decide(before, [choice, choice])).rejects.toThrow('once')
  await expect(
    t.mutation(review.decide, {
      ...operator,
      reviewer: ' ',
      receiptId: row._id,
      expectedDigest: before.digest!,
      decisions: [choice],
    }),
  ).rejects.toThrow('reviewer')
  await expect(
    decide(before, [{ ...choice, previous: 'Changed claim' }]),
  ).rejects.toThrow('exact claim')
  for (const part of [
    { quote: 'No such sentence.' },
    { pageOrSection: 'Page 444' },
    { url: 'https://other.test' },
    { pageOrSection: 'Not stated' },
  ]) {
    await expect(
      decide(before, [
        {
          ...choice,
          source: {
            ...choice.source,
            citation: { ...choice.source.citation, ...part },
          },
        },
      ]),
    ).rejects.toThrow('unique quotation')
  }
  const copy = await t.run((ctx) =>
    ctx.db.get('sourceDocuments', row.documentId),
  )
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', row.documentId, {
      extractedText: copy!.extractedText + '\n' + choice.source.citation.quote,
    }),
  )
  await expect(decide(before, [choice])).rejects.toThrow('changed')
  const changed = await inspect(row)
  await expect(decide(changed, [choice])).rejects.toThrow('unique quotation')
  expect(await notice(row)).toBeNull()
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', row.documentId, {
      reparsedText: copy!.extractedText,
    }),
  )
  const reparse = await inspect(row)
  await decide(reparse, [
    { ...choice, source: { ...choice.source, reading: 'reparsed' } },
  ])
  expect((await inspect(row)).reviewed).toBe(1)
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', row.documentId, {
      reparsedText: copy!.extractedText + '\nA different ending.',
    }),
  )
  expect((await inspect(row)).reviewed).toBe(0)
})

test('changed archive bytes, old claim text and removed fields invalidate prior review, preserving the evidence', async () => {
  const { t, add, publish, inspect, decide, notice, slug } = await setup()
  const row = await publish(await add(), 'changed-record')
  const view = await inspect(row)
  const choices = archiveDecisions(view)
  await decide(view, choices)
  const document = await t.run((ctx) =>
    ctx.db.get('sourceDocuments', row.documentId),
  )
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', row.documentId, {
      contentHash: 'replacement',
    }),
  )
  expect(await notice(row)).toEqual({
    state: 'review',
    publishedAt: old,
    notices: [],
  })
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', row.documentId, {
      contentHash: document!.contentHash,
      extractedText: document!.extractedText + '\nSigned correction.',
    }),
  )
  expect((await inspect(row)).reviewed).toBe(0)
  await t.run(async (ctx) => {
    await ctx.db.patch('sourceDocuments', row.documentId, {
      extractedText: document!.extractedText,
    })
    await ctx.db.patch('receipts', row._id, {
      headline: 'Changed after approval',
      tldrBullets: [],
    })
  })
  await expect(decide(view, choices)).rejects.toThrow('changed')
  expect((await inspect(row)).removed).toContain('bullet.0')
  expect((await t.run((ctx) => legacyNotice(ctx, row)))?.state).toBe('review')
  const history = await t.query(review.history, {
    receiptId: row._id,
    paginationOpts,
  })
  expect(history.page).toHaveLength(choices.length)
  expect(history.page.some((h) => h.previous === row.headline)).toBe(true)
  await t.run((ctx) =>
    ctx.db.patch('receipts', row._id, { reviewState: 'flagged' }),
  )
  expect(await notice(row)).toBeNull()
  expect(await slug(row)).toBeNull()
  expect(await t.query(review.inspect, { receiptId: row._id })).toBeNull()
})

test('no shared link can hide a later approved correction behind an earlier archive decision', async () => {
  const { t, add, publish, link, inspect, decide, replace } = await setup()
  const first = await add()
  const row = await publish(first, 'first-edition')
  await link(row, first)
  const record = await inspect(row)
  await decide(record, archiveDecisions(record))
  expect(
    (await t.query(review.audit, { generation, paginationOpts })).totals
      .readyReceipts,
  ).toBe(1)
  const change = await add(corrected)
  await replace(first, change, 'correction')
  const audit = await t.query(review.audit, { generation, paginationOpts })
  expect(audit.page[0]).toMatchObject({
    state: 'review',
    mapping: 'conflict',
    ready: false,
  })
  expect(audit.totals.blockedReceipts).toBe(1)
  expect(audit.totals.unresolved).toBe(record.claims.length)
})

test('the bounded audit pages count all published claims, including untouched URLs with no access log', async () => {
  const { t, add, publish, inspect, decide } = await setup()
  const source = await add()
  const rows: Receipt[] = []
  for (const slug of [
    'unopened',
    'untracked',
    'partial',
    'retained',
    'withdrawn',
    'unpublished',
    'flagged',
  ])
    rows.push(await publish(source, slug))
  const first = await inspect(rows[0])
  const complete = await inspect(rows[3])
  await decide(complete, archiveDecisions(complete))
  const partial = await inspect(rows[2])
  await decide(partial, archiveDecisions(partial).slice(0, 1))
  const withdrawn = await inspect(rows[4])
  const [decisionId] = await decide(
    withdrawn,
    archiveDecisions(withdrawn).slice(0, 1),
  )
  await t.mutation(review.revoke, { ...operator, decisionId })
  await t.run(async (ctx) => {
    await ctx.db.patch('receipts', rows[5]._id, { publishedAt: undefined })
    await ctx.db.patch('receipts', rows[6]._id, { reviewState: 'flagged' })
  })
  let cursor: string | null = null
  const keys: string[] = []
  let unresolved = 0,
    reviewed = 0,
    receipts = 0
  do {
    const result: FunctionReturnType<typeof review.audit> = await t.query(
      review.audit,
      { generation, paginationOpts: { numItems: 500, cursor } },
    )
    expect(result.page.length).toBeLessThanOrEqual(2)
    for (const row of result.page)
      keys.push(...row.claims.map((c) => row.receiptSlug + ':' + c.key))
    reviewed += result.totals.reviewed
    unresolved += result.totals.unresolved
    receipts += result.totals.receipts
    cursor = result.isDone ? null : result.continueCursor
  } while (cursor)
  expect(receipts).toBe(5)
  expect(keys).toHaveLength(first.claims.length * 5)
  expect(new Set(keys).size).toBe(keys.length)
  expect(reviewed).toBe(first.claims.length + 1)
  expect(reviewed + unresolved).toBe(keys.length)
})

test('a differing claim and an explicitly preserved original prevent a silent redirect', async () => {
  const { t, add, publish, inspect, link, inspectTarget, decide, notice } =
    await setup()
  const source = await add()
  const row = await publish(source, 'different-headline')
  await t.run((ctx) =>
    ctx.db.patch('receipts', row._id, {
      headline: 'School board passes the roof budget',
    }),
  )
  const linkId = await link(row, source)
  const before = await inspect(row)
  const target = await inspectTarget(row, linkId, source)
  expect(target.exact).toBe(false)
  const claims = approved(before, target)
  const headline = claims.find((d) => d.claimKey === 'headline')!
  await expect(decide(before, [headline])).rejects.toThrow('target claim')
  await decide(
    before,
    claims.map((d) =>
      d.claimKey === 'headline'
        ? { ...d, kind: 'archive', target: undefined }
        : d,
    ),
  )
  const current = await notice(row)
  expect(current).toEqual({ state: 'archive', publishedAt: old, notices: [] })
  await t.run((ctx) =>
    ctx.db.patch('pipelineDrafts', source.draft._id, {
      displayHold: 'unsupported_headline',
    }),
  )
  expect((await notice(row))?.state).toBe('review')
})

test('stale target inspection cannot approve a changed quote, a withdrawn draft or mismatched event', async () => {
  const { t, add, publish, inspect, link, inspectTarget, decide, notice } =
    await setup()
  const source = await add()
  const row = await publish(source, 'reviewed-source')
  const linkId = await link(row, source)
  const archived = await inspect(row)
  const target = await inspectTarget(row, linkId, source)
  const decisions = approved(archived, target)
  const unrelated = await add(original, 2)
  expect(
    await t.query(review.inspectTarget, {
      receiptId: row._id,
      linkId,
      draftId: unrelated.draft._id,
      evidenceId: unrelated.evidence._id,
    }),
  ).toBeNull()
  const candidate = decisions[0]
  for (const change of [
    { digest: 'different' },
    { citationIndex: -1 },
    { text: 'Unsupported rewording' },
  ]) {
    await expect(
      decide(archived, [
        { ...candidate, target: { ...candidate.target!, ...change } },
      ]),
    ).rejects.toThrow('target claim')
  }
  await t.run((ctx) =>
    ctx.db.patch('historyEvidence', source.evidence._id, {
      citations: [
        source.evidence.citations[0],
        { ...source.evidence.citations[1], quote: corrected },
      ],
    }),
  )
  await expect(decide(archived, decisions)).rejects.toThrow(
    'approved replacement',
  )
  expect(await notice(row)).toBeNull()
  await t.run((ctx) =>
    ctx.db.patch('historyEvidence', source.evidence._id, {
      citations: source.evidence.citations,
    }),
  )
  await decide(archived, decisions)
  await t.run((ctx) =>
    ctx.db.patch('pipelineDrafts', source.draft._id, { status: 'flagged' }),
  )
  expect(await notice(row)).toEqual({
    state: 'review',
    publishedAt: old,
    notices: [],
  })
})

test('a retained dollar figure, meeting day or outcome needs support on its selected page', async () => {
  const { add, publish, inspect, decide, notice } = await setup()
  const row = await publish(await add(proposal), 'scheduled')
  const before = await inspect(row)
  const choices = archiveDecisions(before)
  for (const key of ['date', 'status']) {
    const d = choices.find((c) => c.claimKey === key)!
    await expect(
      decide(before, [
        { ...d, source: { ...d.source, citation: row.citations[0] } },
      ]),
    ).rejects.toThrow('supporting archive evidence')
  }
  expect(await notice(row)).toBeNull()
})

test('retention never counts a conditional or negative result as approval', () => {
  for (const sentence of [
    'The council voted to deny the contract.',
    'The vote to defer carried.',
    'The council approved the motion to reject.',
    'If approved, the work begins on Monday.',
    'The measure was not adopted.',
    'A previously approved budget was on the agenda.',
  ])
    expect(supportsClaim('status', 'approved', sentence)).toBe(false)
  expect(
    supportsClaim('status', 'approved', 'The resolution was adopted.'),
  ).toBe(true)
})

test('an unavailable original file blocks replacement and a stale target cannot borrow a sibling field', async () => {
  const {
    t,
    add,
    publish,
    link,
    replace,
    inspect,
    inspectTarget,
    decide,
    notice,
  } = await setup()
  const first = await add()
  const row = await publish(first, 'source-copy')
  const linkId = await link(row, first)
  const replacement = await add(corrected)
  await replace(first, replacement, 'correction')
  const before = await inspect(row)
  const target = await inspectTarget(row, linkId, replacement)
  const changes = approved(before, target)
  const amount = changes.find((d) => d.claimKey === 'amount')!
  const bullet = changes.find((d) => d.claimKey === 'bullet.0')!
  await expect(
    decide(before, [{ ...bullet, target: amount.target }]),
  ).rejects.toThrow('target claim')
  await decide(before, changes)
  expect((await notice(row))?.state).toBe('correction')
  await t.run(async (ctx) => {
    const version = await ctx.db.get(
      'pipelineVersions',
      replacement.draft.versionId,
    )
    if (!version) throw new Error('Missing stored copy')
    await ctx.storage.delete(version.storageId)
  })
  expect(await notice(row)).toEqual({
    state: 'review',
    publishedAt: old,
    notices: [],
  })
})

test('reviewers can read one bounded section at a time and cannot combine different inspected readings', async () => {
  const { t, add, publish, inspect } = await setup()
  const row = await publish(await add(), 'inspect-archive')
  const page = 'a'.repeat(7999) + '🚧 ' + original
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', row.documentId, {
      reparsedText: '[[Page 1]]\n' + page + '\n[[Page 2]]\n' + corrected,
    }),
  )
  const current = await inspect(row)
  const args = {
    receiptId: row._id,
    expectedDigest: current.digest!,
    reading: 'reparsed' as const,
  }
  const first = await t.query(review.inspectSource, args)
  expect(first?.pageOrSection).toBe('Page 1')
  expect(first?.text.length).toBe(7999)
  const rest = await t.query(review.inspectSource, {
    ...args,
    cursor: first?.next,
  })
  expect((first?.text ?? '') + rest?.text).toBe(page)
  const last = await t.query(review.inspectSource, {
    ...args,
    cursor: rest?.next,
  })
  expect(last).toMatchObject({ pageOrSection: 'Page 2', text: corrected })
  expect(last?.next).toBeUndefined()
  expect(
    await t.query(review.inspectSource, {
      ...args,
      cursor: { segment: 2, offset: 0 },
    }),
  ).toBeNull()
  expect(
    (await t.query(review.inspectSource, { ...args, reading: 'extracted' }))
      ?.text,
  ).toContain(original)
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', row.documentId, {
      reparsedText: 'An edited version.',
    }),
  )
  expect(await t.query(review.inspectSource, args)).toBeNull()
})
