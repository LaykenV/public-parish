// @vitest-environment node
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import { currentDraft } from './deliveryHistory'
import { trackerChannel } from './released'
import {
  acceptNextModelItem,
  claimStage,
  stageSyntheticMotion,
  storeTextRaw,
} from './testHelpers.fixture'

const { queue, archive, worker, historyReview } = internal.pipeline
const generation = 'tracker-test'
const meta = 'meta-richland-parish-data-center'
const bills = 'louisiana-utility-bill-hikes'
const now = Date.parse('2026-12-21T14:00:00Z')
const day = '2026-12-21'
const setup = () => convexTest(schema, modules)
type Harness = ReturnType<typeof setup>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Offline only')
    }),
  )
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function start() {
  const t = setup()
  await t.mutation(queue.start, {
    generation,
    mode: 'replay',
    sourceSlugs: ['lpsc', 'lpsc-u-37882', 'lpsc-u-37425'],
  })
  await t.mutation(internal.trackerLinks.seed, {})
  return t
}
function tracker(slug: string, phrases: string[]) {
  return {
    slug,
    title: slug,
    category: 'utilities',
    jurisdictionSlug: 'louisiana',
    summaryPlainEnglish: 'Power.',
    totalDollarsLabel: 'Pending',
    statusLabel: 'Open',
    updatedAt: now,
    managedBy: 'auto',
    rules: [{ phrases }],
  } as const satisfies Omit<Doc<'trackers'>, '_id' | '_creationTime'>
}

async function order(
  t: Harness,
  number: number,
  docket: string,
  source = docket,
) {
  const sourceSlug = 'lpsc-' + source.toLowerCase()
  const url =
    'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=' +
    number
  const document = {
    url,
    recordKind: 'order' as const,
    title: docket + ' Order ' + number,
    postedDay: day,
  }
  const quotes = [
    'ORDER NUMBER ' + docket,
    number === 4
      ? 'IT IS ORDERED that the Commission approves a rate adjustment for Entergy Louisiana, LLC.'
      : 'IT IS ORDERED that the Commission approves a rate increase for Entergy Louisiana, LLC.',
    'BY ORDER OF THE COMMISSION BATON ROUGE, LOUISIANA December 21, 2026',
  ]
  const raw = await storeTextRaw(t, quotes.join('\n'), url)
  await t.mutation(archive.stage, {
    generation,
    listingKey: sourceSlug + ':0',
    document,
    raw,
  })
  await t.action(
    worker.process,
    (await claimStage(t, generation, 'read')).ticket,
  )
  return acceptNextModelItem(
    t,
    generation,
    { url, title: document.title },
    {
      headline: quotes[1],
      plainEnglishSummary: quotes[1],
      tldrBullets: [quotes[1]],
      category: 'utilities',
      status: 'approved',
      whoIsAffected: null,
      heatSignals: ['utility_rate_hike'],
      heatReason: 'Rates.',
      moneyImpact: { summary: 'Rates.', amountUsd: null },
      nextDeadline: { date: null, action: null },
      citations: quotes.map((quote) => ({ quote })),
    },
  )
}

type Stored = Awaited<ReturnType<typeof order>>
async function slugs(t: Harness, row: Stored) {
  const current = await t.run((ctx) => currentDraft(ctx, row.draftId, now))
  expect(current).not.toBeNull()
  return current!.delivery.trackerSlugs
}

test('two independent LPSC proceedings reach Meta without a manual project review', async () => {
  const t = await start()
  const evest = await order(t, 1, 'U-37882')
  const laidley = await order(t, 2, 'U-37425')
  expect(evest.matterKey).not.toBe(laidley.matterKey)
  expect(await slugs(t, evest)).toEqual([meta, bills])
  expect(await slugs(t, laidley)).toEqual([meta, bills])
  expect(await slugs(t, await order(t, 3, 'U-37425', 'U-37882'))).toEqual([
    bills,
  ])
  expect(
    await t.run((ctx) => ctx.db.query('historyReviews').first()),
  ).toBeNull()
})

test.each(['party', 'project', 'identifier'])(
  'withdrawing the %s removes the automatic fallback for just this proceeding',
  async (relation) => {
    const t = await start()
    const row = await order(t, 1, 'U-37882')
    const other = await order(t, 2, 'U-37425')
    const inherited = await order(t, 4, 'U-37882')
    expect(inherited.matterKey).not.toBe(row.matterKey)
    expect(await slugs(t, inherited)).toContain(meta)
    const audit = {
      generation,
      evidenceId: row.evidenceId,
      reviewer: 'fixture',
      reason: 'Checked the synthetic order.',
      citationIndex: 1,
    }
    const id = await t.run(async (ctx) =>
      (
        await ctx.db
          .query('historyLinks')
          .withIndex('by_evidenceId', (q) => q.eq('evidenceId', row.evidenceId))
          .take(10)
      ).find((l) => l.role === 'primary')!,
    )
    const partyId = await t.mutation(historyReview.citeName, {
      ...audit,
      role: 'party',
      relation: 'party',
      raw: 'Entergy Louisiana, LLC',
    })
    const projectId = await t.mutation(historyReview.connectProject, {
      ...audit,
      identifierId: id._id,
      partyId,
      trackerSlug: meta,
    })
    expect(await slugs(t, row)).toEqual([meta, bills])
    await t.mutation(historyReview.reviewLink, {
      ...audit,
      action: 'withdraw',
      citationIndex: relation === 'identifier' ? id.citationIndex : 1,
      linkId:
        relation === 'identifier'
          ? id._id
          : relation === 'party'
            ? partyId
            : projectId,
    })
    expect(await slugs(t, row)).not.toContain(meta)
    expect(await slugs(t, inherited)).not.toContain(meta)
    expect(await slugs(t, other)).toContain(meta)
  },
)

