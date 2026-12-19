import { createHash } from 'node:crypto'
import type { V3CandidatePayload } from './types.js'

export interface EvidenceDocRef {
  sourceDocumentId: string
  contentHash: string
}

/**
 * Recursively serializes a value into canonical JSON with lexicographically
 * sorted object keys and `undefined` object properties omitted.
 * Mirrors `convex/v3/hash.ts` byte-for-byte.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJson(item))).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const serialized = entries.map(
    ([key, entryValue]) => `${JSON.stringify(key)}:${canonicalizeJson(entryValue)}`,
  )
  return `{${serialized.join(',')}}`
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

export function computeContentHash(text: string): string {
  return sha256Hex(text)
}

export function computePayloadHash(candidate: V3CandidatePayload | unknown): string {
  return sha256Hex(canonicalizeJson(candidate))
}

/**
 * Deterministic, order-independent, deduplicated hash over archived evidence
 * documents and their content hashes. Mirrors `convex/v3/hash.ts` byte-for-byte.
 */
export function computeEvidenceHash(
  docs: ReadonlyArray<EvidenceDocRef>,
): string {
  const unique = new Map<string, EvidenceDocRef>()
  for (const doc of docs) {
    const key = `${doc.sourceDocumentId}\u0000${doc.contentHash}`
    if (!unique.has(key)) {
      unique.set(key, {
        sourceDocumentId: doc.sourceDocumentId,
        contentHash: doc.contentHash,
      })
    }
  }
  const sorted = [...unique.values()].sort((a, b) => {
    if (a.sourceDocumentId !== b.sourceDocumentId) {
      return a.sourceDocumentId < b.sourceDocumentId ? -1 : 1
    }
    return a.contentHash < b.contentHash
      ? -1
      : a.contentHash > b.contentHash
        ? 1
        : 0
  })
  return sha256Hex(canonicalizeJson(sorted))
}
