// Only convex-test uses this fixture. Real jobs get their item, version and
// sealed reading from the archive worker. Keep the same claim checks here.
import type { TestConvex } from 'convex-test'
import type schema from '../convex/schema'
import { sha256HexOfBytes, sha256HexOfText } from '../convex/lib/hashing'
import type { ModelInput } from '../convex/pipeline/modelSchema'
import type { PacketSpan } from '../convex/pipeline/segments'

export async function linkArchive(
  t: TestConvex<typeof schema>,
  input: ModelInput,
  original?: {
    bytes?: Uint8Array<ArrayBuffer>
    pages: number
    ordinal?: number
    label: string
    spans?: PacketSpan[]
  },
) {
  const {
    generation,
    sourceSlug,
    url,
    title,
    versionKey,
    readerVersion,
    itemKey,
    text,
    jobId,
  } = input
  const bytes = original?.bytes ?? new TextEncoder().encode(text)
  const digest = await sha256HexOfText(text)
  const versionDigest = await sha256HexOfBytes(bytes)
  if (original?.bytes && versionDigest !== versionKey)
    throw new Error('Original bytes do not match the version.')
  return await t.run(async (ctx) => {
    const now = Date.now()
    const storageId = await ctx.storage.store(new Blob([bytes]))
    const targetId = await ctx.db.insert('pipelineTargets', {
      generation,
      sourceSlug,
      recordKey: url,
      bodyKey: sourceSlug,
      url,
      firstSeenAt: now,
      lastSeenAt: now,
    })
    const versionId = await ctx.db.insert('pipelineVersions', {
      generation,
      sourceSlug,
      targetId,
      versionKey,
      digest: versionDigest,
      url,
      title,
      fetchedAt: now,
      recordKind: input.recordKind,
      publishedDate: input.publishedDate,
      storageId,
      contentType: original?.bytes ? 'application/pdf' : 'text/plain',
      bytes: bytes.length,
      finalUrl: url,
      selection: input.forceExtract ? 'unresolved' : 'current',
    })
    const pages = original?.pages ?? 1
    const readingId = await ctx.db.insert('pipelineReadings', {
      generation,
      versionId,
      readerVersion,
      startedAt: now,
      sealedAt: now,
      totalPages: pages,
      totalItems: 1,
      pages,
      items: 1,
      complete: true,
      queuedThrough: 1,
      issues: [],
    })
    const itemId = await ctx.db.insert('pipelineItems', {
      generation,
      readingId,
      itemKey,
      itemText: input.itemText ?? text,
      disposition: 'pending',
      ordinal: original?.ordinal ?? 1,
      label: original?.label ?? itemKey,
      kind: 'item',
      status: 'ready',
      digest,
      fingerprint: input.itemFingerprint ?? '',
      evidence: text,
      spans: original?.spans ?? [
        { page: 1, start: 0, end: text.length, role: 'item' },
      ],
      issues: [],
    })
    await ctx.db.patch('pipelineTargets', targetId, {
      currentVersionId: versionId,
      currentReadingId: readingId,
    })
    await ctx.db.patch('pipelineJobs', jobId, { targetId, versionId, itemId })
    return { targetId, versionId, itemId, readingId }
  })
}
