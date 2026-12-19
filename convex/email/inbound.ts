import { HOUR, RateLimiter } from '@convex-dev/rate-limiter'
import { v } from 'convex/values'

import { components, internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  env,
  internalAction,
  internalMutation,
  internalQuery,
} from '../_generated/server'
import type { AskResult } from '../ask'
import {
  answerAboutMatter,
  answerAboutReceipt,
  answerGeneral,
  spendGlobalAskToken,
} from '../ask'
import { sha256HexOfText } from '../lib/hashing'
import {
  isV3AskActive,
  normalizeLocator,
  resolveRepliedV3MatterSlug,
} from '../v3/askSupport'
import { inboundEmailOutcome } from '../validators'
import { agentmail, checkedRecipient, updatesInboxId } from './agentmail'
import type { BuiltEmail } from './alertEmails'
import { publicSiteBase } from './alertEmails'
import type { InboundMessage } from './inboundMail'
import {
  MAX_QUESTION_CHARS,
  MIN_QUESTION_CHARS,
  askFallbackEmail,
  askReplyEmail,
  automatedReason,
  extractQuestion,
  isUnsubscribeCommand,
  receiptHeadlineFromSubject,
  senderAddress,
  stripReplyPrefixes,
  subjectMatchesHeadline,
  unsubscribedEmail,
} from './inboundMail'
import { stopAllEmail } from './management'
import { decryptAddress, hashAddress } from './secrets'

// Reply-to-Ask. A subscriber replies to an alert, AgentMail posts the
// message here, and Public Parish answers with the same Ask code the site
// uses. Every guard runs in the mutation, before any model call:
//   1. only the updates inbox is answered,
//   2. mail from Public Parish itself or from a machine is ignored,
//   3. a message or event seen before is ignored, so a webhook retry never
//      answers twice,
//   4. only verified subscribers get an answer, and each one gets a few an
//      hour.
// No address or message body is stored. The sender is looked up by the
// HMAC of the address, and the answer goes back to the address stored
// encrypted on the subscriber.

const limiter = new RateLimiter(components.rateLimiter, {
  inboundPerSender: { kind: 'fixed window', rate: 5, period: HOUR },
  inboundGlobal: { kind: 'fixed window', rate: 60, period: HOUR },
})

// Instant alerts a reply can point at: the subscriber's newest ones.
const RECENT_DELIVERIES = 50

const INLINE_EMAIL_PATTERN =
  /(?:mailto:)?<?\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b>?/gi
