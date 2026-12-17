// This crosswalk never edits the public receipt, its slug or the archived
// document. List every resident-facing claim, including ones a fresh pass
// could not support, before considering any replacement.
import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { v } from 'convex/values'
import { literals } from 'convex-helpers/validators'
import type { Doc } from '../_generated/dataModel'
import { internalMutation, internalQuery } from '../_generated/server'
import type { QueryCtx } from '../_generated/server'
import { appearsInRecord } from '../receipts/locators'
import { appearsVerbatim, foldForMatch } from '../receipts/quotes'
import { storedCitation } from '../validators'
import schema from '../schema'
import { ensureReviewable, getEvent, getMatter } from './history'
import { keyFor } from './matterEvidence'
import type { ModelReceipt } from './modelSchema'

type Receipt = Doc<'receipts'>
const address = { generation: v.string(), receiptSlug: v.string() }
const review = { reviewer: v.string(), reason: v.string() }
const claim = v.object({ key: v.string(), text: v.string() })
const match = v.object({
  linkId: v.id('historyLegacy'),
  eventKey: v.string(),
  matterKey: v.string(),
  evidenceId: v.id('historyEvidence'),
  claimKeys: v.array(v.string()),
})
const assessment = v.object({
  receiptSlug: v.string(),
  digest: v.string(),
  unlinked: v.array(v.string()),
  state: literals('unlinked', 'partial', 'linked', 'conflict'),
  matches: v.array(match),
  conflicts: v.array(v.id('historyLegacy')),
})

export function claims(
  row: Pick<
    ModelReceipt,
    | 'headline'
    | 'plainEnglishSummary'
    | 'tldrBullets'
    | 'moneyImpact'
    | 'whoIsAffected'
    | 'status'
    | 'nextDeadline'
  >,
) {
  const values = [
    { key: 'headline', text: row.headline },
    { key: 'summary', text: row.plainEnglishSummary },
    ...row.tldrBullets.map((text, i) => ({ key: 'bullet.' + i, text })),
    { key: 'money', text: row.moneyImpact.summary },
    { key: 'amount', text: row.moneyImpact.amountUsd?.toString() },
    ...(row.moneyImpact.items ?? []).map((item, i) => ({
      key: 'money.' + i,
      text: item.amount + ' ' + item.label,
    })),
    { key: 'affected', text: row.whoIsAffected },
    { key: 'status', text: row.status },
    { key: 'date', text: row.nextDeadline.date },
    { key: 'deadline', text: row.nextDeadline.action },
  ]
  return values.flatMap(({ key, text }) => (text ? [{ key, text }] : []))
}

export async function digest(row: Receipt) {
  return keyFor(
    row.slug,
    row.sourceId,
    row.documentId,
    row.jurisdictionSlug,
    row.category,
    row.publishedAt,
    claims(row),
    row.moneyImpact.items,
    row.citations,
  )
}
export async function published(ctx: QueryCtx, receiptSlug: string) {
  const row = await ctx.db
    .query('receipts')
    .withIndex('by_slug', (q) => q.eq('slug', receiptSlug))
    .unique()
  return row?.reviewState === 'verified' && row.publishedAt !== undefined
    ? row
    : null
}
async function active(ctx: QueryCtx, generation: string, row: Receipt) {
  const links = await ctx.db
    .query('historyLegacy')
    .withIndex('by_generation_and_receiptId_and_state', (q) =>
      q
        .eq('generation', generation)
        .eq('receiptId', row._id)
        .eq('state', 'linked'),
    )
    .take(33)
  if (links.length > 32)
    throw new Error('Review the duplicate associations for this receipt.')
  return links
}

// A later development can preserve the historical claim. A correction
// makes its original citation unsafe to carry forward without review.
async function corrected(ctx: QueryCtx, event: Doc<'historyEvents'>) {
  if (!event.supersededBy) return false
  const replacement = await getEvent(ctx, event.generation, event.supersededBy)
  return (
    replacement?.change !== 'update' ||
    replacement.supersedes !== event.eventKey
  )
}

