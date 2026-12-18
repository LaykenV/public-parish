import { HOUR, MINUTE, RateLimiter } from '@convex-dev/rate-limiter'
import type { OutboundId } from '@agentmail/convex'
import type { Infer } from 'convex/values'
import { ConvexError, v } from 'convex/values'

import { components, internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { action, env, internalMutation, query } from '../_generated/server'
import type { FollowCadence } from '../validators'
import {
  ALL_JURISDICTIONS_KEY,
  followCadence,
  followTargetType,
  followTargetWith,
  JURISDICTION_SLUGS,
  matterChanges,
  storedFollowWith,
} from '../validators'
import { agentmail, checkedRecipient, updatesInboxId } from './agentmail'
import { publicSiteBase } from './alertEmails'
import { approvedMatter } from './matterFollows'
import {
  createOpaqueToken,
  createVerificationCode,
  encryptAddress,
  hashAccessToken,
  hashAddress,
  hashVerificationCode,
  normalizeEmail,
} from './secrets'
import { verificationEmail } from './templates'

export const VERIFICATION_TTL_MS = 10 * 60 * 1000
export const VERIFICATION_MAX_ATTEMPTS = 3
export const MANAGEMENT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_FOLLOWS_PER_SUBSCRIBER = 50

const limiter = new RateLimiter(components.rateLimiter, {
  verificationPerAddress: { kind: 'fixed window', rate: 5, period: HOUR },
  verificationGlobal: {
    kind: 'token bucket',
    rate: 60,
    period: MINUTE,
    capacity: 20,
  },
})

export const followTarget = followTargetWith({})
export type FollowTarget = Infer<typeof followTarget>
export const followView = storedFollowWith({
  followId: v.id('follows'),
  cadence: followCadence,
})

export function toFollowView(row: Doc<'follows'>): Infer<typeof followView> {
  const common = {
    followId: row._id,
    targetKey: row.targetKey,
    cadence: row.cadence,
  }
  return row.targetType === 'matter'
    ? {
        ...common,
        targetType: row.targetType,
        question: row.question,
        changes: row.changes,
      }
    : { ...common, targetType: row.targetType }
}

const requestResult = v.object({
  accepted: v.literal(true),
  challengeId: v.string(),
  expiresAt: v.number(),
})

const consumeResult = v.union(
  v.object({ status: v.literal('wrong'), attemptsRemaining: v.number() }),
  v.object({ status: v.literal('expired') }),
  v.object({ status: v.literal('exhausted') }),
  v.object({ status: v.literal('invalid') }),
  v.object({ status: v.literal('verified'), follow: followView }),
)

const verifyResult = v.union(
  v.object({ status: v.literal('wrong'), attemptsRemaining: v.number() }),
  v.object({ status: v.literal('expired') }),
  v.object({ status: v.literal('exhausted') }),
  v.object({ status: v.literal('invalid') }),
  v.object({
    status: v.literal('verified'),
    follow: followView,
    managementToken: v.string(),
  }),
)

export async function requireFollowTarget(ctx: QueryCtx, target: FollowTarget) {
  if (target.targetType === 'matter') {
    const matter = await approvedMatter(ctx, target)
    if (!matter) {
      throw new ConvexError({
        code: 'UNKNOWN_TARGET',
        message: 'This question is not available to follow.',
      })
    }
    return matter
  }
  if (target.targetType === 'jurisdiction') {
    if (
      target.targetKey !== ALL_JURISDICTIONS_KEY &&
      !(JURISDICTION_SLUGS as readonly string[]).includes(target.targetKey)
    ) {
      throw new ConvexError({
        code: 'UNKNOWN_TARGET',
        message: 'That is not a Louisiana parish.',
      })
    }
  } else {
    const tracker = await ctx.db
      .query('trackers')
      .withIndex('by_slug', (q) => q.eq('slug', target.targetKey))
      .unique()
    if (!tracker) {
      throw new ConvexError({
        code: 'UNKNOWN_TARGET',
        message: 'That tracker does not exist.',
      })
    }
  }
  return { targetType: target.targetType, targetKey: target.targetKey }
}

// Convex requires an object at the top level of a function's arguments.
// Narrow the flat signup form before processing it in either entry point.
const signup = v.object({
  targetType: followTargetType,
  targetKey: v.string(),
  cadence: followCadence,
  changes: v.optional(matterChanges),
})

function requestedTarget({
  targetType,
  targetKey,
  changes,
}: Infer<typeof signup>): FollowTarget {
  if (targetType === 'matter' && changes !== undefined)
    return { targetType, targetKey, changes }
  if (targetType !== 'matter' && changes === undefined)
    return { targetType, targetKey }
  throw new ConvexError({
    code: 'INVALID_CHANGES',
    message:
      targetType === 'matter'
        ? 'Pick at least one kind of update.'
        : 'Choose updates only for a question.',
  })
}

function subscribersAtAddress(ctx: QueryCtx, addressHash: string) {
  return ctx.db
    .query('emailSubscribers')
    .withIndex('by_addressHash', (q) => q.eq('addressHash', addressHash))
    .take(2)
}

// Step 1: a resident enters an email and what to follow. The address is
// hashed and encrypted here; plain text only goes to AgentMail.
export const requestEmailFollow = action({
  args: signup.extend({ email: v.string() }),
  returns: requestResult,
  handler: async (ctx, args): Promise<Infer<typeof requestResult>> => {
    const choice = requestedTarget(args)
    const email = normalizeEmail(args.email)
    const challengeId = createOpaqueToken(24)
    const code = createVerificationCode()
    const [addressHash, encryptedAddress, codeHash] = await Promise.all([
      hashAddress(email),
      encryptAddress(email),
      hashVerificationCode(challengeId, code),
    ])
    return await ctx.runMutation(
      internal.email.subscriptions.startVerification,
      {
        addressHash,
        encryptedAddress,
        recipient: email,
        challengeId,
        code,
        codeHash,
        cadence: args.cadence,
        ...choice,
      },
    )
  },
})

export const startVerification = internalMutation({
  args: signup.extend({
    addressHash: v.string(),
    encryptedAddress: v.string(),
    recipient: v.string(),
    challengeId: v.string(),
    code: v.string(),
    codeHash: v.string(),
  }),
  returns: requestResult,
  handler: async (ctx, args) => {
    const {
      addressHash,
      encryptedAddress,
      recipient,
      challengeId,
      code,
      codeHash,
    } = args
    const choice = requestedTarget(args)
    await requireFollowTarget(ctx, choice)
    const now = Date.now()
    const expiresAt = now + VERIFICATION_TTL_MS
    const accepted = {
      accepted: true as const,
      challengeId,
      expiresAt,
    }
    const [perAddress, global] = await Promise.all([
      limiter.limit(ctx, 'verificationPerAddress', { key: addressHash }),
      limiter.limit(ctx, 'verificationGlobal'),
    ])
    // Same answer either way, so the form does not reveal rate limits.
    if (!perAddress.ok || !global.ok) return accepted

    const verification = {
      challengeId,
      codeHash,
      expiresAt,
      attempts: 0,
      cadence: args.cadence,
      ...choice,
    }
    const matches = await subscribersAtAddress(ctx, addressHash)
    // A code request cannot decide which of two accounts owns an address.
    if (matches.length > 1) return accepted
    const existing = matches.at(0)
    let subscriberId: Id<'emailSubscribers'>
    if (existing) {
      subscriberId = existing._id
      // Anyone can request a code. Leave the address, current link and
      // confirmed choices alone until the resident proves control.
      await ctx.db.patch('emailSubscribers', existing._id, {
        verification,
        updatedAt: now,
      })
    } else {
      subscriberId = await ctx.db.insert('emailSubscribers', {
        addressHash,
        encryptedAddress,
        encryptionVersion: 1,
        state: 'pending',
        verification,
        createdAt: now,
        updatedAt: now,
      })
    }

    const outboundId = await agentmail.sendMessage(ctx, updatesInboxId(), {
      to: checkedRecipient(recipient),
      ...verificationEmail(
        publicSiteBase(env.CONVEX_SITE_URL),
        code,
        choice.targetType === 'matter',
      ),
      labels: ['public-parish', 'verification'],
    })
    await ctx.db.insert('emailDeliveries', {
      idempotencyKey: `verification:${challengeId}`,
      subscriberId,
      kind: 'verification',
      receiptIds: [],
      outboundId,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    })
    return accepted
  },
})

export const verificationStatus = query({
  args: { challengeId: v.string() },
  returns: v.union(
    v.literal('pending'),
    v.literal('sent'),
    v.literal('failed'),
    v.literal('unavailable'),
  ),
  handler: async (ctx, args) => {
    const delivery = await ctx.db
      .query('emailDeliveries')
      .withIndex('by_idempotencyKey', (q) =>
        q.eq('idempotencyKey', `verification:${args.challengeId}`),
      )
      .unique()
    if (!delivery?.outboundId) return 'unavailable'
    const outbound = await agentmail.status(
      ctx,
      delivery.outboundId as OutboundId,
    )
    if (!outbound) return 'unavailable'
    switch (outbound.status) {
      case 'pending':
        return 'pending'
      case 'sent':
      case 'delivered':
        return 'sent'
      case 'failed':
      case 'bounced':
      case 'rejected':
      case 'complained':
        return 'failed'
    }
  },
})

// Step 2: the resident types the code. The management token is made here,
// in an action, and only its hash is stored.
export const verifyEmailFollow = action({
  args: { challengeId: v.string(), code: v.string() },
  returns: verifyResult,
  handler: async (ctx, args): Promise<Infer<typeof verifyResult>> => {
    const code = /^\d{6}$/.test(args.code.trim()) ? args.code.trim() : 'invalid'
    const managementToken = createOpaqueToken()
    const [codeHash, managementTokenHash] = await Promise.all([
      hashVerificationCode(args.challengeId, code),
      hashAccessToken(managementToken),
    ])
    const result = await ctx.runMutation(
      internal.email.subscriptions.consumeVerification,
      { challengeId: args.challengeId, codeHash, managementTokenHash },
    )
    if (result.status !== 'verified') return result
    return { ...result, managementToken }
  },
})

// A code proves one address and one choice. An import between request and
// redemption cannot make it prove a second account or restart old alerts.
async function canConfirm(ctx: QueryCtx, subscriber: Doc<'emailSubscribers'>) {
  const matches = await subscribersAtAddress(ctx, subscriber.addressHash)
  if (matches.length !== 1) return false
  if (subscriber.state === 'verified') return true
  const dormant = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q.eq('subscriberId', subscriber._id),
    )
    .first()
  return dormant === null
}

