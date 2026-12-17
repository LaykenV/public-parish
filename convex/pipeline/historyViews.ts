import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { internalQuery } from '../_generated/server'
import type { QueryCtx } from '../_generated/server'
import schema from '../schema'
import { getEvent, getMatter, HISTORY_WINDOW, orderedEvents } from './history'
import { moneyKind } from './historySchema'
import { normalizedIdentifier } from './matterEvidence'
import { proceedingKey, reviewedTotal } from './matterLinks'

type Link = Doc<'historyLinks'>
const generation = v.string()
const eventArgs = { generation, eventKey: v.string() }
const page = { paginationOpts: paginationOptsValidator }

async function usable(ctx: QueryCtx, link: Link) {
  if (link.state !== 'verified') return false
  const event = await getEvent(ctx, link.generation, link.eventKey)
  if (!event || event.hold || event.supersededBy) return false
  const matter = await getMatter(ctx, event.generation, event.matterKey)
  return !!matter && !matter.hold
}

// Compute inherited project membership on read. Revoking the filing's
// issuer, party or reviewed project immediately removes the inherited link.
async function supportedProject(ctx: QueryCtx, project: Link) {
  if (
    project.relation !== 'project' ||
    !project.identifierId ||
    !project.partyId ||
    !(await usable(ctx, project))
  )
    return false
  const id = await ctx.db.get('historyLinks', project.identifierId)
  const party = await ctx.db.get('historyLinks', project.partyId)
  return (
    !!id &&
    !!party &&
    party.evidenceId === project.evidenceId &&
    id.evidenceId === project.evidenceId &&
    id.role === 'primary' &&
    id.state === 'verified' &&
    party.state === 'verified'
  )
}

export async function projectsForEvent(
  ctx: QueryCtx,
  gen: string,
  eventKey: string,
) {
  const links = await ctx.db
    .query('historyLinks')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', gen).eq('eventKey', eventKey),
    )
    .take(101)
  const projects = new Map<string, Link>()
  const seen = new Set<string>()
  let truncated = links.length > 100
  for (const link of links.slice(0, 100)) {
    if (
      link.relation !== 'identifier' ||
      link.role !== 'primary' ||
      !link.proceedingKey ||
      seen.has(link.proceedingKey) ||
      !(await usable(ctx, link))
    )
      continue
    seen.add(link.proceedingKey)
    const candidates = await ctx.db
      .query('historyLinks')
      .withIndex(
        'by_generation_and_proceedingKey_and_relation_and_state',
        (q) =>
          q
            .eq('generation', gen)
            .eq('proceedingKey', link.proceedingKey)
            .eq('relation', 'project')
            .eq('state', 'verified'),
      )
      .take(26)
    if (candidates.length > 25) truncated = true
    for (const project of candidates.slice(0, 25)) {
      if (
        !projects.has(project.value) &&
        (await supportedProject(ctx, project))
      ) {
        projects.set(project.value, project)
      }
    }
  }
  return { projects: [...projects.values()], truncated }
}

export const projects = internalQuery({
  args: eventArgs,
  returns: v.object({
    projects: v.array(schema.doc('historyLinks')),
    truncated: v.boolean(),
  }),
  handler: (ctx, args) => projectsForEvent(ctx, args.generation, args.eventKey),
})

export const matter = internalQuery({
  args: { generation, matterKey: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      matter: schema.doc('historyMatters'),
      events: v.array(schema.doc('historyEvents')),
      followup: v.union(v.null(), schema.doc('historyFollowups')),
      truncated: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    let current = await getMatter(ctx, args.generation, args.matterKey)
    const visited = new Set<string>()
    while (current?.redirectTo) {
      if (visited.has(current.matterKey) || visited.size >= 20)
        throw new Error('Review these redirects.')
      visited.add(current.matterKey)
      current = await getMatter(ctx, args.generation, current.redirectTo)
    }
    if (!current) return null
    const key = current.matterKey
    const events = await orderedEvents(ctx, args.generation, key)
    const followup = await ctx.db
      .query('historyFollowups')
      .withIndex('by_generation_and_matterKey', (q) =>
        q.eq('generation', args.generation).eq('matterKey', key),
      )
      .unique()
    return {
      matter: current,
      events: events.slice(0, HISTORY_WINDOW),
      followup,
      truncated: events.length > HISTORY_WINDOW,
    }
  },
})

export const evidence = internalQuery({
  args: { ...eventArgs, ...page },
  returns: paginationResultValidator(schema.doc('historyEvidence')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', args.generation).eq('eventKey', args.eventKey),
      )
      .paginate(args.paginationOpts),
})

export const links = internalQuery({
  args: { ...eventArgs, ...page },
  returns: paginationResultValidator(schema.doc('historyLinks')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyLinks')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', args.generation).eq('eventKey', args.eventKey),
      )
      .paginate(args.paginationOpts),
})

export const byIdentifier = internalQuery({
  args: {
    generation,
    bodyKey: v.string(),
    scheme: v.string(),
    value: v.string(),
    role: v.optional(v.union(v.literal('primary'), v.literal('reference'))),
    ...page,
  },
  returns: paginationResultValidator(schema.doc('historyLinks')),
  handler: async (ctx, args) => {
    const key = proceedingKey(
      args.bodyKey,
      args.scheme,
      normalizedIdentifier(args.value),
    )
    const result = await ctx.db
      .query('historyLinks')
      .withIndex(
        'by_generation_and_proceedingKey_and_relation_and_state',
        (q) =>
          q
            .eq('generation', args.generation)
            .eq('proceedingKey', key)
            .eq('relation', 'identifier')
            .eq('state', 'verified'),
      )
      .paginate(args.paginationOpts)
    const active = []
    for (const link of result.page) {
      if (link.role === (args.role ?? 'primary') && (await usable(ctx, link)))
        active.push(link)
    }
    return { ...result, page: active }
  },
})

