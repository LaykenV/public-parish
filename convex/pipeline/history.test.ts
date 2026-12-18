import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { cleanDraft } from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import type { ReceiptStatus } from '../validators'
import { chicagoDay } from './followups'
import { matchesReceiptEvidence, recordVerifiedHistory } from './history'
import type { VerifiedHistoryInput } from './history'
import { deriveEvent } from './matterEvidence'
import { seedTestSource } from './testHelpers.fixture'
import { getGeneration } from './work'

const generation = 'pilot'
const verifiedAt = Date.parse('2026-12-17T17:00:00Z')
const paginationOpts = { cursor: null, numItems: 30 }
const {
  historyViews: views,
  historyReview: review,
  historyLegacy: legacy,
  followups,
} = internal.pipeline
const audit = {
  generation,
  reviewer: 'fixture-reader',
  reason: 'Checked the cited record.',
}
const harness = () => convexTest(schema, modules)
type Harness = ReturnType<typeof harness>

function item(
  key: string,
  quotes: string[],
  status: ReceiptStatus,
  opts: Partial<VerifiedHistoryInput> & {
    deadline?: string
    headline?: string
    amount?: number
    page?: number
    pages?: number[]
  } = {},
): VerifiedHistoryInput {
  const { deadline, headline, amount, page, pages, ...input } = opts
  return {
    generation,
    verifiedAt,
    sourceSlug: 'example',
    jurisdictionSlug: 'orleans-parish',
    itemKey: key,
    versionKey: 'version-' + key,
    url: 'https://example.test/' + key,
    title: 'Record',
    meetingDate: '2026-12-16',
    recordKind: 'minutes',
    evidenceText: quotes
      .map((q, i) => {
        const loc = pages?.[i] ?? page ?? 1
        return (
          (i === 0 || loc !== (pages?.[i - 1] ?? page ?? 1)
            ? '[[Page ' + loc + ']]\n'
            : '') + q
        )
      })
      .join('\n'),
    receipt: cleanDraft({
      headline: headline ?? key,
      status,
      citations: quotes.map((quote) => ({ quote })),
      nextDeadline: { date: deadline ?? null, action: null },
      moneyImpact: { amountUsd: amount ?? null, summary: 'See record.' },
    }),
    ...input,
  }
}

const save = (t: Harness, input: VerifiedHistoryInput) =>
  t.run(async (ctx) => {
    if (!(await getGeneration(ctx, input.generation))) {
      await ctx.db.insert('pipelineGenerations', {
        generation: input.generation,
        state: 'running',
        mode: 'replay',
        sourceSlugs: [input.sourceSlug],
        startedAt: verifiedAt,
        updatedAt: verifiedAt,
        asOfDay: '2026-12-17',
        allowPaid: false,
        automatic: false,
        cursor: 0,
      })
    }
    return recordVerifiedHistory(ctx, input)
  })
async function details(t: Harness, matterKey: string) {
  const data = await t.query(views.matter, { generation, matterKey })
  if (!data) throw new Error('Missing question.')
  return data
}
async function proof(t: Harness, eventKey: string) {
  const row = await t.query(views.evidence, {
    generation,
    eventKey,
    paginationOpts,
  })
  return row.page[0]
}
const links = async (t: Harness, eventKey: string) =>
  (await t.query(views.links, { generation, eventKey, paginationOpts })).page
const due = (t: Harness, now: number) =>
  t.query(followups.due, { generation, now })
const byId = async (
  t: Harness,
  bodyKey: string,
  scheme: 'ordinance' | 'resolution' | 'motion' | 'docket' | 'summary' | 'zoning' | 'council',
  value: string,
  role?: 'primary' | 'reference',
) =>
  (
    await t.query(views.byIdentifier, {
      generation,
      bodyKey,
      scheme,
      value,
      role,
      paginationOpts,
    })
  ).page
const byName = async (
  t: Harness,
  relation: 'party' | 'place' | 'project',
  value: string,
) => (await t.query(views.byName, { generation, relation, value, paginationOpts })).page
const projectsOf = async (t: Harness, eventKey: string) =>
  (await t.query(views.projects, { generation, eventKey })).projects
const holdsOf = async (t: Harness) =>
  (await t.query(views.holds, { generation, paginationOpts })).page
const checksOf = async (
  t: Harness,
  followupId: Doc<'historyFollowups'>['_id'],
  gen = generation,
) => (await t.query(views.checks, { generation: gen, followupId, paginationOpts })).page
const derive = (...args: Parameters<typeof item>) => deriveEvent(item(...args))

const nolaUrl =
  'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M_City_Council_26-12-01_MINUTES.pdf'
const december = 'https://lpsc.louisiana.gov/docs/agenda/Dec_16_2026_Agenda.pdf'
const settlementQuote =
  'In re: Discussion and possible vote on Motion for Approval of Settlement pursuant to Order No. U-37882.'
const interveneQuote =
  'In re: Discussion and possible vote on late intervention filed by the Louisiana Landowners Coalition'
const lpsc = { sourceSlug: 'lpsc', jurisdictionSlug: 'louisiana' }
const exhibit = (number: 7 | 8) =>
  item(
    'ex-' + number,
    [
      'Ex. ' + number + ' U-37882 - Entergy Louisiana, LLC, ex parte.',
      number === 7 ? interveneQuote : settlementQuote,
    ],
    'upcoming_vote',
    {
      ...lpsc,
      recordKind: 'agenda',
      url: december,
      page: 2,
      deadline: '2026-12-16',
    },
  )

describe('one version and locator for every piece of evidence', () => {
  test('holds a changed, missing, repeated or context-only quote, including obsolete metadata', async () => {
    const quote = 'The council adopted the flood plan.'
    const record = item('council', [quote], 'approved')
    for (const evidenceText of [
      '[[Page 1]]\nThe council denied the flood plan.',
      quote,
      '[[Page 1]]\n' + quote + '\n[[Page 2]]\n' + quote,
      '[[Page 1]]\nThe council\n[[Page 2]]\nadopted the flood plan.',
    ])
      expect((await deriveEvent({ ...record, evidenceText })).hold).toBe(
        'missing_or_ambiguous_locator',
      )
    expect(
      (
        await deriveEvent({
          ...record,
          itemText: '[[Page 2]]\nA separate vote.',
        })
      ).hold,
    ).toBe('missing_or_ambiguous_locator')
    const citations = [{ quote, url: record.url, pageOrSection: 'Page 4' }]
    expect(
      (
        await deriveEvent({
          ...record,
          receipt: {
            ...cleanDraft({ nextDeadline: { date: null, action: null } }),
            citations,
          },
        })
      ).hold,
    ).toBe('missing_or_ambiguous_locator')
  })

  test('an agenda cannot establish an outcome, even when it quotes a prior adoption', async () => {
    const t = harness()
    const agenda = item(
      'old',
      ['An ordinance was adopted in 2018.'],
      'approved',
      { recordKind: 'agenda' },
    )
    const result = await save(t, agenda)
    expect(result.held).toBe(true)
    const data = await details(t, result.matterKey)
    expect(data.matter.hold).toBe('agenda_cannot_establish_result')
    expect(data.matter.currentEventKey).toBeUndefined()
    expect(data.followup).toBeNull()
    await expect(
      t.mutation(review.reviewEvent, {
        ...audit,
        action: 'release',
        evidenceId: (await proof(t, result.eventKey))._id,
        citationIndex: 0,
      }),
    ).rejects.toThrow(/Reprocess/)
  })

  test('NOLA-54 and NOLA-58 stay separate. Another account of the first vote adds proof, not an event', async () => {
    const t = harness()
    const opts = {
      sourceSlug: 'orleans-parish',
      url: nolaUrl,
      meetingDate: '2026-12-01',
    }
    const arts = item(
      'arts',
      [
        '54. CAL. NO. 35,665 - BY: COUNCILMEMBER WILLARD (BY REQUEST)',
        'Arts Council of New Orleans',
        'ACTION: ADOPTED YEAS: McCarron, Willard, Harris, Green Jr., Morrell - 5 NAYS: 0',
      ],
      'approved',
      { ...opts, page: 32 },
    )
    const auditDoc = item(
      'audit',
      [
        '58. MOTION - NO. M-26-500 - BY: COUNCILMEMBERS WILLARD AND HARRIS',
        'accounting and auditing services for fiscal year 2026',
        'ACTION: ADOPTED YEAS: Harris, Green Jr., McCarron, Morrell, Willard - 5 NAYS: 0',
      ],
      'approved',
      { ...opts, page: 34 },
    )
    const a = await save(t, arts)
    const b = await save(t, auditDoc)
    expect(a.matterKey).not.toBe(b.matterKey)
    for (const [result, page] of [
      [a, 32],
      [b, 34],
    ] as const) {
      expect(result.held).toBe(false)
      const data = await details(t, result.matterKey)
      expect(data.events[0]).toMatchObject({
        action: 'approved',
        tally: '5-0',
        occurredDate: '2026-12-01',
      })
      expect((await proof(t, result.eventKey)).citations[0].pageOrSection).toBe(
        'Page ' + page,
      )
    }
    const summary = item(
      'summary',
      ['CAL. NO. 35,665', 'The council adopted the Arts Council agreement.'],
      'approved',
      {
        ...opts,
        recordKind: 'other',
        url: 'https://example.test/summary',
      },
    )
    expect(await save(t, summary)).toEqual(a)
    expect(await save(t, arts)).toEqual(a)
    expect((await details(t, a.matterKey)).events).toHaveLength(1)
    expect(
      (
        await t.query(views.evidence, {
          generation,
          eventKey: a.eventKey,
          paginationOpts,
        })
      ).page,
    ).toHaveLength(2)
    expect(
      (await byId(t, 'orleans-parish', 'motion', 'm-26-500'))[0].eventKey,
    ).toBe(b.eventKey)
  })

  test('BOS-158 and BOS-160 preserve named votes, years and the distinction between action and reference', async () => {
    const t = harness()
    const opts = {
      sourceSlug: 'bossier-city',
      jurisdictionSlug: 'bossier-parish',
      meetingDate: '2026-12-01',
      url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-825',
    }
    const cameras = item(
      'cameras',
      [
        'ORDINANCE NO. 158 OF 2026',
        'was adopted on a motion by Mr. Joel Girouard',
        'AYES: Mr. Chris Smith, Mr. Cochran, Mr. Hammons, Mrs. Ross, Mr. Cliff Smith, and Mr. Girouard NAYS: None',
      ],
      'approved',
      { ...opts, pages: [2, 3, 3] },
    )
    const zoning = item(
      'zoning',
      [
        'ORDINANCE NO. 160 OF 2026',
        'AN ORDINANCE AMENDING ORDINANCE NO. 133 OF 2018',
        'was adopted on a motion by Mr. Chris Smith',
        'AYES: Mr. Chris Smith, Mr. Hammons, Mrs. Ross, Mr. Cliff Smith, and Mr. Girouard NAYS: Mr. Cochran',
      ],
      'approved',
      { ...opts, pages: [3, 3, 4, 4] },
    )
    const first = await save(t, cameras)
    const second = await save(t, zoning)
    expect((await details(t, first.matterKey)).events[0].tally).toBe('6-0')
    expect((await details(t, second.matterKey)).events[0].tally).toBe('5-1')
    expect(
      (await proof(t, second.eventKey)).citations.map((c) => c.pageOrSection),
    ).toEqual(['Page 3', 'Page 3', 'Page 4', 'Page 4'])
    expect(await links(t, second.eventKey)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: '160/2026',
          role: 'primary',
          state: 'verified',
        }),
        expect.objectContaining({
          value: '133/2018',
          role: 'reference',
          state: 'candidate',
        }),
      ]),
    )
    const reference = (await links(t, second.eventKey)).find(
      (l) => l.role === 'reference',
    )!
    await t.mutation(review.reviewLink, {
      ...audit,
      evidenceId: reference.evidenceId,
      citationIndex: reference.citationIndex,
      linkId: reference._id,
      action: 'confirm',
      role: 'reference',
    })
    expect(await byId(t, 'bossier-city', 'ordinance', '133/2018')).toHaveLength(0)
    expect(
      (await byId(t, 'bossier-city', 'ordinance', '133/2018', 'reference'))[0]
        .eventKey,
    ).toBe(second.eventKey)
    const earlier = item(
      'prior',
      ['ORDINANCE NO. 133 OF 2018', 'The ordinance was adopted.'],
      'approved',
      {
        ...opts,
        meetingDate: '2018-09-03',
      },
    )
    expect((await save(t, earlier)).matterKey).not.toBe(second.matterKey)
  })
})