export async function assessLegacy(
  ctx: QueryCtx,
  generation: string,
  row: Receipt,
) {
  const currentDigest = await digest(row)
  const linked = new Set<string>()
  const matches = []
  const conflicts = []
  for (const link of await active(ctx, generation, row)) {
    const event = await getEvent(ctx, generation, link.eventKey)
    const matter = event && (await getMatter(ctx, generation, event.matterKey))
    if (
      link.receiptDigest !== currentDigest ||
      link.claimKeys.some((key) => linked.has(key)) ||
      !event ||
      event.hold ||
      (await corrected(ctx, event)) ||
      !matter ||
      matter.hold
    ) {
      conflicts.push(link._id)
      continue
    }
    for (const key of link.claimKeys) linked.add(key)
    matches.push({
      linkId: link._id,
      evidenceId: link.evidenceId,
      eventKey: link.eventKey,
      matterKey: event.matterKey,
      claimKeys: link.claimKeys,
    })
  }
  const unlinked = claims(row)
    .map((c) => c.key)
    .filter((key) => !linked.has(key))
  const state = conflicts.length
    ? ('conflict' as const)
    : !matches.length
      ? ('unlinked' as const)
      : unlinked.length
        ? ('partial' as const)
        : ('linked' as const)
  return {
    receiptSlug: row.slug,
    digest: currentDigest,
    unlinked,
    state,
    matches,
    conflicts,
  }
}

// Compare the entire published archive, not just recent or frequently
// opened URLs. Scan the next page even if this one has no unlinked rows.
export const audit = internalQuery({
  args: { generation: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(assessment),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_citizenHeatScore', (q) =>
        q.eq('reviewState', 'verified'),
      )
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(12, args.paginationOpts.numItems),
      })
    const assessments = []
    for (const row of page.page) {
      if (row.publishedAt !== undefined)
        assessments.push(await assessLegacy(ctx, args.generation, row))
    }
    return { ...page, page: assessments }
  },
})

