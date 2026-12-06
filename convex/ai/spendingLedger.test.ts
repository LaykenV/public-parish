import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'

const DAY_MS = 86_400_000
const OWNER = 'owner@example.com'

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const base = {
      emailVerified: true as const,
      createdAt: 0,
      updatedAt: 0,
      lastSignedInAt: 0,
    }
    return {
      owner: await ctx.db.insert('users', {
        ...base,
        googleAccountId: 'g-owner',
        email: OWNER,
      }),
      visitor: await ctx.db.insert('users', {
        ...base,
        googleAccountId: 'g-visitor',
        email: 'visitor@example.com',
      }),
    }
  })
  return {
    t,
    owner: t.withIdentity({ subject: ids.owner }),
    visitor: t.withIdentity({ subject: ids.visitor }),
  }
}

beforeEach(() => {
  vi.stubEnv('ADMIN_EMAIL', OWNER)
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('allowance setup', () => {
  test('only the owner can see or change allowances', async () => {
    const { t, visitor } = await setup()
    await expect(t.query(api.ai.spendingLedger.overview, {})).rejects.toThrow(
      /Sign in/,
    )
    await expect(
      visitor.mutation(api.ai.spendingLedger.renew, {
        scope: 'sources',
        addUsd: 1,
      }),
    ).rejects.toThrow(/Owner access/)
  })

  test('an allowance cannot run past 90 days or $100', async () => {
    const { owner } = await setup()
    const configure = (allowanceUsd: number, days: number) =>
      owner.mutation(api.ai.spendingLedger.configure, {
        scope: 'sources',
        allowanceUsd,
        expiresAt: Date.now() + days * DAY_MS,
        enabled: true,
      })
    await expect(configure(5, 91)).rejects.toThrow(/within 90 days/)
    await expect(configure(101, 30)).rejects.toThrow(/up to \$100/)
    await expect(configure(5, -1)).rejects.toThrow(/within 90 days/)
    await configure(5, 89)
    const { allowances, guardEnabled } = await owner.query(
      api.ai.spendingLedger.overview,
      {},
    )
    expect(guardEnabled).toBe(true)
    expect(allowances).toMatchObject([
      { scope: 'sources', allowanceUsd: 5, chargedUsd: 0, enabled: true },
    ])
  })

  test('renew adds headroom over what is charged and restarts the window', async () => {
    const { t, owner } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.insert('aiSpendingAllowances', {
        scope: 'sources',
        allowanceMicros: 2_000_000,
        chargedMicros: 1_900_000,
        enabled: false,
        expiresAt: Date.now() - DAY_MS,
        updatedAt: 0,
      })
    })
    const before = Date.now()
    await owner.mutation(api.ai.spendingLedger.renew, {
      scope: 'sources',
      addUsd: 3,
    })
    const row = await t.run(async (ctx) =>
      ctx.db.query('aiSpendingAllowances').unique(),
    )
    expect(row).toMatchObject({
      allowanceMicros: 4_900_000,
      chargedMicros: 1_900_000,
      enabled: true,
    })
    expect(row!.expiresAt).toBeGreaterThanOrEqual(before + 90 * DAY_MS)
    expect(row!.expiresAt).toBeLessThanOrEqual(Date.now() + 90 * DAY_MS)
  })
})

