import { expect, test } from 'vitest'

import { reviewedProjection } from './modelProjection'
import type { ModelReceipt } from './modelSchema'

const url = 'https://example.gov/minutes.pdf'
const vote = {
  url,
  pageOrSection: 'Page 6',
  quote: 'Commissioner Stone voted yes. Hall voted no. The motion passed 3:1.',
}
const primary =
  '[[Page 6]]\n' + vote.quote + '\n23 residents signed up to speak.'
const header = {
  url,
  pageOrSection: 'Page 1',
  quote:
    'PRESENT WERE CHAIRMAN AVERY STONE AND COMMISSIONER KELLY HALL. COMMISSIONER LEE WEST WAS ABSENT.',
}
const evidence = '[[Page 1]]\n' + header.quote + '\n\n' + primary
const draft: ModelReceipt = {
  jurisdictionSlug: 'rapides-parish',
  headline: 'The board approved repairs',
  category: 'contracts_spending',
  status: 'approved',
  plainEnglishSummary: 'The board voted to approve repairs.',
  tldrBullets: [
    'The motion passed 3-1.',
    'Stone voted yes.',
    '23 residents spoke.',
  ],
  moneyImpact: { summary: '' },
  nextDeadline: {},
  citizenHeatScore: 55,
  heatModelScore: 55,
  heatModelSignals: [],
  heatSignals: [],
  heatReason: '',
  citations: [vote],
  videoBrief: { hook: '', beats: [] },
  reviewState: 'verified',
  extractionModel: 'gemini-4-neon',
  reviewModel: 'meta/muse-ember-1.1',
  reviewNotes: '',
  promptVersions: { extraction: 'test', review: 'test' },
  searchText: '23 residents spoke.',
}

