// Each Ask runs in an action. Its two database transactions must agree
// on what was public, including every passage the model saw.
import type { Infer } from 'convex/values'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { sha256HexOfText } from './lib/hashing'
import { legacyNotice } from './pipeline/historyLegacyReview'
import { activeGeneration, switchRow } from './pipeline/released'
import { foldForMatch } from './receipts/quotes'
import { jurisdictionSlug } from './validators'

const request = v.union(
  v.object({
    kind: v.literal('general'),
    jurisdictionSlug: v.optional(jurisdictionSlug),
  }),
  v.object({ kind: v.literal('tracker'), slug: v.string() }),
  v.object({ kind: v.literal('receipt'), slug: v.string() }),
)

export const askRead = v.object({
  request,
  generation: v.union(v.string(), v.null()),
  epoch: v.union(v.number(), v.null()),
  digest: v.string(),
})
export type AskRead = Infer<typeof askRead>

export async function stampRead<T>(
  ctx: QueryCtx,
  generation: string | null,
  selection: AskRead['request'],
  evidence: T,
) {
  const read: AskRead = {
    request: selection,
    generation,
    epoch: (await switchRow(ctx))?.epoch ?? null,
    digest: await sha256HexOfText(JSON.stringify(evidence)),
  }
  return { ...evidence, read }
}

export async function sameRelease(ctx: QueryCtx, read: AskRead) {
  // Even a switch away and back while the model ran invalidates the reply.
  return (
    ((await switchRow(ctx))?.epoch ?? null) === read.epoch &&
    (await activeGeneration(ctx)) === read.generation
  )
}

// The old receipt is still on its shared link after a correction. Its
// original wording and original quotes must no longer be evidence for Ask.
export async function eligibleLegacy(ctx: QueryCtx, row: Doc<'receipts'>) {
  if (row.reviewState !== 'verified' || row.publishedAt === undefined)
    return false
  const notice = await legacyNotice(ctx, row)
  return (
    !notice ||
    (!notice.notices.length &&
      (notice.state === 'archive' || notice.state === 'replacement'))
  )
}

// A packet can back several legacy receipts. Reading its full text through
// another slug or archive search must not bypass a correction on a sibling.
export async function eligibleDocument(
  ctx: QueryCtx,
  documentId: Id<'sourceDocuments'>,
  checked?: Id<'receipts'>,
) {
  const rows = await ctx.db
    .query('receipts')
    .withIndex('by_documentId', (q) => q.eq('documentId', documentId))
    .take(33)
  if (rows.length > 32) return false
  for (const row of rows) {
    if (
      row._id !== checked &&
      row.reviewState === 'verified' &&
      row.publishedAt !== undefined &&
      !(await eligibleLegacy(ctx, row))
    )
      return false
  }
  return true
}

// The general question tokenizer splits U-37882 into two words. Keep a
// docket or motion number together and check it against the actual quotes.
// Search also matches prefixes, so U-378820 cannot stand in for U-37882.
export function caseNumbers(text: string) {
  const keys = foldForMatch(text)
    .toUpperCase()
    .match(
      /\b(?:[A-Z] *- *\d{5}|[A-Z]{1,2} *- *\d{2,4} *- *\d{2,6})\b(?! *- *\w)/g,
    )
  return [...new Set(keys?.map((key) => key.replaceAll(' ', '')))]
}
