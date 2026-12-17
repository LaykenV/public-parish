import { describe, expect, test } from 'vitest'
import {
  deliveryEligibility,
  mapReceiptDeliveries,
  planDelivery,
  rehearseDelivery,
} from './delivery'
import type {
  DeliveryContext,
  DeliveryEvent,
  DeliveryFollow,
  DeliveryTiming,
  ReceiptMapping,
} from './delivery'

const hour = 3_600_000
const now = Date.parse('2026-12-21T14:00:00Z')
const liveFrom = Date.parse('2026-12-01T12:00:00Z')
const event: DeliveryEvent = {
  generation: 'candidate',
  mode: 'shadow',
  matterKey: 'school-route',
  eventKey: 'route-vote',
  revision: 'route-vote',
  change: 'outcome',
  current: true,
  firstSeenAt: now - hour,
  verifiedAt: now - 1,
  publishedDate: '2026-12-21',
  trackerSlugs: ['school-buses'],
  receipt: {
    jurisdictionSlug: 'orleans-parish',
    reviewState: 'verified',
    status: 'approved',
    nextDeadline: {},
    citizenHeatScore: 80,
  },
}
const matter = {
  targetType: 'matter',
  targetKey: event.matterKey,
  cadence: 'both',
  since: liveFrom,
  changes: ['outcome', 'date', 'correction'],
} as const
const broad = [
  {
    targetType: 'jurisdiction',
    targetKey: 'all',
    cadence: 'both',
    since: liveFrom,
  },
  {
    targetType: 'jurisdiction',
    targetKey: 'orleans-parish',
    cadence: 'both',
    since: liveFrom,
  },
  {
    targetType: 'tracker',
    targetKey: 'school-buses',
    cadence: 'both',
    since: liveFrom,
  },
] as const
function context(
  timing: DeliveryTiming,
  follows: readonly DeliveryFollow[] = [matter, ...broad],
): DeliveryContext {
  return {
    timing,
    asOf: now,
    liveFrom,
    sender: 'candidate',
    mappings: [],
    reader: { slot: 1, state: 'verified', follows, delivered: [] },
  }
}