test('keeps verified ballot wording and indexes only surviving text, leaving the saved draft intact', () => {
  const original = structuredClone(draft)
  const checked = reviewedProjection(draft, [vote], primary)
  expect(checked.hold).toBeUndefined()
  expect(checked.omittedBullets).toEqual([2])
  expect(checked.receipt.tldrBullets).toEqual(draft.tldrBullets.slice(0, 2))
  expect(checked.receipt.searchText).toContain('3-1')
  expect(checked.receipt.searchText).not.toContain('23')
  expect(draft).toEqual(original)
})
test('requires a matching unit in a real primary citation even when a number appears elsewhere', () => {
  const row = {
    ...vote,
    quote: 'On June 23 the board adopted motion 23 for 23 lots.',
  }
  const cited = '[[Page 6]]\n' + row.quote
  for (const bullet of [
    '23 residents came.',
    '23 local residents came.',
    '23 additional taxpayers voted.',
    'Twenty-three residents came.',
    'On June 23 residents came.',
    'Up to 23–24 residents voted.',
    '𝟚𝟛 residents came.',
    '23% of residents came.',
  ]) {
    expect(
      reviewedProjection({ ...draft, tldrBullets: [bullet] }, [row], cited)
        .omittedBullets,
    ).toEqual([0])
  }
  const actual = {
    ...row,
    quote: 'The board recorded 23 residents and 1.960 acres.',
  }
  expect(
    reviewedProjection(
      {
        ...draft,
        tldrBullets: [
          '23 residents signed in.',
          'It covered a 1.96-acre site.',
        ],
      },
      [actual],
      '[[Page 6]]\n' + actual.quote,
    ).omittedBullets,
  ).toEqual([])
})
test('an uncited or edited name cannot be recovered by combining disconnected pieces', () => {
  const named = {
    ...draft,
    plainEnglishSummary: 'Commissioner Avery Stone voted yes.',
  }
  expect(
    reviewedProjection(named, [vote, header], primary, evidence).hold,
  ).toBeUndefined()
  for (const invalid of [
    { ...header, quote: header.quote.replace('AVERY', 'DREW') },
    { ...header, pageOrSection: 'Page 2' },
    { ...header, url: url + '/different' },
  ])
    expect(
      reviewedProjection(named, [vote, invalid], primary, evidence).hold,
    ).toBe('unsupported_summary')
  expect(reviewedProjection(named, [vote, header], primary).hold).toBe(
    'unsupported_summary',
  )
  expect(
    reviewedProjection(
      named,
      [vote, header],
      primary,
      evidence.replace(header.quote, header.quote + ' ' + header.quote),
    ).hold,
  ).toBe('unsupported_summary')
  for (const claim of [
    'Commissioner Kelly Stone voted yes.',
    'Lee West voted yes.',
    'Taylor voted yes.',
    'The motion was seconded by Taylor.',
    'The mayor Taylor announced the vote.',
    'Mayor Taylor spoke.',
  ]) {
    const result = reviewedProjection(
      { ...draft, headline: claim },
      [vote, header],
      primary,
      evidence,
    )
    expect(result.hold).toBe('unsupported_headline')
    expect(result.receipt.searchText).toEqual('')
  }
})
test('an exact agenda schedule supports a clock and address but never a participant count', () => {
  const appointment = {
    ...header,
    quote:
      'December 16, 2026, 9:00 AM, Civic Center, 400 Main Street, LA 71620',
  }
  const agenda =
    '[[Page 1]]\nCommission agenda\n' + appointment.quote + '\n\n' + primary
  const scheduled = {
    ...draft,
    nextDeadline: {
      action:
        'The meeting opens at 9:00 AM at Civic Center, 400 Main Street, LA 71620.',
    },
    citations: [vote, appointment],
    tldrBullets: ['At 9:00 AM, 400 residents voted.'],
  }
  const checked = reviewedProjection(
    scheduled,
    scheduled.citations,
    primary,
    agenda,
  )
  expect(checked.hold).toBeUndefined()
  expect(checked.omittedBullets).toEqual([0])
  expect(
    reviewedProjection(
      {
        ...scheduled,
        nextDeadline: { action: 'The meeting opens at 9:01 AM.' },
      },
      scheduled.citations,
      primary,
      agenda,
    ).hold,
  ).toBe('unsupported_deadline')
  expect(reviewedProjection(scheduled, [vote], primary, agenda).hold).toBe(
    'unsupported_deadline',
  )
})
test('only the cited year from this amendment table can label the fiscal year', () => {
  const table = {
    ...vote,
    quote:
      'FY 26/27 General Amendments and Separate Amendments (Final Adoption)',
  }
  const source = '[[Page 6]]\n' + table.quote + '\n\n' + primary
  const proposal = {
    ...draft,
    plainEnglishSummary: 'The proposal covered FY 26/27.',
  }
  expect(
    reviewedProjection(proposal, [vote, table], primary, source).hold,
  ).toBeUndefined()
  expect(reviewedProjection(proposal, [vote], primary, source).hold).toBe(
    'unsupported_summary',
  )
  expect(
    reviewedProjection(
      { ...proposal, plainEnglishSummary: 'The proposal covered FY 25/27.' },
      [vote, table],
      primary,
      source,
    ).hold,
  ).toBe('unsupported_summary')
  expect(
    reviewedProjection(
      { ...proposal, plainEnglishSummary: 'The board counted 27 residents.' },
      [vote, table],
      primary,
      source,
    ).hold,
  ).toBe('unsupported_summary')
})
test('blank money does not assert a value, while amounts and spending rows require their own evidence', () => {
  const amount = { ...vote, quote: 'The board approved $2,000 for roofing.' }
  const source = primary + '\n\n[[Page 6]]\n' + amount.quote
  const citations = [vote, amount]
  const project = (moneyImpact: ModelReceipt['moneyImpact']) =>
    reviewedProjection({ ...draft, moneyImpact, citations }, citations, source)
  expect(project({ summary: '', items: [] }).hold).toBeUndefined()
  expect(project({ summary: '', amountUsd: 0 }).hold).toBe('unsupported_money')
  expect(project({ summary: 'The board approved $1,000.' }).hold).toBe(
    'unsupported_money',
  )
  const items = [{ label: 'Roofing', amount: '$2,000', citationIndex: 1 }]
  expect(project({ summary: '', amountUsd: 2000, items }).hold).toBeUndefined()
  expect(
    project({ summary: '', items: [{ ...items[0], citationIndex: 0 }] }).hold,
  ).toBe('unsupported_money')
  expect(
    project({ summary: '', items: [{ ...items[0], amount: '$3,000' }] }).hold,
  ).toBe('unsupported_money')
})
test('unproved or insubstantial drafts stay out of search', () => {
  expect(reviewedProjection(draft, [header], primary, evidence).hold).toBe(
    'missing_primary_evidence',
  )
  const body = {
    ...draft,
    plainEnglishSummary: undefined,
    tldrBullets: ['23 people spoke.', 'Passed.'],
  }
  const checked = reviewedProjection(body, [vote], primary)
  expect(checked.hold).toBe('no_supported_detail')
  expect(checked.receipt.searchText).toBe('')
})