const US_PHONE_PATTERNS = [
  // (337) 555-0199, +1 (337) 555-0199, 1 (337) 555.0199 x12
  /(?<!\d)(?:\+?1[\s.-]?)?\(\s*[2-9]\d{2}\s*\)[\s.-]*\d{3}[\s.-]*\d{4}(?:\s*(?:ext\.?|x)\s*\d{1,5})?(?!\d)/gi,
  // 337-555-0199, 337.555.0199, 337 555 0199, +1 337-555-0199, 1-337-555-0199
  /(?<![\dA-Za-z$/#-])(?:\+?1[\s.-])?[2-9]\d{2}[\s.-]\d{3}[\s.-]\d{4}(?:\s*(?:ext\.?|x)\s*\d{1,5})?(?![\dA-Za-z-])(?!(?:\s*[-/]\s*\d))/gi,
  // +13375550199
  /(?<![\d$/#-])\+1[2-9]\d{2}\d{3}\d{4}(?:\s*(?:ext\.?|x)\s*\d{1,5})?(?!\d)/gi,
  // Bare 10-digit NANP number (3375550199, including followed by punctuation
  // like "3375550199, please") not attached to currency, dockets, or comma-grouped numbers
  /(?<![\dA-Za-z$,.#/-])(?:1)?[2-9]\d{2}[2-9]\d{6}(?![\dA-Za-z-])(?!,\d)/g,
  // Local 7-digit US phone number (555-0199, 555.0199) — avoids 4-digit years
  // (2026-1234), dockets (U-37425), and dollar amounts ($555.0199).
  /(?<![\dA-Za-z$/#-])[2-9]\d{2}[-.]\d{4}(?:\s*(?:ext\.?|x)\s*\d{1,5})?(?![\dA-Za-z-])/gi,
] as const

// Deterministically redacts inline email addresses and US phone numbers from
// a resident's cleaned reply question before Ask or askLogs ever see it, while
// leaving dollar amounts, dates, and docket/ordinance numbers intact.
export function scrubInboundQuestionPii(question: string): string {
  let scrubbed = question.replace(INLINE_EMAIL_PATTERN, '[redacted]')
  for (const pattern of US_PHONE_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, '[redacted]')
  }
  const flat = scrubbed.replace(/\s+/g, ' ').trim()
  if (flat.length <= MAX_QUESTION_CHARS) return flat
  const cut = flat.slice(0, MAX_QUESTION_CHARS)
  const space = cut.lastIndexOf(' ')
  return (space > MAX_QUESTION_CHARS / 2 ? cut.slice(0, space) : cut).trim()
}

export function hasMeaningfulQuestion(scrubbed: string): boolean {
  const remaining = scrubbed
    .replace(/\[redacted\]/g, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
  return remaining.length >= MIN_QUESTION_CHARS
}

function withCitationLocators(result: AskResult): AskResult {
  if (!result.citations.some((citation) => normalizeLocator(citation.locator))) {
    return result
  }
  return {
    ...result,
    citations: result.citations.map((citation) => {
      const locator = normalizeLocator(citation.locator)
      if (!locator || citation.headline.includes(`(${locator})`)) {
        return citation
      }
      return {
        ...citation,
        headline: `${citation.headline} (${locator})`,
      }
    }),
  }
}

async function record(
  ctx: MutationCtx,
  ids: { messageId: string; eventId: string },
  outcome: Doc<'inboundEmailEvents'>['outcome'],
  extra: { reason?: string; receiptId?: Id<'receipts'> } = {},
): Promise<Id<'inboundEmailEvents'>> {
  const now = Date.now()
  return await ctx.db.insert('inboundEmailEvents', {
    ...ids,
    outcome,
    ...extra,
    createdAt: now,
    updatedAt: now,
  })
}

async function seenBefore(
  ctx: MutationCtx,
  ids: { messageId: string; eventId: string },
): Promise<boolean> {
  const byMessage = await ctx.db
    .query('inboundEmailEvents')
    .withIndex('by_messageId', (q) => q.eq('messageId', ids.messageId))
    .first()
  if (byMessage) return true
  const byEvent = await ctx.db
    .query('inboundEmailEvents')
    .withIndex('by_eventId', (q) => q.eq('eventId', ids.eventId))
    .first()
  return byEvent !== null
}

// The receipt an instant alert reply is about: the subject names it, and the
// subscriber really got that alert.
async function repliedReceipt(
  ctx: MutationCtx,
  subscriberId: Id<'emailSubscribers'>,
  subject: unknown,
): Promise<Doc<'receipts'> | null> {
  const headline = receiptHeadlineFromSubject(subject)
  if (headline === null) return null
  const deliveries = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_subscriberId_and_createdAt', (q) =>
      q.eq('subscriberId', subscriberId),
    )
    .order('desc')
    .take(RECENT_DELIVERIES)
  const matches = new Map<Id<'receipts'>, Doc<'receipts'>>()
  for (const delivery of deliveries) {
    if (delivery.kind !== 'instant_alert') continue
    for (const receiptId of delivery.receiptIds) {
      if (matches.has(receiptId)) continue
      const receipt = await ctx.db.get('receipts', receiptId)
      if (
        receipt?.reviewState === 'verified' &&
        subjectMatchesHeadline(headline, receipt.headline)
      ) {
        matches.set(receipt._id, receipt)
      }
    }
  }
  return matches.size === 1 ? [...matches.values()][0] : null
}

// Queues one threaded reply and its delivery row. The dev deployment only
// mails its controlled inbox; anything else is recorded as failed.
async function queueReply(
  ctx: MutationCtx,
  args: {
    inboxId: string
    messageId: string
    subscriberId: Id<'emailSubscribers'>
    recipient: string
    kind: 'ask_reply' | 'unsubscribe_confirmation'
    receiptIds: Array<Id<'receipts'>>
    email: BuiltEmail
  },
): Promise<boolean> {
  const idempotencyKey = `${args.kind}:${args.messageId}`
  const sent = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_idempotencyKey', (q) =>
      q.eq('idempotencyKey', idempotencyKey),
    )
    .first()
  if (sent) return false
  const now = Date.now()
  const row = {
    idempotencyKey,
    subscriberId: args.subscriberId,
    kind: args.kind,
    receiptIds: args.receiptIds,
    createdAt: now,
    updatedAt: now,
  }
  let to: string
  try {
    to = checkedRecipient(args.recipient)
  } catch {
    await ctx.db.insert('emailDeliveries', {
      ...row,
      status: 'failed',
      error: 'This deployment does not mail that recipient.',
    })
    return false
  }
  const outboundId = await agentmail.replyToMessage(
    ctx,
    args.inboxId,
    args.messageId,
    {
      to,
      text: args.email.text,
      html: args.email.html,
      labels: ['public-parish', 'ask-reply'],
    },
  )
  await ctx.db.insert('emailDeliveries', {
    ...row,
    outboundId,
    status: 'queued',
  })
  return true
}

function ownAddresses(): Array<string> {
  return [
    env.AGENTMAIL_UPDATES_INBOX_ID ?? '',
    env.AGENTMAIL_REPORTS_INBOX_ID ?? '',
  ].filter((address) => address.trim().length > 0)
}

// AgentMail calls this for every message.received event, through the
// component's callback pool. It decides, records, and schedules; the model
// runs later in answerByEmail.
export const onMessageReceived = internalMutation({
  args: { message: v.any(), thread: v.any(), eventId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const message = (
      args.message && typeof args.message === 'object' ? args.message : {}
    ) as InboundMessage
    const thread = (
      args.thread && typeof args.thread === 'object' ? args.thread : {}
    ) as { subject?: unknown }
    const messageId =
      typeof message.message_id === 'string' ? message.message_id : ''
    if (messageId.length === 0 || messageId.length > 500) return null
    const ids = { messageId, eventId: args.eventId.slice(0, 200) }
    if (await seenBefore(ctx, ids)) return null

    let inboxId: string
    try {
      inboxId = updatesInboxId()
    } catch {
      await record(ctx, ids, 'ignored', { reason: 'no_updates_inbox' })
      return null
    }
    if (message.inbox_id !== inboxId) {
      await record(ctx, ids, 'ignored', { reason: 'other_inbox' })
      return null
    }
    const sender = senderAddress(message.from)
    if (sender === null) {
      await record(ctx, ids, 'ignored', { reason: 'no_sender' })
      return null
    }
    const automated = automatedReason(message, sender, ownAddresses())
    if (automated !== null) {
      await record(ctx, ids, 'ignored', { reason: automated })
      return null
    }

    const addressHash = await hashAddress(sender)
    const subscriber = await ctx.db
      .query('emailSubscribers')
      .withIndex('by_addressHash', (q) => q.eq('addressHash', addressHash))
      .unique()
    if (subscriber?.state !== 'verified') {
      await record(ctx, ids, 'ignored', { reason: 'not_subscribed' })
      return null
    }

    const rawQuestion = extractQuestion(message)
    const subjectOnly =
      rawQuestion.length === 0 &&
      isUnsubscribeCommand(
        stripReplyPrefixes(
          typeof message.subject === 'string' ? message.subject : '',
        ),
      )
    // Unsubscribing costs nothing and always works, so it skips the limits.
    if (isUnsubscribeCommand(rawQuestion) || subjectOnly) {
      await stopAllEmail(ctx, subscriber)
      await queueReply(ctx, {
        inboxId,
        messageId,
        subscriberId: subscriber._id,
        recipient: sender,
        kind: 'unsubscribe_confirmation',
        receiptIds: [],
        email: unsubscribedEmail(publicSiteBase(env.CONVEX_SITE_URL)),
      })
      await record(ctx, ids, 'unsubscribed')
      return null
    }
    const question = scrubInboundQuestionPii(rawQuestion)
    if (!hasMeaningfulQuestion(question)) {
      await record(ctx, ids, 'ignored', { reason: 'empty' })
      return null
    }

    // A sender over the limit gets no reply, so two mail robots can never
    // talk to each other for long.
    const perSender = await limiter.limit(ctx, 'inboundPerSender', {
      key: addressHash,
    })
    const global = perSender.ok
      ? await limiter.limit(ctx, 'inboundGlobal')
      : perSender
    if (!perSender.ok || !global.ok) {
      await record(ctx, ids, 'rate_limited', {
        reason: perSender.ok ? 'global' : 'sender',
      })
      return null
    }

    const v3Active = await isV3AskActive(ctx)
    const matterSlug = v3Active
      ? await resolveRepliedV3MatterSlug(ctx, subscriber._id, {
          subject: message.subject ?? thread.subject,
          text: message.text,
          html: message.html,
        })
      : null
    const receipt =
      matterSlug === null
        ? await repliedReceipt(
            ctx,
            subscriber._id,
            message.subject ?? thread.subject,
          )
        : null
    // Email Ask spends from the same hourly pool as Ask on the site. When it
    // is empty the resident gets the calm fallback, not silence.
    const askOpen = await spendGlobalAskToken(ctx)
    const inboundEventId = await record(ctx, ids, 'queued', {
      ...(askOpen ? {} : { reason: 'ask_unavailable' }),
      ...(receipt ? { receiptId: receipt._id } : {}),
    })
    await ctx.scheduler.runAfter(0, internal.email.inbound.answerByEmail, {
      inboundEventId,
      inboxId,
      messageId,
      subscriberId: subscriber._id,
      askerHash: await sha256HexOfText(`email:${addressHash}`),
      question,
      askOpen,
      ...(matterSlug ? { matterSlug } : {}),
      ...(receipt ? { receiptSlug: receipt.slug } : {}),
    })
    return null
  },
})

export const replyTarget = internalQuery({
  args: { subscriberId: v.id('emailSubscribers') },
  returns: v.union(v.null(), v.object({ encryptedAddress: v.string() })),
  handler: async (ctx, args) => {
    const subscriber = await ctx.db.get('emailSubscribers', args.subscriberId)
    return subscriber?.state === 'verified'
      ? { encryptedAddress: subscriber.encryptedAddress }
      : null
  },
})

// Runs the Ask that fits (matter, receipt, or general), then sends the reply.
export const answerByEmail = internalAction({
  args: {
    inboundEventId: v.id('inboundEmailEvents'),
    inboxId: v.string(),
    messageId: v.string(),
    subscriberId: v.id('emailSubscribers'),
    askerHash: v.string(),
    question: v.string(),
    askOpen: v.boolean(),
    matterSlug: v.optional(v.string()),
    receiptSlug: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const site = publicSiteBase(env.CONVEX_SITE_URL)
    const cleanQuestion = scrubInboundQuestionPii(args.question)
    if (!hasMeaningfulQuestion(cleanQuestion)) {
      await ctx.runMutation(internal.email.inbound.finish, {
        inboundEventId: args.inboundEventId,
        outcome: 'ignored',
        reason: 'empty',
      })
      return null
    }
    const asker = { question: cleanQuestion, browserHash: args.askerHash }
    let result: AskResult | null = null
    if (args.askOpen) {
      try {
        if (args.matterSlug !== undefined) {
          result = await answerAboutMatter(ctx, asker, args.matterSlug, 'reply')
        } else if (args.receiptSlug !== undefined) {
          result = await answerAboutReceipt(ctx, asker, args.receiptSlug)
        }
        if (result === null || result.outcome === 'no_receipts') {
          result = await answerGeneral(ctx, asker)
        }
      } catch (error) {
        console.error(
          `Email Ask ${args.inboundEventId} failed: ${error instanceof Error ? error.message : String(error)}`,
        )
        result = null
      }
    }
    const answered = result !== null && result.outcome !== 'failed'
    const email =
      answered && result
        ? askReplyEmail(site, cleanQuestion, withCitationLocators(result))
        : askFallbackEmail(site)
    const target = await ctx.runQuery(internal.email.inbound.replyTarget, {
      subscriberId: args.subscriberId,
    })
    if (target === null) {
      await ctx.runMutation(internal.email.inbound.finish, {
        inboundEventId: args.inboundEventId,
        outcome: 'ignored',
        reason: 'not_subscribed',
      })
      return null
    }
    await ctx.runMutation(internal.email.inbound.sendReply, {
      inboundEventId: args.inboundEventId,
      inboxId: args.inboxId,
      messageId: args.messageId,
      subscriberId: args.subscriberId,
      recipient: await decryptAddress(target.encryptedAddress),
      answered,
      ...email,
    })
    return null
  },
})

export const sendReply = internalMutation({
  args: {
    inboundEventId: v.id('inboundEmailEvents'),
    inboxId: v.string(),
    messageId: v.string(),
    subscriberId: v.id('emailSubscribers'),
    recipient: v.string(),
    answered: v.boolean(),
    subject: v.string(),
    text: v.string(),
    html: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get('inboundEmailEvents', args.inboundEventId)
    if (event?.outcome !== 'queued') return false
    const sent = await queueReply(ctx, {
      inboxId: args.inboxId,
      messageId: args.messageId,
      subscriberId: args.subscriberId,
      recipient: args.recipient,
      kind: 'ask_reply',
      receiptIds: event.receiptId ? [event.receiptId] : [],
      email: { subject: args.subject, text: args.text, html: args.html },
    })
    await ctx.db.patch('inboundEmailEvents', event._id, {
      outcome: sent ? 'replied' : 'failed',
      ...(sent
        ? args.answered
          ? {}
          : { reason: 'fallback' }
        : { reason: 'not_sent' }),
      updatedAt: Date.now(),
    })
    return sent
  },
})

export const finish = internalMutation({
  args: {
    inboundEventId: v.id('inboundEmailEvents'),
    outcome: inboundEmailOutcome,
    reason: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch('inboundEmailEvents', args.inboundEventId, {
      outcome: args.outcome,
      ...(args.reason === undefined ? {} : { reason: args.reason }),
      updatedAt: Date.now(),
    })
    return null
  },
})
