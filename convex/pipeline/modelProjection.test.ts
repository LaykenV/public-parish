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

test('supports dotted a.m./p.m., leading-zero clocks, meeting addresses, middle civic words, unit forms, and yearless dates', () => {
  // Ouachita Dec 7 courthouse annex restroom: dotted "TIME: 5:30 P.M." + Page 1 address
  const ouachitaPrimary =
    '[[Page 7]]\n2) DISCUSSION/ACTION: Substantial completion for courthouse annex restroom project'
  const ouachitaEvidence =
    '[[Page 1]]\nOUACHITA PARISH POLICE JURY\nDATE: December 7, 2026\nTIME: 5:30 P.M.\nPLACE: 100 Bry Street, Monroe, Louisiana\n\n' +
    ouachitaPrimary
  const ouachitaCitations = [
    {
      url,
      pageOrSection: 'Page 7',
      quote:
        '2) DISCUSSION/ACTION: Substantial completion for courthouse annex restroom project',
    },
    { url, pageOrSection: 'Page 1', quote: 'DATE: December 7, 2026' },
    { url, pageOrSection: 'Page 1', quote: 'TIME: 5:30 P.M.' },
  ]
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'ouachita-parish',
        headline: 'Ouachita Police Jury considers courthouse annex restroom completion',
        plainEnglishSummary:
          'The Ouachita Parish Police Jury will consider substantial completion for the courthouse annex restroom project on December 7, 2026.',
        tldrBullets: ['Meeting at 5:30 p.m. on December 7, 2026.'],
        nextDeadline: {
          date: '2026-12-07',
          action: 'Ouachita Parish Police Jury meeting at 5:30 P.M., 100 Bry Street, Monroe',
        },
        citations: ouachitaCitations,
      },
      ouachitaCitations,
      ouachitaPrimary,
      ouachitaEvidence,
    ).hold,
  ).toBeUndefined()
  // Wrong clock minute still rejected
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'ouachita-parish',
        nextDeadline: {
          date: '2026-12-07',
          action: 'Ouachita Parish Police Jury meeting at 5:31 P.M., 100 Bry Street, Monroe',
        },
        citations: ouachitaCitations,
      },
      ouachitaCitations,
      ouachitaPrimary,
      ouachitaEvidence,
    ).hold,
  ).toBe('unsupported_deadline')

  // Plaquemines dotted p.m. + Hwy. 15 address + yearless Dec. 22 date (and strict year check)
  const plaqPrimary =
    '[[Page 3]]\nBids are scheduled to close on December 22.\nThe 2026 General Fund, Operating Revenue Budget covers Diamond Park.'
  const plaqEvidence =
    '[[Page 1]]\nNOTICE IS HEREBY GIVEN that a meeting of the Plaquemines Parish Council will be held at 18055 Hwy. 15, Pointe-a-la-Hache at 2:00 p.m. on December 10, 2026.\n\n' +
    plaqPrimary
  const plaqCitations = [
    {
      url,
      pageOrSection: 'Page 3',
      quote: 'Bids are scheduled to close on December 22.',
    },
    {
      url,
      pageOrSection: 'Page 3',
      quote: 'The 2026 General Fund, Operating Revenue Budget covers Diamond Park.',
    },
    {
      url,
      pageOrSection: 'Page 1',
      quote:
        'NOTICE IS HEREBY GIVEN that a meeting of the Plaquemines Parish Council will be held at 18055 Hwy. 15, Pointe-a-la-Hache at 2:00 p.m. on December 10, 2026.',
    },
  ]
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'plaquemines-parish',
        headline: 'Diamond Park bids close Dec. 22',
        plainEnglishSummary:
          'The 2026 General Fund Operating Revenue Budget covers Diamond Park, and bids close December 22.',
        tldrBullets: ['Bids close Dec. 22.'],
        nextDeadline: {
          date: '2026-12-10',
          action: 'Council meeting at 2:00 p.m., 18055 Hwy. 15, Pointe-a-la-Hache',
        },
        citations: plaqCitations,
      },
      plaqCitations,
      plaqPrimary,
      plaqEvidence,
    ).hold,
  ).toBeUndefined()
  // Invented year on a yearless source date must still fail
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'plaquemines-parish',
        plainEnglishSummary: 'Bids are scheduled to close on December 22, 2026.',
        citations: plaqCitations,
      },
      plaqCitations,
      plaqPrimary,
      plaqEvidence,
    ).hold,
  ).toBe('unsupported_summary')

  // Section 1 leading-zero clock + St. Bernard "Judge" in street address + middle civic words + unit forms + 45mph + 2027 contract + Increases FY
  const mixedPrimary =
    '[[Section 1]]\nVerot School Road and Arena Operations Special Revenue Fund and Civil Service Pay Plan.\n' +
    'Raise speed limit to 45mph. 10 years, 11.09 mills tax, eight speakers, six projects, two-acre parcel, renew locations 29-36 for calendar year 2027, FY 26/27 operating budget.\n' +
    'Andy Bajnauth, City Engineer, reviewed the plan.'
  const mixedEvidence =
    '[[Section 1]]\nJOINT GOVERNMENTAL AFFAIRS - COMMUNITY DEVELOPMENT COMMITTEE\nTHURSDAY, DECEMBER 10, 2026\n09:45 A.M.\n8201 West Judge Perez Drive, Chalmette, LA 70043\n\n' +
    mixedPrimary
  const mixedCitations = [
    {
      url,
      pageOrSection: 'Section 1',
      quote:
        'Verot School Road and Arena Operations Special Revenue Fund and Civil Service Pay Plan.',
    },
    {
      url,
      pageOrSection: 'Section 1',
      quote:
        'Raise speed limit to 45mph. 10 years, 11.09 mills tax, eight speakers, six projects, two-acre parcel, renew locations 29-36 for calendar year 2027, FY 26/27 operating budget.',
    },
    {
      url,
      pageOrSection: 'Section 1',
      quote: 'Andy Bajnauth, City Engineer, reviewed the plan.',
    },
    { url, pageOrSection: 'Section 1', quote: '09:45 A.M.' },
  ]
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'st-bernard-parish',
        headline:
          'Verot School Road 10-year 11.09-mill plan with 45mph limit and Arena Operations Special Revenue Fund',
        plainEnglishSummary:
          'City Engineer Andy Bajnauth reviewed the Civil Service Pay Plan, eight-speaker rule, six city projects, and two-acre parcel for the proposed 2027 contract renewal.',
        tldrBullets: ['Joint Governmental Affairs - Community Development Committee meets at 9:45 a.m.'],
        moneyImpact: { summary: 'Increases FY 26/27 operating budget.' },
        nextDeadline: {
          date: '2026-12-10',
          action: 'Committee meeting at 9:45 a.m. at 8201 West Judge Perez Drive, Chalmette',
        },
        citations: mixedCitations,
      },
      mixedCitations,
      mixedPrimary,
      mixedEvidence,
    ).hold,
  ).toBeUndefined()
})

