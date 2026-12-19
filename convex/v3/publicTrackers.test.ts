import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'

import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import type { JurisdictionSlug, ReceiptCategory } from '../validators'
import type { V3MatterState } from './validators'

const NOW = Date.parse('2026-12-18T14:00:00Z')

function setup() {
  return convexTest({ schema, modules, transactionLimits: true })
}
type Harness = ReturnType<typeof setup>

async function insertMatter(
  t: Harness,
  overrides: {
    matterKey: string
    slug: string
    bodySlug?: string
    jurisdictionSlug?: JurisdictionSlug
    category?: ReceiptCategory
    title: string
    plainSummary: string
    state?: V3MatterState
    scheduledDay?: string
    latestEventDay?: string
    priorityScore?: number
    trackerSlugs?: string[]
    updatedAt?: number
  },
) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('v3Matters', {
      matterKey: overrides.matterKey,
      slug: overrides.slug,
      bodySlug: overrides.bodySlug ?? 'ebr-metro-council',
      jurisdictionSlug: overrides.jurisdictionSlug ?? 'east-baton-rouge-parish',
      category: overrides.category ?? 'coastal_infra',
      title: overrides.title,
      plainSummary: overrides.plainSummary,
      state: overrides.state ?? 'outcome_verified',
      anchorType: 'ordinance',
      anchorValue: 'CO-042-2026',
      ...(overrides.scheduledDay === undefined
        ? {}
        : { scheduledDay: overrides.scheduledDay }),
      latestEventDay: overrides.latestEventDay ?? '2026-12-15',
      sourceBasis: 'official_record',
      priorityScore: overrides.priorityScore ?? 80,
      priorityRationale: 'Test matter',
      alertEligible: true,
      checkedSources: [],
      lastCheckedAt: NOW,
      trackerSlugs: overrides.trackerSlugs ?? [],
      legacyReceiptSlugs: [],
      harnessVersion: 'v3.0.0',
      updatedAt: overrides.updatedAt ?? NOW,
      searchText: `${overrides.title} ${overrides.plainSummary}`,
    })
  })
}

async function insertBody(
  t: Harness,
  overrides: {
    slug: string
    name: string
    jurisdictionSlug: JurisdictionSlug
    status: 'active' | 'paused' | 'failing'
    lastSuccessAt?: number
    lastCheckedAt?: number
    outcomeSources?: Array<{
      label: string
      url: string
      kind: 'minutes' | 'video' | 'portal' | 'calendar' | 'docket' | 'other'
    }>
  },
) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('v3Bodies', {
      slug: overrides.slug,
      name: overrides.name,
      jurisdictionSlug: overrides.jurisdictionSlug,
      category: 'parish',
      urls: ['https://example.gov/records'],
      outcomeSources: overrides.outcomeSources ?? [],
      checkIntervalHours: 24,
      expectedMinutesLagDays: 7,
      graceDays: 5,
      status: overrides.status,
      ...(overrides.lastCheckedAt === undefined
        ? {}
        : { lastCheckedAt: overrides.lastCheckedAt }),
      ...(overrides.lastSuccessAt === undefined
        ? {}
        : { lastSuccessAt: overrides.lastSuccessAt }),
    })
  })
}

async function insertTracker(
  t: Harness,
  overrides: {
    slug: string
    title: string
    jurisdictionSlug?: JurisdictionSlug
    category?: ReceiptCategory
    summaryPlainEnglish: string
    featuredRank?: number
    archivedAt?: number
  },
): Promise<Id<'trackers'>> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('trackers', {
      slug: overrides.slug,
      title: overrides.title,
      jurisdictionSlug: overrides.jurisdictionSlug ?? 'louisiana',
      category: overrides.category ?? 'coastal_infra',
      summaryPlainEnglish: overrides.summaryPlainEnglish,
      totalDollarsLabel: '$0',
      statusLabel: 'Active',
      ...(overrides.featuredRank === undefined
        ? {}
        : { featuredRank: overrides.featuredRank }),
      ...(overrides.archivedAt === undefined
        ? {}
        : { archivedAt: overrides.archivedAt }),
      updatedAt: NOW,
    })
  })
}

