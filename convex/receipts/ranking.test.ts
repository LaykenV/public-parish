import { describe, expect, test } from 'vitest'

import type { JurisdictionSlug, ReceiptStatus } from '../validators'
import {
  feedRankScore,
  interleaveByPlace,
  isSameStory,
  rankAndDedupeReceipts,
} from './ranking'
import type { RankableReceipt } from './ranking'

const TODAY = '2026-12-16'

function makeReceipt(
  overrides: Partial<RankableReceipt> & { _id: string; headline: string },
): RankableReceipt {
  return {
    sourceId: 'src-1',
    jurisdictionSlug: 'rapides-parish',
    status: 'approved',
    nextDeadline: {},
    moneyImpact: { summary: '' },
    citizenHeatScore: 60,
    citations: [{ quote: 'q', url: 'https://example.gov/doc.pdf' }],
    publishedAt: Date.parse('2026-10-15T12:00:00Z'),
    ...overrides,
  }
}

describe('isSameStory', () => {
  test('matches an agenda and final approval for the same project', () => {
    const agenda = makeReceipt({
      _id: 'r1',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-10-12' },
      moneyImpact: { amountUsd: 730_225, summary: '$730,225 base bid.' },
      headline:
        '$730,225 Sunkhill and Lena-Flatwoods road contract on October 12 Rapides agenda',
    })
    const approved = makeReceipt({
      _id: 'r2',
      status: 'approved',
      moneyImpact: { amountUsd: 730_225, summary: '$730,225 base bid.' },
      headline:
        '$730,225 contract awarded for Sunkhills and Lena-Flatwoods roads',
    })
    expect(isSameStory(approved, agenda)).toBe(true)
  })

  test('matches repeated deferred agendas for the same matter', () => {
    const dec1 = makeReceipt({
      _id: 'r1',
      jurisdictionSlug: 'orleans-parish',
      sourceId: 'nola',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-01' },
      headline:
        'Council could vote Dec. 1 on citywide data center zoning rules',
    })
    const dec17 = makeReceipt({
      _id: 'r2',
      jurisdictionSlug: 'orleans-parish',
      sourceId: 'nola',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-17' },
      headline: 'Citywide data center zoning rules deferred to December 17',
    })
    expect(isSameStory(dec17, dec1)).toBe(true)
  })

  test('matches overlapping adopted annual budget PDFs from the same body', () => {
    const byFund = makeReceipt({
      _id: 'r1',
      jurisdictionSlug: 'lafayette-parish',
      sourceId: 'lafayette-council',
      status: 'approved',
      moneyImpact: {
        summary: 'Lafayette adopted a budget of approximately $845 million.',
        items: [{ amount: '$11M', label: 'Parks', citationIndex: 0 }],
      },
      headline:
        'Lafayette adopts FY 2026-2027 budget with 3% raises and $11M for parks',
    })
    const summary = makeReceipt({
      _id: 'r2',
      jurisdictionSlug: 'lafayette-parish',
      sourceId: 'lafayette-council',
      status: 'approved',
      moneyImpact: {
        summary: 'Lafayette adopted an $845 million FY 2026-2027 budget.',
      },
      headline:
        'Lafayette Consolidated Government adopts approximately $845 million budget with 3% pay raise',
    })
    expect(isSameStory(byFund, summary)).toBe(true)
  })

  test('never merges distinct companies, schools, or contracts', () => {
    const swepco = makeReceipt({
      _id: 'u1',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      headline:
        'Louisiana utility regulators approve interim rate increase for SWEPCO',
    })
    const utilitiesInc = makeReceipt({
      _id: 'u2',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      headline:
        'LPSC approves interim rate increase for Utilities, Inc. of Louisiana',
    })
    expect(isSameStory(swepco, utilitiesInc)).toBe(false)

    const loranger = makeReceipt({
      _id: 's1',
      jurisdictionSlug: 'tangipahoa-parish',
      sourceId: 'tangi-school',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-08' },
      moneyImpact: { amountUsd: 15_400_000, summary: '' },
      headline:
        'School board could approve $15.4M Loranger High classroom addition Dec. 8',
    })
    const ponchatoula = makeReceipt({
      _id: 's2',
      jurisdictionSlug: 'tangipahoa-parish',
      sourceId: 'tangi-school',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-08' },
      moneyImpact: { amountUsd: 15_030_000, summary: '' },
      headline:
        'School board could approve $15.03M Ponchatoula High addition Dec. 8',
    })
    expect(isSameStory(loranger, ponchatoula)).toBe(false)

    const lawFirm = makeReceipt({
      _id: 'c1',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      moneyImpact: { amountUsd: 174_000, summary: '' },
      headline:
        'LPSC hires law firm for up to $174,000 in Entergy River Bend rate case',
    })
    const consultant = makeReceipt({
      _id: 'c2',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      moneyImpact: { amountUsd: 89_500, summary: '' },
      headline:
        'LPSC hires consultant for up to $89,500 in Entergy River Bend rate-base case',
    })
    expect(isSameStory(lawFirm, consultant)).toBe(false)

    const cottonwoodConsultant = makeReceipt({
      _id: 'ct1',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      status: 'approved',
      moneyImpact: { amountUsd: 80_000, summary: '' },
      headline:
        "LPSC approves up to $80,000 for consultant on Entergy's Cottonwood plant purchase",
    })
    const cottonwoodSettlement = makeReceipt({
      _id: 'ct2',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-16' },
      headline:
        'LPSC could vote on Entergy Louisiana settlement to buy Cottonwood power plant',
    })
    expect(isSameStory(cottonwoodConsultant, cottonwoodSettlement)).toBe(false)

    const francine = makeReceipt({
      _id: 'f1',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      status: 'approved',
      headline:
        'LPSC approves Entergy Louisiana settlement on Hurricane Francine rate recovery',
    })
    const entergyRate = makeReceipt({
      _id: 'f2',
      jurisdictionSlug: 'louisiana',
      sourceId: 'lpsc',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-11-18' },
      headline:
        'Entergy Louisiana rate increase settlement on November 18 agenda',
    })
    expect(isSameStory(francine, entergyRate)).toBe(false)
  })

  test('never merges separate bodies inside the same parish', () => {
    const cityBudget = makeReceipt({
      _id: 'b1',
      jurisdictionSlug: 'bossier-parish',
      sourceId: 'bossier-city',
      status: 'proposed',
      headline: 'Bossier City Council introduces 2027 budget',
    })
    const juryBudget = makeReceipt({
      _id: 'b2',
      jurisdictionSlug: 'bossier-parish',
      sourceId: 'bossier-police-jury',
      status: 'upcoming_vote',
      headline: 'Bossier Parish Police Jury could adopt 2027 budget Dec. 2',
    })
    expect(isSameStory(cityBudget, juryBudget)).toBe(false)
  })

  test('rejects conflicting years, budget types, districts, routes, amendments, and outcomes', () => {
    // Conflicting fiscal years
    expect(
      isSameStory(
        makeReceipt({
          _id: 'fy26',
          headline: 'Council adopts FY 2026 operating budget',
        }),
        makeReceipt({
          _id: 'fy27',
          headline: 'Council adopts FY 2027 operating budget',
        }),
      ),
    ).toBe(false)

    // Conflicting calendar years on recurring millage votes
    expect(
      isSameStory(
        makeReceipt({
          _id: 'm26',
          status: 'upcoming_vote',
          headline: 'Council could vote on 2026 millage rates',
        }),
        makeReceipt({
          _id: 'm27',
          status: 'upcoming_vote',
          headline: 'Council could vote on 2027 millage rates',
        }),
      ),
    ).toBe(false)

    // Separate operating vs capital budgets for the same year
    expect(
      isSameStory(
        makeReceipt({
          _id: 'op27',
          moneyImpact: { amountUsd: 50_000_000, summary: '2027 operating.' },
          headline: 'Council adopts $50 million operating budget for 2027',
        }),
        makeReceipt({
          _id: 'cap27',
          moneyImpact: { amountUsd: 6_000_000, summary: '2027 capital.' },
          headline: 'Council adopts $6 million capital budget for 2027',
        }),
      ),
    ).toBe(false)

    // Amended budget stays distinct from original adoption, and undated budget does not merge
    expect(
      isSameStory(
        makeReceipt({
          _id: 'b-orig',
          headline: 'Council adopts 2026 budget',
          moneyImpact: { summary: '2026 budget.' },
        }),
        makeReceipt({
          _id: 'b-amended',
          headline: 'Council adopts amended 2026 budget',
          moneyImpact: { summary: 'Amended 2026 budget.' },
        }),
      ),
    ).toBe(false)
    expect(
      isSameStory(
        makeReceipt({
          _id: 'b-2026',
          headline: 'Council adopts 2026 budget',
          moneyImpact: { summary: '2026 budget.' },
        }),
        makeReceipt({
          _id: 'b-undated',
          headline: 'Council adopts budget',
          moneyImpact: { summary: 'Budget adopted.' },
        }),
      ),
    ).toBe(false)

    // Distinct districts and highway numbers
    expect(
      isSameStory(
        makeReceipt({
          _id: 'd1',
          headline: 'Council approves water rate increase in District 1',
        }),
        makeReceipt({
          _id: 'd2',
          headline: 'Council approves water rate increase in District 2',
        }),
      ),
    ).toBe(false)
    expect(
      isSameStory(
        makeReceipt({
          _id: 'hwy1',
          headline: 'Council approves Highway 1 South water project bid',
        }),
        makeReceipt({
          _id: 'hwy2',
          headline: 'Council approves Highway 2 South water project bid',
        }),
      ),
    ).toBe(false)

    // Opposing outcomes (approved vs denied) never collapse
    expect(
      isSameStory(
        makeReceipt({
          _id: 'ok',
          status: 'approved',
          moneyImpact: { amountUsd: 1_000_000, summary: '' },
          headline: 'Council approves $1 million Main Street road work',
          publishedAt: 100,
        }),
        makeReceipt({
          _id: 'no',
          status: 'denied',
          moneyImpact: { amountUsd: 1_000_000, summary: '' },
          headline: 'Council denies $1 million Main Street road work',
          publishedAt: 200,
        }),
      ),
    ).toBe(false)

    // Distant dates (>120 days) on recurring items without a large shared contract
    expect(
      isSameStory(
        makeReceipt({
          _id: 'q1',
          status: 'approved',
          nextDeadline: { date: '2026-01-15' },
          headline: 'LPSC approves monthly fuel adjustment filing',
        }),
        makeReceipt({
          _id: 'q3',
          status: 'approved',
          nextDeadline: { date: '2026-08-15' },
          headline: 'LPSC approves monthly fuel adjustment filing',
        }),
      ),
    ).toBe(false)

    // Adjacent fiscal years, amendments, #, LA-1/LA-2, percentages, compass directions, and separate body budgets
    const distinctPairs: Array<
      [string, string, Partial<RankableReceipt>?, Partial<RankableReceipt>?]
    > = [
      ['FY 2025-2026 budget', 'FY 2026-2027 budget'],
      ['2026 operating budget', '2026 operating budget amendment'],
      ['2026 operating budget', '2026 operating budget amendments'],
      ['District #1 water rate increase', 'District #2 water rate increase'],
      ['LA-1 South water project', 'LA-2 South water project'],
      ['5% water rate increase', '8% water rate increase'],
      ['5 mills property tax renewal', '8 mills property tax renewal'],
      ['East Main Street drainage work', 'West Main Street drainage work'],
      [
        'Council adopts $845 million 2026 parish budget',
        'Council adopts $12 million 2026 library budget',
        {
          moneyImpact: {
            amountUsd: 845_000_000,
            summary: '2026 parish budget.',
          },
        },
        {
          moneyImpact: {
            amountUsd: 12_000_000,
            summary: '2026 library budget.',
          },
        },
      ],
      [
        'Council adopts $845 million annual 2026 parish budget',
        'Council adopts $12 million annual 2026 library budget',
        {
          moneyImpact: {
            amountUsd: 845_000_000,
            summary: '2026 parish budget.',
          },
        },
        {
          moneyImpact: {
            amountUsd: 12_000_000,
            summary: '2026 library budget.',
          },
        },
      ],
      [
        'Council adopts $845 million annual 2026 parish budget',
        'Council adopts annual 2026 library budget',
        {
          moneyImpact: {
            amountUsd: 845_000_000,
            summary: '2026 parish budget.',
          },
        },
        {
          moneyImpact: {
            summary: 'About $12 million for 2026 library budget.',
          },
        },
      ],
      [
        'Lafayette adopts FY 2026 budget',
        'Lafayette adopts FY 2026 operating budget',
        {
          moneyImpact: {
            amountUsd: 845_000_000,
            summary: 'FY 2026 budget.',
          },
        },
        {
          moneyImpact: {
            amountUsd: 500_000_000,
            summary: 'FY 2026 operating budget.',
          },
        },
      ],
      [
        'Council adopts $845 million 2026 parish budget',
        'Council adopts $12 million 2026 capital budget',
        {
          moneyImpact: {
            amountUsd: 845_000_000,
            summary: '2026 parish budget.',
          },
        },
        {
          moneyImpact: {
            amountUsd: 12_000_000,
            summary: '2026 capital budget.',
          },
        },
      ],
    ]
    for (const [h1, h2, o1, o2] of distinctPairs) {
      const a = makeReceipt({ _id: 'a', headline: h1, ...o1 })
      const b = makeReceipt({ _id: 'b', headline: h2, ...o2 })
      expect(isSameStory(a, b), `${h1} vs ${h2}`).toBe(false)
      expect(isSameStory(b, a), `${h2} vs ${h1}`).toBe(false)
    }

    // 120-day exemption must be symmetric and check the matched amount itself
    const smallSharedA = makeReceipt({
      _id: 'sym-a',
      nextDeadline: { date: '2026-01-10' },
      moneyImpact: { amountUsd: 50, summary: '$50 surcharge.' },
      headline: '$50 monthly surcharge for $1 million sewer bond project',
    })
    const smallSharedB = makeReceipt({
      _id: 'sym-b',
      nextDeadline: { date: '2026-09-10' },
      moneyImpact: { amountUsd: 50, summary: '$50 surcharge.' },
      headline: '$50 monthly surcharge for sewer bond project',
    })
    expect(isSameStory(smallSharedA, smallSharedB)).toBe(false)
    expect(isSameStory(smallSharedB, smallSharedA)).toBe(false)
  })
})