test('strict negative checks: attached unit mismatch (45mph vs 45 MW), anchored/verified document IDs, and Calcasieu four vs five structures', () => {
  // 45mph must never pass "45 MW" or "45 residents", while passing "45 mph" / "45mph"
  const speedCitation = {
    url,
    pageOrSection: 'Page 1',
    quote: 'Adopt a resolution to raise the speed limit to 45mph.',
  }
  const speedPrimary = '[[Page 1]]\n' + speedCitation.quote
  expect(
    reviewedProjection(
      {
        ...draft,
        headline: 'Council considers 45 MW limit',
        plainEnglishSummary: 'Council considers a 45 MW rule.',
        tldrBullets: ['Limit set at 45 MW.'],
        citations: [speedCitation],
      },
      [speedCitation],
      speedPrimary,
    ).hold,
  ).toBe('unsupported_headline')
  expect(
    reviewedProjection(
      {
        ...draft,
        headline: 'Council considers 45 mph speed limit',
        plainEnglishSummary: 'Council considers raising the speed limit to 45mph.',
        tldrBullets: ['Speed limit raised to 45 mph.'],
        citations: [speedCitation],
      },
      [speedCitation],
      speedPrimary,
    ).hold,
  ).toBeUndefined()

  // Citation with no number must reject "The board voted to approve project 54321."
  const noNumCitation = {
    url,
    pageOrSection: 'Page 2',
    quote: 'The board voted to approve the drainage project.',
  }
  const noNumPrimary = '[[Page 2]]\n' + noNumCitation.quote
  expect(
    reviewedProjection(
      {
        ...draft,
        headline: 'The board voted to approve project 54321.',
        plainEnglishSummary: 'The board approved the drainage project.',
        tldrBullets: ['Drainage project approved.'],
        citations: [noNumCitation],
      },
      [noNumCitation],
      noNumPrimary,
    ).hold,
  ).toBe('unsupported_headline')
  // Unanchored earlier prefix ("project ") must not allow an unsupported later count
  expect(
    reviewedProjection(
      {
        ...draft,
        headline: 'The drainage project affects 54321 homes.',
        plainEnglishSummary: 'The board approved the drainage project.',
        tldrBullets: ['Drainage project approved.'],
        citations: [noNumCitation],
      },
      [noNumCitation],
      noNumPrimary,
    ).hold,
  ).toBe('unsupported_headline')
  expect(
    reviewedProjection(
      {
        ...draft,
        headline: 'The project will add 450 parking spaces.',
        plainEnglishSummary: 'The board approved the drainage project.',
        tldrBullets: ['Drainage project approved.'],
        citations: [noNumCitation],
      },
      [noNumCitation],
      noNumPrimary,
    ).hold,
  ).toBe('unsupported_headline')

  // Wrong-payee regression: moneyImpact.items must match names ONLY in the indexed quote
  const acmeQuote = 'Approved $500,000 contract with Acme Paving LLC for road work.'
  const betaQuote = 'Approved $200,000 contract with Beta Construction Inc for drainage.'
  const multiPayeePrimary = '[[Page 4]]\n' + acmeQuote + '\n' + betaQuote
  const multiPayeeCits = [
    { url, pageOrSection: 'Page 4', quote: acmeQuote },
    { url, pageOrSection: 'Page 4', quote: betaQuote },
  ]
  expect(
    reviewedProjection(
      {
        ...draft,
        headline: 'Board approves paving and drainage contracts',
        plainEnglishSummary:
          'Board approved $500,000 with Acme Paving LLC and $200,000 with Beta Construction Inc.',
        tldrBullets: ['Two contracts approved.'],
        moneyImpact: {
          summary: '$500,000 and $200,000 contracts.',
          items: [
            {
              label: 'Beta Construction Inc road work',
              amount: '$500,000',
              citationIndex: 0,
            },
          ],
        },
        citations: multiPayeeCits,
      },
      multiPayeeCits,
      multiPayeePrimary,
    ).hold,
  ).toBe('unsupported_money')
  expect(
    reviewedProjection(
      {
        ...draft,
        headline: 'Board approves paving and drainage contracts',
        plainEnglishSummary:
          'Board approved $500,000 with Acme Paving LLC and $200,000 with Beta Construction Inc.',
        tldrBullets: ['Two contracts approved.'],
        moneyImpact: {
          summary: '$500,000 and $200,000 contracts.',
          items: [
            {
              label: 'Acme Paving LLC road work',
              amount: '$500,000',
              citationIndex: 0,
            },
          ],
        },
        citations: multiPayeeCits,
      },
      multiPayeeCits,
      multiPayeePrimary,
    ).hold,
  ).toBeUndefined()

  // Single-word payee regression on moneyImpact.items: reject uncited single-word
  // payees ("Entergy", "Entergy Louisiana", "SWEPCO") while accepting exact quote controls
  const clecoQuote = 'Approved $500,000 contract with Cleco Power for road work.'
  const clecoPrimary = '[[Page 4]]\n' + clecoQuote
  const clecoCits = [{ url, pageOrSection: 'Page 4', quote: clecoQuote }]
  const clecoItem = (label: string) =>
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'rapides-parish',
        headline: 'Board approves $500,000 Cleco Power road work contract',
        plainEnglishSummary:
          'Board approved a $500,000 contract with Cleco Power for road work.',
        tldrBullets: ['Approved $500,000 contract with Cleco Power.'],
        moneyImpact: {
          summary: '$500,000 contract with Cleco Power for road work.',
          items: [{ label, amount: '$500,000', citationIndex: 0 }],
        },
        citations: clecoCits,
      },
      clecoCits,
      clecoPrimary,
    ).hold
  for (const wrongLabel of [
    'Entergy road work',
    'Entergy Louisiana road work',
    'SWEPCO road work',
  ]) {
    expect(clecoItem(wrongLabel)).toBe('unsupported_money')
  }
  expect(clecoItem('Cleco Power road work')).toBeUndefined()
  expect(clecoItem('Road work')).toBeUndefined()

  // Calcasieu four properties with five structures: reject "four structures" verbatim
  // and reject unstated "five structures", while accepting "five structures" when explicitly stated
  const calcPrimary =
    '[[Page 1]]\n1.A 910 Kingery Road (one house and one accessory building).\n' +
    '1.B 7421 Andrew Lane (one manufactured home with addition).\n' +
    '1.C 2231 Hillary Drive (one manufactured home).\n' +
    '[[Page 2]]\n1.D 2235 Ethel Street (one house).'
  const calcCitations = [
    {
      url,
      pageOrSection: 'Page 1',
      quote: '1.A 910 Kingery Road (one house and one accessory building).',
    },
    {
      url,
      pageOrSection: 'Page 1',
      quote: '1.B 7421 Andrew Lane (one manufactured home with addition).',
    },
    {
      url,
      pageOrSection: 'Page 1',
      quote: '1.C 2231 Hillary Drive (one manufactured home).',
    },
    {
      url,
      pageOrSection: 'Page 2',
      quote: '1.D 2235 Ethel Street (one house).',
    },
  ]
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'calcasieu-parish',
        headline: 'Calcasieu Parish sets hearing to condemn four structures',
        plainEnglishSummary: 'The hearing covers four structures.',
        tldrBullets: ['Four structures listed.'],
        citations: calcCitations,
      },
      calcCitations,
      calcPrimary,
    ).hold,
  ).toBe('unsupported_headline')
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'calcasieu-parish',
        headline: 'Calcasieu Parish sets hearing to condemn five structures',
        plainEnglishSummary: 'The hearing covers five structures.',
        tldrBullets: ['Five structures listed.'],
        citations: calcCitations,
      },
      calcCitations,
      calcPrimary,
    ).hold,
  ).toBe('unsupported_headline')
  const explicitFiveCitation = {
    url,
    pageOrSection: 'Page 1',
    quote:
      'Hold a public hearing to consider condemning five structures across four properties.',
  }
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'calcasieu-parish',
        headline: 'Calcasieu Parish sets hearing to condemn five structures',
        plainEnglishSummary:
          'The hearing covers five structures across four properties.',
        tldrBullets: ['Five structures across four properties.'],
        citations: [explicitFiveCitation],
      },
      [explicitFiveCitation],
      '[[Page 1]]\n' + explicitFiveCitation.quote,
    ).hold,
  ).toBeUndefined()
})