describe('local proposals and committee recommendations', () => {
  test('St. Bernard council summaries stay separate from earlier planning recommendations and zoning references', async () => {
    const t = harness()
    const options = {
      sourceSlug: 'st-bernard-parish',
      jurisdictionSlug: 'st-bernard-parish',
      url: 'https://www.sbpg.net/AgendaCenter/ViewFile/Agenda/_12152026-548',
      meetingDate: '2026-12-15',
      recordKind: 'agenda' as const,
    }
    const keys = []
    for (const [ordinal, summary, recommendation, zoning] of [
      [7, 4393, 'DENIAL', 'Z-2026-010'],
      [8, 4394, 'APPROVAL', 'Z-2026-011'],
    ] as const) {
      const heading = ordinal + '. Summary No. ' + summary
      const prior =
        'Planning Commission recommended ' + recommendation + ' on 11/19/26'
      const request = 'AN ORDINANCE TO APPROVE DOCKET ' + zoning
      const itemText =
        '[[Page 1]]\n' +
        heading +
        '\n' +
        prior +
        '\nIntroduced by: Administration on 12/1/26\n' +
        request
      const row = item(
        'summary-' + summary,
        [prior, request],
        'upcoming_vote',
        { ...options, evidenceText: itemText, itemText },
      )
      const event = await save(t, row)
      expect(event.held).toBe(false)
      keys.push(event.matterKey)
      expect((await details(t, event.matterKey)).matter).toMatchObject({
        state: 'scheduled',
        scheduledDate: '2026-12-15',
      })
      expect(await links(t, event.eventKey)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            scheme: 'summary',
            role: 'primary',
            value: summary + '/2026',
          }),
          expect.objectContaining({
            scheme: 'zoning',
            role: 'reference',
            value: zoning,
          }),
        ]),
      )
      expect(
        (
          await deriveEvent({
            ...row,
            receipt: {
              ...row.receipt,
              status: recommendation === 'APPROVAL' ? 'approved' : 'denied',
            },
          })
        ).hold,
      ).toBe('agenda_cannot_establish_result')
    }
    expect(new Set(keys).size).toBe(2)
  })
  test('Gonzales identifies 4311 as the proposed ordinance and keeps the existing budget as a reference', async () => {
    const heading =
      '1. Adoption of Ordinance No. 4311: An Ordinance to amend the general fund operating budget of the City of'
    const budget =
      'Gonzales, Louisiana, for the fiscal year beginning June 1, 2026, and ending May 31, 2027, adopted by Ordinance No. 4304'
    const existing =
      'to appropriate funds for the increase in compensation of members of the City Council provided by'
    const crossReference =
      'Ordinance No. 4310; and to provide for related matters.'
    const row = item(
      'budget',
      [heading, budget, existing, crossReference],
      'upcoming_vote',
      {
        sourceSlug: 'ascension-gonzales',
        jurisdictionSlug: 'ascension-parish',
        meetingDate: '2026-12-14',
        recordKind: 'agenda',
        url: 'https://gonzalesla.com/wp-content/uploads/2026/12/2026-12-14-Public-Hearing-Regular-City-Council-Meeting-1.pdf',
      },
    )
    const event = await deriveEvent(row)
    expect(event.hold).toBeUndefined()
    expect(event.ids.map((id) => [id.value, id.primary])).toEqual([
      ['4311/2026', true],
      ['4304', false],
      ['4310', false],
    ])
    expect(event.action).toBe('scheduled')
  })
  test('Lafayette joint resolution language in an agenda attachment cannot establish separate council votes', async () => {
    const row = item(
      'joint',
      [
        'RESOLUTION NO. JR-022-2026',
        'SECTION 1: All of the aforedescribed “Whereas” clauses are adopted as part of this resolution.',
      ],
      'approved',
      {
        sourceSlug: 'lafayette-parish',
        bodyKey: 'lafayette-joint',
        jurisdictionSlug: 'lafayette-parish',
        url: 'https://apps.lafayettela.gov/obcouncil/api/Document/2607958/',
        recordKind: 'other',
        meetingDate: '2026-12-08',
        title:
          'Agenda Item No. A04 - JR-022-2026 for Council Meeting of 12/8/2026',
      },
    )
    expect((await deriveEvent(row)).hold).toBe('agenda_cannot_establish_result')
    const proposal = await deriveEvent({
      ...row,
      receipt: { ...row.receipt, status: 'upcoming_vote' },
    })
    expect(proposal.ids[0]).toMatchObject({
      scheme: 'council',
      primary: true,
      value: 'JR-022-2026',
    })
    expect(proposal.bodyKey).toBe('lafayette-joint')
    expect(proposal.scheduledDate).toBe('2026-12-08')
  })
  test('an approval in the Tangipahoa policy committee minutes does not establish school board adoption', async () => {
    const record = item(
      'minutes',
      [
        'a. Consider adoption of the Policy Committee Meeting minutes',
        'Items Approved:',
        'Adoption of new Cyberbullying and Electronic Harassment Policy "IKD".',
      ],
      'approved',
      {
        sourceSlug: 'tangipahoa-school-board',
        jurisdictionSlug: 'tangipahoa-parish',
        meetingDate: '2026-12-08',
        recordKind: 'agenda',
        url: 'https://tangischools.community.diligentoneplatform.com/document/30361',
      },
    )
    expect((await deriveEvent(record)).hold).toBe(
      'agenda_cannot_establish_result',
    )
    const proposal = await deriveEvent({
      ...record,
      receipt: { ...record.receipt, status: 'upcoming_vote' },
    })
    expect(proposal.action).toBe('scheduled')
    expect(proposal.scheduledDate).toBe('2026-12-08')
  })
})

