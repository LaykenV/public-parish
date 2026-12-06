import { ConvexError, v } from 'convex/values'

import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { mutation, query } from '../_generated/server'
import { followCadence } from '../validators'
import { hashAccessToken } from './secrets'
import { followView } from './subscriptions'

// Everything on /email/manage/$token. The link carries a random token; only
// its HMAC is stored, so a database read cannot rebuild a working link.

async function subscriberForToken(
  ctx: QueryCtx | MutationCtx,
  token: string,
  now: number,
): Promise<Doc<'emailSubscribers'> | null> {
  if (token.length < 20 || token.length > 100) return null
  const tokenHash = await hashAccessToken(token)
  const subscriber = await ctx.db
    .query('emailSubscribers')
    .withIndex('by_managementTokenHash', (q) =>
      q.eq('managementTokenHash', tokenHash),
    )
    .unique()
  if (
    !subscriber ||
    subscriber.managementTokenExpiresAt === undefined ||
    subscriber.managementTokenExpiresAt <= now
  ) {
    return null
  }
  return subscriber
}

async function requireSubscriber(ctx: MutationCtx, token: string) {
  const subscriber = await subscriberForToken(ctx, token, Date.now())
  if (!subscriber) {
    throw new ConvexError({
      code: 'LINK_EXPIRED',
      message: 'This link has expired. Use the link in your newest email.',
    })
  }
  return subscriber
}

// `now` comes from the page so the query does not read the clock.
export const view = query({
  args: { token: v.string(), now: v.number() },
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
    const subscriber = await subscriberForToken(ctx, args.token, args.now)
    if (!subscriber) return null
    const follows = await ctx.db
      .query('follows')
      .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
        q.eq('subscriberId', subscriber._id),
      )
      .take(50)
    return {
      state: subscriber.state,
      follows: follows.map((follow) => ({
        followId: follow._id,
        targetType: follow.targetType,
        targetKey: follow.targetKey,
        cadence: follow.cadence,
      })),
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
    const subscriber = await requireSubscriber(ctx, args.token)
    const follow = await ctx.db.get('follows', args.followId)
    if (!follow || follow.subscriberId !== subscriber._id) {
      throw new ConvexError({
        code: 'NOT_FOUND',
        message: 'That alert is gone.',
      })
    }
    await ctx.db.patch('follows', follow._id, {
      cadence: args.cadence,
      updatedAt: Date.now(),
    })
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

async function stopAllEmail(
  ctx: MutationCtx,
  subscriber: Doc<'emailSubscribers'>,
) {
  const now = Date.now()
  const follows = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q.eq('subscriberId', subscriber._id),
    )
    .take(50)
  for (const follow of follows) await ctx.db.delete('follows', follow._id)
  await ctx.db.patch('emailSubscribers', subscriber._id, {
    state: 'unsubscribed',
    unsubscribedAt: now,
    verification: undefined,
    updatedAt: now,
  })
}