async function seedEmptyActiveV2Release(t: Harness, generation = 'gen-test-1') {
  await t.run(async (ctx) => {
    await ctx.db.insert('pipelineReleases', {
      generation,
      state: 'active',
      rehearsal: false,
      phase: 'done',
      assessed: 0,
      claims: 0,
      unresolved: 0,
      day: '2026-12-18',
      startedAt: NOW - 1000,
      finishedAt: NOW - 500,
      activatedAt: NOW,
      cursor: null,
      problems: [],
      through: NOW,
      scanned: 0,
      visible: 0,
      archived: 0,
      skipped: 0,
      digest: 'sha256:empty',
      overview: {
        cells: [],
        places: [],
        sources: 0,
        trackers: [],
        capped: false,
      },
      sourceSlugs: [],
      channelCount: 0,
    })
    await ctx.db.insert('pipelineSwitch', {
      key: 'read',
      epoch: 1,
      generation,
      sender: 'paused',
      changedAt: NOW,
    })
  })
}

describe('V3 public tracker & coverage queries', () => {
  test('listMattersByTracker filters by trackerSlug across states, sorts newest first, and respects limit', async () => {
    const t = setup()

    await insertMatter(t, {
      matterKey: 'ebr:older',
      slug: 'older-drainage',
      title: 'Older drainage award',
      plainSummary: 'Awarded in November.',
      state: 'outcome_verified',
      latestEventDay: '2026-11-20',
      updatedAt: NOW - 10_000,
      trackerSlugs: ['louisiana-coastal-drainage-spending'],
    })
    await insertMatter(t, {
      matterKey: 'ebr:tie-older-update',
      slug: 'tie-older-update',
      title: 'Dec 15 hearing earlier update',
      plainSummary: 'Updated earlier on Dec 15.',
      state: 'awaiting_record',
      latestEventDay: '2026-12-15',
      updatedAt: NOW - 5_000,
      trackerSlugs: ['louisiana-coastal-drainage-spending', 'other-tracker'],
    })
    await insertMatter(t, {
      matterKey: 'ebr:tie-newer-update',
      slug: 'tie-newer-update',
      title: 'Dec 15 hearing newer update',
      plainSummary: 'Updated later on Dec 15.',
      state: 'upcoming',
      scheduledDay: '2026-12-22',
      latestEventDay: '2026-12-15',
      updatedAt: NOW,
      trackerSlugs: ['louisiana-coastal-drainage-spending'],
    })
    await insertMatter(t, {
      matterKey: 'ebr:unrelated',
      slug: 'unrelated-utility',
      title: 'Utility bill hike',
      plainSummary: 'Different tracker.',
      state: 'outcome_verified',
      latestEventDay: '2026-12-18',
      updatedAt: NOW + 1_000,
      trackerSlugs: ['louisiana-utility-bill-hikes'],
    })

    const all = await t.query(api.v3.public.listMattersByTracker, {
      trackerSlug: 'louisiana-coastal-drainage-spending',
    })
    expect(all.map((m) => m.slug)).toEqual([
      'tie-newer-update',
      'tie-older-update',
      'older-drainage',
    ])

    const limited = await t.query(api.v3.public.listMattersByTracker, {
      trackerSlug: 'louisiana-coastal-drainage-spending',
      limit: 2,
    })
    expect(limited.map((m) => m.slug)).toEqual([
      'tie-newer-update',
      'tie-older-update',
    ])

    const none = await t.query(api.v3.public.listMattersByTracker, {
      trackerSlug: 'missing-tracker',
    })
    expect(none).toEqual([])
  })

  test('listCoveredJurisdictions requires lastSuccessAt on active v3Bodies or a published v3Matter', async () => {
    const t = setup()

    await insertBody(t, {
      slug: 'orleans-city-council',
      name: 'New Orleans City Council',
      jurisdictionSlug: 'orleans-parish',
      status: 'active',
      lastSuccessAt: NOW - 1_000,
    })
    await insertBody(t, {
      slug: 'ebr-metro-council',
      name: 'EBR Metro Council',
      jurisdictionSlug: 'east-baton-rouge-parish',
      status: 'active',
      lastSuccessAt: NOW - 2_000,
    })
    // Registry-only active body that has never succeeded must NOT count as live coverage
    await insertBody(t, {
      slug: 'jefferson-never-succeeded',
      name: 'Jefferson Parish Council',
      jurisdictionSlug: 'jefferson-parish',
      status: 'active',
    })
    await insertBody(t, {
      slug: 'paused-body-no-matters',
      name: 'Paused Parish Body',
      jurisdictionSlug: 'caddo-parish',
      status: 'paused',
    })
    await insertBody(t, {
      slug: 'failing-body-with-matter',
      name: 'Failing Body With Matter',
      jurisdictionSlug: 'lafayette-parish',
      status: 'failing',
    })

    await insertMatter(t, {
      matterKey: 'lafayette:ord-1',
      slug: 'lafayette-ord-1',
      bodySlug: 'failing-body-with-matter',
      jurisdictionSlug: 'lafayette-parish',
      title: 'Lafayette drainage vote',
      plainSummary: 'Council voted on drainage.',
    })
    // Duplicate jurisdiction should be deduplicated
    await insertMatter(t, {
      matterKey: 'orleans:ord-2',
      slug: 'orleans-ord-2',
      bodySlug: 'orleans-city-council',
      jurisdictionSlug: 'orleans-parish',
      title: 'Orleans contract',
      plainSummary: 'Council awarded a contract.',
    })

    const covered = await t.query(api.v3.public.listCoveredJurisdictions, {})
    expect(covered).toEqual([
      'east-baton-rouge-parish',
      'lafayette-parish',
      'orleans-parish',
    ])
    expect(covered).not.toContain('jefferson-parish')
    expect(covered).not.toContain('caddo-parish')
  })

  test('getMatterBySlug validates trackerSlugs against the trackers table and returns only verified linkedTrackers', async () => {
    const t = setup()

    await insertTracker(t, {
      slug: 'louisiana-coastal-drainage-spending',
      title: 'Coastal and drainage spending',
      summaryPlainEnglish: 'Drainage summary.',
    })
    await insertTracker(t, {
      slug: 'ebr-ward-creek-pumps',
      title: 'Ward Creek pump upgrades',
      summaryPlainEnglish: 'Ward Creek summary.',
    })

    await insertMatter(t, {
      matterKey: 'ebr:verified-trackers',
      slug: 'ebr-verified-trackers',
      title: 'Drainage contract',
      plainSummary: 'Council approved drainage pumps.',
      trackerSlugs: [
        'louisiana-coastal-drainage-spending',
        'hallucinated-ai-tracker',
        'louisiana-coastal-drainage-spending',
        'ebr-ward-creek-pumps',
        'another-nonexistent-slug',
      ],
    })

    const detail = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'ebr-verified-trackers',
    })
    expect(detail).not.toBeNull()
    expect(detail?.linkedTrackers).toEqual([
      {
        slug: 'louisiana-coastal-drainage-spending',
        title: 'Coastal and drainage spending',
      },
      {
        slug: 'ebr-ward-creek-pumps',
        title: 'Ward Creek pump upgrades',
      },
    ])
  })

  test('lookupMattersForNewsroom exposes deduped videoSources from body outcomeSources', async () => {
    const t = setup()

    await insertBody(t, {
      slug: 'ebr-metro-council',
      name: 'East Baton Rouge Metro Council',
      jurisdictionSlug: 'east-baton-rouge-parish',
      status: 'active',
      lastSuccessAt: NOW,
      outcomeSources: [
        {
          label: 'Official Minutes',
          url: 'https://www.brla.gov/minutes',
          kind: 'minutes',
        },
        {
          label: 'YouTube Archive',
          url: 'https://www.youtube.com/@Metro21BR/streams',
          kind: 'video',
        },
        {
          label: 'YouTube Archive Duplicate',
          url: 'https://www.youtube.com/@Metro21BR/streams',
          kind: 'video',
        },
        {
          label: 'Granicus Video Portal',
          url: 'https://brla.granicus.com/ViewPublisher.php?view_id=1',
          kind: 'video',
        },
      ],
    })

    await insertMatter(t, {
      matterKey: 'ebr:video-test',
      slug: 'ebr-video-test',
      bodySlug: 'ebr-metro-council',
      title: 'Drainage hearing',
      plainSummary: 'Council heard the drainage item.',
      state: 'awaiting_record',
    })

    const result = await t.query(internal.v3.public.lookupMattersForNewsroom, {
      matterKey: 'ebr:video-test',
    })
    expect(result.matters).toHaveLength(1)
    expect(result.matters[0].videoSources).toEqual([
      'https://www.youtube.com/@Metro21BR/streams',
      'https://brla.granicus.com/ViewPublisher.php?view_id=1',
    ])
  })

  test('getDevSoakStats avoids wall-clock reads and derives deterministic generatedAt', async () => {
    const t = setup()

    await insertMatter(t, {
      matterKey: 'ebr:soak-1',
      slug: 'ebr-soak-1',
      title: 'Soak test matter',
      plainSummary: 'Checking deterministic timestamps.',
      updatedAt: NOW - 5_000,
    })

    const derived = await t.query(internal.v3.public.getDevSoakStats, {})
    expect(derived.generatedAt).toBe(NOW - 5_000)

    const explicit = await t.query(internal.v3.public.getDevSoakStats, {
      now: NOW + 12_345,
    })
    expect(explicit.generatedAt).toBe(NOW + 12_345)
  })
})