describe('one docket, multiple questions', () => {
  test('a missing primary ID can use a unique printed heading, but headings cannot supply a disposition, amount, or party', async () => {
    const t = harness()
    const source = exhibit(8)
    const raw = source.evidenceText
    const quote = settlementQuote
    const entry = item('partial', [quote], 'upcoming_vote', {
      ...lpsc,
      recordKind: 'agenda',
      itemText: raw,
      evidenceText: raw,
      deadline: '2026-12-16',
    })
    const first = await save(t, entry)
    expect(first.held).toBe(false)
    const evidence = await proof(t, first.eventKey)
    const receipt = {
      status: 'upcoming_vote' as const,
      moneyImpact: { summary: 'See record.' },
      nextDeadline: { date: '2026-12-16' },
      citations: [evidence.citations[0]],
    }
    expect(matchesReceiptEvidence(evidence, receipt)).toBe(true)
    expect(
      matchesReceiptEvidence(
        {
          ...evidence,
          headingCitationIndex: undefined,
          citations: receipt.citations,
        },
        receipt,
      ),
    ).toBe(true)
    for (const modified of [
      { ...evidence, headingCitationIndex: undefined },
      { ...evidence, headingCitationIndex: 0 },
      {
        ...evidence,
        citations: [...evidence.citations, evidence.citations[1]],
      },
      { ...evidence, citations: [...evidence.citations].reverse() },
      {
        ...evidence,
        citations: [
          { ...evidence.citations[0], pageOrSection: 'Page 5' },
          evidence.citations[1],
        ],
      },
      {
        ...evidence,
        citations: [
          { ...evidence.citations[0], quote: 'different' },
          evidence.citations[1],
        ],
      },
      {
        ...evidence,
        citations: [
          evidence.citations[0],
          { ...evidence.citations[1], url: 'https://other.test/' },
        ],
      },
      { ...evidence, amountUsd: 5 },
      { ...evidence, deadlineDate: '2027-04-04' },
      { ...evidence, status: 'approved' as const },
    ])
      expect(matchesReceiptEvidence(modified, receipt)).toBe(false)
    expect(evidence.headingCitationIndex).toBe(1)
    expect(evidence.citations[1]).toMatchObject({
      quote: 'Ex. 8 U-37882 - Entergy Louisiana, LLC, ex parte.',
      pageOrSection: 'Page 2',
    })
    const candidates = await links(t, first.eventKey)
    expect(
      candidates.some((l) => l.role === 'primary' && l.value === 'U-37882'),
    ).toBe(true)
    expect(candidates.some((l) => l.relation === 'party')).toBe(false)
    expect(await save(t, source)).toEqual(first)
    const body = '[[Page 2]]\n' + quote
    const hidden = await deriveEvent({
      ...entry,
      itemText: body,
      evidenceText:
        '[[Page 1]]\nEx. 8 U-37882 - Entergy Louisiana, LLC, ex parte.\n\n' +
        body,
    })
    expect(hidden.headingCitationIndex).toBeUndefined()
    expect(hidden.ids.every((id) => !id.primary)).toBe(true)
    const repeated = raw + '\nEx. 9 U-37425 - another motion.'
    expect(
      (
        await deriveEvent({
          ...entry,
          itemText: repeated,
          evidenceText: repeated,
        })
      ).headingCitationIndex,
    ).toBeUndefined()
    const minutes =
      '[[Page 2]]\nResolution No. 2026-114 was approved by the board for $500,000.\nCounty line work.'
    const unsupported = item('hearing', ['County line work.'], 'approved', {
      amount: 500000,
      evidenceText: minutes,
      itemText: minutes,
    })
    const event = await deriveEvent(unsupported)
    expect(event.hold).toBe('result_needs_evidence')
    expect(event.amountUsd).toBeUndefined()
    const rawOrder = await deriveEvent(
      item(
        'order',
        [
          'the subject of Commission Order No. U-3 7425.4 The Company seeks a finding',
        ],
        'ongoing',
        lpsc,
      ),
    )
    expect(rawOrder.ids[0]).toMatchObject({
      value: 'U-37425',
      raw: 'U-3 7425',
      primary: false,
    })
  })

  test('the intervention petition, commission settlement motion, and separate party settlement notice stay distinct', async () => {
    const t = harness()
    const records = [
      [
        182859,
        'j8vUvHvSH4k%3D',
        1,
        'IN RE: APPLICATION OF ENTERGY DOCKET NO. U-37882',
        'PETITION FOR LATE INTERVENTION AND REQUEST FOR INCLUSION ON THE OFFICIAL SERVICE LIST OF THE LOUISIANA LANDOWNERS COALITION,',
      ],
      [
        182966,
        'GBuBtlijzCw%3D',
        2,
        'RESOURCES AND FOR OTHER ) DOCKET NO. U-37882',
        'MOTION FOR APPROVAL OF SETTLEMENT PURSUANT TO ORDER NO. U-37882',
      ],
      [
        183021,
        '23OR5qvGieA%3D',
        2,
        'AND TRANSMISSION RESOURCES ) DOCKET NO. U-37882',
        'On October 6, 2026, the Company and the Southern Renewable Energy Association (“SREA”) executed a letter agreement',
      ],
    ] as const
    const matters = new Set<string>()
    for (const [filing, file, page, caption, quote] of records) {
      const itemText =
        '[[Page ' +
        page +
        ']]\nLOUISIANA PUBLIC SERVICE COMMISSION\n' +
        caption +
        '\n' +
        quote
      const input = item('filing-' + filing, [quote], 'ongoing', {
        ...lpsc,
        sourceSlug: 'lpsc-u-37882',
        bodyKey: 'lpsc',
        meetingDate: undefined,
        recordKind: 'other',
        title: 'U-37882 Filing ' + filing,
        url:
          'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=' +
          file,
        itemText,
        evidenceText: itemText,
      })
      const event = await save(t, input)
      expect(event.held).toBe(false)
      matters.add(event.matterKey)
      const evidence = await proof(t, event.eventKey)
      expect(evidence.citations[1]).toMatchObject({
        quote: 'DOCKET NO. U-37882',
        pageOrSection: 'Page ' + page,
      })
      const status = await details(t, event.matterKey)
      expect(status.matter.state).toBe('ongoing')
      expect(status.followup?.expected).toBe('next_action')
      const claim = await deriveEvent({
        ...input,
        receipt: { ...input.receipt, status: 'approved' },
      })
      expect(claim.hold).toBe('filing_cannot_establish_vote')
    }
    expect(matters.size).toBe(3)
    expect(await byId(t, 'lpsc', 'docket', 'U-37882')).toHaveLength(3)
  })

  test('the earlier order has its own signature date and does not supply a new vote or a computed effective date', async () => {
    const order = item(
      'early-order',
      [
        'transmission to support Meta’s data center in Holly Ridge, Louisiana',
        'The motion passed 4:1.',
        'THEREFORE, IT IS ORDERED: 1. That the Commission accepts the Final Stipulated Settlement Term Sheet',
        'This Order is effective immediately.',
        'BY ORDER OF THE COMMISSION BATON ROUGE, LOUISIANA August 29, 2025',
      ],
      'approved',
      {
        ...lpsc,
        sourceSlug: 'lpsc-u-37425',
        bodyKey: 'lpsc',
        meetingDate: undefined,
        recordKind: 'order',
        title: 'U-37425 Order 176967',
        pages: [7, 8, 8, 8, 8],
        url: 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=nDWn%2Fjuc2%2BA%3D',
      },
    )
    const itemText =
      '[[Page 2]]\nOrder No. U-37425\nPage 2\n\n' + order.evidenceText
    const signed = {
      ...order,
      evidenceText: '[[Page 1]]\nOrder No. U-37425\n\n' + itemText,
      itemText,
    }
    const event = await deriveEvent(signed)
    expect(event.hold).toBeUndefined()
    expect(event.action).toBe('order')
    expect(event.orderDecision).toBe('approved')
    expect(event.occurredDate).toBe('2025-08-29')
    expect(event.tally).toBeUndefined()
    expect(event.effectiveDate).toBeUndefined()
    expect(event.ids[0]).toMatchObject({ primary: true, value: 'U-37425' })
    expect(event.citations.at(-1)?.pageOrSection).toBe('Page 2')
    expect(
      (await deriveEvent({ ...signed, title: 'U-37882 Order 100000' })).ids,
    ).toEqual([])
    const t = harness()
    const saved = await save(t, signed)
    const id = (await links(t, saved.eventKey)).find(
      (l) => l.role === 'primary',
    )!
    const party = {
      ...audit,
      evidenceId: id.evidenceId,
      citationIndex: 0,
      role: 'party' as const,
      relation: 'party' as const,
      raw: 'Meta',
    }
    const partyId = await t.mutation(review.citeName, party)
    expect(await t.mutation(review.citeName, party)).toBe(partyId)
    const project = await t.mutation(review.connectProject, {
      ...audit,
      evidenceId: id.evidenceId,
      citationIndex: 0,
      partyId,
      identifierId: id._id,
      trackerSlug: 'meta-richland-parish-data-center',
    })
    expect((await projectsOf(t, saved.eventKey))[0]._id).toBe(project)
    const current = await save(t, exhibit(8))
    expect(await projectsOf(t, current.eventKey)).toEqual([])
  })

  test('only an explicitly reviewed filing can supply a project to four separate matters', async () => {
    const t = harness()
    const subpoena = item(
      'subpoena',
      [
        'Ex. 20 U-37882 - Entergy Louisiana, LLC, ex parte.',
        'the Commission voted to reverse the Tribunal’s ruling and vacate the subpoena',
        'The motion passed 3:1.',
      ],
      'approved',
      {
        ...lpsc,
        meetingDate: '2026-08-12',
        page: 6,
        url: 'https://lpsc.louisiana.gov/docs/minutes/August_12_2026_Minutes.pdf',
      },
    )
    const counsel = item(
      'counsel',
      [
        'Ex. 13 U-37882 - Entergy Louisiana, LLC, ex parte.',
        'the Commission voted to retain Fishman Haygood for $970,000 in fees and $28,000 in expenses for a total not to exceed budget of $998,000.',
      ],
      'approved',
      {
        ...lpsc,
        url: 'https://lpsc.louisiana.gov/docs/minutes/April_15_2026_Minutes.pdf',
        meetingDate: '2026-04-15',
        page: 5,
        amount: 998000,
      },
    )
    const actions = []
    for (const doc of [subpoena, counsel, exhibit(7), exhibit(8)])
      actions.push(await save(t, doc))
    expect(new Set(actions.map((a) => a.matterKey)).size).toBe(4)
    expect(actions.every((a) => !a.held)).toBe(true)
    expect((await details(t, actions[0].matterKey)).events[0].tally).toBe('3-1')
    for (const event of actions.slice(2)) {
      const data = await details(t, event.matterKey)
      expect(data.events[0].tally).toBeUndefined()
      expect(data.matter.state).toBe('scheduled')
      expect(data.followup?.expected).toBe('result')
    }
    expect(await byId(t, 'lpsc', 'docket', 'u‑37882')).toHaveLength(4)
    expect(await projectsOf(t, actions[3].eventKey)).toHaveLength(0)
    // Actual first-page passages from LPSC filing 182562. Review is
    // simulated. Docket headers, named parties and place links are distinct.
    const filing = item(
      'filing',
      [
        'DOCKET NUMBER U-37882',
        'a subsidiary of Meta Platforms, Inc (“Meta”). The data center will be located in Richland Parish, Louisiana',
        'the subject of Commission Order No. U-37425.4 The Company seeks a finding',
        'three of which are proposed to be located near the existing Big Cajun site in Pointe Coupee Parish, Louisiana.',
      ],
      'ongoing',
      {
        ...lpsc,
        sourceSlug: 'lpsc-u-37882',
        bodyKey: 'lpsc',
        recordKind: 'other',
        meetingDate: undefined,
        url: 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=j0BgSEfQQco%3D',
      },
    )
    const filed = await save(t, filing)
    const candidates = await links(t, filed.eventKey)
    const docket = candidates.find((c) => c.value === 'U-37882')!
    const party = candidates.find((c) => c.relation === 'party')!
    const place = candidates.find((c) => c.relation === 'place')!
    expect(place).toMatchObject({
      value: 'richland-parish',
      state: 'candidate',
    })
    expect(candidates.find((c) => c.value === 'U-37425')?.role).toBe(
      'reference',
    )
    const actor = {
      ...audit,
      evidenceId: party.evidenceId,
      citationIndex: party.citationIndex,
    }
    const project = {
      ...actor,
      identifierId: docket._id,
      partyId: party._id,
      trackerSlug: 'meta-richland-parish-data-center',
    }
    await expect(t.mutation(review.connectProject, project)).rejects.toThrow(
      /Confirm/,
    )
    await t.mutation(review.reviewLink, {
      ...actor,
      linkId: party._id,
      action: 'confirm',
      role: 'party',
    })
    await t.mutation(review.reviewLink, {
      ...actor,
      linkId: place._id,
      action: 'confirm',
      role: 'site',
    })
    const plant = candidates.find((c) => c.value === 'pointe-coupee-parish')!
    expect(plant.state).toBe('candidate')
    await expect(
      t.mutation(review.reviewLink, {
        ...actor,
        linkId: plant._id,
        action: 'confirm',
        role: 'site',
      }),
    ).rejects.toThrow('citation')
    await t.mutation(review.reviewLink, {
      ...actor,
      citationIndex: plant.citationIndex,
      linkId: plant._id,
      action: 'confirm',
      role: 'site',
    })
    const projectId = await t.mutation(review.connectProject, project)
    const placements = await byName(t, 'place', 'richland-parish')
    expect(placements.map((p) => p.eventKey)).toEqual([filed.eventKey])
    const additional = await byName(t, 'place', 'pointe-coupee-parish')
    expect(additional[0].citationIndex).not.toBe(placements[0].citationIndex)
    const anchors = () => byName(t, 'project', project.trackerSlug)
    expect((await anchors()).map((p) => p._id)).toEqual([projectId])
    expect(await t.mutation(review.connectProject, project)).toBe(projectId)
    for (const event of actions) {
      expect((await projectsOf(t, event.eventKey)).map((p) => p.value)).toEqual([
        project.trackerSlug,
      ])
    }
    const old = await save(
      t,
      item(
        'old',
        ['U-37425 - Entergy Louisiana, LLC, ex parte.'],
        'ongoing',
        lpsc,
      ),
    )
    expect(await projectsOf(t, old.eventKey)).toEqual([])
    await t.mutation(review.reviewLink, {
      ...actor,
      linkId: party._id,
      action: 'withdraw',
    })
    expect(await projectsOf(t, actions[3].eventKey)).toEqual([])
    expect(await anchors()).toHaveLength(0)
    expect(
      (
        await t.query(views.reviews, {
          generation,
          eventKey: filed.eventKey,
          paginationOpts,
        })
      ).page,
    ).toHaveLength(5)
  })

  test('a pending filing cannot undo a meeting date or a verified outcome', async () => {
    const t = harness()
    const proposal = await save(t, exhibit(8))
    const filing = await save(
      t,
      item(
        'filing',
        ['DOCKET NUMBER U-37882', 'Settlement motion was filed.'],
        'ongoing',
        { ...lpsc, meetingDate: undefined, recordKind: 'other' },
      ),
    )
    await t.mutation(review.reviewEvent, {
      ...audit,
      action: 'link',
      evidenceId: (await proof(t, filing.eventKey))._id,
      citationIndex: 1,
      targetEventKey: proposal.eventKey,
    })
    expect((await details(t, proposal.matterKey)).matter).toMatchObject({
      state: 'scheduled',
      scheduledDate: '2026-12-16',
    })
    const result = await save(
      t,
      item(
        'synthetic-result',
        [
          'Ex. 8 U-37882 - Entergy Louisiana, LLC, ex parte.',
          'The commission approved the settlement.',
        ],
        'approved',
        lpsc,
      ),
    )
    expect(result.held).toBe(false)
    expect((await details(t, proposal.matterKey)).matter).toMatchObject({
      state: 'approved',
      currentEventKey: result.eventKey,
    })
  })

  test('a verified settlement does not resolve intervention or imply an order', async () => {
    const t = harness()
    const intervention = await save(t, exhibit(7))
    const settlement = await save(t, exhibit(8))
    const outcome = await save(
      t,
      item(
        'fictional-result',
        [
          'Ex. 8 U-37882 - Entergy Louisiana, LLC, ex parte.',
          'The commission approved the settlement. The motion passed 4:1.',
        ],
        'approved',
        lpsc,
      ),
    )
    expect(outcome.matterKey).toBe(settlement.matterKey)
    expect((await details(t, settlement.matterKey)).followup?.expected).toBe(
      'order',
    )
    expect((await details(t, intervention.matterKey)).followup?.expected).toBe(
      'result',
    )
    const combined = await save(
      t,
      item(
        'combined',
        [
          'Ex. 7 U-37882 - request to intervene.',
          'Ex. 8 U-37882 - settlement.',
        ],
        'upcoming_vote',
        { ...lpsc, recordKind: 'agenda', deadline: '2026-12-16' },
      ),
    )
    expect(combined.held).toBe(true)
    expect((await details(t, combined.matterKey)).matter.hold).toBe(
      'multiple_exhibits',
    )
  })
})