export const candidates = internalQuery({
  args: { generation, ...page },
  returns: paginationResultValidator(schema.doc('historyLinks')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyLinks')
      .withIndex('by_generation_and_state', (q) =>
        q.eq('generation', args.generation).eq('state', 'candidate'),
      )
      .paginate(args.paginationOpts),
})

export const reviews = internalQuery({
  args: { ...eventArgs, ...page },
  returns: paginationResultValidator(schema.doc('historyReviews')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyReviews')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', args.generation).eq('eventKey', args.eventKey),
      )
      .paginate(args.paginationOpts),
})

const group = v.object({
  kind: moneyKind,
  scope: v.string(),
  period: v.string(),
  currency: v.literal('USD'),
})
export const total = internalQuery({
  args: { generation, group, linkIds: v.array(v.id('historyLinks')) },
  returns: v.union(
    v.null(),
    group.extend({
      cents: v.number(),
      contributions: v.array(
        v.object({
          obligation: v.string(),
          cents: v.number(),
          evidenceId: v.id('historyEvidence'),
          citationIndex: v.number(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    if (args.linkIds.length > 100)
      throw new Error('Select up to 100 reviewed amounts.')
    const amounts = []
    for (const id of args.linkIds) {
      const link = await ctx.db.get('historyLinks', id)
      if (!link || link.generation !== args.generation) return null
      amounts.push(link)
    }
    const replaced = new Set(amounts.map((a) => a.money?.replaces))
    for (const amount of amounts) {
      if (replaced.has(amount._id)) continue
      // Reject a stale subtotal even if the caller forgot to include the
      // revised figure. The selected set must contain every current head.
      const revision = await ctx.db
        .query('historyLinks')
        .withIndex('by_generation_and_money_replaces_and_state', (q) =>
          q
            .eq('generation', args.generation)
            .eq('money.replaces', amount._id)
            .eq('state', 'verified'),
        )
        .first()
      if (revision || !(await usable(ctx, amount))) return null
    }
    return reviewedTotal(amounts, args.group)
  },
})

// Owner review is paged, including cases where the compact projection
// stops because one question exceeds its automatic review window.
export const events = internalQuery({
  args: { generation, matterKey: v.string(), ...page },
  returns: paginationResultValidator(schema.doc('historyEvents')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyEvents')
      .withIndex('by_generation_and_matterKey_and_occurredDate', (q) =>
        q.eq('generation', args.generation).eq('matterKey', args.matterKey),
      )
      .order('desc')
      .paginate(args.paginationOpts),
})

export const holds = internalQuery({
  args: { generation, ...page },
  returns: paginationResultValidator(schema.doc('historyMatters')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyMatters')
      .withIndex('by_generation_and_hold', (q) =>
        q.eq('generation', args.generation).gt('hold', undefined),
      )
      .paginate(args.paginationOpts),
})

export const escalations = internalQuery({
  args: { generation, ...page },
  returns: paginationResultValidator(schema.doc('historyFollowups')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyFollowups')
      .withIndex('by_generation_and_state_and_escalatedAt', (q) =>
        q
          .eq('generation', args.generation)
          .eq('state', 'open')
          .gt('escalatedAt', undefined),
      )
      .paginate(args.paginationOpts),
})

export const checks = internalQuery({
  args: { generation, followupId: v.id('historyFollowups'), ...page },
  returns: paginationResultValidator(schema.doc('historyChecks')),
  handler: async (ctx, args) => {
    const watch = await ctx.db.get('historyFollowups', args.followupId)
    if (!watch || watch.generation !== args.generation)
      throw new Error('Unknown follow-up.')
    return ctx.db
      .query('historyChecks')
      .withIndex('by_followupId_and_checkedAt', (q) =>
        q.eq('followupId', watch._id),
      )
      .order('desc')
      .paginate(args.paginationOpts)
  },
})

export const byName = internalQuery({
  args: {
    generation,
    relation: v.union(
      v.literal('party'),
      v.literal('place'),
      v.literal('project'),
    ),
    value: v.string(),
    ...page,
  },
  returns: paginationResultValidator(schema.doc('historyLinks')),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query('historyLinks')
      .withIndex('by_generation_and_relation_and_value_and_state', (q) =>
        q
          .eq('generation', args.generation)
          .eq('relation', args.relation)
          .eq('value', args.value)
          .eq('state', 'verified'),
      )
      .paginate(args.paginationOpts)
    const active = []
    for (const link of result.page) {
      if (
        await (link.relation === 'project'
          ? supportedProject(ctx, link)
          : usable(ctx, link))
      )
        active.push(link)
    }
    return { ...result, page: active }
  },
})

// A shortlist for manual comparison of unnumbered actions. A common
// meeting is not enough evidence to join a proposal and a result.
export const byMeeting = internalQuery({
  args: { generation, bodyKey: v.string(), meetingDate: v.string(), ...page },
  returns: paginationResultValidator(schema.doc('historyEvidence')),
  handler: (ctx, args) =>
    ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_bodyKey_and_meetingDate', (q) =>
        q
          .eq('generation', args.generation)
          .eq('bodyKey', args.bodyKey)
          .eq('meetingDate', args.meetingDate),
      )
      .paginate(args.paginationOpts),
})
