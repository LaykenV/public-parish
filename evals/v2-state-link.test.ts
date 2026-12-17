// @vitest-environment node
// These are passage checks on the pinned files. No database, owner review,
// model verdict, placement or alert is created from a research target.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { matchLocal } from '../convex/pipeline/historyLocalMatch'
import type { Selection } from '../convex/pipeline/historyLocalParish'
import { primaryPassage } from '../convex/pipeline/historyLocalRecords'
import type { LocalRecord } from '../convex/pipeline/historyLocalRecords'
import { ocrFromArchive, readPacket } from '../convex/pipeline/reading'
import type { PacketReading } from '../convex/pipeline/reading'
import { PARISH_SLUGS } from '../convex/validators'
import { hash, validatePacket } from '../scripts/v2-evidence'
import {
  locateStateQuote,
  stateEffectTargets,
} from '../scripts/v2-state-effects-lib'
import type { StateEffectTarget } from '../scripts/v2-state-effects-lib'
import fixture from './state-effects.json'

const targets = stateEffectTargets()
const directory = join(
  homedir(),
  '.cache/public-parish-v2/state-effects/objects',
)
const commission = 'state-bond-commission'
const dotd = 'dotd-lettings'
const slug = (kind: string) =>
  kind === 'agenda'
    ? commission
    : kind === 'tabulation'
      ? dotd
      : commission + '-outcomes'

async function readOriginals() {
  const files = new Map<string, PacketReading>()
  for (const [name, doc] of Object.entries(fixture.documents)) {
    const path = join(directory, doc.sha256)
    const bytes = await readFile(path)
    expect(hash(bytes)).toBe(doc.sha256)
    const transcript =
      'ocrSha256' in doc && (await readFile(path + '-ocr.json'))
    if (transcript && 'ocrSha256' in doc)
      expect(hash(transcript)).toBe(doc.ocrSha256)
    const packet = await readPacket(bytes, {
      title: doc.body + ' ' + doc.date,
      sourceSlug: slug(doc.kind),
      contentType: doc.kind === 'tabulation' ? 'text/html' : 'application/pdf',
      ...(transcript && {
        ocr: ocrFromArchive(bytes, JSON.parse(transcript.toString('utf8'))),
        maxOcrPages: doc.units,
      }),
    })
    validatePacket(packet, doc.sha256)
    expect(packet.complete).toBe(true)
    files.set(name, packet)
  }
  return files
}

function passages(
  files: Map<string, PacketReading>,
  target: StateEffectTarget,
  name: string,
) {
  const packet = files.get(name)!
  const doc = fixture.documents[name as keyof typeof fixture.documents]
  const refs = [target, target.stateEffect, ...target.support].filter(
    (r) => r.source === name,
  )
  const located = refs.map((r) => locateStateQuote(packet, r))
  const item = packet.items[located[0].ordinal - 1]
  const record: LocalRecord = {
    sourceSlug: slug(doc.kind),
    bodyKey: doc.kind === 'tabulation' ? dotd : commission,
    day: doc.date,
    headline: target.action,
    recordKind:
      doc.kind === 'minutes' || doc.kind === 'agenda' ? doc.kind : 'other',
    action:
      doc.kind === 'agenda'
        ? 'proposed'
        : doc.kind === 'tabulation'
          ? 'ongoing'
          : target.stage === 'withdrawn'
            ? 'withdrawn'
            : 'approved',
    url: doc.url,
    label: item.label,
    opening: packet.pages[0].text,
    passages: refs.map((ref, i) => {
      expect(located[i].ordinal).toBe(item.ordinal)
      const { start, end, pageDigest, pageOrSection } = located[i]
      const checked = primaryPassage(item, packet.pages, {
        quote: ref.quote,
        pageOrSection,
        url: ref.url,
      })
      expect(checked, ref.locator).toMatchObject({ start, end, pageDigest })
      return checked
    }),
  }
  return record
}

function reviewShape(
  t: StateEffectTarget,
  item: number,
): Pick<Selection, 'match' | 'role' | 'parish'> {
  const parish = PARISH_SLUGS.find((p) => p === t.parish)!
  const role = t.stateEffect.role === 'site' ? 'site' : 'service_area'
  const caseId = t.caseId
  if (t.stage === 'low_bid')
    return { parish, role, match: { kind: 'letting', caseId } }
  if (t.stage.startsWith('credit_'))
    return { parish, role, match: { kind: 'certificate', caseId } }
  const group = t.stage === 'ballot_authorized'
  return {
    parish,
    role,
    match: {
      kind: 'agenda',
      item,
      first: group ? 3 : item,
      last: group ? 27 : item,
      caseId,
    },
  }
}