describe('follow-through on dated local records', () => {
  test('meeting 702 needs a reviewed connection, never just a date or a similar amount', async () => {
    const t = harness()
    const url =
      'https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Minutes/_12102026-702'
    const parish = {
      sourceSlug: 'plaquemines-parish',
      jurisdictionSlug: 'plaquemines-parish',
      meetingDate: '2026-12-10',
      url,
    }
    const agenda = item(
      'agenda',
      [
        'This Ordinance implements the voter-approved allocation of the existing 1% sales and use tax, dedicating 70% of net revenues to fire protection and 30% to emergency medical services.',
      ],
      'upcoming_vote',
      {
        ...parish,
        page: 7,
        recordKind: 'agenda',
        deadline: '2026-12-10',
        url: url.replace('Minutes', 'Agenda'),
      },
    )
    const proposal = await save(t, agenda)
    const [watch] = await due(t, verifiedAt)
    const adopted = await save(
      t,
      item(
        'fire',
        [
          'ORDINANCE NO. 26-193',
          'An Ordinance providing for the continued levy and collection of the existing one percent (1%) sales and use tax',
          'And the Ordinance was adopted on this the 10th day of December, 2026.',
        ],
        'approved',
        { ...parish, pages: [24, 24, 26] },
      ),
    )
    const lawsuit = await save(
      t,
      item(
        'lawsuit',
        [
          'R E S O L U T I O N NO. 26-353',
          'the following Resolution was adopted:',
          'A Resolution concerning approval of a partial settlement',
        ],
        'approved',
        { ...parish, page: 28 },
      ),
    )
    const withdrawn = await save(
      t,
      item(
        'fee',
        [
          'The following items were withdrawn:',
          '9a1, An Ordinance to amend and adjust the fee schedule for Emergency Medical Services',
        ],
        'ongoing',
        { ...parish, headline: 'The EMS fee change was withdrawn' },
      ),
    )
    expect((await details(t, withdrawn.matterKey)).matter.state).toBe(
      'withdrawn',
    )
    expect((await details(t, lawsuit.matterKey)).matter.state).toBe('approved')
    expect((await links(t, lawsuit.eventKey))[0]).toMatchObject({
      value: '26-353',
      role: 'primary',
    })
    expect((await details(t, proposal.matterKey)).matter.state).toBe(
      'scheduled',
    )
    const evidence = await proof(t, adopted.eventKey)
    const operation = {
      ...audit,
      evidenceId: evidence._id,
      citationIndex: 1,
      targetEventKey: proposal.eventKey,
    }
    const port = await save(
      t,
      item(
        'port',
        [
          'The following items were deferred:',
          '6b, A Resolution authorizing the Plaquemines Port, Harbor & Terminal District to enter into a 12-month Professional Services Agreement',
        ],
        'ongoing',
        {
          ...parish,
          headline: 'Port district deferred grant writing services.',
          bodyKey: 'plaquemines-port',
          url: url.replace('702', '703'),
        },
      ),
    )
    expect((await details(t, port.matterKey)).matter.state).toBe('deferred')
    expect((await details(t, port.matterKey)).followup?.expected).toBe('notice')
    const sameMeeting = await t.query(views.byMeeting, {
      generation,
      bodyKey: parish.sourceSlug,
      meetingDate: parish.meetingDate,
      paginationOpts,
    })
    expect(sameMeeting.page.map((p) => p.eventKey)).toEqual([
      proposal.eventKey,
      adopted.eventKey,
      lawsuit.eventKey,
      withdrawn.eventKey,
    ])
    expect(sameMeeting.page.some((p) => p.eventKey === port.eventKey)).toBe(
      false,
    )
    await expect(
      t.mutation(review.reviewEvent, {
        ...operation,
        action: 'link',
        targetEventKey: port.eventKey,
      }),
    ).rejects.toThrow(/cross-reference/)
    await t.mutation(review.reviewEvent, { ...operation, action: 'link' })
    expect((await details(t, proposal.matterKey)).matter.currentEventKey).toBe(
      adopted.eventKey,
    )
    expect((await details(t, adopted.matterKey)).matter.matterKey).toBe(
      proposal.matterKey,
    )
    expect((await details(t, proposal.matterKey)).followup?.state).toBe(
      'closed',
    )
    expect(
      await t.mutation(followups.recordCheck, {
        generation,
        sourceSlug: watch.sourceSlug,
        followupId: watch.followupId,
        checkedAt: verifiedAt,
        token: watch.token,
        outcome: 'checked',
      }),
    ).toBe(false)
    await save(t, agenda)
    expect((await details(t, proposal.matterKey)).matter.currentEventKey).toBe(
      adopted.eventKey,
    )
    await t.mutation(review.reviewEvent, { ...operation, action: 'split' })
    expect((await details(t, proposal.matterKey)).matter.state).toBe(
      'scheduled',
    )
    expect((await details(t, adopted.matterKey)).matter.state).toBe('approved')
    const reopened = (await details(t, proposal.matterKey)).followup!
    expect(reopened.state).toBe('open')
    expect(
      (await due(t, reopened.dueAt)).find(
        (w) => w.matterKey === proposal.matterKey,
      )?.token,
    ).toBe(reopened.token)
    expect(reopened.token).not.toBe(watch.token)
  })

  test('the same unchanged hearing can move down the agenda. A deferral replaces its date and a correction preserves both versions', async () => {
    const t = harness()
    const text = 'School boundary hearing for Oak School on December 16, 2026.'
    const agenda = item('hearing', ['1. ' + text], 'upcoming_vote', {
      recordKind: 'agenda',
      deadline: '2026-12-16',
    })
    const original = await save(t, agenda)
    const revised = item('moved', ['2. ' + text], 'upcoming_vote', {
      recordKind: 'agenda',
      deadline: '2026-12-16',
      url: agenda.url,
      page: 2,
    })
    expect(await save(t, revised)).toEqual(original)
    expect((await details(t, original.matterKey)).events).toHaveLength(1)
    const other = await save(t, { ...agenda, bodyKey: 'another-board' })
    expect(other.matterKey).not.toBe(original.matterKey)
    const deferred = await save(
      t,
      item(
        'deferred',
        ['The board deferred the Oak School hearing to January 6, 2027.'],
        'proposed',
        {
          deadline: '2027-01-06',
          headline: 'Board deferred the school hearing',
        },
      ),
    )
    const join = async (
      eventKey: string,
      targetEventKey: string,
      action: 'link' | 'update' | 'correction',
    ) =>
      t.mutation(review.reviewEvent, {
        ...audit,
        action,
        evidenceId: (await proof(t, eventKey))._id,
        citationIndex: 0,
        targetEventKey,
      })
    await join(deferred.eventKey, original.eventKey, 'update')
    const changed = await details(t, original.matterKey)
    expect(changed.matter).toMatchObject({
      state: 'deferred',
      scheduledDate: '2027-01-06',
    })
    expect(changed.followup?.scheduledDate).toBe('2027-01-06')
    expect(
      changed.events.find((e) => e.eventKey === original.eventKey)
        ?.supersededBy,
    ).toBe(deferred.eventKey)
    const vote = await save(
      t,
      item(
        'outcome',
        ['The board approved the Oak School map. The motion passed 5:1.'],
        'approved',
        { meetingDate: '2027-01-06' },
      ),
    )
    await join(vote.eventKey, deferred.eventKey, 'link')
    const corrected = await save(
      t,
      item(
        'corrected',
        [
          'Corrected minutes. The board approved the Oak School map. The motion passed 6:0.',
        ],
        'approved',
        { meetingDate: '2027-01-06' },
      ),
    )
    await join(corrected.eventKey, vote.eventKey, 'correction')
    expect(await save(t, agenda)).toEqual(original)
    const history = await details(t, original.matterKey)
    expect(history.matter).toMatchObject({
      state: 'approved',
      currentEventKey: corrected.eventKey,
    })
    expect(history.matter.scheduledDate).toBeUndefined()
    expect(history.followup?.state).toBe('closed')
    expect(
      history.events.find((e) => e.eventKey === vote.eventKey),
    ).toMatchObject({
      tally: '5-1',
      supersededBy: corrected.eventKey,
    })
    expect(
      history.events.find((e) => e.eventKey === corrected.eventKey),
    ).toMatchObject({
      tally: '6-0',
      supersedes: vote.eventKey,
      change: 'correction',
    })
    expect((await details(t, other.matterKey)).matter.state).toBe('scheduled')
  })

  test('withdrawing the last identifier proof reopens an automatic join for review', async () => {
    const t = harness()
    const heading = 'Resolution No. 2026-990'
    const agenda = await save(
      t,
      item('agenda', [heading, 'Meeting December 16, 2026.'], 'upcoming_vote', {
        recordKind: 'agenda',
      }),
    )
    const vote = await save(
      t,
      item('decision', [heading, 'The motion passed 3:2.'], 'approved'),
    )
    const id = (await links(t, vote.eventKey)).find(
      (l) => l.role === 'primary',
    )!
    const args = {
      ...audit,
      evidenceId: id.evidenceId,
      citationIndex: id.citationIndex,
    }
    await t.mutation(review.reviewLink, {
      ...args,
      linkId: id._id,
      action: 'withdraw',
    })
    const disputed = await details(t, agenda.matterKey)
    expect(disputed.matter).toMatchObject({
      hold: 'owner_hold',
      state: 'scheduled',
      currentEventKey: agenda.eventKey,
    })
    expect(disputed.followup?.state).toBe('open')
    const separated = await t.mutation(review.reviewEvent, {
      ...args,
      action: 'split',
    })
    await t.mutation(review.reviewEvent, {
      ...args,
      citationIndex: 1,
      action: 'release',
    })
    expect((await details(t, agenda.matterKey)).matter.hold).toBeUndefined()
    expect((await details(t, separated)).matter.state).toBe('approved')
  })

  test('a contrary vote creates a hold and leaves the last uncontested notice. A reviewed correction clears it', async () => {
    const t = harness()
    const heading = 'Resolution No. 2026-114'
    const agenda = item(
      'schedule',
      [heading, 'The meeting will be held on December 16, 2026.'],
      'upcoming_vote',
      { recordKind: 'agenda', deadline: '2026-12-16' },
    )
    const yes = item(
      'approval',
      [heading, 'The motion passed 4:3.'],
      'approved',
    )
    const no = item('correction', [heading, 'The motion failed 3:4.'], 'denied')
    const proposal = await save(t, agenda)
    const first = await save(t, yes)
    const second = await save(t, no)
    expect(second.held).toBe(true)
    expect((await details(t, proposal.matterKey)).matter).toMatchObject({
      state: 'scheduled',
      hold: 'conflicting_records',
    })
    expect((await holdsOf(t)).map((m) => m.matterKey)).toEqual([
      proposal.matterKey,
    ])
    expect(
      (
        await t.query(views.events, {
          generation,
          matterKey: proposal.matterKey,
          paginationOpts,
        })
      ).page,
    ).toHaveLength(3)
    const data = await proof(t, second.eventKey)
    await t.mutation(review.reviewEvent, {
      ...audit,
      action: 'correction',
      evidenceId: data._id,
      citationIndex: 1,
      targetEventKey: first.eventKey,
    })
    const current = await details(t, proposal.matterKey)
    expect(current.matter.state).toBe('denied')
    expect(await holdsOf(t)).toHaveLength(0)
    expect(current.matter.hold).toBeUndefined()
    expect(current.followup?.state).toBe('closed')
    const isolated = await save(t, { ...yes, generation: 'next' })
    expect(isolated.eventKey).toBe(first.eventKey)
    expect(
      (
        await t.query(views.matter, {
          generation: 'next',
          matterKey: first.matterKey,
        })
      )?.matter.state,
    ).toBe('approved')
    expect((await details(t, proposal.matterKey)).matter.state).toBe('denied')
  })

  test('a second vote tally for the same date and motion cannot silently alter the original', async () => {
    const t = harness()
    const first = await save(
      t,
      item(
        'first',
        ['Motion - No. M-26-500', 'The motion passed 5:0.'],
        'approved',
      ),
    )
    const second = await save(
      t,
      item(
        'correction',
        ['Motion - No. M-26-500', 'The motion passed 4:1.'],
        'approved',
      ),
    )
    expect(second.eventKey).not.toBe(first.eventKey)
    expect(second.held).toBe(true)
    const history = await details(t, first.matterKey)
    expect(history.events.map((e) => e.tally).sort()).toEqual(['4-1', '5-0'])
    expect(history.matter.currentEventKey).toBeUndefined()
  })

  test('identical primary IDs cannot take an unknown date or another body as confirmation', async () => {
    const t = harness()
    const original = await save(
      t,
      item(
        'proposed',
        ['Ordinance No. 26-120', 'Meeting December 16, 2026.'],
        'upcoming_vote',
        { recordKind: 'agenda' },
      ),
    )
    const copy = await save(
      t,
      item(
        'vote',
        ['Ordinance No. 26-120', 'The ordinance was adopted.'],
        'approved',
        { bodyKey: 'separate-council' },
      ),
    )
    expect(copy.matterKey).not.toBe(original.matterKey)
    const undated = await save(
      t,
      item('unknown', ['Possible vote on a new site.'], 'upcoming_vote', {
        meetingDate: undefined,
        recordKind: 'agenda',
      }),
    )
    expect(
      (await details(t, undated.matterKey)).matter.scheduledDate,
    ).toBeUndefined()
    expect((await details(t, undated.matterKey)).followup?.expected).toBe(
      'notice',
    )
    const guessed = await save(
      t,
      item('guess', ['Possible vote on a new site.'], 'upcoming_vote', {
        meetingDate: undefined,
        deadline: '2026-12-31',
        recordKind: 'agenda',
      }),
    )
    expect(guessed.held).toBe(true)
  })
})