export const consumeVerification = internalMutation({
  args: {
    challengeId: v.string(),
    codeHash: v.string(),
    managementTokenHash: v.string(),
  },
  returns: consumeResult,
  handler: async (ctx, args) => {
    const matches = await ctx.db
      .query('emailSubscribers')
      .withIndex('by_verification_challengeId', (q) =>
        q.eq('verification.challengeId', args.challengeId),
      )
      .take(2)
    if (matches.length !== 1) return { status: 'invalid' as const }
    const subscriber = matches[0]
    const verification = subscriber.verification
    if (!verification) return { status: 'invalid' as const }
    const now = Date.now()
    if (verification.expiresAt <= now) {
      await ctx.db.patch('emailSubscribers', subscriber._id, {
        verification: undefined,
        updatedAt: now,
      })
      return { status: 'expired' as const }
    }
    if (verification.attempts >= VERIFICATION_MAX_ATTEMPTS) {
      return { status: 'exhausted' as const }
    }
    if (verification.codeHash !== args.codeHash) {
      const attempts = verification.attempts + 1
      await ctx.db.patch('emailSubscribers', subscriber._id, {
        verification: { ...verification, attempts },
        updatedAt: now,
      })
      return attempts >= VERIFICATION_MAX_ATTEMPTS
        ? { status: 'exhausted' as const }
        : {
            status: 'wrong' as const,
            attemptsRemaining: VERIFICATION_MAX_ATTEMPTS - attempts,
          }
    }

    const target =
      verification.targetType === 'matter'
        ? await approvedMatter(ctx, verification)
        : {
            targetType: verification.targetType,
            targetKey: verification.targetKey,
          }
    if (!target || !(await canConfirm(ctx, subscriber))) {
      await ctx.db.patch('emailSubscribers', subscriber._id, {
        verification: undefined,
        updatedAt: now,
      })
      return { status: 'invalid' as const }
    }
    const follow = await upsertFollow(ctx, subscriber._id, {
      ...target,
      cadence: verification.cadence,
    })
    await ctx.db.patch('emailSubscribers', subscriber._id, {
      state: 'verified',
      verifiedAt: subscriber.verifiedAt ?? now,
      unsubscribedAt: undefined,
      verification: undefined,
      managementTokenHash: args.managementTokenHash,
      managementTokenExpiresAt: now + MANAGEMENT_TOKEN_TTL_MS,
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(
      MANAGEMENT_TOKEN_TTL_MS,
      internal.email.management.expireManagementToken,
      {
        subscriberId: subscriber._id,
        managementTokenHash: args.managementTokenHash,
      },
    )
    return { status: 'verified' as const, follow }
  },
})

export async function upsertFollow(
  ctx: MutationCtx,
  subscriberId: Id<'emailSubscribers'>,
  target: Awaited<ReturnType<typeof requireFollowTarget>> & {
    cadence: FollowCadence
  },
) {
  const now = Date.now()
  const matches = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q
        .eq('subscriberId', subscriberId)
        .eq('targetType', target.targetType)
        .eq('targetKey', target.targetKey),
    )
    .take(2)
  if (matches.length > 1) {
    throw new ConvexError({
      code: 'DUPLICATE_FOLLOW',
      message:
        'You have two copies of that alert. Remove one in your settings.',
    })
  }
  const existing = matches.at(0)
  if (existing) {
    if (
      existing.cadence !== target.cadence ||
      (target.targetType === 'matter' &&
        existing.targetType === 'matter' &&
        (existing.changes.join() !== target.changes.join() ||
          existing.question !== target.question))
    ) {
      await ctx.db.patch('follows', existing._id, { ...target, updatedAt: now })
    }
    return { followId: existing._id, ...target }
  }
  const current = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q.eq('subscriberId', subscriberId),
    )
    .take(MAX_FOLLOWS_PER_SUBSCRIBER)
  if (current.length >= MAX_FOLLOWS_PER_SUBSCRIBER) {
    throw new ConvexError({
      code: 'TOO_MANY_FOLLOWS',
      message: `You can follow up to ${MAX_FOLLOWS_PER_SUBSCRIBER} things.`,
    })
  }
  const followId = await ctx.db.insert('follows', {
    subscriberId,
    ...target,
    createdAt: now,
    updatedAt: now,
  })
  return { followId, ...target }
}