test('a single printed meeting date cannot supply a different day or a count', () => {
  const meeting = '[[Page 1]]\nPublic meeting, December 12, 2026.\n\n' + primary
  const bullets = [
    'They met on December 12, 2026.',
    'They met on Dec. 13.',
    'They met on December 12, 2027.',
    '12 residents attended.',
  ]
  expect(
    reviewedProjection(
      { ...draft, tldrBullets: bullets },
      [vote],
      primary,
      meeting,
    ).omittedBullets,
  ).toEqual([1, 2, 3])
  expect(
    reviewedProjection(
      { ...draft, headline: 'Vote set for December 12, 2026' },
      [vote],
      primary,
      meeting.replace('Public meeting', 'December 9, 2026 or'),
    ).hold,
  ).toBe('unsupported_headline')
})

test('accepts a printed date in the primary item while ignoring adjacent unrelated dates', () => {
  const item = primary + '\nWork starts on February 1, 2027.'
  const source =
    '[[Page 4]]\nThe other project begins on February 2, 2027.\n\n' + item
  const bullets = [
    'Work starts on February 1, 2027.',
    'Work starts on February 2, 2027.',
  ]
  expect(
    reviewedProjection({ ...draft, tldrBullets: bullets }, [vote], item, source)
      .omittedBullets,
  ).toEqual([1])
})