describe('record the actual watch, never a date-based assumption', () => {
  test('live checks require finished scans from this generation. A scan spanning Chicago midnight gets a fresh turn', async () => {
    const t = harness()
    const dayEnd = Date.parse('2026-12-17T06:00:00Z')
    const event = await save(t, {
      ...exhibit(8),
      verifiedAt: dayEnd - 8 * 3_600_000,
    })
    await t.run(async (ctx) => {
      const run = await getGeneration(ctx, generation)
      await ctx.db.patch('pipelineGenerations', run!._id, { mode: 'shadow' })
    })
    const scan = (gen: string, from: number, final: number, partial = false) =>
      t.run((ctx) =>
        ctx.db.insert('pipelineScans', {
          generation: gen,
          sourceSlug: 'lpsc',
          listingKey: 'lpsc:0',
          startedAt: from,
          checkedAt: final,
          finishedAt: final,
          found: 3,
          excluded: 1,
          unchanged: 2,
          versions: 0,
          pages: 0,
          items: 0,
          verified: 0,
          archived: 0,
          pending: 0,
          held: Number(partial),
          failed: 0,
        }),
      )
    const at = async (checkedAt: number) => {
      const [watch] = await due(t, checkedAt)
      return {
        generation,
        checkedAt,
        sourceSlug: 'lpsc',
        token: watch.token,
        followupId: watch.followupId,
        outcome: 'checked' as const,
      }
    }
    const first = await at(dayEnd + 1)
    const wrong = await scan('wrong', dayEnd, dayEnd + 1)
    expect(
      await t.mutation(followups.recordCheck, { ...first, scanIds: [wrong] }),
    ).toBe(false)
    const earlier = await scan(generation, dayEnd - 1, dayEnd + 1)
    expect(
      await t.mutation(followups.recordCheck, { ...first, scanIds: [earlier] }),
    ).toBe(true)
    const after = async () => (await details(t, event.matterKey)).followup!
    expect(await after()).toMatchObject({
      lastOutcome: 'partial',
      failures: 0,
      dueAt: dayEnd + 60_001,
    })
    expect((await after()).lastCheckedAt).toBeUndefined()
    const next = await at((await after()).dueAt)
    await t.mutation(followups.recordCheck, next)
    expect((await after()).lastOutcome).toBe('unavailable')
    const partial = await at((await after()).dueAt + 10)
    const missed = await scan(
      generation,
      partial.checkedAt - 5,
      partial.checkedAt,
      true,
    )
    await t.mutation(followups.recordCheck, { ...partial, scanIds: [missed] })
    expect((await after()).lastOutcome).toBe('partial')
    const empty = await at((await after()).dueAt + 10)
    const noMatch = await scan(generation, empty.checkedAt - 5, empty.checkedAt)
    await t.mutation(followups.recordCheck, { ...empty, scanIds: [noMatch] })
    expect((await after()).lastOutcome).toBe('unavailable')
    expect((await after()).lastCheckedAt).toBeUndefined()
    const finished = await at((await after()).dueAt + 10)
    const complete = await scan(
      generation,
      finished.checkedAt - 5,
      finished.checkedAt,
    )
    await t.run(async (ctx) => {
      const sourceSlug = 'lpsc'
      const url = 'https://lpsc.louisiana.gov/docs/minutes/example.pdf'
      const observedAt = finished.checkedAt
      const targetId = await ctx.db.insert('pipelineTargets', {
        generation,
        sourceSlug,
        url,
        recordKey: 'example',
        bodyKey: 'lpsc',
        firstSeenAt: observedAt,
        lastSeenAt: observedAt,
      })
      const storageId = await ctx.storage.store(new Blob(['fixture']))
      const record = {
        generation,
        sourceSlug,
        targetId,
        url,
        title: 'Minutes',
        meetingDay: '2026-12-16',
        recordKind: 'minutes' as const,
        selection: 'current' as const,
      }
      const versionId = await ctx.db.insert('pipelineVersions', {
        ...record,
        versionKey: 'example',
        digest: 'fixture',
        storageId,
        fetchedAt: observedAt,
        contentType: 'application/pdf',
        bytes: 7,
        finalUrl: url,
      })
      await ctx.db.insert('pipelineObservations', {
        ...record,
        versionId,
        scanId: complete,
        urlHash: 'url-hash',
        status: 'unchanged',
        observedAt,
      })
    })
    await t.mutation(followups.recordCheck, {
      ...finished,
      scanIds: [complete],
    })
    expect(await after()).toMatchObject({
      lastCheckedAt: finished.checkedAt,
      lastCheckedFor: 'result',
      lastOutcome: 'checked',
      state: 'open',
    })
    const checks = await checksOf(t, first.followupId)
    expect(checks.map((c) => c.reason)).toEqual([
      undefined,
      'no_matching_record',
      'incomplete_scan',
      'no_scan',
      'stale_scan',
    ])
    expect(checks[0].scanIds).toEqual([complete])
  })
  test('a comment deadline does not select the meeting result date', async () => {
    const t = harness()
    const row = item(
      'notice',
      ['Submit written comments by December 10, 2026.'],
      'upcoming_vote',
      { recordKind: 'agenda' },
    )
    row.receipt.nextDeadline = {
      date: '2026-12-10',
      action: 'Submit written comments',
    }
    const event = await save(t, row)
    expect((await proof(t, event.eventKey)).deadlineDate).toBe('2026-12-10')
    expect((await details(t, event.matterKey)).followup?.scheduledDate).toBe(
      '2026-12-16',
    )
    const cancelled = await deriveEvent(
      item('cancelled', ['The meeting was cancelled.'], 'ongoing', {
        recordKind: 'agenda',
        headline: 'Council meeting cancelled',
      }),
    )
    expect(cancelled.action).toBe('cancelled')
    expect(cancelled.occurredDate).toBeUndefined()
  })
  test('an old listing check cannot satisfy a watch created later', async () => {
    const t = harness()
    const record = await save(t, exhibit(8))
    const [watch] = await due(t, verifiedAt)
    expect(watch.dueAt).toBe(verifiedAt)
    expect(await due(t, verifiedAt - 1)).toEqual([])
    const args = {
      generation,
      sourceSlug: watch.sourceSlug,
      token: watch.token,
      followupId: watch.followupId,
      outcome: 'checked' as const,
    }
    expect(
      await t.mutation(followups.recordCheck, {
        ...args,
        checkedAt: verifiedAt - 1,
      }),
    ).toBe(false)
    expect(
      await t.mutation(followups.recordCheck, {
        ...args,
        checkedAt: verifiedAt,
      }),
    ).toBe(true)
    const current = await details(t, record.matterKey)
    expect(current.followup?.lastCheckedFor).toBe('result')
  })

  test('one fenced check per interval, distinct failures and successful checks, escalation with a continued watch', async () => {
    const t = harness()
    const record = await save(t, {
      ...exhibit(8),
      listingKey: 'lpsc:0',
      verifiedAt: Date.parse('2026-12-16T18:00:00Z'),
    })
    const run = async (
      at: string,
      outcome: 'checked' | 'failed' | 'unavailable' | 'partial',
    ) => {
      const checkedAt = Date.parse(at)
      const [watch] = await due(t, checkedAt)
      const args = {
        generation,
        checkedAt,
        followupId: watch.followupId,
        sourceSlug: watch.sourceSlug,
        listingKey: watch.listingKey,
        token: watch.token,
        outcome,
      }
      expect(
        await t.mutation(followups.recordCheck, {
          ...args,
          listingKey: 'lpsc:1',
        }),
      ).toBe(false)
      expect(
        await t.mutation(followups.recordCheck, {
          ...args,
          generation: 'unrelated',
        }),
      ).toBe(false)
      expect(await t.mutation(followups.recordCheck, args)).toBe(true)
      expect(await t.mutation(followups.recordCheck, args)).toBe(false)
      return (await details(t, record.matterKey)).followup!
    }
    const first = await run('2026-12-17T06:00:00Z', 'failed')
    expect(first.lastCheckedAt).toBeUndefined()
    expect(first.dueAt).toBe(Date.parse('2026-12-17T07:00:00Z'))
    await run('2026-12-17T07:00:00Z', 'partial')
    const third = await run('2026-12-17T09:00:00Z', 'unavailable')
    expect(third.escalatedAt).toBeDefined()
    expect(third.lastCheckedAt).toBeUndefined()
    expect(
      (
        await t.query(views.escalations, { generation, paginationOpts })
      ).page.map((m) => m._id),
    ).toEqual([third._id])
    expect((await checksOf(t, third._id)).map((c) => c.outcome)).toEqual([
      'unavailable',
      'partial',
      'failed',
    ])
    await expect(checksOf(t, third._id, 'another')).rejects.toThrow('Unknown')
    const recovered = await run('2026-12-17T13:00:00Z', 'checked')
    expect(recovered.lastCheckedAt).toBe(Date.parse('2026-12-17T13:00:00Z'))
    expect(recovered.failures).toBe(0)
    expect((await run('2026-12-17T18:00:00Z', 'checked')).dueAt).toBe(
      Date.parse('2026-12-19T06:00:00Z'),
    )
    expect((await run('2026-12-19T06:00:00Z', 'checked')).dueAt).toBe(
      Date.parse('2026-12-23T06:00:00Z'),
    )
    expect((await run('2026-12-23T06:00:00Z', 'checked')).dueAt).toBe(
      Date.parse('2026-12-30T06:00:00Z'),
    )
    const late = await run('2027-02-18T06:00:00Z', 'checked')
    expect(late.dueAt).toBe(Date.parse('2027-03-04T06:00:00Z'))
    expect(late.state).toBe('open')
    expect((await details(t, record.matterKey)).matter.state).toBe('scheduled')
  })

  test.each([
    ['2026-03-08', '2026-03-09T05:00:00Z'],
    ['2026-11-01', '2026-11-02T06:00:00Z'],
  ])('a %s meeting stays open until the Chicago day ends', async (day, end) => {
    const t = harness()
    const midnight = Date.parse(end)
    const record = await save(
      t,
      item('council', ['Possible vote on the road project.'], 'upcoming_vote', {
        meetingDate: day,
        deadline: day,
        recordKind: 'agenda',
        verifiedAt: midnight - 9 * 3_600_000,
      }),
    )
    const [watch] = await due(t, midnight - 1)
    expect(watch.expected).toBe('notice')
    expect(chicagoDay(midnight - 1)).toBe(day)
    await t.mutation(followups.recordCheck, {
      generation,
      checkedAt: midnight - 1,
      followupId: watch.followupId,
      sourceSlug: watch.sourceSlug,
      token: watch.token,
      outcome: 'checked',
    })
    expect((await details(t, record.matterKey)).followup).toMatchObject({
      dueAt: midnight,
      lastCheckedFor: 'notice',
    })
    expect((await due(t, midnight))[0].expected).toBe('result')
  })
})

