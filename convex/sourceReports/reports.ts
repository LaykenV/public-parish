import {
  activeGeneration,
  releasedBySlug,
  previousPublication,
} from '../pipeline/released'
import type { OutboundId, OutboundStatus } from '@agentmail/convex'
import { ConvexError, v } from 'convex/values'

import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { internal } from '../_generated/api'
import { env, internalMutation, mutation, query } from '../_generated/server'
import { agentmail } from '../email/agentmail'
import { publicSiteBase } from '../email/alertEmails'
import { normalizeEmail } from '../email/secrets'
import { sha256HexOfText } from '../lib/hashing'
import { sourceReportCategory } from '../validators'

const MAX_DESCRIPTION_LENGTH = 2_000
const MIN_DESCRIPTION_LENGTH = 10
const MAX_REPORTS_PER_BROWSER_HOUR = 3
const MAX_REPORTS_GLOBAL_HOUR = 100
const ONE_HOUR_MS = 60 * 60 * 1_000
const REPORT_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000
const RETENTION_BATCH_SIZE = 100
const DELIVERY_CHECK_DELAY_MS = 30_000
const MAX_DELIVERY_CHECKS = 70

const category = sourceReportCategory

const receiptStatus = v.union(
  v.literal('sending'),
  v.literal('sent'),
  v.literal('failed'),
)

export const availability = query({
  args: {},
  returns: v.object({ available: v.boolean() }),
  handler: async () => ({ available: reportsAvailable() }),
})

export const submit = mutation({
  args: {
    submissionId: v.string(),
    browserToken: v.string(),
    category,
    receiptSlug: v.string(),
    description: v.string(),
    officialUrl: v.optional(v.string()),
    replyEmail: v.optional(v.string()),
  },
  returns: v.object({ status: receiptStatus, replayed: v.boolean() }),
  handler: async (ctx, args) => {
    const config = reportConfig()
    requireOpaqueId(args.submissionId, 'submission')
    requireOpaqueId(args.browserToken, 'browser')
    const submissionHash = await sha256HexOfText(args.submissionId)
    const browserHash = await sha256HexOfText(args.browserToken)
    const replay = await ctx.db
      .query('sourceProblemReports')
      .withIndex('by_submissionHash', (q) =>
        q.eq('submissionHash', submissionHash),
      )
      .unique()
    if (replay) {
      if (replay.browserHash !== browserHash) throw reportError('not_found')
      return {
        status: await currentStatus(ctx, replay),
        replayed: true,
      } as const
    }

    const now = Date.now()
    await requireRateCapacity(ctx, browserHash, now)
    const description = args.description.trim()
    if (
      description.length < MIN_DESCRIPTION_LENGTH ||
      description.length > MAX_DESCRIPTION_LENGTH
    ) {
      throw reportError('description_bounds')
    }
    const generation = await activeGeneration(ctx)
    const released = generation
      ? await releasedBySlug(ctx, generation, args.receiptSlug)
      : null
    const old = await ctx.db
      .query('receipts')
      .withIndex('by_slug', (q) => q.eq('slug', args.receiptSlug))
      .unique()
    const receipt =
      released ??
      (old?.reviewState === 'verified' && old.publishedAt !== undefined
        ? old
        : !old
          ? await previousPublication(ctx, args.receiptSlug)
          : null)
    if (!receipt) {
      throw reportError('receipt')
    }
    const officialUrl = args.officialUrl
      ? normalizeExternalUrl(args.officialUrl, 'official_url')
      : undefined
    const replyEmail = args.replyEmail
      ? normalizeEmail(args.replyEmail)
      : undefined
    const publicUrl = `${config.siteOrigin}/receipt/${receipt.slug}`
    const text = projectReport({
      category: args.category,
      publicUrl,
      description,
      officialUrl,
      replyEmail,
    })
    const outboundId = await agentmail.sendMessage(ctx, config.inboxId, {
      to: config.recipient,
      subject: `Receipt problem: ${categoryLabel(args.category)}`,
      text,
      replyTo: replyEmail,
      labels: ['public-parish', 'receipt-report'],
    })
    const reportId = await ctx.db.insert('sourceProblemReports', {
      receiptId: receipt._id,
      submissionHash,
      browserHash,
      category: args.category,
      outboundId,
      deliveryStatus: 'sending',
      deliveryCheckedAt: now,
      createdAt: now,
    })
    await ctx.scheduler.runAfter(
      5_000,
      internal.sourceReports.reports.reconcileDelivery,
      { reportId, attempt: 1 },
    )
    return { status: 'sending', replayed: false } as const
  },
})

