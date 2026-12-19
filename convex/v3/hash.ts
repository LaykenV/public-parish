import type { V3CandidatePayload } from './validators'

const encoder = new TextEncoder()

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

export async function sha256Hex(input: string): Promise<string> {
  const bytes = encoder.encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const view = new Uint8Array(digest)
  let hex = ''
  for (const byte of view) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

export async function computePayloadHash(
  candidate: V3CandidatePayload,
): Promise<string> {
  return await sha256Hex(canonicalizeJson(candidate))
}

export type EvidenceDocRef = {
  sourceDocumentId: string
  contentHash: string
}

// Deterministic, order-independent hash over the unique set of archived
// evidence documents and their content hashes.
export async function computeEvidenceHash(
  docs: ReadonlyArray<EvidenceDocRef>,
): Promise<string> {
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
  return await sha256Hex(canonicalizeJson(sorted))
}