describe('approval and payment evidence', () => {
  test('withdrawal labels have to govern this numbered item', async () => {
    const label = 'The following items were withdrawn:'
    const name =
      '9a1, An Ordinance to amend and adjust the fee schedule for Emergency Medical Services'
    const itemText = '[[Page 1]]\n\uF0B7 ' + name
    const own = '[[Page 1]]\n' + label + '\n\n' + itemText
    const fee = item('fees', [label, name], 'ongoing', {
      headline: 'The EMS fee proposal was withdrawn',
      evidenceText: own,
      itemText,
    })
    expect((await deriveEvent(fee)).action).toBe('withdrawn')
    const other =
      '[[Page 1]]\n' +
      label +
      '\n\n[[Page 1]]\nThe council heard the other business.\n\n' +
      itemText
    expect((await deriveEvent({ ...fee, evidenceText: other })).hold).toBe(
      'result_needs_evidence',
    )
    const negative = item(
      'delay',
      ['The hearing was not deferred.'],
      'ongoing',
      { headline: 'The hearing was deferred' },
    )
    expect((await deriveEvent(negative)).hold).toBe('result_needs_evidence')
  })
  test('an issued order separates execution, effective day, posting and verification. A proposed effective day is not a term', async () => {
    const t = harness()
    const grant = 'IT IS HEREBY ORDERED that the application is granted.'
    const effective = 'This order takes effect on February 15, 2027.'
    const input = item(
      'order',
      [grant, 'This order was issued on December 12, 2026.', effective],
      'approved',
      {
        title: 'Final order',
        recordKind: 'order',
        meetingDate: '2026-12-01',
        publishedDate: '2026-12-14',
      },
    )
    const result = await save(t, input)
    const view = await details(t, result.matterKey)
    expect(view.events[0]).toMatchObject({
      action: 'order',
      orderDecision: 'approved',
      occurredDate: '2026-12-12',
      effectiveDate: '2027-02-15',
      verifiedAt,
    })
    const evidence = await proof(t, result.eventKey)
    expect(evidence).toMatchObject({
      publishedDate: '2026-12-14',
      issuedCitationIndex: 1,
      effectiveCitationIndex: 2,
    })
    const denied = item(
      'denial',
      ['IT IS HEREBY ORDERED that the application is denied.'],
      'approved',
      { title: 'Signed order', recordKind: 'order' },
    )
    expect((await deriveEvent(denied)).hold).toBe('result_needs_evidence')
    for (const date of [
      'This order takes effect on February 31, 2027.',
      'This order takes effect ten days after publication.',
      'This order takes effect on February 15, 2027 if approved.',
      effective + ' A clause takes effect on December 1, 2027.',
    ]) {
      const event = await deriveEvent(
        item('order', [grant, date], 'approved', {
          title: 'Issued order',
          recordKind: 'order',
        }),
      )
      expect(event.effectiveDate).toBeUndefined()
      expect(event.occurredDate).toBeUndefined()
    }
    const proposal = await deriveEvent(
      item('proposal', [effective], 'proposed', { recordKind: 'agenda' }),
    )
    expect(proposal.effectiveDate).toBeUndefined()
  })
  test('an amount in a neighbor or missing from the cited passage cannot attach to a vote', async () => {
    const quote = 'The council approved a paving contract.'
    const row = item('contract', [quote], 'approved', {
      amount: 1234,
      evidenceText: '[[Page 1]]\nThe prior bid was $1,234.\n' + quote,
    })
    const event = await deriveEvent(row)
    expect(event.hold).toBe('amount_needs_evidence')
    expect(event.amountUsd).toBeUndefined()
    const future = await deriveEvent(
      item(
        'ongoing',
        ['The project will be completed next month.'],
        'completed',
      ),
    )
    expect(future.hold).toBe('result_needs_evidence')
  })

  test.each([
    'approved a contract with Gulf Paving LLC in the amount of $1,250,000',
    'approved an agreement for resurfacing',
    'approved the contract for paving',
  ])('accepts a direct past-tense action in minutes: %s', async (quote) => {
    const record = item('paving', [quote], 'approved', {
      evidenceText: '[[Page 1]]\nThe council ' + quote + '.',
    })
    const event = await deriveEvent(record)
    expect(event.hold).toBeUndefined()
    expect(event.action).toBe('approved')
  })

  test.each([
    ['If ', 'approved a contract with Gulf Paving LLC', 'would be executed.'],
    ['The project was not ', 'adopted by the board.', ''],
    ['The earlier board ', 'approved a contract with Gulf Paving LLC.', ''],
    ['The ordinance was ', 'adopted in 2018.', ''],
    ['The board ', 'voted to deny the permit. The motion passed 4:1.', ''],
    ['The board ', 'voted to defer the contract. The motion passed.', ''],
  ])(
    'does not turn an unsupported result into an approval: %s%s',
    async (prefix, quote, suffix) => {
      const record = item('paving', [quote], 'approved', {
        evidenceText: '[[Page 1]]\n' + prefix + quote + ' ' + suffix,
      })
      expect((await deriveEvent(record)).hold).toBe('result_needs_evidence')
    },
  )
  test('requires an issued order, and an award is never a payment', async () => {
    const quote = 'IT IS HEREBY ORDERED that the application is granted.'
    expect(
      (await derive('proposed', [quote], 'approved', { recordKind: 'order', title: 'Proposed order' })).hold,
    ).toBe('result_needs_evidence')
    expect(
      (await derive('order', [quote], 'approved', { recordKind: 'order', title: 'Signed order' })).action,
    ).toBe('order')
    expect(
      (await derive('award', ['The board awarded a contract. The work will be paid $10 after completion.'], 'approved', { headline: 'Contract awarded' })).action,
    ).toBe('award')
    expect(
      (await derive('paid', ['The work will be paid $10 after completion.'], 'ongoing', { headline: 'Council paid $10' })).action,
    ).not.toBe('payment')
    expect(
      (await derive('paid', ['The council paid $10 after completion.'], 'completed', { headline: 'Council paid $10' })).action,
    ).toBe('payment')
    expect(
      (await derive('denial', ['The board voted to deny the permit.'], 'denied')).hold,
    ).toBeUndefined()
  })
})

