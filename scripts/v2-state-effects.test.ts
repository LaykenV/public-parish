// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { deliveryEligibility, planDelivery } from '../convex/pipeline/delivery'
import type {
  DeliveryContext,
  DeliveryEvent,
} from '../convex/pipeline/delivery'
import type { PacketReading } from '../convex/pipeline/reading'
import fixture from '../evals/state-effects.json'
import { hash } from './v2-evidence'
import { journey } from './v2-service-journeys'
import {
  emptyLedger,
  frozenTargets,
  parishes,
  sampleDigest,
} from './v2-service-ledger'
import type { Journey } from './v2-service-ledger'
import { scoreService } from './v2-service-score'
import {
  asOfDay,
  expectedCitation,
  fixtureDigest,
  locateStateQuote,
  stateEffectTargets,
  verifyStateEffects,
} from './v2-state-effects-lib'

const extra = stateEffectTargets()
const sbc = 'Louisiana State Bond Commission'
const now = '2026-12-17T20:00:00Z'
const byCase = (id: string) => extra.find((t) => t.caseId === id)!

test('adds a separately pinned set without moving the 69 local comparisons', () => {
  expect(hash(readFileSync('evals/parish-sample.json'))).toBe(sampleDigest)
  expect(hash(readFileSync('evals/state-effects.json'))).toBe(fixtureDigest)
  expect(frozenTargets).toHaveLength(69)
  expect(extra).toHaveLength(16)
  expect(new Set(extra.map((t) => t.id)).size).toBe(16)
  const current = extra.filter(
    (t) => t.date >= '2026-11-18' && t.date <= asOfDay,
  )
  expect(current).toHaveLength(14)
  const all = new Set(parishes)
  expect(new Set(current.map((t) => t.parish))).toEqual(all)
  expect(
    new Set(extra.filter((t) => t.body === sbc).map((t) => t.parish)),
  ).toEqual(all)
  expect(
    new Set(current.filter((t) => t.body === sbc).map((t) => t.parish)).size,
  ).toBe(11)
  for (const row of extra) {
    expect(row.topics).toEqual(['stateEffect'])
    expect(row).not.toHaveProperty('postedAt')
    expect(row.unverified).toBeTruthy()
    expect(row.stateEffect.parish).toEqual(row.parish)
    expect(['service_area', 'site']).toContain(row.stateEffect.role)
    const place = row.parish.replace(/-parish$/, '').replaceAll('-', ' ')
    expect(row.stateEffect.quote.toLowerCase().replaceAll('.', '')).toContain(
      place,
    )
    expect(
      [row.stateEffect, ...row.support].some((r) =>
        r.quote.includes(row.caseId),
      ),
    ).toBe(true)
    for (const ref of [row, row.stateEffect, ...row.support]) {
      expect(ref.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(ref.url).toMatch(
        /^https:\/\/(?:[\da-f-]+\.usrfiles\.com\/ugd\/|wwwapps\.dotd\.la\.gov\/engineering\/lettings\/)/,
      )
      expect(ref.locator).toMatch(/^(Page|Section) [1-9]\d*, /)
      expect(ref.quote.trim()).not.toBe('')
    }
  }
  const report = scoreService({ ...emptyLedger(), extra }, now)
  expect(report.pass).toBe(false)
  expect(report.totals.sampleTargets).toBe(69)
  expect(report.totals.stateEffect).toEqual({ numerator: 0, denominator: 16 })
  expect(report.coverage.stateEffect).toEqual({
    sampled: 0,
    numerator: 0,
    denominator: 13,
  })
})

test('keeps a modified request, withdrawal, condition and proposed election separate', () => {
  const partial = byCase('L26-308A')
  const withdrawal = byCase('L26-308B')
  expect(partial.matter).toBe(withdrawal.matter)
  expect(partial.event).not.toBe(withdrawal.event)
  expect(partial.stage).toBe('partial_approval')
  expect(partial.stateEffect.quote).toContain('Not exceeding $50,000,000')
  expect(partial.quote).toContain('for $30,000,000')
  expect(withdrawal.stage).toBe('withdrawn')
  expect(withdrawal.stateEffect.quote).toContain('Not exceeding $20,000,000')
  expect(withdrawal.quote).toContain('Item 13 was being withdrawn')
  expect(byCase('L26-358').quote).toContain('conditionally approved')
  expect(byCase('L26-358').support[0].quote).toContain('commitment letter')
  const elections = extra.filter((t) => t.stage === 'ballot_authorized')
  expect(elections).toHaveLength(5)
  expect(elections.map((t) => t.stateEffect.quote.split('.')[0])).toEqual([
    '3',
    '6',
    '10',
    '25',
    '26',
  ])
  for (const t of elections) {
    expect(t.source).toBe('novMinutes')
    expect(t.quote).toBe('Items 3 through 27 were approved.')
    expect(t.support[0].quote).toContain('April 17, 2027')
    expect(t.stateEffect.source).toBe('novAgenda')
    expect(t.stateEffect.sha256).not.toBe(t.sha256)
  }
  for (const id of ['H.014350.6', 'H.014470.6']) {
    const bid = byCase(id)
    expect(bid.kind).toBe('other')
    expect(bid.stage).toBe('low_bid')
    expect(bid.stateEffect.quote).toContain(id)
    expect(bid.quote).toContain('Low Bidder:')
    expect(bid.support[0].quote).toContain(bid.quote.split('Amount:')[1])
  }
})

test('preserves one river project in two parishes and a distinct bridge in the same exhibit', () => {
  const river = extra.filter((t) => t.caseId === '576766')
  expect(river.map((t) => t.parish)).toEqual([
    'plaquemines-parish',
    'st-bernard-parish',
  ])
  expect(river[0].event).toEqual(river[1].event)
  expect(river[0].matter).toEqual(river[1].matter)
  expect(river[0].action).toEqual(river[1].action)
  const bridge = byCase('576769')
  expect(bridge.sha256).toBe(river[0].sha256)
  expect(bridge.event).not.toBe(river[0].event)
  expect(bridge.stateEffect.quote).toContain('6,000,000')
  expect(river[0].support[1].quote).toContain('25,000,000')
  expect(new Set(extra.map((t) => t.event)).size).toBe(15)
  expect(new Set(extra.map((t) => t.matter)).size).toBe(14)
})

test('requires one exact, readable primary quote on the declared page and agenda item', () => {
  const local = byCase('L26-328').stateEffect
  const text =
    'Header\n' +
    local.quote.replace('Lighting District', 'Lighting\n    District') +
    '\n'
  const page = {
    number: 1,
    locator: 'Page 1',
    text,
    method: 'native' as const,
    issues: [],
    digest: hash(text),
  }
  const span = { page: 1, start: 0, end: text.length, role: 'item' as const }
  const packet: PacketReading = {
    readerVersion: 'test',
    complete: true,
    digest: local.sha256,
    totalPages: 1,
    issues: [],
    pages: [page],
    items: [
      {
        status: 'ready',
        kind: 'item',
        ordinal: 1,
        label: '3',
        issues: [],
        digest: '',
        evidence: '',
        fingerprint: 'test',
        spans: [span],
      },
    ],
  }
  const locate = () => locateStateQuote(packet, local)
  const hit = locate()
  expect(text.slice(hit.start, hit.end).replace(/\s+/g, ' ')).toBe(local.quote)
  expect(() =>
    locateStateQuote(packet, {
      ...local,
      quote: local.quote.replace('5.0', '50'),
    }),
  ).toThrow(/passage/)
  expect(() =>
    locateStateQuote(packet, { ...local, locator: 'Page 2, item 3' }),
  ).toThrow(/page/)
  expect(() =>
    locateStateQuote(packet, { ...local, source: 'novMinutes' }),
  ).toThrow(/Wrong state record/)
  page.text = '13. L26-328 - $20,000,000'
  for (const quote of ['3. L26-328', '$20,000', '$20,000,00']) {
    expect(() => locateStateQuote(packet, { ...local, quote })).toThrow(
      /passage/,
    )
  }
  page.text = text + text
  expect(locate).toThrow(/ambiguous/)
  page.text = text
  packet.items[0].label = '4'
  expect(locate).toThrow(/primary/)
  packet.items[0].label = '3'
  packet.items[0].spans = [{ ...span, role: 'context' }]
  expect(locate).toThrow(/primary/)
  packet.items[0].spans = [{ ...span, end: hit.end - 1 }]
  expect(locate).toThrow(/primary/)
  packet.items[0].spans = [span]
  packet.items[0].status = 'held'
  expect(locate).toThrow(/primary/)
  packet.pages[0].method = 'blocked'
  expect(locate).toThrow(/page/)
})

test('does not silently fall through missing or changed originals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'state-effects-'))
  try {
    await expect(verifyStateEffects([dir])).rejects.toThrow(
      /Missing state record/,
    )
    writeFileSync(join(dir, fixture.documents.novAgenda.sha256), 'replacement')
    await expect(verifyStateEffects([dir])).rejects.toThrow(
      /Changed state record/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Invented traces test only the scoring contract. No evidence, clocks or
// review decisions from these tests are written to a service ledger.
test('rejects a missing local citation on each surface, a wrong parish and invented live credit', () => {
  for (const t of extra) {
    const citation = expectedCitation(t)
    const trace: Journey = {
      proof: { mode: 'historical', artifact: hash('unit-test'), locator: t.id },
      observedAt: now,
      confirmation: 'confirmed',
      confirmedAt: now,
      visibleAt: now,
      feed: citation,
      phone: {
        start: now,
        openedAt: now,
        choseAt: now,
        action: 'unknown',
        source: citation,
      },
      ask: citation,
      follow: { matter: t.matter, confirmedAt: now },
    }
    const check = (patch: Partial<Journey>) =>
      journey(t, { ...trace, ...patch }, NaN, Date.parse(now))
    expect(check({}).complete).toBe(true)
    const missing = { ...citation, effectLocator: undefined }
    for (const patch of [
      { feed: missing },
      { ask: missing },
      { phone: { ...trace.phone!, source: missing } },
    ]) {
      expect(check(patch)).toMatchObject({ complete: false, unsupported: true })
    }
    expect(check({ ask: { ...citation, parish: 'louisiana' } }).falseJoin).toBe(
      true,
    )
    expect(
      check({ proof: { ...trace.proof!, mode: 'simulated' } }).recorded,
    ).toBe(false)
  }
})

test.each(['instant', 'weekly'] as const)(
  'suppresses all %s replay, including fresh dates and a matching follow',
  (timing) => {
    const asOf = Date.parse(now)
    const reader: DeliveryContext = {
      timing,
      asOf,
      liveFrom: asOf - 60000,
      sender: 'offline',
      mappings: [],
      reader: {
        slot: 1,
        state: 'verified',
        delivered: [],
        follows: extra.map((t) => ({
          targetType: 'matter',
          targetKey: t.matter,
          cadence: 'both',
          changes: ['outcome'],
          since: asOf - 5000,
        })),
      },
    }
    const events = extra.map((t): DeliveryEvent => ({
      mode: 'replay',
      generation: 'offline',
      current: true,
      change: 'outcome',
      eventKey: t.event,
      revision: t.event,
      matterKey: t.matter,
      firstSeenAt: asOf - 1000,
      verifiedAt: asOf,
      trackerSlugs: [],
      receipt: {
        jurisdictionSlug: 'louisiana',
        reviewState: 'verified',
        citizenHeatScore: 100,
        status: 'ongoing',
        nextDeadline: {},
      },
    }))
    for (const event of events)
      expect(deliveryEligibility(event, reader).reason).toBe('not_live')
    expect(planDelivery(events, reader).units).toEqual([])
  },
)

test.runIf(process.env.RUN_V2_STATE_EFFECTS === '1')(
  'reopens all nine private originals without network access',
  async () => {
    const root = join(
      homedir(),
      '.cache/public-parish-v2/state-effects/objects',
    )
    const fetch = vi.fn(() => {
      throw new Error('Offline only')
    })
    vi.stubGlobal('fetch', fetch)
    const overlay = mkdtempSync(join(tmpdir(), 'state-effects-ocr-'))
    try {
      const name = fixture.documents.novAgenda.sha256 + '-ocr.json'
      writeFileSync(join(overlay, name), '{}')
      await expect(verifyStateEffects([overlay, root])).rejects.toThrow(
        /Changed state record/,
      )
      const report = await verifyStateEffects([root])
      expect(report.summary).toMatchObject({
        files: 9,
        pages: 24,
        sections: 6,
        ocr: 2,
        references: 60,
        targets: 16,
        currentParishes: 13,
      })
      const unique = new Set(
        report.references.map((r) =>
          [r.source, r.pageOrSection, r.start, r.end].join('/'),
        ),
      )
      expect(unique.size).toBe(42)
      const files = report.records.map((record) =>
        readFileSync(join(root, record.sha256)),
      )
      const score = scoreService({ ...emptyLedger(), extra }, now, files)
      expect(score.coverage.stateEffect.numerator).toBe(0)
      expect(score.blockers).not.toContain('Missing or changed evidence files.')
      for (const t of report.extra) {
        const hits = report.references.filter((q) => q.id === t.id)
        expect(hits).toHaveLength(2 + t.support.length)
        for (const q of hits) {
          expect(q.source).toEqual(
            [t, t.stateEffect, ...t.support][q.index].source,
          )
          expect(q.end).toBeGreaterThan(q.start)
        }
      }
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      rmSync(overlay, { recursive: true, force: true })
    }
  },
  30000,
)
