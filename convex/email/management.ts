import { ConvexError, v } from 'convex/values'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { internalMutation, mutation } from '../_generated/server'
import { followCadence, matterChanges } from '../validators'
import { checkedChanges } from './matterFollows'
import { hashAccessToken } from './secrets'
import type { FollowTarget } from './subscriptions'
import {
  MAX_FOLLOWS_PER_SUBSCRIBER,
  followTarget,
  followView,
  requireFollowTarget,
  toFollowView,
  upsertFollow,
} from './subscriptions'

const MAX_FOLLOWS_PER_CALL = 12

// Everything on /email/manage/$token. The link carries a random token; only
// its HMAC is stored, so a database read cannot rebuild a working link.

// A management token works until managementTokenExpiresAt. Every function
// that takes a token is a mutation and checks server time itself. A
// scheduled job also clears the hash at expiry (see expireManagementToken),
// but nothing depends on it, so links made before that job existed expire
// on time too.
async function subscriberForToken(
  ctx: MutationCtx,
  token: string,
): Promise<Doc<'emailSubscribers'> | null> {
  if (token.length < 20 || token.length > 100) return null
  const tokenHash = await hashAccessToken(token)
  const matches = await ctx.db
    .query('emailSubscribers')
    .withIndex('by_managementTokenHash', (q) =>
      q.eq('managementTokenHash', tokenHash),
    )
    .take(2)
  if (
    matches.length !== 1 ||
    matches[0].managementTokenExpiresAt === undefined
  ) {
    return null
  }
  return matches[0]
}

async function requireVerifiedSubscriber(ctx: MutationCtx, token: string) {
  const subscriber = await requireSubscriber(ctx, token)
  if (subscriber.state !== 'verified') {
    throw new ConvexError({
      code: 'NOT_VERIFIED',
      message: 'Confirm your email first.',
    })
  }
  return subscriber
}

async function requireOwnedFollow(
  ctx: MutationCtx,
  token: string,
  followId: Id<'follows'>,
) {
  const subscriber = await requireVerifiedSubscriber(ctx, token)
  const follow = await ctx.db.get('follows', followId)
  if (!follow || follow.subscriberId !== subscriber._id) {
    throw new ConvexError({
      code: 'NOT_FOUND',
      message: 'That alert is gone.',
    })
  }
  return { subscriber, follow }
}

// An older code for this question cannot undo a later edit or removal.
async function cancelMatterRequest(
  ctx: MutationCtx,
  subscriber: Doc<'emailSubscribers'>,
  target: FollowTarget,
) {
  const pending = subscriber.verification
  if (
    target.targetType === 'matter' &&
    pending?.targetType === 'matter' &&
    pending.targetKey === target.targetKey
  ) {
    await ctx.db.patch('emailSubscribers', subscriber._id, {
      verification: undefined,
      updatedAt: Date.now(),
    })
  }
}

async function requireSubscriber(ctx: MutationCtx, token: string) {
  const subscriber = await subscriberForToken(ctx, token)
  if (
    !subscriber ||
    subscriber.managementTokenExpiresAt === undefined ||
    subscriber.managementTokenExpiresAt <= Date.now()
  ) {
    throw new ConvexError({
      code: 'LINK_EXPIRED',
      message: 'This link has expired. Use the link in your newest email.',
    })
  }
  return subscriber
}

// Runs when a management token expires. It clears the hash only if the
// subscriber still holds that same token, so a newer link keeps working.
export const expireManagementToken = internalMutation({
  args: {
    subscriberId: v.id('emailSubscribers'),
    managementTokenHash: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const subscriber = await ctx.db.get('emailSubscribers', args.subscriberId)
    if (
      !subscriber ||
      subscriber.managementTokenHash !== args.managementTokenHash
    ) {
      return null
    }
    await ctx.db.patch('emailSubscribers', subscriber._id, {
      managementTokenHash: undefined,
      managementTokenExpiresAt: undefined,
      updatedAt: Date.now(),
    })
    return null
  },
})

// A mutation, not a query, so it reads the server clock before it returns
// anything. The page calls it once on load and again after each change.
export const view = mutation({
  args: { token: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      state: v.union(
        v.literal('pending'),
        v.literal('verified'),
        v.literal('unsubscribed'),
      ),
      follows: v.array(followView),
    }),
  ),
  handler: async (ctx, args) => {
    const subscriber = await subscriberForToken(ctx, args.token)
    if (!subscriber) return null
    const now = Date.now()
    if (
      subscriber.managementTokenExpiresAt === undefined ||
      subscriber.managementTokenExpiresAt <= now
    ) {
      await ctx.db.patch('emailSubscribers', subscriber._id, {
        managementTokenHash: undefined,
        managementTokenExpiresAt: undefined,
        updatedAt: now,
      })
      return null
    }
    const follows = await ctx.db
      .query('follows')
      .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
        q.eq('subscriberId', subscriber._id),
      )
      .take(MAX_FOLLOWS_PER_SUBSCRIBER)
    return {
      state: subscriber.state,
      follows: follows.map(toFollowView),
    }
  },
})