describe.each(['instant', 'weekly'] as const)('%s rehearsal', (timing) => {
  const ctx = context(timing)
  const held = planDelivery([event], ctx)

  test('fresh timestamps never promote replay, old context or catch-up', () => {
    for (const mode of [
      'replay',
      'backfill',
      'historical',
      'catchup',
    ] as const) {
      const imported = { ...event, mode, verifiedAt: now }
      expect(deliveryEligibility(imported, ctx).reason).toBe('not_live')
      expect(planDelivery([imported], ctx).units).toEqual([])
      expect(rehearseDelivery(held, [imported], ctx).units).toEqual([])
    }
    for (const firstSeenAt of [liveFrom - 1, liveFrom, now + 1, NaN])
      expect(deliveryEligibility({ ...event, firstSeenAt }, ctx).eligible).toBe(
        false,
      )
    for (const postedDay of ['2026-11-30', '2026-12-22', '2026-02-30'])
      expect(deliveryEligibility({ ...event, postedDay }, ctx).reason).toBe(
        'not_live',
      )
    expect(
      deliveryEligibility({ ...event, firstSeenAt: liveFrom + 1 }, ctx)
        .eligible,
    ).toBe(true)
  })

  test('honors the exact lookback and rejects invalid or future verification times', () => {
    const cutoff = now - (timing === 'instant' ? 2 : 7 * 24) * hour
    for (const verifiedAt of [cutoff - 1, now + 1, NaN, Infinity]) {
      expect(
        deliveryEligibility(
          { ...event, firstSeenAt: cutoff - 2, verifiedAt },
          ctx,
        ).reason,
      ).toBe('outside_window')
    }
    const boundary = { ...event, firstSeenAt: cutoff, verifiedAt: cutoff }
    expect(deliveryEligibility(boundary, ctx).eligible).toBe(true)
    expect(
      rehearseDelivery(planDelivery([boundary], ctx), [boundary], {
        ...ctx,
        asOf: now + 1,
      }).units,
    ).toEqual([])
    expect(planDelivery([event], { ...ctx, asOf: NaN }).units).toEqual([])
  })

  test('a faster review in the previous generation still sets the cutoff and follow time', () => {
    const cutoff = now - (timing === 'instant' ? 2 : 7 * 24) * hour
    const previous = {
      ...event,
      generation: 'previous',
      firstSeenAt: cutoff - 1,
    }
    for (const old of [
      { ...previous, verifiedAt: cutoff - 1 },
      { ...previous, firstSeenAt: liveFrom },
      { ...previous, postedDay: '2026-11-30' },
    ]) {
      expect(planDelivery([event, old], ctx).units).toEqual([])
      expect(rehearseDelivery(held, [old, event], ctx).units).toEqual([])
    }
    const onTime = { ...previous, verifiedAt: cutoff }
    expect(planDelivery([onTime, event], ctx).units).toHaveLength(1)
    const joinedLate = context(timing, [{ ...matter, since: cutoff + 1 }])
    expect(planDelivery([event, onTime], joinedLate).units).toEqual([])
    expect(planDelivery([event], joinedLate).units).toHaveLength(1)
  })

  test('drops a held notice at Chicago midnight and keeps a decision with an expired later step', () => {
    const midnight = Date.parse('2026-12-22T06:00:00Z')
    const before = { ...ctx, asOf: midnight - 1 }
    const notice: DeliveryEvent = {
      ...event,
      change: 'date',
      verifiedAt: midnight - 60_000,
      receipt: {
        ...event.receipt,
        status: 'upcoming_vote',
        nextDeadline: { date: '2026-12-21' },
      },
    }
    const plan = planDelivery([notice], before)
    expect(plan.units).toHaveLength(1)
    const after = { ...before, asOf: midnight }
    expect(rehearseDelivery(plan, [notice], after).units).toEqual([])
    for (const date of [undefined, '2026-02-30', '2026-12-21']) {
      const receipt = { ...notice.receipt, nextDeadline: { date } }
      for (const status of ['upcoming_vote', 'ongoing'] as const) {
        expect(
          deliveryEligibility(
            { ...notice, receipt: { ...receipt, status } },
            after,
          ).reason,
        ).toBe('stale_notice')
      }
    }
    expect(
      deliveryEligibility(
        {
          ...notice,
          change: 'outcome',
          receipt: { ...notice.receipt, status: 'approved' },
        },
        after,
      ).eligible,
    ).toBe(true)
  })

  test('rechecks who is eligible, current follows, sender and actual material at handoff', () => {
    expect(held.units).toHaveLength(1)
    for (const state of ['pending', 'unsubscribed', 'suppressed'] as const) {
      const current = { ...ctx, reader: { ...ctx.reader, state } }
      expect(deliveryEligibility(event, current).reason).toBe('suppressed')
      expect(rehearseDelivery(held, [event], current)).toEqual({
        units: [],
        reader: current.reader,
      })
    }
    for (const follow of [
      { ...matter, targetKey: 'different-question' },
      { ...matter, changes: ['date', 'correction'] as const },
      {
        ...matter,
        cadence:
          timing === 'instant' ? ('weekly' as const) : ('instant' as const),
      },
      { ...matter, since: now },
    ])
      expect(
        rehearseDelivery(held, [event], context(timing, [follow])).units,
      ).toEqual([])
    for (const sender of [null, 'previous']) {
      const next = { ...ctx, sender }
      expect(deliveryEligibility(event, next).reason).toBe('not_sender')
      expect(
        rehearseDelivery(held, [{ ...event, generation: 'previous' }], next)
          .units,
      ).toEqual([])
    }
    expect(
      rehearseDelivery(held, [event], {
        ...ctx,
        reader: { ...ctx.reader, slot: 2 },
      }).units,
    ).toEqual([])
    expect(deliveryEligibility(null, ctx).eligible).toBe(false)
    for (const changed of [
      { ...event, current: false },
      {
        ...event,
        receipt: { ...event.receipt, reviewState: 'flagged' as const },
      },
      { ...event, matterKey: 'split-question' },
      { ...event, eventKey: 'other-motion' },
      { ...event, revision: 'adjusted', change: 'correction' as const },
    ])
      expect(rehearseDelivery(held, [changed], ctx).units).toEqual([])
    expect(rehearseDelivery(held, [], ctx).units).toEqual([])
    const other = { ...event, eventKey: 'new-vote', revision: 'new-vote' }
    expect(rehearseDelivery(held, [event, other], ctx).units).toEqual([
      { eventKey: event.eventKey, revision: event.revision },
    ])
  })

  test('only a matter opt-in can bypass heat or receive a correction', () => {
    const cool = {
      ...event,
      receipt: { ...event.receipt, citizenHeatScore: 15 },
    }
    expect(deliveryEligibility(cool, context(timing, [matter])).eligible).toBe(
      true,
    )
    for (const target of broad) {
      expect(
        deliveryEligibility(event, context(timing, [target])).eligible,
      ).toBe(true)
      expect(
        deliveryEligibility(cool, context(timing, [target])).eligible,
      ).toBe(timing === 'weekly')
    }
    const corrected: DeliveryEvent = {
      ...event,
      change: 'correction',
      revision: 'verified-fix',
    }
    const declined = context(timing, [
      { ...matter, changes: ['outcome'] },
      ...broad,
    ])
    expect(deliveryEligibility(corrected, declined).reason).toBe('not_followed')
    expect(planDelivery([corrected], ctx).units).toHaveLength(1)
    expect(planDelivery([event, corrected], declined).units).toEqual([])
    expect(
      rehearseDelivery(planDelivery([corrected], ctx), [corrected], declined)
        .units,
    ).toEqual([])
  })

  test('fails closed for missing, unknown, partial, ambiguous or conflicting receipt mappings', () => {
    const old: ReceiptMapping = {
      receiptId: 'old',
      state: 'linked',
      units: [{ eventKey: 'other', revision: 'first' }],
    }
    const history = {
      ...ctx.reader,
      delivered: [{ timing: 'instant' as const, receiptIds: ['old'] }],
    }
    const mappings: ReceiptMapping[][] = [
      [],
      [{ ...old, receiptId: 'other' }],
      [old, old],
      [{ ...old, units: [] }],
      [{ ...old, units: [{ eventKey: '', revision: 'original' }] }],
      [
        {
          ...old,
          units: [...old.units, { eventKey: 'other', revision: 'second' }],
        },
      ],
      ...(
        ['unlinked', 'partial', 'missing', 'unknown', 'conflict'] as const
      ).map((state) => [{ ...old, state }]),
    ]
    for (const unresolved of mappings) {
      expect(mapReceiptDeliveries(history, unresolved)).toBeNull()
      const uncertain = { ...ctx, reader: history, mappings: unresolved }
      expect(deliveryEligibility(event, uncertain).reason).toBe(
        'unresolved_delivery',
      )
      expect(rehearseDelivery(held, [event], uncertain).units).toEqual([])
    }
    const partial = {
      ...history,
      delivered: [
        {
          timing: 'weekly' as const,
          weekKey: '2026-12-14',
          receiptIds: ['old', 'unknown'],
        },
      ],
    }
    expect(mapReceiptDeliveries(partial, [old])).toBeNull()
    expect(
      deliveryEligibility(event, { ...ctx, reader: history, mappings: [old] })
        .eligible,
    ).toBe(true)
  })

  test('maps each cited motion once and carries the same units through rollback', () => {
    const edition =
      timing === 'instant'
        ? ({ timing } as const)
        : ({ timing, weekKey: '2026-12-14' } as const)
    const a = { eventKey: event.eventKey, revision: event.revision }
    const b = { eventKey: 'another-vote', revision: 'another-vote' }
    const reader = {
      ...ctx.reader,
      delivered: [{ ...edition, receiptIds: ['agenda', 'mirror'] }],
    }
    const mappings: ReceiptMapping[] = [
      { receiptId: 'agenda', state: 'linked', units: [a, b] },
      { receiptId: 'mirror', state: 'linked', units: [a] },
    ]
    const mapped = mapReceiptDeliveries(reader, mappings)!
    expect(mapped.delivered).toEqual([{ ...edition, units: [a, b] }])
    const conflictingMirror = {
      ...mappings[1],
      units: [{ ...a, revision: 'another-figure' }],
    }
    expect(
      mapReceiptDeliveries(reader, [mappings[0], conflictingMirror]),
    ).toBeNull()
    for (const unit of [a, b]) {
      expect(
        deliveryEligibility({ ...event, ...unit }, { ...ctx, reader, mappings })
          .reason,
      ).toBe('duplicate')
      expect(
        deliveryEligibility(
          { ...event, ...unit, generation: 'old' },
          { ...ctx, sender: 'old', reader: mapped },
        ).reason,
      ).toBe('duplicate')
    }
    expect(
      deliveryEligibility(
        { ...event, change: 'correction', revision: 'fix' },
        { ...ctx, reader: mapped },
      ).eligible,
    ).toBe(true)
  })

  test('overlap, mirrors, retry and a competing plan do not multiply the ten hottest records', () => {
    const all = Array.from({ length: 12 }, (_, i) => ({
      ...event,
      eventKey: 'vote-' + i,
      revision: 'vote-' + i,
      receipt: { ...event.receipt, citizenHeatScore: 80 + i },
    }))
    const plan = planDelivery([...all, ...all], ctx)
    const parallel = planDelivery([...all].reverse(), ctx)
    expect(plan).toEqual(parallel)
    expect(plan.units.map((u) => u.eventKey)).toEqual(
      all
        .slice(2)
        .reverse()
        .map((e) => e.eventKey),
    )
    const first = rehearseDelivery(plan, all, ctx)
    expect(first.units).toHaveLength(10)
    const current = { ...ctx, reader: first.reader }
    expect(rehearseDelivery(parallel, all, current).units).toEqual([])
    expect(planDelivery(all, current).units).toHaveLength(
      timing === 'instant' ? 2 : 0,
    )
  })
})