describe('reviewed money', () => {
  test('an authorization can support several awards and payments without merging them', async () => {
    const t = harness()
    const heading = 'Resolution No. 2026-190'
    const vote = await save(
      t,
      item('vote', [heading, 'The motion passed 5:0.'], 'approved'),
    )
    const items = []
    for (const street of ['Main', 'Oak']) {
      const label =
        'The board awarded a contract for $5,000,000 to pave ' +
        street +
        ' Street.'
      const award = await save(
        t,
        item(street, [heading, label], 'approved', {
          url: 'https://example.test/awards',
          headline: label,
          meetingDate: '2026-12-17',
        }),
      )
      items.push(award)
    }
    const quote = 'The council paid $500,000 after the first inspection.'
    const payment = await save(
      t,
      item('payment', [heading, quote], 'completed', {
        headline: quote,
        meetingDate: '2027-03-19',
      }),
    )
    expect(
      new Set([vote, ...items, payment].map((v) => v.matterKey)).size,
    ).toBe(4)
    for (const source of [items[0], payment]) {
      await t.mutation(review.reviewEvent, {
        ...audit,
        action: 'link',
        targetEventKey: vote.eventKey,
        evidenceId: (await proof(t, source.eventKey))._id,
        citationIndex: 1,
      })
      const history = await details(t, vote.matterKey)
      expect(history.matter.currentEventKey).toBe(source.eventKey)
      expect(history.matter.hold).toBeUndefined()
    }
    expect(
      (await details(t, vote.matterKey)).events.map((e) => e.action),
    ).toEqual(['payment', 'award', 'approved'])
    expect((await details(t, items[1].matterKey)).matter.state).toBe('award')
  })

  test('a plant investment cannot become a customer bill change, an award, or a payment', async () => {
    const t = harness()
    const record = await save(
      t,
      item(
        'plant',
        [
          'Plant program FY 2026. The commission approved the investment of $5,000,000.',
        ],
        'approved',
      ),
    )
    const money = (await links(t, record.eventKey)).find(
      (l) => l.relation === 'money',
    )!
    const args = {
      ...audit,
      citationIndex: money.citationIndex,
      evidenceId: money.evidenceId,
      action: 'confirm' as const,
      linkId: money._id,
    }
    const terms = {
      obligation: 'plant-capital',
      scope: 'Plant program',
      period: 'FY 2026',
    }
    for (const kind of [
      'bill_effect',
      'award',
      'payment',
      'tax_relief',
      'contract_ceiling',
    ] as const) {
      await expect(
        t.mutation(review.reviewLink, { ...args, money: { ...terms, kind } }),
      ).rejects.toThrow('kind of money')
    }
    await t.mutation(review.reviewLink, {
      ...args,
      money: { ...terms, kind: 'investment' },
    })
    expect(
      (await links(t, record.eventKey)).find((l) => l.relation === 'money')
        ?.money?.kind,
    ).toBe('investment')
    const denied = await save(
      t,
      item(
        'unapproved',
        [
          'Plant program FY 2026. The commission denied the investment of $1,000,000.',
        ],
        'denied',
      ),
    )
    const request = (await links(t, denied.eventKey)).find(
      (l) => l.relation === 'money',
    )!
    await expect(
      t.mutation(review.reviewLink, {
        ...args,
        linkId: request._id,
        evidenceId: request.evidenceId,
        money: { ...terms, kind: 'investment' },
      }),
    ).rejects.toThrow('kind of money')
  })

  test('distinct $5M awards remain separate. $4.98M replaces just one. Requests and payments stay out', async () => {
    const t = harness()
    const group = {
      currency: 'USD',
      scope: 'Road program',
      period: 'FY 2026',
      kind: 'award',
    } as const
    const make = async (
      name: string,
      dollars: string,
      action: string,
      status: ReceiptStatus,
    ) => {
      const result = await save(
        t,
        item(
          name,
          [
            'Road program FY 2026. The board ' +
              action +
              ' $' +
              dollars +
              ' to pave ' +
              name +
              '.',
          ],
          status,
          { headline: 'The board ' + action + ' work on ' + name },
        ),
      )
      expect(result.held).toBe(false)
      const money = (await links(t, result.eventKey)).find(
        (l) => l.relation === 'money',
      )!
      return money
    }
    const one = await make(
      'Main Street',
      '5,000,000',
      'awarded a contract for',
      'approved',
    )
    const two = await make(
      'Pine Street',
      '5,000,000',
      'awarded a contract for',
      'approved',
    )
    const revision = await make(
      'Main Street amendment',
      '4,980,000',
      'awarded a contract for',
      'approved',
    )
    const paid = await make('Paid invoice', '1,000,000', 'paid', 'completed')
    const denied = await make(
      'Lake Street',
      '5,000,000',
      'denied the request for',
      'denied',
    )
    type Link = Doc<'historyLinks'>
    const confirm = async (
      link: Link,
      obligation: string,
      kind: 'award' | 'payment' | 'request',
      replaces?: Link,
    ) =>
      t.mutation(review.reviewLink, {
        ...audit,
        action: 'confirm',
        evidenceId: link.evidenceId,
        linkId: link._id,
        citationIndex: link.citationIndex,
        money: {
          kind,
          scope: group.scope,
          period: group.period,
          obligation,
          replaces: replaces?._id,
        },
      })
    const total = (...rows: Link[]) =>
      t.query(views.total, {
        generation,
        group,
        linkIds: rows.map((l) => l._id),
      })
    expect(await total(one, two)).toBeNull()
    await expect(confirm(one, 'main', 'payment')).rejects.toThrow(/decision/)
    await confirm(one, 'main', 'award')
    await confirm(two, 'pine', 'award')
    expect((await total(one, two))?.cents).toBe(1_000_000_000)
    await expect(confirm(revision, 'pine', 'award', one)).rejects.toThrow(
      /earlier obligation/,
    )
    await confirm(revision, 'main', 'award', one)
    expect(await total(one, two)).toBeNull()
    await confirm(paid, 'main-invoice', 'payment')
    await confirm(denied, 'lake-request', 'request')
    const revised = await total(one, two, revision)
    expect(revised?.cents).toBe(998_000_000)
    expect(revised?.contributions.map((c) => c.evidenceId)).toEqual([
      two.evidenceId,
      revision.evidenceId,
    ])
    expect(await total(two, revision)).toBeNull()
    expect(await total(one, two, revision, paid)).toBeNull()
    expect(await total(one, two, revision, denied)).toBeNull()
    expect(await total(one, one)).toBeNull()
  })
})

async function publicReceipt(
  t: Harness,
  slug: string,
  primary: VerifiedHistoryInput,
  quotes: string[],
) {
  const sourceId = await seedTestSource(t, {
    slug: primary.sourceSlug,
    name: 'Commission',
    jurisdictionSlug: 'louisiana',
    category: 'utility',
    rootUrl: 'https://lpsc.louisiana.gov',
    allowedHosts: ['lpsc.louisiana.gov'],
    adapterType: 'html',
  })
  return t.run(async (ctx) => {
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: primary.url,
      title: 'Historical copy',
      contentHash: 'fixture',
      extractedText: quotes.join('\n'),
      extractedTextTruncated: false,
      fetchedAt: 10,
      status: 'extracted',
    })
    return ctx.db.insert('receipts', {
      slug,
      sourceId,
      documentId,
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      headline: primary.receipt.headline,
      tldrBullets: quotes,
      moneyImpact: {
        summary: 'See the source.',
        amountUsd: primary.receipt.moneyImpact.amountUsd ?? undefined,
      },
      status: primary.receipt.status,
      nextDeadline: { date: primary.receipt.nextDeadline.date ?? undefined },
      citizenHeatScore: 40,
      heatSignals: [],
      heatReason: 'test',
      heatModelScore: 40,
      citations: quotes.map((quote) => ({
        quote,
        url: primary.url,
        pageOrSection: 'Not stated',
      })),
      trackerIds: [],
      videoBrief: { hook: '', beats: [] },
      filmedStatus: 'unfilmed',
      reviewState: 'verified',
      extractionModel: 'fixture',
      promptVersions: { extraction: 'test', review: 'test' },
      publishedAt: 500,
      searchText: '',
    })
  })
}

