// @vitest-environment node
// Uses the private, digest-bound comparisons only. Do not print draft
// content, packet text or individual names on either success or failure.
import { expect, test } from 'vitest'
import { deriveEvent } from '../convex/pipeline/matterEvidence'
import { present } from '../convex/pipeline/presentation'
import { fixtures } from './v2-model-fixtures'
import { loadRecording } from './v2-model-recordings'

test.runIf(process.env.RUN_V2_MODEL_PROJECTION === 'captures')(
  'keeps the recorded ballots, schedules and fiscal heading while suppressing the unsupported speaker count',
  async () => {
    const seen: string[] = []
    for (const [name, batches] of [
      ['psc-02', ['psc-tail']],
      ['extended-01', ['bossier', 'plaquemines', 'budget']],
    ] as const) {
      const saved = loadRecording(name)
      for (const batch of batches) {
        for (const packet of await fixtures(batch)) {
          const source = saved.observations.find(
            (o) => o.packet === packet.packet,
          )
          expect(source?.sha).toBe(packet.sha)
          expect(source?.readerVersion).toBe(packet.readerVersion)
          expect(source?.ocrDigest).toBe(packet.ocrDigest)
          for (const item of packet.items) {
            const candidate = source?.candidate.find((c) => c.id === item.id)
            expect(candidate?.itemFingerprint, item.id).toBe(
              item.itemFingerprint,
            )
            if (!candidate || candidate.disposition !== 'verified') continue
            const receipt = candidate.receipts[0]
            expect(receipt.reviewState, item.id).toBe('verified')
            const proof = await deriveEvent({
              generation: 'offline-test',
              sourceSlug: packet.sourceSlug,
              jurisdictionSlug: receipt.jurisdictionSlug,
              itemKey: item.id,
              versionKey: packet.sha,
              url: packet.url,
              title: packet.title,
              recordKind: packet.recordKind,
              receipt,
              verifiedAt: Date.UTC(2026, 11, 17),
              evidenceText: item.text,
              itemText: item.itemText,
            })
            expect(proof.hold, item.id).toBeUndefined()
            const savedReceipt = JSON.stringify(receipt)
            const result = present(
              receipt,
              proof.citations,
              packet.sourceSlug,
              { itemText: item.itemText, evidence: item.text },
              packet.url,
            )
            expect(result.hold, item.id).toBeUndefined()
            expect(JSON.stringify(receipt) === savedReceipt, item.id).toBe(true)
            const subpoena = item.id === 'PSC-37882-subpoena'
            expect(result.omittedBullets, item.id).toEqual(subpoena ? [2] : [])
            if (subpoena) {
              expect(proof.tally).toBe('3-1')
              expect(
                result.receipt.plainEnglishSummary ===
                  receipt.plainEnglishSummary,
              ).toBe(true)
              expect(/\b23 residents\b/i.test(receipt.tldrBullets[2])).toBe(
                true,
              )
              expect(/\b23 residents\b/i.test(result.receipt.searchText)).toBe(
                false,
              )
              expect(result.citations.length).toBe(proof.citations.length + 1)
            }
            seen.push(item.id)
          }
        }
      }
    }
    expect(seen.sort()).toEqual([
      'BOS-160',
      'LAF-SA1',
      'PLAQ-26-193',
      'PSC-37882-intervention',
      'PSC-37882-settlement',
      'PSC-37882-subpoena',
    ])
  },
  180_000,
)