test('supports 2-digit slash dates, possessive proper nouns, dotted section numbers, street addresses, and split page-1 schedule citations', () => {
  const nolaPrimary =
    '[[Page 15]]\n11. ZONING DOCKET NO. 95/26 - S Z & S, LLC\n' +
    '4901 Downman Road in Pine Village, adding Section 21.6.N.2.a and deleting Section 21.6.N.4.\n' +
    'DEFERRED TO THE MEETING OF 12/17/26. (This matter was introduced on 9/21/23).\n' +
    '(Cm. Green, Cn. Deadline 1/4/27).'
  const nolaCitations = [
    {
      url,
      pageOrSection: 'Page 15',
      quote: 'DEFERRED TO THE MEETING OF 12/17/26.',
    },
    {
      url,
      pageOrSection: 'Page 15',
      quote: '(This matter was introduced on 9/21/23).',
    },
    {
      url,
      pageOrSection: 'Page 15',
      quote: '(Cm. Green, Cn. Deadline 1/4/27).',
    },
  ]
  const nola = reviewedProjection(
    {
      ...draft,
      jurisdictionSlug: 'orleans-parish',
      headline: 'Downman Road permit deferred to Dec. 17',
      plainEnglishSummary:
        'Deferred for 4901 Downman Road (Section 21.6.N.2.a and Section 21.6.N.4). Introduced September 21, 2023; deferred to December 17, 2026 ahead of a January 4, 2027 deadline.',
      tldrBullets: ['Deferred to December 17, 2026.'],
      citations: nolaCitations,
    },
    nolaCitations,
    nolaPrimary,
  )
  expect(nola.hold).toBeUndefined()

  const lpscPrimary =
    '[[Page 3]]\nDiscussion and possible vote to ratify votes cast by Commissioner\n' +
    'Francis as representative on the Regional State Committee of the Southwest Power Pool.'
  const lpscEvidence =
    '[[Page 1]]\nDECEMBER 16, 2026, 9:00 AM\n400 CADDO ST, ROOM "B", SHREVEPORT, LA 71101\n\n' +
    lpscPrimary
  const lpscCitations = [
    { url, pageOrSection: 'Page 1', quote: 'DECEMBER 16, 2026, 9:00 AM' },
    {
      url,
      pageOrSection: 'Page 1',
      quote: '400 CADDO ST, ROOM "B", SHREVEPORT, LA 71101',
    },
    {
      url,
      pageOrSection: 'Page 3',
      quote: 'Discussion and possible vote to ratify votes cast by Commissioner',
    },
    {
      url,
      pageOrSection: 'Page 3',
      quote: 'Committee of the Southwest Power Pool.',
    },
  ]
  const lpsc = reviewedProjection(
    {
      ...draft,
      jurisdictionSlug: 'louisiana',
      headline:
        "LPSC could ratify Commissioner Francis's Southwest Power Pool votes Dec. 16",
      plainEnglishSummary:
        'Commissioners could ratify votes cast by Commissioner Francis on December 16, 2026.',
      tldrBullets: ['Possible vote on December 16, 2026.'],
      nextDeadline: {
        date: '2026-12-16',
        action:
          'Discussion and possible vote at 9:00 AM at 400 Caddo St, Room "B", Shreveport, LA 71101.',
      },
      citations: lpscCitations,
    },
    lpscCitations,
    lpscPrimary,
    lpscEvidence,
  )
  expect(lpsc.hold).toBeUndefined()

  const ascPrimary =
    '[[Page 4]]\nApproval to select the lowest responsive bid of $318,737.00 submitted by C&O Marine Construction, LLC for the Improvements to Roddy Road and Expansion to the Amite River Boat Launch Dock - A motion to approve forwarding to the full Council for approval was made by Councilman Todd Varnado.\nThe motion passed with no objection.'
  const ascEvidence =
    '[[Page 1]]\nASCENSION PARISH FINANCE COMMITTEE\nMINUTES\nDecember 8, 2026 - 5:30 PM\n\n' +
    ascPrimary
  const ascCitations = [
    {
      url,
      pageOrSection: 'Page 4',
      quote:
        'Approval to select the lowest responsive bid of $318,737.00 submitted by C&O Marine Construction, LLC for the Improvements to Roddy Road and Expansion to the Amite River Boat Launch Dock - A motion to approve forwarding to the full Council for approval was made by Councilman Todd Varnado.',
    },
    { url, pageOrSection: 'Page 4', quote: 'The motion passed with no objection.' },
  ]
  const asc = reviewedProjection(
    {
      ...draft,
      jurisdictionSlug: 'ascension-parish',
      headline:
        'Ascension committee advances $318,737 Roddy Road and boat launch contract',
      plainEnglishSummary:
        'On December 8, 2026, the Ascension Parish Finance Committee voted to forward a $318,737.00 contract to the full Council. The contract would go to C&O Marine Construction, LLC for Roddy Road improvements and the Amite River Boat Launch Dock expansion.',
      tldrBullets: ['Committee forwarded the $318,737.00 contract.'],
      moneyImpact: { summary: '$318,737.00 contract', amountUsd: 318737 },
      citations: ascCitations,
    },
    ascCitations,
    ascPrimary,
    ascEvidence,
  )
  expect(asc.hold).toBeUndefined()
})
