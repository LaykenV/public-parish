import { literals } from 'convex-helpers/validators'
import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { internalMutation, mutation, query } from '../_generated/server'
import type { MutationCtx } from '../_generated/server'
import { requireOwner } from '../auth/authorization'
import { appearsVerbatim } from '../receipts/quotes'
import { SLUG_PATTERN } from '../receipts/validation'
import {
  ensureReviewable,
  getEvent,
  getMatter,
  matchesReceiptEvidence,
  orderedEvents,
  rebuildMatter,
} from './history'
import { hasIndependentReview } from '../ai/models'
import { assertReviewer, bump, PARISH_SET } from './work'
import { localInspection, localSelection, moneyKind } from './historySchema'
import { inspectLocalProof, localEffect, reviewDigest } from './historyLocal'
import { keyFor } from './matterEvidence'

const CROSS_REF_RE =
  /\b(?:[A-Z]{1,6}[-‐‑–—]\d{2,6}(?:[-‐‑–—]\d{2,6})?|(?:docket|ordinance|resolution|contract|grant|application|order|permit|project|motion|cal(?:endar)?\.?)\s+(?:no\.?|#|number)\s*[A-Z-]*\d{2,6}(?:[-/,]\d{2,6})*)\b/i
const MONEY_SYMBOL_RE = /[$%]/
const NON_ESTABLISHING_ACTIONS = new Set([
  'scheduled',
  'proposed',
  'deferred',
  'withdrawn',
  'cancelled',
  'denied',
])
const AWARD_ELIGIBLE_ACTIONS = new Set(['approved', 'award', 'contract'])

const review = v.object({
  generation: v.string(),
  reviewer: v.string(),
  reason: v.string(),
  evidenceId: v.id('historyEvidence'),
  citationIndex: v.number(),
})

const eventLinks = (ctx: MutationCtx, generation: string, eventKey: string) =>
  ctx.db
    .query('historyLinks')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', generation).eq('eventKey', eventKey),
    )
    .take(101)

const evidenceLinks = (
  ctx: MutationCtx,
  evidenceId: Doc<'historyEvidence'>['_id'],
) =>
  ctx.db
    .query('historyLinks')
    .withIndex('by_evidenceId', (q) => q.eq('evidenceId', evidenceId))
    .take(101)

async function proof(ctx: MutationCtx, args: Infer<typeof review>) {
  await ensureReviewable(ctx, args.generation)
  assertReviewer(args, 'Identify the reviewer and give a short reason.')
  const evidence = await ctx.db.get('historyEvidence', args.evidenceId)
  if (
    !evidence ||
    evidence.generation !== args.generation ||
    !evidence.citations[args.citationIndex] ||
    !Number.isSafeInteger(args.citationIndex) ||
    args.citationIndex < 0
  ) {
    throw new Error('A review needs a citation from this generation.')
  }
  const event = await getEvent(ctx, args.generation, evidence.eventKey)
  if (!event) throw new Error('This evidence has no event.')
  const quote = evidence.citations[args.citationIndex].quote
  const audit = {
    generation: args.generation,
    evidenceId: args.evidenceId,
    citationIndex: args.citationIndex,
    reviewer: args.reviewer.trim(),
    reason: args.reason.trim(),
    reviewedAt: Date.now(),
    eventKey: event.eventKey,
  }
  return { evidence, event, quote, audit }
}

const crossReference = v.object({
  evidenceId: v.id('historyEvidence'),
  citationIndex: v.number(),
  phrase: v.string(),
})

// Keep the operator's reason and identity in historyReviews. The public
// explanation comes only from the reviewed passages and their roles.
export const inspectLocal = query({
  args: localSelection.fields,
  returns: v.union(localInspection, v.null()),
  handler: async (ctx, selection) => {
    await requireOwner(ctx)
    return await inspectLocalProof(ctx, selection)
  },
})

export const confirmLocal = mutation({
  args: localSelection.extend({
    expectedDigest: v.string(),
    reason: v.string(),
  }).fields,
  returns: v.id('historyLinks'),
  handler: async (ctx, { expectedDigest, reason, ...selection }) => {
    const owner = await requireOwner(ctx)
    const { generation, decision, parish, role } = selection
    const { event, audit } = await proof(ctx, {
      generation,
      ...decision,
      reviewer: owner._id,
      reason,
    })
    const [inspected, links] = await Promise.all([
      inspectLocalProof(ctx, selection),
      eventLinks(ctx, generation, event.eventKey),
    ])
    if (!inspected || inspected.digest !== expectedDigest)
      throw new Error(
        'Inspect the current decision and local evidence together.',
      )
    const existing = links.filter(
      (l) => l.localReview && l.state === 'verified' && l.value === parish,
    )
    if (
      existing.length === 1 &&
      existing[0].localReview?.digest === expectedDigest &&
      (await localEffect(ctx, existing[0]))
    )
      return existing[0]._id
    if (existing.length)
      throw new Error('Withdraw the earlier placement first.')
    if (links.length >= 100)
      throw new Error('This event needs a narrower review.')
    const { raw, match, bridge, digest, effect } = inspected
    const linkId = await ctx.db.insert('historyLinks', {
      generation,
      eventKey: event.eventKey,
      bodyKey: event.bodyKey,
      ...decision,
      relation: 'place',
      scheme: 'parish',
      state: 'verified',
      role,
      value: parish,
      raw,
    })
    const reviewId = await ctx.db.insert('historyReviews', {
      ...audit,
      action: 'confirm',
      linkId,
      crossReference: { ...selection.effect, phrase: raw },
    })
    const confirmed = await ctx.db.get('historyReviews', reviewId)
    if (!confirmed) throw new Error('Missing local review.')
    await ctx.db.patch('historyLinks', linkId, {
      localReview: {
        match,
        decision: inspected.decision,
        effect,
        bridge,
        digest,
        reviewId,
        reviewDigest: await reviewDigest(digest, confirmed),
      },
    })
    return linkId
  },
})

export const withdrawLocal = mutation({
  args: {
    generation: v.string(),
    linkId: v.id('historyLinks'),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { generation, linkId, reason }) => {
    const owner = await requireOwner(ctx)
    await ensureReviewable(ctx, generation)
    const link = await ctx.db.get('historyLinks', linkId)
    if (
      !link?.localReview ||
      link.generation !== generation ||
      !reason.trim() ||
      reason.length > 600
    )
      throw new Error('Choose a reviewed placement and give a short reason.')
    if (link.state === 'withdrawn') return null
    const { eventKey, evidenceId, citationIndex } = link
    // A missing original or a later hold must never prevent withdrawal.
    await ctx.db.patch('historyLinks', linkId, { state: 'withdrawn' })
    await ctx.db.insert('historyReviews', {
      generation,
      eventKey,
      evidenceId,
      citationIndex,
      linkId,
      reviewer: owner._id,
      reason: reason.trim(),
      reviewedAt: Date.now(),
      action: 'withdraw',
    })
    return null
  },
})

// A mandate at one board and an authorization at another may be related.
// Require the reviewer to cite the same official reference on both sides.
async function checkReference(
  ctx: MutationCtx,
  target: Doc<'historyEvents'>,
  quote: string,
  reference?: Infer<typeof crossReference>,
) {
  if (!reference)
    throw new Error('A cross-agency link needs a cited cross-reference.')
  const other = await ctx.db.get('historyEvidence', reference.evidenceId)
  const phrase = reference.phrase
  const record = other?.citations[reference.citationIndex]?.quote
  if (
    !other ||
    other.generation !== target.generation ||
    other.eventKey !== target.eventKey ||
    !record ||
    phrase.length > 120 ||
    !CROSS_REF_RE.test(phrase) ||
    MONEY_SYMBOL_RE.test(phrase) ||
    !appearsVerbatim(phrase, quote) ||
    !appearsVerbatim(phrase, record)
  ) {
    throw new Error(
      'The official reference must appear in both cited passages.',
    )
  }
}

export const reviewEvent = internalMutation({
  args: review.extend({
    action: literals(
      'link',
      'split',
      'correction',
      'update',
      'hold',
      'release',
    ),
    targetEventKey: v.optional(v.string()),
    crossReference: v.optional(crossReference),
  }).fields,
  returns: v.string(),
  handler: async (ctx, args) => {
    const { event, quote, audit } = await proof(ctx, args)
    const { generation, action } = args
    const fromMatterKey = event.matterKey
    let toMatterKey = fromMatterKey
    let targetEventKey: string | undefined
    if (event.supersededBy) throw new Error('Review the replacement first.')
    if (event.hold && event.hold !== 'owner_hold') {
      throw new Error(
        'Reprocess this record with complete, independently verified evidence.',
      )
    }
    if (action === 'hold' || action === 'release') {
      if (action === 'release' && event.hold !== 'owner_hold')
        throw new Error('This event has no owner hold.')
      if (event.supersedes)
        throw new Error('Split the replacement before holding it.')
      await ctx.db.patch('historyEvents', event._id, {
        hold: action === 'hold' ? 'owner_hold' : undefined,
      })
    } else if (action === 'split') {
      if (event.supersedes) {
        const original = await getEvent(ctx, generation, event.supersedes)
        if (!original || original.supersededBy !== event.eventKey)
          throw new Error('The earlier record changed.')
        targetEventKey = original.eventKey
        await ctx.db.patch('historyEvents', original._id, {
          supersededBy: undefined,
        })
      }
      toMatterKey =
        event.originalMatterKey === fromMatterKey
          ? await keyFor('split', event.eventKey)
          : event.originalMatterKey
      if (toMatterKey === fromMatterKey)
        throw new Error('This change is already separate.')
      const from = await getMatter(ctx, generation, fromMatterKey)
      if (!from) throw new Error('Missing original question.')
      if (!(await getMatter(ctx, generation, toMatterKey))) {
        await ctx.db.insert('historyMatters', {
          generation,
          matterKey: toMatterKey,
          bodyKey: event.bodyKey,
          jurisdictionSlug: from.jurisdictionSlug,
          question: event.headline,
        })
      }
      await ctx.db.patch('historyEvents', event._id, {
        matterKey: toMatterKey,
        supersedes: undefined,
        change: undefined,
      })
    } else {
      if (
        !args.targetEventKey ||
        args.targetEventKey === event.eventKey ||
        event.hold ||
        event.supersedes
      ) {
        throw new Error('Select two separate verified changes.')
      }
      const target = await getEvent(ctx, generation, args.targetEventKey)
      if (!target || target.hold || target.supersededBy)
        throw new Error('Target is unavailable or already replaced.')
      if (target.bodyKey !== event.bodyKey || args.crossReference) {
        await checkReference(ctx, target, quote, args.crossReference)
      }
      if (action === 'link' && event.matterKey === target.matterKey)
        return target.matterKey
      toMatterKey = target.matterKey
      targetEventKey = target.eventKey
      if (action !== 'link') {
        await ctx.db.patch('historyEvents', target._id, {
          supersededBy: event.eventKey,
        })
      }
      await ctx.db.patch('historyEvents', event._id, {
        matterKey: toMatterKey,
        ...(action !== 'link' && {
          supersedes: target.eventKey,
          change: action,
        }),
      })
    }
    await ctx.db.insert('historyReviews', {
      ...audit,
      action,
      fromMatterKey,
      toMatterKey,
      targetEventKey,
      crossReference: args.crossReference,
    })
    if (toMatterKey !== fromMatterKey) {
      await rebuildMatter(
        ctx,
        generation,
        fromMatterKey,
        audit.reviewedAt,
        toMatterKey,
      )
    }
    await rebuildMatter(ctx, generation, toMatterKey, audit.reviewedAt)
    return toMatterKey
  },
})

const role = literals(
  'site',
  'service_area',
  'applicant',
  'payer',
  'recipient',
  'operator',
  'authority',
  'party',
  'reference',
)
function applies(relation: string, name: string) {
  if (name === 'reference') return relation === 'identifier'
  return relation === 'place'
    ? ['site', 'service_area'].includes(name)
    : relation === 'party' && !['site', 'service_area'].includes(name)
}

// When extraction missed a named party or parish, the operator must point
// at the actual name in a reviewed passage. Never derive it from the issuer.
export const citeName = internalMutation({
  args: review.extend({
    relation: literals('party', 'place'),
    raw: v.string(),
    role,
  }).fields,
  returns: v.id('historyLinks'),
  handler: async (ctx, args) => {
    const { event, quote, audit, evidence } = await proof(ctx, args)
    if (
      evidence.headingCitationIndex === args.citationIndex ||
      evidence.rollCall?.citationIndex === args.citationIndex ||
      event.hold ||
      event.supersededBy ||
      !applies(args.relation, args.role) ||
      args.raw.length > 120 ||
      !args.raw.trim() ||
      !appearsVerbatim(args.raw, quote)
    ) {
      throw new Error('Cite the exact name and its role.')
    }
    const value =
      args.relation === 'place'
        ? args.raw.toLowerCase().replaceAll('.', '').replace(/\s+/g, '-')
        : args.raw.toLowerCase()
    if (args.relation === 'place' && !PARISH_SET.has(value)) {
      throw new Error('Cite a complete Louisiana parish name.')
    }
    const named = await evidenceLinks(ctx, args.evidenceId)
    if (named.length > 100)
      throw new Error('This record needs a narrower review.')
    const matched = named.find(
      (link) =>
        !link.localReview &&
        link.relation === args.relation &&
        link.value === value &&
        link.role === args.role &&
        link.citationIndex === args.citationIndex &&
        link.state === 'verified',
    )
    if (matched) return matched._id
    const candidate = named.find(
      (link) =>
        !link.localReview &&
        link.relation === args.relation &&
        link.value === value &&
        link.citationIndex === args.citationIndex &&
        link.state === 'candidate',
    )
    if (candidate)
      await ctx.db.patch('historyLinks', candidate._id, {
        state: 'verified',
        role: args.role,
      })
    const linkId =
      candidate?._id ??
      (await ctx.db.insert('historyLinks', {
        generation: args.generation,
        eventKey: event.eventKey,
        bodyKey: event.bodyKey,
        evidenceId: args.evidenceId,
        citationIndex: args.citationIndex,
        raw: args.raw,
        value,
        role: args.role,
        relation: args.relation,
        scheme: args.relation === 'place' ? 'parish' : 'name',
        state: 'verified',
      }))
    await ctx.db.insert('historyReviews', {
      ...audit,
      action: 'confirm',
      linkId,
    })
    return linkId
  },
})

const moneyTerms = v.object({
  kind: moneyKind,
  scope: v.string(),
  period: v.string(),
  obligation: v.string(),
  replaces: v.optional(v.id('historyLinks')),
})

// A verified dollar figure still needs evidence of what that figure
// measures. A plant budget cannot become a bill change or an amount paid.
const moneyLanguage = {
  award: /\b(?:award(?:s|ed|ing)?|successful bid|accepted (?:the )?bid)\b/i,
  contract_ceiling:
    /\b(?:not (?:to )?exceed|maximum|ceiling|up to|cap(?:ped)?)\b/i,
  payment: /\b(?:paid|payment (?:was )?issued|issued (?:a )?payment)\b/i,
  investment:
    /\b(?:invest(?:ment|ments|ed|ing|s)?|capital (?:outlay|expenditures?|spending))\b/i,
  tax_relief:
    /\b(?:ITEP|tax(?:es)? (?:abatement|credits?|exemptions?|relief|rebates?|incentives?)|abatement of (?:property )?taxes)\b/i,
  bill_effect:
    /\b(?:bills?|monthly (?:rates?|charges?)|surcharges?|ratepayers?|customer (?:charges?|rates?)|rate (?:increase|decrease|reduction))\b/i,
}

async function reviewedAmount(
  ctx: MutationCtx,
  event: Doc<'historyEvents'>,
  evidence: Doc<'historyEvidence'>,
  link: Doc<'historyLinks'>,
  terms: Infer<typeof moneyTerms>,
) {
  if (
    !link.money ||
    link.money.cents === undefined ||
    terms.kind === 'unknown' ||
    !terms.obligation.trim() ||
    terms.obligation.trim() !== terms.obligation ||
    terms.obligation.length > 160 ||
    ![terms.scope, terms.period].every(
      (term) =>
        term.trim() &&
        term.length <= 120 &&
        evidence.citations.some((c) => appearsVerbatim(term, c.quote)),
    )
  ) {
    throw new Error(
      'A monetary relationship needs a cited period, scope and exact figure.',
    )
  }
  if (
    (terms.kind !== 'request' &&
      (!moneyLanguage[terms.kind].test(
        evidence.citations[link.citationIndex].quote,
      ) ||
        NON_ESTABLISHING_ACTIONS.has(event.action) ||
        event.orderDecision === 'denied')) ||
    (terms.kind === 'payment' && event.action !== 'payment') ||
    ((terms.kind === 'award' || terms.kind === 'contract_ceiling') &&
      !AWARD_ELIGIBLE_ACTIONS.has(event.action))
  ) {
    throw new Error('The decision does not establish that kind of money.')
  }
  if (terms.replaces) {
    const [earlier, amendment] = await Promise.all([
      ctx.db.get('historyLinks', terms.replaces),
      ctx.db
        .query('historyLinks')
        .withIndex('by_generation_and_money_replaces_and_state', (q) =>
          q
            .eq('generation', link.generation)
            .eq('money.replaces', terms.replaces)
            .eq('state', 'verified'),
        )
        .first(),
    ])
    if (
      amendment ||
      !earlier ||
      earlier.generation !== link.generation ||
      earlier.state !== 'verified' ||
      earlier.money?.kind !== terms.kind ||
      earlier.money.scope !== terms.scope ||
      earlier.money.period !== terms.period ||
      earlier.money.obligation !== terms.obligation
    ) {
      throw new Error('An amendment must identify the earlier obligation.')
    }
  }
  return { ...link.money, ...terms }
}

export const reviewLink = internalMutation({
  args: review.extend({
    linkId: v.id('historyLinks'),
    action: literals('confirm', 'withdraw'),
    role: v.optional(role),
    money: v.optional(moneyTerms),
  }).fields,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { event, audit, evidence } = await proof(ctx, args)
    const link = await ctx.db.get('historyLinks', args.linkId)
    if (link?.localReview)
      throw new Error('Use the owner review for a local placement.')
    if (
      !link ||
      link.generation !== args.generation ||
      link.evidenceId !== args.evidenceId ||
      link.citationIndex !== args.citationIndex
    )
      throw new Error('The link must use this citation.')
    if (args.action === 'withdraw') {
      if (link.state === 'withdrawn') return null
      await ctx.db.patch('historyLinks', link._id, { state: 'withdrawn' })
      // If the last proof for an automatic join is withdrawn, the
      // result cannot continue to settle an apparently matching question.
      if (
        link.relation === 'identifier' &&
        link.role === 'primary' &&
        link.state === 'verified' &&
        !event.hold &&
        !event.supersedes &&
        !event.supersededBy
      ) {
        const sameQuestion = await orderedEvents(
          ctx,
          event.generation,
          event.matterKey,
        )
        if (
          sameQuestion.some(
            (e) => e.eventKey !== event.eventKey && !e.supersededBy && !e.hold,
          )
        ) {
          const links = await eventLinks(ctx, event.generation, event.eventKey)
          const remaining = links.some(
            (l) =>
              l.role === 'primary' &&
              l.state === 'verified' &&
              l.relation === 'identifier' &&
              l.proceedingKey === link.proceedingKey,
          )
          if (!remaining) {
            await ctx.db.patch('historyEvents', event._id, {
              hold: 'owner_hold',
            })
            await ctx.db.insert('historyReviews', {
              ...audit,
              action: 'hold',
              linkId: link._id,
            })
            await rebuildMatter(
              ctx,
              event.generation,
              event.matterKey,
              audit.reviewedAt,
            )
          }
        }
      }
    } else {
      if (event.hold || event.supersededBy || link.state !== 'candidate')
        throw new Error('Choose an active candidate.')
      if (link.relation === 'money' && args.money) {
        const money = await reviewedAmount(
          ctx,
          event,
          evidence,
          link,
          args.money,
        )
        await ctx.db.patch('historyLinks', link._id, {
          state: 'verified',
          money,
          role: money.kind,
        })
      } else if (
        args.role &&
        applies(link.relation, args.role) &&
        (args.role !== 'reference' || link.role === 'reference')
      ) {
        await ctx.db.patch('historyLinks', link._id, {
          state: 'verified',
          role: args.role,
        })
      } else throw new Error('Review a named role or the money terms.')
    }
    await ctx.db.insert('historyReviews', {
      ...audit,
      action: args.action,
      linkId: link._id,
    })
    return null
  },
})