export const setCadence = mutation({
  args: {
    token: v.string(),
    followId: v.id('follows'),
    cadence: followCadence,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { subscriber, follow } = await requireOwnedFollow(
      ctx,
      args.token,
      args.followId,
    )
    await cancelMatterRequest(ctx, subscriber, follow)
    if (follow.cadence === args.cadence) return null
    await ctx.db.patch('follows', follow._id, {
      cadence: args.cadence,
      updatedAt: Date.now(),
    })
    return null
  },
})

// Keep settings available when the public generation rolls back. Only a
// new follow needs a public lookup. An edit cannot replace the matter key.
export const setMatterPreferences = mutation({
  args: {
    token: v.string(),
    followId: v.id('follows'),
    cadence: followCadence,
    changes: matterChanges,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { subscriber, follow } = await requireOwnedFollow(
      ctx,
      args.token,
      args.followId,
    )
    if (follow.targetType !== 'matter') {
      throw new ConvexError({
        code: 'NOT_FOUND',
        message: 'That question is gone.',
      })
    }
    const changes = checkedChanges(args.changes)
    await cancelMatterRequest(ctx, subscriber, follow)
    if (
      follow.cadence === args.cadence &&
      follow.changes.join() === changes.join()
    )
      return null
    await ctx.db.patch('follows', follow._id, {
      cadence: args.cadence,
      changes,
      updatedAt: Date.now(),
    })
    return null
  },
})

// Adds several follows after one email check. The sign-up form verifies the
// first pick, then sends the rest here with the new management token.
export const addFollows = mutation({
  args: {
    token: v.string(),
    targets: v.array(followTarget),
    cadence: followCadence,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const subscriber = await requireVerifiedSubscriber(ctx, args.token)
    if (args.targets.length > MAX_FOLLOWS_PER_CALL) {
      throw new ConvexError({
        code: 'TOO_MANY_TARGETS',
        message: `Pick up to ${MAX_FOLLOWS_PER_CALL} things at a time.`,
      })
    }
    const questions = new Set<string>()
    for (const target of args.targets) {
      if (target.targetType === 'matter') {
        if (questions.has(target.targetKey)) {
          throw new ConvexError({
            code: 'DUPLICATE_TARGET',
            message: 'Pick each question only once.',
          })
        }
        questions.add(target.targetKey)
      }
      const approved = await requireFollowTarget(ctx, target)
      await cancelMatterRequest(ctx, subscriber, target)
      await upsertFollow(ctx, subscriber._id, {
        ...approved,
        cadence: args.cadence,
      })
    }
    return null
  },
})

export const removeFollow = mutation({
  args: { token: v.string(), followId: v.id('follows') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const subscriber = await requireSubscriber(ctx, args.token)
    const follow = await ctx.db.get('follows', args.followId)
    if (follow && follow.subscriberId === subscriber._id) {
      await cancelMatterRequest(ctx, subscriber, follow)
      await ctx.db.delete('follows', follow._id)
    }
    return null
  },
})

// Stops all email. Follows are removed so nothing can send again by mistake.
export const unsubscribe = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const subscriber = await requireSubscriber(ctx, args.token)
    await stopAllEmail(ctx, subscriber)
    return null
  },
})

// One-click unsubscribe from the link in a single alert email.
export const unsubscribeFromDelivery = mutation({
  args: { token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.token.length < 20 || args.token.length > 100) return false
    const tokenHash = await hashAccessToken(args.token)
    const delivery = await ctx.db
      .query('emailDeliveries')
      .withIndex('by_unsubscribeTokenHash', (q) =>
        q.eq('unsubscribeTokenHash', tokenHash),
      )
      .unique()
    if (!delivery) return false
    const subscriber = await ctx.db.get(
      'emailSubscribers',
      delivery.subscriberId,
    )
    if (!subscriber) return false
    await stopAllEmail(ctx, subscriber)
    return true
  },
})

export async function stopAllEmail(
  ctx: MutationCtx,
  subscriber: Doc<'emailSubscribers'>,
) {
  const now = Date.now()
  const follows = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q.eq('subscriberId', subscriber._id),
    )
    .take(MAX_FOLLOWS_PER_SUBSCRIBER)
  for (const follow of follows) await ctx.db.delete('follows', follow._id)
  await ctx.db.patch('emailSubscribers', subscriber._id, {
    state: 'unsubscribed',
    unsubscribedAt: now,
    verification: undefined,
    updatedAt: now,
  })
}