test.runIf(process.env.RUN_V2_STATE_LINK === '1')(
  'rechecks all 16 state examples against original primary items and rejects false combinations',
  async () => {
    const remote = vi.fn(() => {
      throw new Error('Offline state evidence only.')
    })
    vi.stubGlobal('fetch', remote)
    try {
      const files = await readOriginals()
      const rows = targets.map((t) => {
        const decision = passages(files, t, t.source)
        const shared = t.source === t.stateEffect.source
        const local = shared
          ? decision
          : passages(files, t, t.stateEffect.source)
        const vote = decision.passages[0]!
        const effect = local.passages[shared ? 1 : 0]!
        const selection = reviewShape(t, Number(local.label))
        const result = matchLocal(selection, decision, vote, local, effect)
        return { t, decision, vote, local, effect, selection, result }
      })
      const held = rows.filter((r) => !r.result).map((r) => r.t.caseId)
      expect(held).toEqual(['L26-308A'])
      for (const row of rows) {
        const { t, decision, vote, local, effect, selection, result } = row
        if (result) {
          expect(
            result.raw
              .toLowerCase()
              .replaceAll('.', '')
              .replaceAll(' ', '-')
              .replace(/-parish$/, '') + '-parish',
          ).toBe(t.parish)
          if (t.stage === 'low_bid')
            expect(result.bridge.map((p) => p.citation.quote)).toEqual([
              t.support[1].quote,
              t.support[0].quote,
            ])
          if (t.stage === 'ballot_authorized')
            expect(result.bridge[0].citation.quote).toBe(t.support[0].quote)
          if (t.stage === 'conditional_approval') {
            expect(result.bridge.map((p) => p.citation.quote)).toEqual(
              t.support.map((s) => s.quote),
            )
            expect(
              matchLocal(
                selection,
                { ...decision, headline: 'Approved' },
                vote,
                local,
                effect,
              ),
            ).toBeNull()
            expect(
              matchLocal(
                selection,
                { ...decision, passages: [vote] },
                vote,
                local,
                effect,
              ),
            ).toBeNull()
            expect(
              matchLocal(
                selection,
                decision,
                vote,
                { ...local, passages: [effect] },
                effect,
              ),
            ).toBeNull()
          }
        }
        const otherRole = selection.role === 'site' ? 'service_area' : 'site'
        expect(
          matchLocal(
            { ...selection, role: otherRole },
            decision,
            vote,
            local,
            effect,
          ),
        ).toBeNull()
        expect(
          matchLocal(
            { ...selection, parish: 'caddo-parish' },
            decision,
            vote,
            local,
            effect,
          ),
        ).toBeNull()
        expect(
          matchLocal(
            selection,
            decision,
            vote,
            { ...local, day: '2026-11-01' },
            effect,
          ),
        ).toBeNull()
        for (const next of rows) {
          if (next.t.caseId === t.caseId) continue
          expect(
            matchLocal(selection, decision, vote, next.local, next.effect),
            t.caseId + ' must not use ' + next.t.caseId,
          ).toBeNull()
        }
        if (selection.match.kind === 'agenda') {
          const match = { ...selection.match, last: selection.match.last + 1 }
          expect(
            matchLocal({ ...selection, match }, decision, vote, local, effect),
          ).toBeNull()
        }
      }
      const [river, bridge] = ['576766', '576769'].map((id) =>
        rows.find((r) => r.t.caseId === id)!,
      )
      const mixed = {
        ...river.decision,
        passages: [river.vote, bridge.effect, river.decision.passages[2]],
      }
      expect(
        matchLocal(
          { ...river.selection, parish: 'bossier-parish' },
          mixed,
          river.vote,
          mixed,
          bridge.effect,
        ),
      ).toBeNull()
      const [pine, road] = rows.filter((r) => r.t.stage === 'low_bid')
      const wrongBid = {
        ...pine.decision,
        passages: [road.vote, pine.decision.passages[1]],
      }
      expect(
        matchLocal(
          pine.selection,
          wrongBid,
          road.vote,
          pine.local,
          pine.effect,
        ),
      ).toBeNull()
      expect(remote).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  },
  30_000,
)