export const byReceipt = internalQuery({
  args: address,
  returns: v.union(
    v.null(),
    assessment.extend({
      claims: v.array(claim),
      citations: v.array(storedCitation),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await published(ctx, args.receiptSlug)
    if (!row) return null
    return {
      ...(await assessLegacy(ctx, args.generation, row)),
      claims: claims(row),
      citations: row.citations,
    }
  },
})

// A URL narrows the owner's comparison. A shared document is not proof
// that its separate motions or receipts describe the same question.
export const candidates = internalQuery({
  args: { ...address, paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(schema.doc('historyEvidence')),
  handler: async (ctx, args) => {
    const row = await published(ctx, args.receiptSlug)
    if (!row) throw new Error('Unknown published receipt.')
    const source = await ctx.db.get('sources', row.sourceId)
    const archive = await ctx.db.get('sourceDocuments', row.documentId)
    if (!source || archive?.sourceId !== source._id)
      throw new Error('Missing archived source.')
    return ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_sourceSlug_and_url', (q) =>
        q
          .eq('generation', args.generation)
          .eq('sourceSlug', source.slug)
          .eq('url', archive.url),
      )
      .paginate(args.paginationOpts)
  },
})

export function reviewer(args: { reviewer: string; reason: string }) {
  if (
    !args.reviewer.trim() ||
    args.reviewer.length > 80 ||
    !args.reason.trim() ||
    args.reason.length > 600
  ) {
    throw new Error('A reviewer and a short explanation are required.')
  }
}

export const link = internalMutation({
  args: {
    ...address,
    ...review,
    expectedDigest: v.string(),
    evidenceId: v.id('historyEvidence'),
    citationIndex: v.number(),
    legacyCitationIndex: v.number(),
    passage: v.string(),
    claimKeys: v.array(v.string()),
  },
  returns: v.id('historyLegacy'),
  handler: async (ctx, args) => {
    reviewer(args)
    await ensureReviewable(ctx, args.generation)
    const {
      generation,
      evidenceId,
      citationIndex,
      legacyCitationIndex,
      claimKeys,
    } = args
    const row = await published(ctx, args.receiptSlug)
    if (!row || (await digest(row)) !== args.expectedDigest)
      throw new Error('Review the current published receipt first.')
    const evidence = await ctx.db.get('historyEvidence', evidenceId)
    const passage = foldForMatch(args.passage)
    const old = row.citations.at(legacyCitationIndex)
    const fresh = evidence?.citations.at(citationIndex)
    if (
      !evidence ||
      evidence.generation !== generation ||
      !old ||
      !fresh ||
      evidence.headingCitationIndex === citationIndex ||
      evidence.rollCall?.citationIndex === citationIndex ||
      citationIndex < 0 ||
      legacyCitationIndex < 0 ||
      !Number.isSafeInteger(citationIndex) ||
      !Number.isSafeInteger(legacyCitationIndex) ||
      passage.length < 24 ||
      passage.length > 600 ||
      passage.split(' ').length < 4 ||
      old.url !== evidence.url ||
      !appearsVerbatim(passage, old.quote) ||
      !appearsVerbatim(passage, fresh.quote)
    )
      throw new Error(
        'Cite a matching passage in both versions of this source.',
      )
    const source = await ctx.db.get('sources', row.sourceId)
    const archived = await ctx.db.get('sourceDocuments', row.documentId)
    if (
      source?.slug !== evidence.sourceSlug ||
      archived?.sourceId !== row.sourceId ||
      archived.url !== evidence.url ||
      (!appearsInRecord(passage, archived.extractedText) &&
        !appearsInRecord(passage, archived.reparsedText ?? ''))
    ) {
      throw new Error(
        'The archived official record does not support this match.',
      )
    }
    const event = await getEvent(ctx, generation, evidence.eventKey)
    const matter = event && (await getMatter(ctx, generation, event.matterKey))
    const keys = new Set(claims(row).map((c) => c.key))
    if (
      !event ||
      event.hold ||
      (await corrected(ctx, event)) ||
      !matter ||
      matter.hold ||
      !claimKeys.length ||
      new Set(claimKeys).size !== claimKeys.length ||
      claimKeys.some((key) => !keys.has(key)) ||
      evidence.status !== row.status ||
      row.nextDeadline.date !== evidence.deadlineDate ||
      (row.moneyImpact.amountUsd !== undefined &&
        row.moneyImpact.amountUsd !== evidence.amountUsd)
    ) {
      throw new Error(
        'A conflicting or unsupported claim cannot replace a published record.',
      )
    }
    const previous = await active(ctx, generation, row)
    for (const prior of previous) {
      if (prior.receiptDigest !== args.expectedDigest)
        throw new Error(
          'Review the prior association before linking a changed receipt.',
        )
      if (prior.eventKey === event.eventKey) {
        if (
          prior.evidenceId === evidenceId &&
          prior.citationIndex === citationIndex &&
          prior.legacyCitationIndex === legacyCitationIndex &&
          prior.passage === passage &&
          prior.claimKeys.length === claimKeys.length &&
          prior.claimKeys.every((k) => claimKeys.includes(k))
        )
          return prior._id
        throw new Error(
          'This event is already linked. Revoke the earlier review before changing it.',
        )
      }
      if (prior.claimKeys.some((key) => claimKeys.includes(key)))
        throw new Error(
          'This claim already belongs to another reviewed motion.',
        )
      if (prior.legacyCitationIndex === legacyCitationIndex) {
        throw new Error('Choose a separate cited motion for the second link.')
      }
    }
    if (previous.length >= 32)
      throw new Error('Review this receipt in smaller parts.')
    return ctx.db.insert('historyLegacy', {
      generation,
      receiptId: row._id,
      receiptDigest: args.expectedDigest,
      eventKey: event.eventKey,
      evidenceId,
      citationIndex,
      legacyCitationIndex,
      passage,
      claimKeys,
      reviewer: args.reviewer,
      reason: args.reason,
      reviewedAt: Date.now(),
      state: 'linked',
    })
  },
})

export const revoke = internalMutation({
  args: { ...review, generation: v.string(), linkId: v.id('historyLegacy') },
  returns: v.null(),
  handler: async (ctx, args) => {
    reviewer(args)
    await ensureReviewable(ctx, args.generation)
    const row = await ctx.db.get('historyLegacy', args.linkId)
    if (!row || row.generation !== args.generation)
      throw new Error('No such legacy association in this generation.')
    if (row.state === 'linked')
      await ctx.db.patch('historyLegacy', row._id, {
        state: 'revoked',
        revokedAt: Date.now(),
        revokedBy: args.reviewer,
        revokedReason: args.reason,
      })
    return null
  },
})
