import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { internalAction, internalMutation } from '../_generated/server'
import { generateIllustration } from '../ai/provider'

// Only these painted objects can enter the prompt. Receipt text stays local.
const subjects = [
  [
    /\btraffic (?:signals?|lights?)\b/i,
    'a single unlit traffic signal hanging from a short wire',
  ],
  [
    /\b(?:repav(?:e|ing)|resurfac(?:e|ing)|road (?:widening|repairs?|work)|roadwork)\b/i,
    'a small unmarked road roller at rest',
  ],
  [
    /\b(?:water mains?|water pipes?|water lines?|waterworks)\b/i,
    'a short section of water pipe with a valve wheel',
  ],
  [
    /\b(?:drainage|culverts?)\b/i,
    'a round drainage culvert opening with two blades of grass',
  ],
  [
    /\b(?:marsh(?:es)?|wetlands?|shoreline|coastal restoration|habitat.{0,50}coast)\b/i,
    'a single tuft of Louisiana marsh grass with a bent seed head',
  ],
] as const
const sensitive =
  /\b(?:audit\w*|fraud|corrupt\w*|investigat\w*|lawsuit\w*|arrest\w*|injur\w*|death\w*|fatal\w*|killed|victims?|crash\w*|violence|shooting|murder|abuse|disaster\w*|emergency|contaminat\w*)\b/i

export function illustrationSubject(receipt: Doc<'receipts'>): string | null {
  if (
    receipt.reviewState !== 'verified' ||
    receipt.publishedAt === undefined ||
    receipt.citizenHeatScore < 70 ||
    !receipt.heatSignals.includes('infrastructure_project') ||
    receipt.heatSignals.includes('auditor_finding') ||
    receipt.heatSignals.includes('controversial_rezoning') ||
    !['contracts_spending', 'coastal_infra', 'utilities'].includes(
      receipt.category,
    ) ||
    receipt.status === 'audit_finding' ||
    receipt.status === 'denied'
  )
    return null
  const text = [
    receipt.headline,
    receipt.plainEnglishSummary,
    ...receipt.tldrBullets,
  ].join(' ')
  if (
    [text, receipt.whoIsAffected ?? '', receipt.moneyImpact.summary].some(
      (line) => sensitive.test(line),
    )
  )
    return null
  return subjects.find(([pattern]) => pattern.test(text))?.[1] ?? null
}

const args = { receiptId: v.id('receipts') }

// Claim once before spending, even if the job is delivered twice. No retries
// or backfill when a model call fails or the allowance is low.
export const claim = internalMutation({
  args,
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { receiptId }) => {
    const receipt = await ctx.db.get('receipts', receiptId)
    if (receipt?.illustration !== 'queued') return null
    await ctx.db.patch('receipts', receiptId, { illustration: 'attempted' })
    return illustrationSubject(receipt)
  },
})

export const attach = internalMutation({
  args: { ...args, storageId: v.id('_storage'), subject: v.string() },
  returns: v.null(),
  handler: async (ctx, { receiptId, storageId, subject }) => {
    const receipt = await ctx.db.get('receipts', receiptId)
    if (
      receipt?.illustration === 'attempted' &&
      illustrationSubject(receipt) === subject
    ) {
      await ctx.db.patch('receipts', receiptId, { illustration: { storageId } })
    } else if (
      typeof receipt?.illustration !== 'object' ||
      receipt.illustration.storageId !== storageId
    ) {
      await ctx.storage.delete(storageId)
    }
    return null
  },
})

export const generate = internalAction({
  args,
  returns: v.null(),
  handler: async (ctx, { receiptId }) => {
    const subject: string | null = await ctx.runMutation(
      internal.receipts.illustration.claim,
      { receiptId },
    )
    if (!subject) return null
    const prompt = `Paint a tiny editorial watercolor silhouette of ${subject}.
Float it just left of center on a wide sheet of warm white paper. Keep the
entire painted shape within a quarter of the sheet's width and height.
Leave a generous, blank, unbroken paper margin on all four sides.
Use two translucent washes of indigo and ochre. Let pigment feather away
into dry paper. No hard edges, outlines, shadows, borders or cropping.
One isolated object only. No scene, landscape, horizon, completed project,
people, words, numbers, seals or logos. Keep the tone neutral.`
    let image
    try {
      image = await generateIllustration(ctx, prompt)
    } catch {
      // Paid attempts are already recorded in the spending ledger.
      return null
    }
    const storageId = await ctx.storage.store(image)
    await ctx.runMutation(internal.receipts.illustration.attach, {
      receiptId,
      storageId,
      subject,
    })
    return null
  },
})