describe('rankAndDedupeReceipts', () => {
  test('prefers approved outcomes over higher-heat stale agendas', () => {
    const agenda = makeReceipt({
      _id: 'agenda',
      jurisdictionSlug: 'bossier-parish',
      sourceId: 'bossier-school',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-10' },
      citizenHeatScore: 75,
      moneyImpact: { amountUsd: 17_970_000, summary: '' },
      headline:
        'Bossier School Board could award $17.97M JMAC Center bid Dec. 10',
    })
    const approved = makeReceipt({
      _id: 'approved',
      jurisdictionSlug: 'bossier-parish',
      sourceId: 'bossier-school',
      status: 'approved',
      citizenHeatScore: 74,
      moneyImpact: { amountUsd: 17_970_000, summary: '' },
      headline:
        'Bossier School Board approves $17.97M JMAC Center for Excellence contract',
    })
    const ranked = rankAndDedupeReceipts([agenda, approved], {
      today: TODAY,
      diversifyPlaces: false,
    })
    expect(ranked.map((r) => r._id)).toEqual(['approved'])
  })

  test('keeps the latest agenda date when a matter is deferred across meetings', () => {
    const older = makeReceipt({
      _id: 'oct',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-11-17' },
      citizenHeatScore: 49,
      headline:
        'Alexandria council could vote Nov. 17 on Highway 1 South water project bid',
    })
    const newer = makeReceipt({
      _id: 'dec',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-15' },
      citizenHeatScore: 49,
      headline:
        'Alexandria council could approve Highway 1 South water project bid on Dec. 15',
    })
    const ranked = rankAndDedupeReceipts([older, newer], {
      today: TODAY,
      diversifyPlaces: false,
    })
    expect(ranked.map((r) => r._id)).toEqual(['dec'])
  })

  test('boosts upcoming votes and final decisions above stale past-date agendas', () => {
    const stale = makeReceipt({
      _id: 'stale',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-10-12' },
      citizenHeatScore: 72,
      headline: 'Old road project on October 12 agenda',
    })
    const upcoming = makeReceipt({
      _id: 'upcoming',
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-20' },
      citizenHeatScore: 68,
      headline: 'Upcoming drainage millage vote Dec. 20',
    })
    const approved = makeReceipt({
      _id: 'approved',
      status: 'approved',
      citizenHeatScore: 68,
      headline: 'Approved $3M bridge contract',
    })
    expect(feedRankScore(upcoming, TODAY)).toBeGreaterThan(
      feedRankScore(approved, TODAY),
    )
    expect(feedRankScore(approved, TODAY)).toBeGreaterThan(
      feedRankScore(stale, TODAY),
    )
  })

  test('representative ordering is transitive, order-independent, and never hides denials behind completions', () => {
    const olderApproved = makeReceipt({
      _id: 'z-approved',
      status: 'approved',
      citizenHeatScore: 80,
      moneyImpact: { amountUsd: 1_000_000, summary: '' },
      headline: 'Council approves $1 million Bayou Road bridge work',
      publishedAt: Date.parse('2026-10-01T12:00:00Z'),
    })
    const newerApproved = makeReceipt({
      _id: 'm-approved',
      status: 'approved',
      citizenHeatScore: 70,
      moneyImpact: { amountUsd: 1_000_000, summary: '' },
      headline: 'Council approves $1 million Bayou Road bridge work',
      publishedAt: Date.parse('2026-11-01T12:00:00Z'),
    })
    const newerCompleted = makeReceipt({
      _id: 'a-completed',
      status: 'completed',
      citizenHeatScore: 65,
      moneyImpact: { amountUsd: 1_000_000, summary: '' },
      headline: 'Council completes $1 million Bayou Road bridge work',
      publishedAt: Date.parse('2026-10-15T12:00:00Z'),
    })
    const denied = makeReceipt({
      _id: 'd-denied',
      status: 'denied',
      citizenHeatScore: 75,
      moneyImpact: { amountUsd: 1_000_000, summary: '' },
      headline: 'Council denies $1 million Bayou Road bridge work',
      publishedAt: Date.parse('2026-11-15T12:00:00Z'),
    })

    // All 3 permutations of [olderApproved, newerApproved, newerCompleted] yield the same winner
    const orders = [
      [olderApproved, newerApproved, newerCompleted],
      [newerApproved, newerCompleted, olderApproved],
      [newerCompleted, olderApproved, newerApproved],
    ]
    for (const order of orders) {
      expect(
        rankAndDedupeReceipts(order, {
          today: TODAY,
          diversifyPlaces: false,
        }).map((r) => r._id),
      ).toEqual(['a-completed'])
    }

    // Approval + denial + completion preserves the denial alongside completion
    const withDenial = rankAndDedupeReceipts(
      [olderApproved, denied, newerCompleted],
      { today: TODAY, diversifyPlaces: false },
    ).map((r) => r._id)
    expect(withDenial).toContain('a-completed')
    expect(withDenial).toContain('d-denied')
    expect(withDenial).toHaveLength(2)

    const tieA = makeReceipt({
      _id: 'id-a',
      headline:
        'EBR School Board approves $100,000 ACT instruction contract for Broadmoor High',
    })
    const tieB = makeReceipt({
      _id: 'id-b',
      headline:
        'EBR School Board approves $100,000 ACT instruction contract for Broadmoor High',
    })
    const forward = rankAndDedupeReceipts([tieA, tieB], {
      today: TODAY,
      diversifyPlaces: false,
    })
    const reversed = rankAndDedupeReceipts([tieB, tieA], {
      today: TODAY,
      diversifyPlaces: false,
    })
    expect(forward.map((r) => r._id)).toEqual(reversed.map((r) => r._id))
  })

  test('does not let a low-score unseen parish jump far ahead of high-score receipts', () => {
    const input = [
      makeReceipt({
        _id: 'st-1',
        sourceId: 's1',
        jurisdictionSlug: 'louisiana',
        citizenHeatScore: 95,
        headline: 'State story one',
      }),
      makeReceipt({
        _id: 'orleans-1',
        sourceId: 's2',
        jurisdictionSlug: 'orleans-parish',
        citizenHeatScore: 90,
        headline: 'Orleans major tax vote',
      }),
      makeReceipt({
        _id: 'st-2',
        sourceId: 's3',
        jurisdictionSlug: 'louisiana',
        citizenHeatScore: 88,
        headline: 'State story two',
      }),
      makeReceipt({
        _id: 'rapides-1',
        sourceId: 's4',
        jurisdictionSlug: 'rapides-parish',
        citizenHeatScore: 85,
        headline: 'Rapides major road vote',
      }),
      makeReceipt({
        _id: 'lafayette-1',
        sourceId: 's5',
        jurisdictionSlug: 'lafayette-parish',
        citizenHeatScore: 84,
        headline: 'Lafayette major budget vote',
      }),
      makeReceipt({
        _id: 'bossier-1',
        sourceId: 's6',
        jurisdictionSlug: 'bossier-parish',
        citizenHeatScore: 82,
        headline: 'Bossier major school contract',
      }),
      makeReceipt({
        _id: 'orleans-2',
        sourceId: 's7',
        jurisdictionSlug: 'orleans-parish',
        citizenHeatScore: 80,
        headline: 'Orleans second major utility vote',
      }),
      makeReceipt({
        _id: 'vermilion-low',
        sourceId: 's8',
        jurisdictionSlug: 'vermilion-parish',
        citizenHeatScore: 10,
        headline: 'Vermilion routine surplus chair auction',
      }),
    ]

    const ordered = interleaveByPlace(input, (r) => r.citizenHeatScore)
    // On page 2 (index 6), Orleans score 80 should beat Vermilion score 10
    // because 80 - 10 > 25.
    expect(ordered.indexOf(input[6])).toBeLessThan(ordered.indexOf(input[7]))
  })

  test('balances statewide and parish receipts on the unfiltered homepage', () => {
    const make = (
      id: string,
      jurisdictionSlug: JurisdictionSlug,
      heat: number,
      status: ReceiptStatus = 'approved',
    ) =>
      makeReceipt({
        _id: id,
        sourceId: `src-${id}`,
        jurisdictionSlug,
        citizenHeatScore: heat,
        status,
        headline: `Unique story ${id} for ${jurisdictionSlug}`,
      })

    const input = [
      make('st-1', 'louisiana', 98),
      make('st-2', 'louisiana', 95),
      make('st-3', 'louisiana', 92),
      make('st-4', 'louisiana', 90),
      make('orleans-1', 'orleans-parish', 85),
      make('rapides-1', 'rapides-parish', 82),
      make('lafayette-1', 'lafayette-parish', 76),
      make('bossier-1', 'bossier-parish', 74),
      make('bossier-2', 'bossier-parish', 73),
      make('calcasieu-1', 'calcasieu-parish', 72),
    ]

    const firstPage = interleaveByPlace(input).slice(0, 6)
    const statewideCount = firstPage.filter(
      (r) => r.jurisdictionSlug === 'louisiana',
    ).length
    const distinctPlaces = new Set(firstPage.map((r) => r.jurisdictionSlug))

    expect(statewideCount).toBe(2)
    expect(distinctPlaces.size).toBe(5)
    for (let i = 1; i < firstPage.length; i += 1) {
      expect(firstPage[i].jurisdictionSlug).not.toBe(
        firstPage[i - 1].jurisdictionSlug,
      )
    }
  })
})