describe('reserve and settle', () => {
  const label = {
    scope: 'sources' as const,
    role: 'MODEL_PRIMARY' as const,
    purpose: 'receipt_extraction' as const,
    route: 'ai_gateway' as const,
    requestedModel: 'google/gemini-4-neon',
  }

  async function withAllowance(fields: {
    allowanceMicros: number
    enabled?: boolean
    expiresAt?: number
  }) {
    const { t } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.insert('aiSpendingAllowances', {
        scope: 'sources',
        chargedMicros: 0,
        enabled: fields.enabled ?? true,
        expiresAt: fields.expiresAt ?? Date.now() + DAY_MS,
        allowanceMicros: fields.allowanceMicros,
        updatedAt: 0,
      })
    })
    return t
  }

  const charged = (t: Awaited<ReturnType<typeof withAllowance>>) =>
    t.run(
      async (ctx) =>
        (await ctx.db.query('aiSpendingAllowances').unique())!.chargedMicros,
    )

  test('a reservation writes one usage row and holds the worst case', async () => {
    const t = await withAllowance({ allowanceMicros: 1_000 })
    const logId = await t.mutation(internal.ai.spendingLedger.reserve, {
      ...label,
      micros: 600,
    })
    expect(logId).not.toBeNull()
    expect(await charged(t)).toBe(600)
    // A second one would pass the ceiling.
    expect(
      await t.mutation(internal.ai.spendingLedger.reserve, {
        ...label,
        micros: 600,
      }),
    ).toBeNull()
    await t.mutation(internal.ai.spendingLedger.settle, {
      logId: logId!,
      chargedMicros: 250,
      outcome: 'success',
      latencyMs: 10,
    })
    expect(await charged(t)).toBe(250)
    const rows = await t.run(async (ctx) =>
      ctx.db.query('aiUsageLogs').collect(),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      outcome: 'success',
      reservedMicros: 600,
      chargedMicros: 250,
    })
  })

  test('settling twice changes nothing', async () => {
    const t = await withAllowance({ allowanceMicros: 1_000 })
    const logId = (await t.mutation(internal.ai.spendingLedger.reserve, {
      ...label,
      micros: 600,
    }))!
    const settle = {
      logId,
      chargedMicros: 100,
      outcome: 'success' as const,
      latencyMs: 1,
    }
    await t.mutation(internal.ai.spendingLedger.settle, settle)
    await t.mutation(internal.ai.spendingLedger.settle, settle)
    expect(await charged(t)).toBe(100)
  })

  test('null keeps the whole reservation charged', async () => {
    const t = await withAllowance({ allowanceMicros: 1_000 })
    const logId = (await t.mutation(internal.ai.spendingLedger.reserve, {
      ...label,
      micros: 600,
    }))!
    await t.mutation(internal.ai.spendingLedger.settle, {
      logId,
      chargedMicros: null,
      outcome: 'network_error',
      latencyMs: 1,
    })
    expect(await charged(t)).toBe(600)
  })

  test('no spend from an expired or disabled allowance', async () => {
    const expired = await withAllowance({
      allowanceMicros: 1_000,
      expiresAt: Date.now() - 1,
    })
    expect(
      await expired.mutation(internal.ai.spendingLedger.reserve, {
        ...label,
        micros: 1,
      }),
    ).toBeNull()
    const off = await withAllowance({ allowanceMicros: 1_000, enabled: false })
    expect(
      await off.mutation(internal.ai.spendingLedger.reserve, {
        ...label,
        micros: 1,
      }),
    ).toBeNull()
  })
})

describe('allowance from the CLI (R9)', () => {
  test('renews under the owner bounds without a signed-in owner', async () => {
    const { t } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.insert('aiSpendingAllowances', {
        scope: 'sources',
        allowanceMicros: 1_000_000,
        chargedMicros: 900_000,
        enabled: false,
        expiresAt: 1,
        updatedAt: 0,
      })
    })
    const before = Date.now()
    await t.mutation(internal.ai.spendingLedger.renewFromCli, {
      scope: 'sources',
      addUsd: 1.5,
    })
    const row = await t.run(
      async (ctx) => (await ctx.db.query('aiSpendingAllowances').unique())!,
    )
    expect(row).toMatchObject({
      allowanceMicros: 2_400_000,
      chargedMicros: 900_000,
      enabled: true,
    })
    expect(row.expiresAt).toBeGreaterThanOrEqual(before + 90 * DAY_MS)
    expect(row.expiresAt).toBeLessThanOrEqual(Date.now() + 90 * DAY_MS)
  })

  test('creates a missing allowance, and refuses more than $100 of headroom', async () => {
    const { t } = await setup()
    await t.mutation(internal.ai.spendingLedger.renewFromCli, {
      scope: 'ask',
      addUsd: 2,
    })
    expect(
      await t.run(
        async (ctx) =>
          (await ctx.db.query('aiSpendingAllowances').unique())!
            .allowanceMicros,
      ),
    ).toBe(2_000_000)
    for (const addUsd of [100.01, -1, Number.NaN]) {
      await expect(
        t.mutation(internal.ai.spendingLedger.renewFromCli, {
          scope: 'ask',
          addUsd,
        }),
      ).rejects.toThrow(/Choose an allowance/)
    }
  })
})
