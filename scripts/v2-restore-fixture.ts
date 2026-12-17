// Copied only to the two disposable servers by scripts/v2-restore-drill.sh.
// These mutations are outside convex/ and never deploy with Public Parish.
import { v } from 'convex/values'
import {
  env,
  internalMutation,
  internalQuery,
} from '../convex/_generated/server'
import {
  hashAccessToken,
  hashAddress,
  encryptAddress,
  decryptAddress,
} from '../convex/email/secrets'

const address = 'rehearsal@example.invalid'
function requireScratch() {
  if (
    !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(env.CONVEX_CLOUD_URL) ||
    env.PUBLIC_SITE_URL !== 'https://restore.invalid' ||
    env.PIPELINE_SHADOW_ENABLED !== 'false' ||
    env.SOURCE_MONITORING_ENABLED !== 'false' ||
    env.AGENTMAIL_API_KEY !== 'no-sends' ||
    env.GEMINI_API_KEY ||
    env.OPENROUTER_API_KEY ||
    env.OPENAI_API_KEY
  )
    throw new Error('Only a clean offline instance may run this fixture.')
}
export const install = internalMutation({
  args: { token: v.string(), unsubscribe: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireScratch()
    if (
      (await ctx.db.query('emailSubscribers').first()) ||
      (await ctx.db.query('emailDeliveries').first()) ||
      (await ctx.db.query('follows').first())
    )
      throw new Error('Expected empty mail tables.')
    const now = Date.now()
    const subscriberId = await ctx.db.insert('emailSubscribers', {
      state: 'verified',
      createdAt: now,
      updatedAt: now,
      verifiedAt: now,
      encryptionVersion: 1,
      addressHash: await hashAddress(address),
      encryptedAddress: await encryptAddress(address),
      managementTokenHash: await hashAccessToken(args.token),
      managementTokenExpiresAt: now + 86_400_000,
    })
    await ctx.db.insert('emailDeliveries', {
      subscriberId,
      kind: 'weekly_roundup',
      receiptIds: [],
      idempotencyKey: 'rehearsal-only',
      unsubscribeTokenHash: await hashAccessToken(args.unsubscribe),
      status: 'sent',
      createdAt: now,
      updatedAt: now,
    })
    return null
  },
})
export const confirm = internalQuery({
  args: { stopped: v.boolean(), sources: v.number(), listings: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { stopped, sources, listings }) => {
    requireScratch()
    const reader = await ctx.db.query('emailSubscribers').unique()
    const prior = await ctx.db.query('emailDeliveries').unique()
    const follows = await ctx.db.query('follows').take(3)
    const follow = follows.find((f) => f.targetType === 'jurisdiction')
    if (
      follows.length > 2 ||
      follows.some((f) => f.subscriberId !== reader?._id)
    )
      return false
    const run = await ctx.db
      .query('pipelineGenerations')
      .withIndex('by_generation', (q) => q.eq('generation', 'launch-inventory'))
      .unique()
    const rows = await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', 'launch-inventory'),
      )
      .take(listings + 1)
    return !!(
      run &&
      run.sourceSlugs.length === sources &&
      rows.length === listings &&
      !run.automatic &&
      !run.allowPaid &&
      reader &&
      reader.state === (stopped ? 'unsubscribed' : 'verified') &&
      (await decryptAddress(reader.encryptedAddress)) === address &&
      reader.addressHash === (await hashAddress(address)) &&
      prior?.subscriberId === reader._id &&
      prior.status === 'sent' &&
      prior.idempotencyKey === 'rehearsal-only' &&
      (stopped
        ? !follows.length && reader.unsubscribedAt
        : follow?.targetType === 'jurisdiction' &&
          follow.targetKey === 'orleans-parish' &&
          follow.cadence === 'weekly' &&
          follow.subscriberId === reader._id)
    )
  },
})

// Replay only the five tested item fingerprints. The other jobs remain
// explicitly unscored. A rehearsal never seals a partial generation.
export const defer = internalMutation({
  args: {
    scanId: v.id('pipelineScans'),
    readerVersion: v.string(),
    digest: v.string(),
  },
  returns: v.array(
    v.object({
      jobId: v.id('pipelineJobs'),
      fingerprint: v.string(),
      digest: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    requireScratch()
    const jobs = await ctx.db
      .query('pipelineJobs')
      .withIndex('by_scanId_and_state', (q) =>
        q.eq('scanId', args.scanId).eq('state', 'queued'),
      )
      .take(501)
    if (!jobs.length || jobs.length > 500)
      throw new Error('Unexpected sample inventory.')
    const entries = []
    for (const job of jobs) {
      if (job.generation !== 'pilot-reviewed' || !job.itemId || !job.versionId)
        throw new Error('Only the isolated pilot can be sampled.')
      const item = await ctx.db.get('pipelineItems', job.itemId)
      const file = await ctx.db.get('pipelineVersions', job.versionId)
      const read =
        item && (await ctx.db.get('pipelineReadings', item.readingId))
      if (
        !item ||
        file?.digest !== args.digest ||
        !read?.sealedAt ||
        read.readerVersion !== args.readerVersion ||
        !read.complete
      )
        throw new Error('The sample changed.')
      await ctx.db.patch('pipelineJobs', job._id, {
        dueAt: Date.now() + 86400000,
      })
      entries.push({
        jobId: job._id,
        fingerprint: item.fingerprint,
        digest: item.digest,
      })
    }
    return entries
  },
})
export const prioritize = internalMutation({
  args: { jobId: v.id('pipelineJobs') },
  returns: v.null(),
  handler: async (ctx, { jobId }) => {
    requireScratch()
    const job = await ctx.db.get('pipelineJobs', jobId)
    if (
      job?.generation !== 'pilot-reviewed' ||
      !job.itemId ||
      job.state !== 'queued'
    )
      throw new Error('Not a pending pilot item.')
    await ctx.db.patch('pipelineJobs', jobId, { dueAt: Date.now() })
    return null
  },
})