export const receipt = query({
  args: {
    submissionId: v.string(),
    browserToken: v.string(),
  },
  returns: v.union(
    v.object({ found: v.literal(false) }),
    v.object({ found: v.literal(true), status: receiptStatus }),
  ),
  handler: async (ctx, args) => {
    requireOpaqueId(args.submissionId, 'submission')
    requireOpaqueId(args.browserToken, 'browser')
    const submissionHash = await sha256HexOfText(args.submissionId)
    const report = await ctx.db
      .query('sourceProblemReports')
      .withIndex('by_submissionHash', (q) =>
        q.eq('submissionHash', submissionHash),
      )
      .unique()
    if (!report) return { found: false } as const
    if (report.browserHash !== (await sha256HexOfText(args.browserToken))) {
      return { found: false } as const
    }
    return {
      found: true,
      status: await currentStatus(ctx, report),
    } as const
  },
})

export const reconcileDelivery = internalMutation({
  args: {
    reportId: v.id('sourceProblemReports'),
    attempt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const report = await ctx.db.get('sourceProblemReports', args.reportId)
    if (
      !report ||
      report.deliveryStatus === 'sent' ||
      report.deliveryStatus === 'failed'
    ) {
      return null
    }
    const outbound = await agentmail.status(
      ctx,
      report.outboundId as OutboundId,
    )
    const checkedAt = Date.now()
    const status = outbound ? mapStatus(outbound.status) : 'sending'
    if (status !== 'sending') {
      await ctx.db.patch('sourceProblemReports', report._id, {
        deliveryStatus: status,
        deliveryCheckedAt: checkedAt,
      })
      return null
    }
    if (args.attempt >= MAX_DELIVERY_CHECKS) {
      await ctx.db.patch('sourceProblemReports', report._id, {
        deliveryStatus: 'failed',
        deliveryCheckedAt: checkedAt,
      })
      return null
    }
    await ctx.db.patch('sourceProblemReports', report._id, {
      deliveryStatus: 'sending',
      deliveryCheckedAt: checkedAt,
    })
    await ctx.scheduler.runAfter(
      DELIVERY_CHECK_DELAY_MS,
      internal.sourceReports.reports.reconcileDelivery,
      { reportId: report._id, attempt: args.attempt + 1 },
    )
    return null
  },
})

export const removeExpiredMetadata = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number(), continued: v.boolean() }),
  handler: async (ctx) => {
    const expired = await ctx.db
      .query('sourceProblemReports')
      .withIndex('by_createdAt', (q) =>
        q.lte('createdAt', Date.now() - REPORT_RETENTION_MS),
      )
      .take(RETENTION_BATCH_SIZE)
    for (const report of expired) {
      await ctx.db.delete('sourceProblemReports', report._id)
    }
    const continued = expired.length === RETENTION_BATCH_SIZE
    if (continued) {
      await ctx.scheduler.runAfter(
        0,
        internal.sourceReports.reports.removeExpiredMetadata,
        {},
      )
    }
    return { deleted: expired.length, continued }
  },
})

type ReportCategory = typeof category.type