describe('legacy links and unsupported claims', () => {
  test('an old agenda URL can point to exhibits 7 and 8 without duplicating either or rewriting a receipt', async () => {
    const t = harness()
    const receiptSlug =
      'lpsc-could-vote-on-entergy-louisiana-power-project-settlement-and-landowner-request'
    const address = { generation, receiptSlug }
    const id = await publicReceipt(t, receiptSlug, exhibit(7), [
      interveneQuote,
      settlementQuote,
    ])
    const original = await t.run((ctx) => ctx.db.get('receipts', id))
    const status = () => t.query(legacy.byReceipt, address)
    const before = (await status())!
    expect(before.state).toBe('unlinked')
    const proposals = []
    for (const num of [7, 8] as const) {
      const result = await save(t, exhibit(num))
      const evidence = await proof(t, result.eventKey)
      proposals.push({
        ...audit,
        ...address,
        evidenceId: evidence._id,
        citationIndex: 1,
        passage: evidence.citations[1].quote,
        legacyCitationIndex: num - 7,
        expectedDigest: before.digest,
        claimKeys:
          num === 7
            ? ['headline', 'bullet.0', 'date', 'status']
            : ['bullet.1', 'money'],
      })
    }
    const matches = await t.query(legacy.candidates, {
      ...address,
      paginationOpts,
    })
    expect(matches.page.map((d) => d._id)).toEqual(
      proposals.map((p) => p.evidenceId),
    )
    const first = await t.mutation(legacy.link, proposals[0])
    expect(await t.mutation(legacy.link, proposals[0])).toBe(first)
    expect((await status())?.unlinked).toEqual(['bullet.1', 'money'])
    await expect(
      t.mutation(legacy.link, { ...proposals[1], legacyCitationIndex: 0 }),
    ).rejects.toThrow(/matching passage/)
    await expect(
      t.mutation(legacy.link, { ...proposals[0], claimKeys: ['headline'] }),
    ).rejects.toThrow(/already linked/)
    await expect(
      t.mutation(legacy.link, { ...proposals[1], expectedDigest: 'obsolete' }),
    ).rejects.toThrow(/current/)
    await expect(
      t.mutation(legacy.link, { ...proposals[1], claimKeys: ['headline'] }),
    ).rejects.toThrow('another reviewed motion')
    const second = await t.mutation(legacy.link, proposals[1])
    const linked = (await status())!
    expect(linked.state).toBe('linked')
    expect(new Set(linked.matches.map((m) => m.matterKey)).size).toBe(2)
    expect(
      (await t.query(legacy.audit, { generation, paginationOpts })).page[0]
        .unlinked,
    ).toEqual([])
    await t.mutation(legacy.revoke, { ...audit, linkId: second })
    await t.mutation(legacy.revoke, { ...audit, linkId: second })
    expect((await status())?.state).toBe('partial')
    expect((await status())?.matches).toHaveLength(1)
    expect(await t.run((ctx) => ctx.db.get('receipts', id))).toEqual(original)
    await t.run((ctx) =>
      ctx.db.patch('receipts', id, { headline: 'Corrected agenda headline' }),
    )
    expect((await status())?.state).toBe('conflict')
    expect((await status())?.matches).toEqual([])
    expect(
      (await t.query(legacy.audit, { generation: 'another', paginationOpts }))
        .page[0].state,
    ).toBe('unlinked')
    expect(
      (await t.run((ctx) => ctx.db.get('historyLegacy', second)))?.state,
    ).toBe('revoked')
  })
  test.each(['update', 'correction'] as const)(
    'a later %s preserves the public text and only invalidates an incorrect claim',
    async (action) => {
      const t = harness()
      const row = exhibit(8)
      const receiptSlug = 'settlement-scheduled'
      const id = await publicReceipt(t, receiptSlug, row, [settlementQuote])
      const original = await t.run((ctx) => ctx.db.get('receipts', id))
      const status = () =>
        t.query(legacy.byReceipt, { generation, receiptSlug })
      const before = (await status())!
      const old = await save(t, row)
      const operation = {
        ...audit,
        receiptSlug,
        expectedDigest: before.digest,
        evidenceId: (await proof(t, old.eventKey))._id,
        citationIndex: 1,
        legacyCitationIndex: 0,
        passage: settlementQuote,
        claimKeys: before.unlinked,
      }
      await t.mutation(legacy.link, operation)
      const follow = await save(
        t,
        item('later', ['The commission deferred the settlement.'], 'ongoing', {
          ...lpsc,
          headline: 'Commission deferred the settlement',
        }),
      )
      const evidenceId = (await proof(t, follow.eventKey))._id
      await t.mutation(review.reviewEvent, {
        ...audit,
        evidenceId,
        citationIndex: 0,
        action,
        targetEventKey: old.eventKey,
      })
      expect((await status())?.state).toBe(
        action === 'correction' ? 'conflict' : 'linked',
      )
      if (action === 'correction')
        await expect(t.mutation(legacy.link, operation)).rejects.toThrow(
          'conflicting',
        )
      await t.mutation(review.reviewEvent, {
        ...audit,
        evidenceId,
        citationIndex: 0,
        action: 'split',
      })
      expect((await status())?.state).toBe('linked')
      expect(await t.run((ctx) => ctx.db.get('receipts', id))).toEqual(original)
    },
  )
  test('April counsel and August subpoena slugs resolve to separate primary actions after checking the source passage', async () => {
    const t = harness()
    const originals = [
      {
        receiptSlug:
          'lpsc-approves-up-to-998-000-contract-for-fishman-haygood-in-entergy-case',
        url: 'https://lpsc.louisiana.gov/docs/minutes/April_15_2026_Minutes.pdf',
        page: 5,
        meetingDate: '2026-04-15',
        heading: 'Ex. 13 U-37882 - Entergy Louisiana, LLC, ex parte.',
        amount: 998000,
        quote:
          'the Commission voted to retain Fishman Haygood for $970,000 in fees and $28,000 in expenses for a total not to exceed budget of $998,000.',
      },
      {
        receiptSlug:
          'lpsc-votes-3-1-to-vacate-subpoena-in-entergy-louisiana-case-involving-meta-platforms',
        url: 'https://lpsc.louisiana.gov/docs/minutes/August_12_2026_Minutes.pdf',
        page: 6,
        meetingDate: '2026-08-12',
        heading: 'Ex. 20 U-37882 - Entergy Louisiana, LLC, ex parte.',
        quote:
          'the Commission voted to reverse the Tribunal’s ruling and vacate the subpoena',
      },
    ]
    const matters = new Set<string>()
    for (const { receiptSlug, quote, heading, ...opts } of originals) {
      const input = item(receiptSlug, [heading, quote], 'approved', {
        ...lpsc,
        ...opts,
      })
      const receiptId = await publicReceipt(t, receiptSlug, input, [quote])
      const before = (await t.query(legacy.byReceipt, {
        generation,
        receiptSlug,
      }))!
      const result = await save(t, input)
      const evidence = await proof(t, result.eventKey)
      const operation = {
        ...audit,
        receiptSlug,
        evidenceId: evidence._id,
        citationIndex: 1,
        legacyCitationIndex: 0,
        expectedDigest: before.digest,
        passage: quote,
        claimKeys: before.unlinked,
      }
      if (opts.amount) {
        const wrong = await save(
          t,
          item(
            'different-ceiling',
            [heading, quote, 'The corrected amount is $999,000.'],
            'approved',
            {
              ...opts,
              ...lpsc,
              versionKey: 'revised',
              amount: 999000,
            },
          ),
        )
        await expect(
          t.mutation(legacy.link, {
            ...operation,
            evidenceId: (await proof(t, wrong.eventKey))._id,
          }),
        ).rejects.toThrow(/conflicting/)
        await t.mutation(review.reviewEvent, {
          ...audit,
          action: 'correction',
          evidenceId: evidence._id,
          citationIndex: 1,
          targetEventKey: wrong.eventKey,
        })
      }
      await t.mutation(legacy.link, operation)
      const after = (await t.query(legacy.byReceipt, {
        generation,
        receiptSlug,
      }))!
      expect(after.state).toBe('linked')
      expect(after.citations[0].pageOrSection).toBe('Not stated')
      expect(evidence.citations[1].pageOrSection).toBe('Page ' + opts.page)
      expect(
        (await t.run((ctx) => ctx.db.get('receipts', receiptId)))?.slug,
      ).toBe(receiptSlug)
      matters.add(after.matches[0].matterKey)
    }
    expect(matters.size).toBe(2)
  })

  test('strict negative check: committee motion to deny forwarding cannot publish as final council denial', async () => {
    const q0 =
      'Approval to proceed with the Introduction of Ordinance to add the LUCCC fee of $10.00 per permit.'
    const q1 =
      'A motion to deny forwarding to the full Council for approval was made by Councilman Chase Melancon.'
    const q2 =
      'The motion to deny was seconded by Councilman Joel Robert and passed with no objection.'
    const itemText = '[[Page 5]]\n' + q0 + '\n' + q1 + '\n' + q2
    const url =
      'https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10282,plainText=false)'
    const event = await deriveEvent({
      generation: 'test-gen',
      sourceSlug: 'ascension-parish',
      jurisdictionSlug: 'ascension-parish',
      itemKey: 'asc-fee',
      versionKey: 'v1',
      url,
      title: 'Finance Committee Minutes December 8, 2026',
      meetingDate: '2026-12-08',
      recordKind: 'minutes',
      verifiedAt: Date.now(),
      itemText,
      evidenceText: itemText,
      receipt: cleanDraft({
        status: 'denied',
        headline: 'Ascension Finance Committee blocks proposed $10 permit fee',
        plainEnglishSummary:
          'The committee voted to deny forwarding the $10.00 per permit fee to the full Council.',
        tldrBullets: ['Motion to deny forwarding passed without objection.'],
        citations: [{ quote: q0 }, { quote: q1 }, { quote: q2 }],
        moneyImpact: { amountUsd: 10, summary: '$10.00 per permit fee' },
        nextDeadline: { date: null, action: null },
      }),
    })
    expect(event.hold).toBe('result_needs_evidence')
  })

  test('unique primary-item citation clears when context repeats boilerplate, while duplicate inside the item stays held', async () => {
    const uniqueLine = '(This matter was introduced on 11/19/26).'
    const body = '33. CAL. NO. 35,641 - Capital Budget amendment.'
    const itemText = '[[Page 15]]\n' + body + '\n' + uniqueLine
    const evidenceText =
      '[[Page 15]]\n32. CAL. NO. 35,640 - Neighboring item.\n' +
      uniqueLine +
      '\n\n' +
      itemText
    const url = 'https://council.nola.gov/agenda-dec17.pdf'
    const base = {
      generation: 'test-gen',
      sourceSlug: 'orleans-parish',
      jurisdictionSlug: 'orleans-parish',
      itemKey: 'nola-35641',
      versionKey: 'v1',
      url,
      title: 'Regular Meeting Agenda December 17, 2026',
      meetingDate: '2026-12-17',
      recordKind: 'agenda' as const,
      verifiedAt: Date.now(),
      itemText,
      evidenceText,
      receipt: {
        ...cleanDraft({
          status: 'upcoming_vote',
          headline: 'New Orleans council could vote Dec. 17 on Capital Budget',
          plainEnglishSummary: 'Introduced 11/19/26 for Dec. 17 agenda.',
          tldrBullets: ['On Dec. 17 agenda.'],
          moneyImpact: { amountUsd: null, summary: 'No amount stated.' },
          nextDeadline: { date: '2026-12-17', action: null },
        }),
        citations: [
          { quote: body, pageOrSection: 'Page 15', url },
          { quote: uniqueLine, pageOrSection: 'Page 15', url },
        ],
      } as unknown as Parameters<typeof deriveEvent>[0]['receipt'],
    }
    expect((await deriveEvent(base)).hold).toBeUndefined()
    // Repeated inside the primary item itself remains ambiguous
    const dupItem = itemText + '\n' + uniqueLine
    expect(
      (await deriveEvent({ ...base, itemText: dupItem, evidenceText: dupItem }))
        .hold,
    ).toBe('missing_or_ambiguous_locator')
  })
})