test('rules only see individual reviewed quotes and never use a referenced docket', async () => {
  const t = await start()
  await t.run(async (ctx) => {
    await ctx.db.insert('trackers', tracker('school', ['school roof']))
    await ctx.db.insert('trackers', tracker('old', ['U-37425']))
    await ctx.db.insert('trackers', tracker('split', ['resolution', 'budget']))
    await ctx.db.insert('trackers', tracker('prose', ['secret phrase']))
    await ctx.db.insert('trackers', {
      ...tracker('retired', ['school roof']),
      archivedAt: now,
    })
    await ctx.db.insert('trackers', {
      ...tracker('local', ['school roof']),
      jurisdictionSlug: 'orleans-parish',
    })
  })
  const row = await stageSyntheticMotion(t, {
    generation,
    number: 725,
    via: 'stage-raw',
    headline: 'Secret phrase',
    statement:
      'The board approved a $5,000,000 school roof budget pursuant to Order No. U-37425. The motion passed 4:1.',
    footer: 'Secret phrase. Meta Platforms, Inc.',
  })
  expect(await slugs(t, row)).toEqual([bills, 'school'])
})

test('the bounded active catalog preserves seeds and limits the release to five trackers', async () => {
  const t = await start()
  await t.run(async (ctx) => {
    for (let i = 0; i < 205; i++) {
      await ctx.db.insert(
        'trackers',
        tracker('a-' + String(i).padStart(3, '0'), ['Entergy Louisiana']),
      )
    }
  })
  const row = await order(t, 1, 'U-37882')
  expect(await slugs(t, row)).toEqual([meta, bills, 'a-000', 'a-001', 'a-002'])
})

test('published tracker placements keep an agenda motion separate from a signed order', async () => {
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:8081')
  vi.stubEnv('PUBLIC_SITE_URL', 'https://restore.invalid')
  vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
  for (const key of ['PIPELINE_SHADOW_ENABLED', 'SOURCE_MONITORING_ENABLED'])
    vi.stubEnv(key, 'false')
  for (const key of ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY'])
    vi.stubEnv(key, undefined)

  const t = await start()
  const signed = await order(t, 1, 'U-37425')
  const document = {
    url: 'https://lpsc.louisiana.gov/docs/agenda/Dec_16_2026_Agenda.pdf',
    recordKind: 'agenda' as const,
    title: 'December agenda',
    postedDay: '2026-12-11',
    meetingDay: '2026-12-16',
  }
  const quotes = [
    'Ex. 8 U-37882 - Entergy Louisiana, LLC, ex parte.',
    'In re: Discussion and possible vote on Motion for Approval of Settlement pursuant to Order No. U-37882.',
  ]
  const raw = await storeTextRaw(t, quotes.join('\n'), document.url)
  await t.mutation(archive.stage, {
    generation,
    listingKey: 'lpsc:0',
    document,
    raw,
  })
  await t.action(
    worker.process,
    (await claimStage(t, generation, 'read')).ticket,
  )
  const motion = await acceptNextModelItem(t, generation, document, {
    headline: 'Possible vote on settlement',
    plainEnglishSummary: quotes[1],
    tldrBullets: [quotes[1]],
    category: 'utilities',
    status: 'upcoming_vote',
    whoIsAffected: null,
    heatSignals: ['budget'],
    heatReason: 'Settlement.',
    moneyImpact: { summary: 'No amount stated.', amountUsd: null },
    nextDeadline: { date: document.meetingDay, action: null },
    citations: quotes.map((quote) => ({ quote })),
  })
  expect(await slugs(t, motion)).toEqual([meta, bills])
  await t.mutation(queue.setState, { generation, state: 'paused' })
  const { releaseBuild } = internal.pipeline
  const { digest } = await t.mutation(releaseBuild.begin, {
    generation,
    rehearsal: true,
  })
  const built = await t.mutation(releaseBuild.advance, { generation, digest })
  expect(built).toMatchObject({ visible: 2, problems: [] })
  await t.run(async (ctx) => {
    const placements = await ctx.db.query('pipelinePlacements').take(10)
    const records = await Promise.all(
      placements
        .filter((p) => p.channel === trackerChannel(meta))
        .map((p) => ctx.db.get('pipelinePublications', p.publicationId)),
    )
    expect(records).toHaveLength(2)
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          matterKey: signed.matterKey,
          status: 'approved',
        }),
        expect.objectContaining({
          matterKey: motion.matterKey,
          status: 'upcoming_vote',
        }),
      ]),
    )
  })
})
