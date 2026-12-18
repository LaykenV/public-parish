import { expect, test } from 'vitest'
import { deliveryEligibility, planDelivery, rehearseDelivery } from './delivery'
import type { DeliveryContext, DeliveryEvent } from './delivery'
import { sameDeadlineAction } from './liveDeliveryProof'

const now = Date.parse('2026-12-21T14:00:00Z')
const hour = 3_600_000
const liveFrom = now - 9 * 24 * hour
const update: DeliveryEvent = {
  mode: 'shadow',
  generation: 'monitor',
  current: true,
  eventKey: 'motion',
  matterKey: 'drainage',
  revision: 'motion',
  change: 'outcome',
  firstSeenAt: now - 5 * hour,
  verifiedAt: now - 4 * hour,
  acceptedAt: now - 2 * hour,
  postedDay: '2026-12-21',
  trackerSlugs: [],
  receipt: {
    jurisdictionSlug: 'orleans-parish',
    status: 'approved',
    reviewState: 'verified',
    citizenHeatScore: 90,
    nextDeadline: {},
  },
}
function instant(since = liveFrom): DeliveryContext {
  return {
    timing: 'instant',
    asOf: now,
    liveFrom,
    sender: update.generation,
    mappings: [],
    reader: {
      slot: 1,
      state: 'verified',
      delivered: [],
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: update.receipt.jurisdictionSlug,
          cadence: 'both',
          since,
        },
      ],
    },
  }
}

test('only an accepted ongoing update starts the instant clock when it becomes public', () => {
  const context = instant()
  const plan = planDelivery([update], context)
  expect(plan.units).toHaveLength(1)
  expect(
    rehearseDelivery(plan, [update], { ...context, asOf: now + 1 }).units,
  ).toEqual([])
  const base = { ...update, acceptedAt: undefined }
  expect(deliveryEligibility(base, context).reason).toBe('outside_window')
  for (const acceptedAt of [
    now - 2 * hour - 1,
    now + 1,
    NaN,
    Infinity,
    now - 0.5,
  ])
    expect(deliveryEligibility({ ...update, acceptedAt }, context).reason).toBe(
      'outside_window',
    )
  expect(
    deliveryEligibility(
      {
        ...update,
        verifiedAt: now - hour,
        acceptedAt: now - hour - 1,
      },
      context,
    ).reason,
  ).toBe('outside_window')
  const prior = { ...base, generation: 'previous' }
  for (const events of [
    [update, prior],
    [prior, update],
  ])
    expect(planDelivery(events, context).units).toEqual([])
})

test('approval never resets consent, source freshness, notice expiry or send-once checks', () => {
  const context = instant()
  expect(
    deliveryEligibility(update, instant(update.firstSeenAt + 1)).reason,
  ).toBe('not_followed')
  expect(
    deliveryEligibility({ ...update, firstSeenAt: liveFrom }, context).reason,
  ).toBe('outside_window')
  const almostOld = {
    ...update,
    firstSeenAt: now - 24 * hour + 1,
    acceptedAt: now,
  }
  const plan = planDelivery([almostOld], context)
  expect(plan.units).toHaveLength(1)
  expect(
    rehearseDelivery(plan, [almostOld], { ...context, asOf: now + 1 }).units,
  ).toEqual([])
  expect(
    deliveryEligibility({ ...update, publishedDate: '2026-11-30' }, context)
      .reason,
  ).toBe('stale_document')
  const expired = {
    ...update,
    change: 'date' as const,
    receipt: {
      ...update.receipt,
      status: 'upcoming_vote' as const,
      nextDeadline: { date: '2026-12-20' },
    },
  }
  expect(deliveryEligibility(expired, context).reason).toBe('stale_notice')
  const { reader } = rehearseDelivery(
    planDelivery([update], context),
    [update],
    context,
  )
  expect(deliveryEligibility(update, { ...context, reader }).reason).toBe(
    'duplicate',
  )
})

test('a new acceptance does not reopen an earlier weekly edition', () => {
  const weekly = { ...instant(), timing: 'weekly' as const }
  const old = {
    ...update,
    firstSeenAt: now - 8 * 24 * hour,
    verifiedAt: now - 7 * 24 * hour,
  }
  expect(deliveryEligibility(old, weekly).eligible).toBe(true)
  expect(
    deliveryEligibility({ ...old, verifiedAt: old.verifiedAt - 1 }, weekly)
      .reason,
  ).toBe('outside_window')
})

test('independent deadline instructions can wrap but must preserve the reader action', () => {
  const action = 'Submit comments by 2 p.m.'
  expect(sameDeadlineAction(' Submit comments\n by  2 p.m. ', action)).toBe(
    true,
  )
  expect(sameDeadlineAction(undefined, undefined)).toBe(true)
  for (const changed of [
    undefined,
    'Submit comments by 3 p.m.',
    'Register by 2 p.m.',
    'Do not ' + action,
  ])
    expect(sameDeadlineAction(changed, action)).toBe(false)
})