// One reviewed filing can establish the project's relationship to a
// proceeding. The project does not combine the questions or their outcomes.
export const connectProject = internalMutation({
  args: review.extend({
    identifierId: v.id('historyLinks'),
    partyId: v.id('historyLinks'),
    trackerSlug: v.string(),
  }).fields,
  returns: v.id('historyLinks'),
  handler: async (ctx, args) => {
    const { event, audit } = await proof(ctx, args)
    const [id, party] = await Promise.all([
      ctx.db.get('historyLinks', args.identifierId),
      ctx.db.get('historyLinks', args.partyId),
    ])
    if (
      event.hold ||
      event.supersededBy ||
      !id ||
      !party ||
      !id.proceedingKey ||
      id.generation !== args.generation ||
      party.generation !== args.generation ||
      id.relation !== 'identifier' ||
      id.role !== 'primary' ||
      id.state !== 'verified' ||
      party.relation !== 'party' ||
      party.state !== 'verified' ||
      id.evidenceId !== args.evidenceId ||
      party.evidenceId !== args.evidenceId ||
      party.citationIndex !== args.citationIndex ||
      !SLUG_PATTERN.test(args.trackerSlug) ||
      args.trackerSlug.length > 120
    ) {
      throw new Error(
        'Confirm the primary proceeding and the party in the same reviewed filing.',
      )
    }
    const existing = await evidenceLinks(ctx, args.evidenceId)
    if (existing.length > 100)
      throw new Error('This filing needs a narrower review.')
    const match = existing.find(
      (l) =>
        l.relation === 'project' &&
        l.identifierId === id._id &&
        l.partyId === party._id &&
        l.value === args.trackerSlug &&
        l.state === 'verified',
    )
    if (match) return match._id
    const linkId = await ctx.db.insert('historyLinks', {
      eventKey: event.eventKey,
      generation: args.generation,
      bodyKey: event.bodyKey,
      evidenceId: args.evidenceId,
      citationIndex: args.citationIndex,
      proceedingKey: id.proceedingKey,
      relation: 'project',
      scheme: 'tracker',
      role: 'proceeding',
      value: args.trackerSlug,
      raw: party.raw,
      state: 'verified',
      identifierId: id._id,
      partyId: party._id,
    })
    await ctx.db.insert('historyReviews', {
      ...audit,
      action: 'confirm',
      linkId,
    })
    return linkId
  },
})