test('a both follow keeps the Monday roundup independent of the instant alert', () => {
  const instant = context('instant')
  const first = rehearseDelivery(
    planDelivery([event], instant),
    [event],
    instant,
  )
  const weekly = { ...context('weekly'), reader: first.reader }
  const second = rehearseDelivery(
    planDelivery([event], weekly),
    [event],
    weekly,
  )
  expect(second.reader.delivered.map((d) => d.timing)).toEqual([
    'instant',
    'weekly',
  ])
  const current = { ...weekly, reader: second.reader }
  expect(
    deliveryEligibility({ ...event, eventKey: 'other' }, current).reason,
  ).toBe('edition_used')
  const next = { ...current, asOf: now + 7 * 24 * hour - 1 }
  expect(deliveryEligibility(event, next).reason).toBe('duplicate')
  expect(
    deliveryEligibility({ ...event, eventKey: 'other' }, next).eligible,
  ).toBe(true)
  expect(
    rehearseDelivery(planDelivery([event], weekly), [event], {
      ...next,
      reader: first.reader,
    }).units,
  ).toEqual([])
})

test('the 14-day instant cutoff counts Chicago calendar days over spring daylight saving time', () => {
  const asOf = Date.parse('2026-03-10T04:30:00Z') // March 9 in Chicago
  const since = Date.parse('2026-02-01T00:00:00Z')
  const instant = {
    ...context('instant', [{ ...matter, since }]),
    asOf,
    liveFrom: since,
  }
  const fresh = {
    ...event,
    firstSeenAt: asOf - 1,
    verifiedAt: asOf,
    publishedDate: '2026-02-23',
  }
  expect(deliveryEligibility(fresh, instant).eligible).toBe(true)
  const older = { ...fresh, publishedDate: '2026-02-22' }
  expect(deliveryEligibility(older, instant).reason).toBe('stale_document')
  expect(
    deliveryEligibility(older, { ...instant, timing: 'weekly' }).eligible,
  ).toBe(true)
})

test('a low-heat correction on a followed question survives a full weekly roundup', () => {
  const other = Array.from({ length: 10 }, (_, i) => ({
    ...event,
    eventKey: 'other-' + i,
    revision: 'other-' + i,
    matterKey: 'unrelated-' + i,
  }))
  const correction: DeliveryEvent = {
    ...event,
    change: 'correction',
    revision: 'corrected',
    receipt: { ...event.receipt, citizenHeatScore: 10 },
  }
  const plan = planDelivery([...other, correction], context('weekly'))
  expect(plan.units).toHaveLength(10)
  expect(plan.units[0].revision).toBe('corrected')
})