async function requireRateCapacity(
  ctx: MutationCtx,
  browserHash: string,
  now: number,
): Promise<void> {
  const since = now - ONE_HOUR_MS
  const browserReports = await ctx.db
    .query('sourceProblemReports')
    .withIndex('by_browserHash_and_createdAt', (q) =>
      q.eq('browserHash', browserHash).gte('createdAt', since),
    )
    .order('desc')
    .take(MAX_REPORTS_PER_BROWSER_HOUR)
  if (browserReports.length >= MAX_REPORTS_PER_BROWSER_HOUR) {
    throw reportError('rate_limited')
  }
  const globalReports = await ctx.db
    .query('sourceProblemReports')
    .withIndex('by_createdAt', (q) => q.gte('createdAt', since))
    .order('desc')
    .take(MAX_REPORTS_GLOBAL_HOUR)
  if (globalReports.length >= MAX_REPORTS_GLOBAL_HOUR) {
    throw reportError('capacity_reached')
  }
}

async function currentStatus(
  ctx: QueryCtx | MutationCtx,
  report: Doc<'sourceProblemReports'>,
): Promise<typeof receiptStatus.type> {
  if (report.deliveryStatus === 'sent' || report.deliveryStatus === 'failed') {
    return report.deliveryStatus
  }
  const outbound = await agentmail.status(ctx, report.outboundId as OutboundId)
  return outbound ? mapStatus(outbound.status) : 'sending'
}

function mapStatus(status: OutboundStatus): typeof receiptStatus.type {
  if (status === 'pending') return 'sending'
  if (status === 'sent' || status === 'delivered') return 'sent'
  return 'failed'
}

function reportConfig(): {
  inboxId: string
  recipient: string
  siteOrigin: string
} {
  const inboxId = env.AGENTMAIL_REPORTS_INBOX_ID?.trim()
  const recipient = env.ADMIN_EMAIL?.trim()
  if (!inboxId || !recipient) throw reportError('unavailable')
  const siteOrigin = publicSiteBase(env.CONVEX_SITE_URL)
  return { inboxId, recipient: normalizeEmail(recipient), siteOrigin }
}

function reportsAvailable(): boolean {
  return Boolean(
    env.AGENTMAIL_REPORTS_INBOX_ID?.trim() && env.ADMIN_EMAIL?.trim(),
  )
}

function normalizeExternalUrl(value: string, code: string): string {
  if (value.length > 2_048) throw reportError(code)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw reportError(code)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw reportError(code)
  }
  return url.toString()
}

function requireOpaqueId(value: string, label: string): void {
  if (value.length < 16 || value.length > 100 || /\s/.test(value)) {
    throw reportError(`${label}_id`)
  }
}

function projectReport(input: {
  category: ReportCategory
  publicUrl: string
  description: string
  officialUrl?: string
  replyEmail?: string
}): string {
  const lines = [
    'A resident reported a problem with a receipt.',
    '',
    `Problem type: ${categoryLabel(input.category)}`,
    `Receipt: ${input.publicUrl}`,
    '',
    'What they found',
    input.description,
  ]
  if (input.officialUrl) {
    lines.push('', `Suggested official document: ${input.officialUrl}`)
  }
  if (input.replyEmail) lines.push('', `Reply requested: ${input.replyEmail}`)
  lines.push(
    '',
    'Do not change published content until checked official evidence supports it.',
  )
  return lines.join('\n')
}

function categoryLabel(value: ReportCategory): string {
  const labels: Record<ReportCategory, string> = {
    wrong_fact: 'A fact does not match the document',
    wrong_dollar_amount: 'A dollar amount is wrong',
    broken_citation: 'A quote or link does not match the document',
    newer_document: 'A newer official document changes this',
    other: 'Something else is wrong',
  }
  return labels[value]
}

function reportError(code: string) {
  const messages: Record<string, string> = {
    unavailable: 'Private source reporting is unavailable right now.',
    not_found: 'This report receipt is unavailable.',
    description_bounds: 'Describe the problem in 10 to 2,000 characters.',
    receipt: 'That receipt is not available.',
    official_url: 'Enter a valid public link to the official document.',
    rate_limited:
      'Too many reports were sent from this browser. Try again later.',
    capacity_reached:
      'Private reporting has reached its hourly limit. Try again in a little while.',
    submission_id: 'The report receipt is invalid.',
    browser_id: 'The private browser receipt is invalid.',
  }
  return new ConvexError({
    code,
    message: messages[code] ?? 'Report rejected.',
  })
}