describe('trackers.ts V2 and V3 readerMode behavior', () => {
  test('V2 mode keeps activeGeneration summary override and featured filtering intact', async () => {
    const t = setup()
    const trackerId = await insertTracker(t, {
      slug: 'louisiana-coastal-drainage-spending',
      title: 'Coastal and drainage spending',
      summaryPlainEnglish: 'Seeded summary for drainage.',
      featuredRank: 1,
    })

    // With no active V2 release generation, V2 keeps seeded summary & featured list
    const initialFeatured = await t.query(api.trackers.featured, {})
    expect(initialFeatured).toHaveLength(1)
    expect(initialFeatured[0].summaryPlainEnglish).toBe(
      'Seeded summary for drainage.',
    )

    // With an active V2 release generation containing no placements for this tracker,
    // V2 mode hides it from featured and replaces bySlug summary with the V2 fallback.
    await seedEmptyActiveV2Release(t)
    await insertMatter(t, {
      matterKey: 'ebr:v3-ignored-in-v2',
      slug: 'v3-ignored-in-v2',
      title: 'V3 drainage vote',
      plainSummary: 'V3 summary should not appear in V2 mode.',
      trackerSlugs: ['louisiana-coastal-drainage-spending'],
    })

    expect(await t.query(api.trackers.featured, {})).toEqual([])
    const bySlugV2 = await t.query(api.trackers.bySlug, {
      slug: 'louisiana-coastal-drainage-spending',
    })
    expect(bySlugV2?.summaryPlainEnglish).toBe(
      'No verified update is available for this tracker.',
    )
    const byIdsV2 = await t.query(api.trackers.byIds, { ids: [trackerId] })
    expect(byIdsV2[0].summaryPlainEnglish).toBe(
      'No verified update is available for this tracker.',
    )
  })

  test('V3 mode derives summary from latest V3 matter, replaces stale V2 summary when unlinked, and filters featured cleanly', async () => {
    const t = setup()
    await seedEmptyActiveV2Release(t)
    await t.mutation(internal.v3.public.setCutoverConfigInternal, {
      readerMode: 'v3',
      alertsMode: 'paused',
    })

    const drainageId = await insertTracker(t, {
      slug: 'louisiana-coastal-drainage-spending',
      title: 'Coastal and drainage spending',
      summaryPlainEnglish: 'Stale V2 drainage rollup.',
      featuredRank: 1,
    })
    const utilitiesId = await insertTracker(t, {
      slug: 'louisiana-utility-bill-hikes',
      title: 'Utility bills',
      summaryPlainEnglish: 'Stale V2 utility rollup.',
      featuredRank: 2,
    })
    await insertTracker(t, {
      slug: 'archived-tracker',
      title: 'Archived tracker',
      summaryPlainEnglish: 'Archived summary.',
      featuredRank: 3,
      archivedAt: NOW - 10_000,
    })

    // Before any V3 matters are linked, featured falls back to all non-archived
    // featured trackers and replaces stale V2 rollups with the neutral placeholder.
    const earlyFeatured = await t.query(api.trackers.featured, {})
    expect(earlyFeatured.map((item) => item.slug)).toEqual([
      'louisiana-coastal-drainage-spending',
      'louisiana-utility-bill-hikes',
    ])
    expect(earlyFeatured[0].summaryPlainEnglish).toBe(
      'No verified update is available for this tracker yet.',
    )
    expect(earlyFeatured[1].summaryPlainEnglish).toBe(
      'No verified update is available for this tracker yet.',
    )

    // Once at least one featured tracker has V3 matters, featured lists only
    // non-archived featured trackers with V3 matters and uses the newest V3 summary.
    await insertMatter(t, {
      matterKey: 'ebr:old-drainage',
      slug: 'old-drainage',
      title: 'Old drainage matter',
      plainSummary: 'Older V3 summary.',
      latestEventDay: '2026-12-01',
      trackerSlugs: ['louisiana-coastal-drainage-spending'],
    })
    await insertMatter(t, {
      matterKey: 'ebr:new-drainage',
      slug: 'new-drainage',
      title: 'New drainage matter',
      plainSummary: 'Newest V3 summary from signed minutes.',
      latestEventDay: '2026-12-17',
      trackerSlugs: ['louisiana-coastal-drainage-spending'],
    })
    // Archived tracker even with a V3 matter stays off featured
    await insertMatter(t, {
      matterKey: 'ebr:archived-matter',
      slug: 'archived-matter',
      title: 'Archived matter',
      plainSummary: 'Should stay off featured.',
      latestEventDay: '2026-12-18',
      trackerSlugs: ['archived-tracker'],
    })

    const v3Featured = await t.query(api.trackers.featured, {})
    expect(v3Featured.map((item) => item.slug)).toEqual([
      'louisiana-coastal-drainage-spending',
    ])
    expect(v3Featured[0].summaryPlainEnglish).toBe(
      'Newest V3 summary from signed minutes.',
    )

    // bySlug returns V3 summary for linked tracker and neutral placeholder for unlinked tracker
    const linkedSlug = await t.query(api.trackers.bySlug, {
      slug: 'louisiana-coastal-drainage-spending',
    })
    expect(linkedSlug?.summaryPlainEnglish).toBe(
      'Newest V3 summary from signed minutes.',
    )

    const unlinkedSlug = await t.query(api.trackers.bySlug, {
      slug: 'louisiana-utility-bill-hikes',
    })
    expect(unlinkedSlug?.summaryPlainEnglish).toBe(
      'No verified update is available for this tracker yet.',
    )

    // byIds resolves both linked and unlinked trackers consistently in V3 mode
    const byIds = await t.query(api.trackers.byIds, {
      ids: [drainageId, utilitiesId],
    })
    expect(byIds.map((item) => item.summaryPlainEnglish)).toEqual([
      'Newest V3 summary from signed minutes.',
      'No verified update is available for this tracker yet.',
    ])
  })

  test('V3 tracker summaries and listMattersByTracker both enforce the >=65 priority floor', async () => {
    const t = setup()
    await t.mutation(internal.v3.public.setCutoverConfigInternal, {
      readerMode: 'v3',
      alertsMode: 'paused',
    })
    await insertTracker(t, {
      slug: 'routine-only-tracker',
      title: 'Routine tracker',
      summaryPlainEnglish: 'Stale V2 summary.',
      featuredRank: 1,
    })
    await insertTracker(t, {
      slug: 'qualifying-tracker',
      title: 'Qualifying tracker',
      summaryPlainEnglish: 'Stale V2 summary.',
      featuredRank: 2,
    })
    await insertMatter(t, {
      matterKey: 'ebr:low-score-tracker-item',
      slug: 'low-score-tracker-item',
      title: 'Low-score routine item',
      plainSummary: 'Should never supply tracker summary.',
      latestEventDay: '2026-12-18',
      priorityScore: 55,
      trackerSlugs: ['routine-only-tracker'],
    })
    await insertMatter(t, {
      matterKey: 'ebr:qualifying-tracker-item',
      slug: 'qualifying-tracker-item',
      title: 'Qualifying drainage bond',
      plainSummary: 'Qualifying V3 summary.',
      latestEventDay: '2026-12-18',
      priorityScore: 82,
      trackerSlugs: ['qualifying-tracker'],
    })

    const listed = await t.query(api.v3.public.listMattersByTracker, {
      trackerSlug: 'routine-only-tracker',
    })
    expect(listed).toEqual([])

    const bySlug = await t.query(api.trackers.bySlug, {
      slug: 'routine-only-tracker',
    })
    expect(bySlug?.summaryPlainEnglish).toBe(
      'No verified update is available for this tracker yet.',
    )

    const featured = await t.query(api.trackers.featured, {})
    expect(featured.map((item) => item.slug)).toEqual(['qualifying-tracker'])
    expect(featured[0].summaryPlainEnglish).toBe('Qualifying V3 summary.')
  })
})