const reviewableHolds = new Set([
  'conflicting_dates',
  'conflicting_records',
  'unknown_event_order',
  'owner_hold',
  'history_needs_paged_review',
  'history_needs_review',
])

// A reviewed correction can resolve a conflict after the claim has ended.
// This operation only closes the matching history hold. It never reruns a
// provider, changes model verdicts or promotes an unsupported candidate.
export const reconcileJob = internalMutation({
  args: review.extend({ jobId: v.id('pipelineJobs') }).fields,
  returns: v.object({ released: v.number(), historical: v.number() }),
  handler: async (ctx, args) => {
    const { audit, evidence } = await proof(ctx, args)
    const { generation, jobId } = args
    const job = await ctx.db.get('pipelineJobs', jobId)
    if (
      !job ||
      job.generation !== generation ||
      job.stage !== 'model' ||
      !job.itemId ||
      !job.versionId ||
      job.state !== 'held' ||
      !job.reason ||
      !reviewableHolds.has(job.reason)
    ) {
      throw new Error('Select a model job held only for a history conflict.')
    }
    const [item, version, scan] = await Promise.all([
      ctx.db.get('pipelineItems', job.itemId),
      ctx.db.get('pipelineVersions', job.versionId),
      ctx.db.get('pipelineScans', job.scanId),
    ])
    const [reading, drafts, proofs] = item
      ? await Promise.all([
          ctx.db.get('pipelineReadings', item.readingId),
          ctx.db
            .query('pipelineDrafts')
            .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
            .take(4),
          ctx.db
            .query('historyEvidence')
            .withIndex('by_generation_and_itemKey', (q) =>
              q.eq('generation', generation).eq('itemKey', item.itemKey),
            )
            .take(4),
        ])
      : [null, [], []]
    if (
      !item ||
      !version ||
      !reading?.sealedAt ||
      !scan ||
      scan.generation !== generation ||
      item.generation !== generation ||
      version.generation !== generation ||
      reading.versionId !== version._id ||
      item.status !== 'ready' ||
      item.disposition !== 'held' ||
      !item.modelFingerprint ||
      evidence.itemKey !== item.itemKey ||
      evidence.versionKey !== version.versionKey ||
      evidence.sourceSlug !== job.sourceSlug ||
      evidence.url !== version.url
    ) {
      throw new Error(
        'Check the sealed item, document version and cited worker input.',
      )
    }
    if (
      drafts.length > 3 ||
      !drafts.some(
        (d) =>
          d.eventKey === evidence.eventKey &&
          d.status === 'held' &&
          matchesReceiptEvidence(evidence, d.receipt, item.itemText),
      )
    ) {
      throw new Error('The held item must match the reviewed evidence.')
    }
    let released = 0
    let historical = 0
    for (const draft of drafts) {
      const receipt = draft.receipt
      if (
        draft.generation !== generation ||
        draft.versionId !== version._id ||
        draft.status === 'flagged' ||
        !draft.eventKey ||
        receipt.reviewState !== 'verified' ||
        !hasIndependentReview(receipt.extractionModel, receipt.reviewModel)
      ) {
        throw new Error(
          'A flagged or unverified draft requires independent review.',
        )
      }
      if (
        proofs.length > 3 ||
        !proofs.some(
          (p) =>
            p.eventKey === draft.eventKey &&
            p.sourceSlug === job.sourceSlug &&
            p.versionKey === version.versionKey &&
            p.url === version.url &&
            matchesReceiptEvidence(p, receipt, item.itemText),
        )
      ) {
        throw new Error(
          'Each draft needs its own exact version and reviewed citations.',
        )
      }
      const event = await getEvent(ctx, generation, draft.eventKey)
      const matter =
        event && (await getMatter(ctx, generation, event.matterKey))
      if (!event || event.hold || !matter?.currentEventKey || matter.hold) {
        throw new Error('Resolve every event conflict before closing this job.')
      }
      if (event.supersededBy) {
        const replacement = await getEvent(ctx, generation, event.supersededBy)
        if (
          !replacement?.change ||
          replacement.hold ||
          replacement.supersedes !== event.eventKey ||
          replacement.matterKey !== event.matterKey
        )
          throw new Error('Recheck the correction and its source.')
      }
      if (draft.status === 'held') {
        released++
        if (event.supersededBy) historical++
        await ctx.db.patch('pipelineDrafts', draft._id, {
          status: 'verified',
          updateDueAt:
            draft.mode === 'shadow' && !event.supersededBy
              ? audit.reviewedAt
              : undefined,
          matterKey: event.matterKey,
        })
      }
    }
    const now = audit.reviewedAt
    const reason = 'history_reviewed'
    await Promise.all([
      ctx.db.insert('historyReviews', { ...audit, action: 'reconcile', jobId }),
      ctx.db.patch('pipelineItems', item._id, {
        disposition: 'verified',
        reason,
      }),
      ctx.db.patch('pipelineJobs', jobId, {
        state: 'done',
        reason,
        updatedAt: now,
      }),
    ])
    // The original held attempt stays in the ledger. A repeated mutation
    // can no longer pass the job state check or count the row twice.
    await bump(ctx, job.scanId, { held: -1, verified: released }, now)
    return { released, historical }
  },
})
