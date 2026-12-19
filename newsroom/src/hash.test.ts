// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  canonicalizeJson,
  computeEvidenceHash,
  computePayloadHash,
  sha256Hex,
} from './hash.js'
import type { V3CandidatePayload } from './types.js'

function makeSampleCandidate(): V3CandidatePayload {
  return {
    matterKey: 'lafayette-parish-council:ord-2026-14',
    slug: 'lafayette-drainage-bond-2026-14',
    bodySlug: 'lafayette-parish-council',
    jurisdictionSlug: 'lafayette-parish',
    category: 'contracts_spending',
    title: 'Council adopts $4.2M drainage bond ordinance',
    plainSummary:
      'Lafayette Parish Council approved a $4.2 million drainage bond by a 4-1 vote.',
    proposedState: 'outcome_verified',
    eventKind: 'adopted',
    eventDay: '2026-05-19',
    scheduledDay: '2026-05-19',
    anchorType: 'ordinance',
    anchorValue: 'Ord. 2026-14',
    sourceBasis: 'official_record',
    citations: [
      {
        id: 'cit-1',
        sourceDocumentId: 'doc_minutes_001',
        contentHash: sha256Hex('Minutes text'),
        quote: 'Ordinance 2026-14 adopted 4-1 for $4,200,000 drainage work.',
        locator: 'Page 3, Item 7',
        url: 'https://lafayette.example.gov/minutes/2026-05-19.pdf',
        docKind: 'minutes',
      },
    ],
    visualBlocks: [
      {
        kind: 'vote_breakdown',
        outcome: 'passed',
        yes: 4,
        no: 1,
        abstain: 0,
        absent: 0,
        summary: 'Passed 4-1 on final reading.',
        citationId: 'cit-1',
      },
    ],
    priorityScore: 84,
    priorityRationale: 'Multi-million dollar parish drainage bond adoption.',
    alertRecommended: true,
    trackerSlugs: ['lafayette-drainage'],
    writerModel: 'claude-code',
    writerProvider: 'anthropic',
    harnessVersion: 'v3.0.0',
  }
}

describe('canonical JSON and SHA-256 hashing', () => {
  it('recursively sorts keys and omits undefined properties identically to Convex V3', () => {
    const a = {
      z: 1,
      a: { d: true, b: undefined, c: [1, undefined, { y: 2, x: 3 }] },
      m: undefined,
    }
    const b = {
      a: { c: [1, null, { x: 3, y: 2 }], d: true },
      z: 1,
    }

    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b))
    expect(canonicalizeJson(a)).toBe(
      '{"a":{"c":[1,null,{"x":3,"y":2}],"d":true},"z":1}',
    )
    expect(computePayloadHash(a)).toBe(computePayloadHash(b))
  })

  it('matches WebCrypto SHA-256 hex digest byte-for-byte', async () => {
    const candidate = makeSampleCandidate()
    const canonical = canonicalizeJson(candidate)
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(canonical),
    )
    const webCryptoHex = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')

    expect(computePayloadHash(candidate)).toBe(webCryptoHex)
  })

  it('detects tampering in any candidate field', () => {
    const original = makeSampleCandidate()
    const tampered: V3CandidatePayload = {
      ...original,
      plainSummary:
        'Lafayette Parish Council approved a $4.3 million drainage bond by a 4-1 vote.',
    }

    expect(computePayloadHash(original)).not.toBe(computePayloadHash(tampered))
  })

  it('computes order-independent, deduplicated evidence hashes and detects doc tampering', () => {
    const docA = { sourceDocumentId: 'doc_a', contentHash: sha256Hex('alpha') }
    const docB = { sourceDocumentId: 'doc_b', contentHash: sha256Hex('beta') }

    const h1 = computeEvidenceHash([docA, docB])
    const h2 = computeEvidenceHash([docB, docA, docA])
    expect(h1).toBe(h2)

    const tampered = computeEvidenceHash([
      docA,
      { sourceDocumentId: 'doc_b', contentHash: sha256Hex('beta-modified') },
    ])
    expect(tampered).not.toBe(h1)
  })
})