test('primary citation stays valid when neighboring context repeats boilerplate on the same page', () => {
  const nolaPrimary =
    '[[Page 15]]\n33. CAL. NO. 35,641 - Capital Budget amendment.\n(This matter was introduced on 11/19/26).'
  const nolaEvidence =
    '[[Page 15]]\n32. CAL. NO. 35,640 - Unrelated item.\n(This matter was introduced on 11/19/26).\n\n' +
    nolaPrimary
  const nolaCitations = [
    {
      url,
      pageOrSection: 'Page 15',
      quote: '(This matter was introduced on 11/19/26).',
    },
  ]
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'orleans-parish',
        headline: 'Capital Budget amendment introduced Nov. 19',
        plainEnglishSummary:
          'The Capital Budget amendment was introduced on November 19, 2026.',
        tldrBullets: ['Introduced November 19, 2026.'],
        citations: nolaCitations,
      },
      nolaCitations,
      nolaPrimary,
      nolaEvidence,
    ).hold,
  ).toBeUndefined()
})

test('allows exact room numbers only from a cited schedule and rejects wrong, uncited, or unrelated quantities', () => {
  const ebrHeader =
    '[[Page 1]]\nPLANNING AND ZONING COMMISSION MEETING\n222 St. Louis Street, Room 348\nMonday, January 25, 2027\n5:00 P.M.'
  const scheduleCits = [
    { url, pageOrSection: 'Page 1', quote: 'Monday, January 25, 2027' },
    { url, pageOrSection: 'Page 1', quote: '222 St. Louis Street, Room 348' },
    { url, pageOrSection: 'Page 1', quote: '5:00 P.M.' },
  ]

  // 1. EBR Jan 25 9918 Burbank Drive: passes with cited Room 348 + 5:00 P.M.
  const burbankPrimary =
    '[[Page 2]]\n10. Case 42-26 9918 Burbank Drive (Deferred by the Planning Commission November 16 and December 14) To rezone from Light Commercial One (LC1) to Heavy Commercial One (HC1).'
  const burbankEvidence = ebrHeader + '\n\n' + burbankPrimary
  const burbankCits = [
    {
      url,
      pageOrSection: 'Page 2',
      quote:
        '10. Case 42-26 9918 Burbank Drive (Deferred by the Planning Commission November 16',
    },
    ...scheduleCits,
  ]
  const burbankDraft: ModelReceipt = {
    ...draft,
    jurisdictionSlug: 'east-baton-rouge-parish',
    headline: '9918 Burbank Drive rezoning is on the Jan. 25 agenda',
    plainEnglishSummary:
      'A request to rezone 9918 Burbank Drive from Light Commercial One to Heavy Commercial One is on the January 25, 2027 Planning and Zoning Commission consent agenda. The item was previously deferred on November 16 and December 14.',
    tldrBullets: ['Rezoning request on the January 25, 2027 agenda.'],
    nextDeadline: {
      date: '2027-01-25',
      action:
        'Planning and Zoning Commission meeting at 5:00 P.M. at 222 St. Louis Street, Room 348',
    },
    citations: burbankCits,
  }
  expect(
    reviewedProjection(burbankDraft, burbankCits, burbankPrimary, burbankEvidence)
      .hold,
  ).toBeUndefined()

  // 2. EBR Jan 25 Rouzan: passes with cited Room 348 + 5:00 P.M.
  const rouzanPrimary =
    '[[Page 3]]\n16. TND-1-07 Rouzan, Concept Plan Revision 19 (Deferred by Councilmember Racca on December 14) Proposed increases the overall unit count from 805 to 884 and reduces commercial and office area.'
  const rouzanEvidence = ebrHeader + '\n\n' + rouzanPrimary
  const rouzanCits = [
    ...scheduleCits,
    {
      url,
      pageOrSection: 'Page 3',
      quote:
        '16. TND-1-07 Rouzan, Concept Plan Revision 19 (Deferred by Councilmember Racca',
    },
    {
      url,
      pageOrSection: 'Page 3',
      quote: 'Proposed increases the overall unit count from 805 to 884 and',
    },
  ]
  const rouzanDraft: ModelReceipt = {
    ...draft,
    jurisdictionSlug: 'east-baton-rouge-parish',
    headline:
      'Rouzan plan revision on Jan. 25 agenda would raise units from 805 to 884',
    plainEnglishSummary:
      'A proposed revision to the Rouzan concept plan is on the Planning and Zoning Commission agenda for January 25, 2027. The proposal would increase the overall unit count from 805 to 884 and reduce the commercial and office area. Councilmember Racca previously deferred the item on December 14.',
    tldrBullets: ['Would increase unit count from 805 to 884.'],
    nextDeadline: {
      date: '2027-01-25',
      action:
        'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348',
    },
    citations: rouzanCits,
  }
  expect(
    reviewedProjection(rouzanDraft, rouzanCits, rouzanPrimary, rouzanEvidence)
      .hold,
  ).toBeUndefined()

  // 3. Reject wrong room numbers, suffixes on draft side, and shortcut bypasses
  // (Case 42-26 figures, year 2027, Room No./# prefixes, and alphanumeric suffixes)
  for (const wrongAction of [
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 349',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 34',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 3480',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348-B',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348A',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348 B',
    'Planning and Zoning Commission meeting in Room 348 A at 5:00 P.M., 222 St. Louis Street',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 42',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 26',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 42-26',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room No. 42',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room #42',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 2027',
  ]) {
    expect(
      reviewedProjection(
        {
          ...burbankDraft,
          nextDeadline: { date: '2027-01-25', action: wrongAction },
        },
        burbankCits,
        burbankPrimary,
        burbankEvidence,
      ).hold,
    ).toBe('unsupported_deadline')
  }

  // 3b. Reject truncated room when cited schedule carries a suffix (Room 348-B / 348A / 348 B)
  for (const suffixedRoom of ['Room 348-B', 'Room 348A', 'Room 348 B']) {
    const suffixedHeader = ebrHeader.replace('Room 348', suffixedRoom)
    const suffixedEvidence = suffixedHeader + '\n\n' + burbankPrimary
    const suffixedCits = burbankCits.map((c) => ({
      ...c,
      quote: c.quote.replace('Room 348', suffixedRoom),
    }))
    expect(
      reviewedProjection(
        { ...burbankDraft, citations: suffixedCits },
        suffixedCits,
        burbankPrimary,
        suffixedEvidence,
      ).hold,
    ).toBe('unsupported_deadline')
    expect(
      reviewedProjection(
        {
          ...burbankDraft,
          citations: suffixedCits,
          nextDeadline: {
            date: '2027-01-25',
            action: `Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, ${suffixedRoom}`,
          },
        },
        suffixedCits,
        burbankPrimary,
        suffixedEvidence,
      ).hold,
    ).toBeUndefined()
  }

  // 4. Reject uncited room even when Room 348 appears in opening-page evidence
  const uncitedRoomCits = [
    burbankCits[0],
    { url, pageOrSection: 'Page 1', quote: 'Monday, January 25, 2027' },
    { url, pageOrSection: 'Page 1', quote: '222 St. Louis Street' },
    { url, pageOrSection: 'Page 1', quote: '5:00 P.M.' },
  ]
  expect(
    reviewedProjection(
      { ...burbankDraft, citations: uncitedRoomCits },
      uncitedRoomCits,
      burbankPrimary,
      burbankEvidence,
    ).hold,
  ).toBe('unsupported_deadline')

  // 5. Reject unrelated quantities reusing the room number (with or without units)
  for (const badAction of [
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348 seats',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348 on 348 lots',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348 for 348 residents',
    'Planning and Zoning Commission meeting at 5:00 P.M., 222 St. Louis Street, Room 348 with 348',
  ]) {
    expect(
      reviewedProjection(
        {
          ...burbankDraft,
          nextDeadline: { date: '2027-01-25', action: badAction },
        },
        burbankCits,
        burbankPrimary,
        burbankEvidence,
      ).hold,
    ).toBe('unsupported_deadline')
  }

  // 6. Zachary-Slaughter land-use item lacks address/time citations and stays held
  const zachPrimary =
    '[[Page 2]]\n8. PA-2-27 24160 Zachary-Slaughter Highway and 24400-24500 Jacocks Road To amend the Comprehensive Land Use Plan from Agricultural/Rural to Commercial, located in Council District 1.'
  const zachEvidence = ebrHeader + '\n\n' + zachPrimary
  const zachCits = [
    { url, pageOrSection: 'Page 1', quote: 'Monday, January 25, 2027' },
    {
      url,
      pageOrSection: 'Page 2',
      quote: 'the Comprehensive Land Use Plan from Agricultural/Rural to Commercial,',
    },
    {
      url,
      pageOrSection: 'Page 2',
      quote:
        '8. PA-2-27 24160 Zachary-Slaughter Highway and 24400-24500 Jacocks Road',
    },
  ]
  expect(
    reviewedProjection(
      {
        ...draft,
        jurisdictionSlug: 'east-baton-rouge-parish',
        headline:
          'Land-use change on Zachary-Slaughter Highway is on the Jan. 25 agenda',
        plainEnglishSummary:
          'The East Baton Rouge Planning and Zoning Commission could vote Jan. 25, 2027, on a proposed land-use change for 24160 Zachary-Slaughter Highway and 24400-24500 Jacocks Road. The proposal would change the Comprehensive Land Use Plan for those properties from Agricultural/Rural to Commercial.',
        tldrBullets: ['Proposed land-use change from Agricultural/Rural to Commercial.'],
        nextDeadline: {
          date: '2027-01-25',
          action:
            'Planning and Zoning Commission meeting at 5:00 P.M. at 222 St. Louis Street, Room 348',
        },
        citations: zachCits,
      },
      zachCits,
      zachPrimary,
      zachEvidence,
    ).hold,
  ).toBe('unsupported_deadline')
})
