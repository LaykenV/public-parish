import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import type { Doc } from '../_generated/dataModel'
import { cleanDraft } from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import { matchesReceiptEvidence, recordVerifiedHistory } from './history'
import { deriveEvent } from './matterEvidence'
import type { VerifiedHistoryInput } from './matterEvidence'

const generation = 'december'
const url =
  'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M_City_Council_26-12-01_MINUTES.pdf'
const verifiedAt = Date.parse('2026-12-17T17:00:00Z')

// Exact primary items and the original citation order from the Dec. 1
// New Orleans minutes. The second item's date came from the page 1 header.
const nola = {
  '54': {
    itemText:
      '[[Page 32]]\n54. CAL. NO. 35,665 - BY: COUNCILMEMBER WILLARD (BY REQUEST)\nBrief:\nAn Ordinance authorizing the Mayor of the City of New Orleans to enter into a Cooperative Endeavor\nAgreement between the City of New Orleans (the “City”), and Arts Council of New Orleans (“Arts\nCouncil”), for a term greater than one year, for the public purpose of promoting public art by\nestablishing the procedure and funding for the execution and acquisition of works of art in public places\nin the City of New Orleans, as more fully detailed in the Cooperative Endeavor Agreement form Exhibit\n“A”; and otherwise to provide with respect thereto.\nAnnotation:\n(This matter was introduced on 11/19/26).\n35665 - 30852 M.C.S.\nMOVED BY: Willard\nSECONDED BY: Green, Jr.\nACTION: ADOPTED\nYEAS: McCarron, Willard, Harris, Green Jr., Morrell - 5\nNAYS: 0\nABSENT: King III, Hughes - 2\nABSTAIN: 0\nRECUSED: 0\nAND THE MOTION PASSED.\n',
    quotes: [
      'An Ordinance authorizing the Mayor of the City of New Orleans to enter into a Cooperative Endeavor Agreement between the City of New Orleans (the “City”), and Arts Council of New Orleans (“Arts Council”), for a term greater than one year, for the public purpose of promoting public art by establishing the procedure and funding for the execution and acquisition of works of art in public places in the City of New Orleans, as more fully detailed in the Cooperative Endeavor Agreement form Exhibit “A”; and otherwise to provide with respect thereto.',
      'ACTION: ADOPTED',
      'YEAS: McCarron, Willard, Harris, Green Jr., Morrell - 5',
    ],
  },
  '58': {
    itemText:
      '[[Page 34]]\n58. MOTION - NO. M-26-500 - BY: COUNCILMEMBERS WILLARD AND HARRIS\nBrief:\nIn accordance with Council Rule 42, the Council finds an immediate and emergent need for a\nprofessional services agreement to provide the accounting and auditing services for fiscal year 2026\ncontemplated by the agreements between the Council and Bruno, CRI, and Luther Speight; and\ndirecting and authorizing the Council President to execute an emergency professional services\nagreement for a term of up to one year to provide the foregoing services at the rate of the expired\ncontracts.\nAnnotation:\n(This matter was introduced on 12/1/26).\nM-26-500\nMOVED BY: Willard\nSECONDED BY: Harris\nACTION: ADOPTED\nYEAS: Harris, Green Jr., McCarron, Morrell, Willard - 5\nNAYS: 0\nABSENT: King III, Hughes - 2\nABSTAIN: 0\nRECUSED: 0\nAND THE MOTION PASSED.\n',
    quotes: [
      'professional services agreement to provide the accounting and auditing services for fiscal year 2026',
      'YEAS: Harris, Green Jr., McCarron, Morrell, Willard - 5',
      'agreement for a term of up to one year to provide the foregoing services at the rate of the expired',
      'on Tuesday, December 1, 2026 at 10:10 AM',
      'contemplated by the agreements between the Council and Bruno, CRI, and Luther Speight; and',
      'ACTION: ADOPTED',
    ],
  },
}

function council(
  label: keyof typeof nola,
  text = nola[label].itemText,
  claim = 'Council voted 5-0.',
  bullet = label === '54'
    ? 'The vote passed 5-0, with Councilmembers King III and Hughes absent.'
    : 'The council adopted the contract.',
) {
  const quotes = nola[label].quotes
  const citations = quotes.map((quote, i) => ({
    quote,
    url,
    pageOrSection: label === '54' ? 'Page 32' : i === 3 ? 'Page 1' : 'Page 34',
  }))
  const reviewed = {
    headline: 'Council approves proposal',
    plainEnglishSummary: claim,
    tldrBullets: [bullet],
    status: 'approved' as const,
    citations,
    nextDeadline: {},
    moneyImpact: { summary: 'No amount stated.' },
  }
  const evidenceText =
    label === '54' ? text : '[[Page 1]]\n' + quotes[3] + '\n\n' + text
  const record: VerifiedHistoryInput = {
    generation,
    sourceSlug: 'orleans-parish',
    jurisdictionSlug: 'orleans-parish',
    verifiedAt,
    itemKey: label,
    versionKey: '2026-12-01',
    url,
    title: 'December 1 City Council minutes',
    meetingDate: '2026-12-01',
    recordKind: 'minutes',
    receipt: cleanDraft({
      ...reviewed,
      nextDeadline: { date: null, action: null },
      moneyImpact: { summary: 'No amount stated.', amountUsd: null },
    }),
    itemText: text,
    evidenceText,
  }
  return { record, reviewed }
}

function setup() {
  const t = convexTest(schema, modules)
  const save = (input: VerifiedHistoryInput) =>
    t.run(async (ctx) => {
      const result = await recordVerifiedHistory(ctx, input)
      const evidence = await ctx.db
        .query('historyEvidence')
        .withIndex('by_generation_and_itemKey', (q) =>
          q.eq('generation', generation).eq('itemKey', input.itemKey),
        )
        .first()
      if (!evidence) throw new Error('No proof.')
      const event = await ctx.db
        .query('historyEvents')
        .withIndex('by_generation_and_eventKey', (q) =>
          q.eq('generation', generation).eq('eventKey', result.eventKey),
        )
        .unique()
      const matter = await ctx.db
        .query('historyMatters')
        .withIndex('by_generation_and_matterKey', (q) =>
          q.eq('generation', generation).eq('matterKey', result.matterKey),
        )
        .unique()
      return { result, evidence, event, matter }
    })
  return { save }
}

describe('one cited roll call from the same primary motion and page', () => {
  test.each(['54', '58'] as const)(
    'New Orleans item %s keeps every original quote, including six on item 58',
    async (label) => {
      const { save } = setup()
      const { record, reviewed } = council(label)
      const { result, event, evidence } = await save(record)
      expect(result.held).toBe(false)
      expect(event).toMatchObject({ action: 'approved', tally: '5-0' })
      const count = reviewed.citations.length
      expect(evidence.citations.slice(0, count)).toEqual(reviewed.citations)
      expect(evidence.headingCitationIndex).toBe(count)
      expect(evidence.rollCall).toMatchObject({
        citationIndex: count + 1,
        anchorIndex: 1,
        nays: [],
        absent: ['King III', 'Hughes'],
      })
      expect(evidence.rollCall?.yeas).toHaveLength(5)
      expect(evidence.citations).toHaveLength(count + 2)
      const supplement = evidence.citations[count + 1]
      expect(supplement).toMatchObject({
        url,
        pageOrSection: label === '54' ? 'Page 32' : 'Page 34',
      })
      expect(supplement.quote).toContain(
        'NAYS: 0\nABSENT: King III, Hughes - 2',
      )
      expect(record.itemText).toContain(supplement.quote)
      expect(matchesReceiptEvidence(evidence, reviewed, record.itemText)).toBe(
        true,
      )
      expect((await save(record)).result).toEqual(result)
    },
  )
  test('the model prefix, recorded lists, closing lines, anchor and sealed segment must agree', async () => {
    const { save } = setup()
    const { record, reviewed } = council('54')
    const { evidence } = await save(record)
    const call = evidence.rollCall!
    const supplement = evidence.citations[call.citationIndex]
    const alter = (changed: Partial<typeof supplement>) => ({
      ...evidence,
      citations: [
        ...evidence.citations.slice(0, -1),
        { ...supplement, ...changed },
      ],
    })
    const swappedHeading = {
      ...evidence,
      citations: evidence.citations.map((c, i) =>
        i === evidence.headingCitationIndex
          ? { ...c, quote: '54. CAL. NO. 35,666' }
          : c,
      ),
    }
    expect(
      matchesReceiptEvidence(swappedHeading, reviewed, record.itemText),
    ).toBe(false)
    const malformed: Doc<'historyEvidence'>[] = [
      { ...evidence, rollCall: undefined },
      {
        ...evidence,
        rollCall: undefined,
        citations: evidence.citations.slice(0, -1),
      },
      { ...evidence, headingCitationIndex: call.citationIndex },
      { ...evidence, rollCall: { ...call, anchorIndex: 0 } },
      { ...evidence, rollCall: { ...call, anchorIndex: 2 } },
      { ...evidence, rollCall: { ...call, citationIndex: 3 } },
      { ...evidence, rollCall: { ...call, absent: ['Hughes'] } },
      { ...evidence, rollCall: { ...call, nays: ['Hughes'] } },
      { ...evidence, citations: [...evidence.citations, supplement] },
      {
        ...evidence,
        citations: [...reviewed.citations]
          .reverse()
          .concat(evidence.citations.slice(3)),
      },
      alter({ url: 'https://example.test/other' }),
      alter({ pageOrSection: 'Page 34' }),
      alter({ quote: supplement.quote.replace('Hughes', 'Smith') }),
      alter({ quote: supplement.quote.replace('NAYS: 0', 'NAYS: 1') }),
      alter({ quote: supplement.quote.replace('AND THE MOTION PASSED.', '') }),
      alter({ quote: supplement.quote + '\nNEXT MOTION' }),
    ]
    for (const modified of malformed)
      expect(matchesReceiptEvidence(modified, reviewed)).toBe(false)
    expect(
      matchesReceiptEvidence(
        evidence,
        { ...reviewed, plainEnglishSummary: 'Council voted 5-1.' },
        record.itemText,
      ),
    ).toBe(false)
    expect(
      matchesReceiptEvidence(evidence, reviewed, nola['58'].itemText),
    ).toBe(false)
    expect(
      matchesReceiptEvidence(
        evidence,
        reviewed,
        record.itemText?.replace('NAYS: 0', 'NAYS: 1'),
      ),
    ).toBe(false)
  })
  test('a missing, partial, inconsistent or neighboring vote cannot supply a tally', async () => {
    const text = nola['54'].itemText
    const before = text.slice(0, text.indexOf('NAYS:'))
    const after = text.slice(text.indexOf('NAYS:'))
    for (const primary of [
      before,
      before + '[[Page 33]]\n' + after,
      before + '[[Page 32]]\n' + after,
      before + '55. MOTION - NO. M-26-501\n' + after,
      before + 'NAYS: 2\n' + after,
      text.replace(
        'MOVED BY: Willard',
        '55. RESOLUTION NO. 1234\nMOVED BY: Willard',
      ),
      text.replace('NAYS: 0', 'NAYS: 1'),
      text.replace('NAYS: 0', 'NAYS: Hughes - 1'),
      text.replace('King III, Hughes - 2', 'King III - 2'),
      text +
        '\n55. MOTION - NO. M-26-501\nACTION: REJECTED\nYEAS: 0\nNAYS: Harris - 1\n',
    ]) {
      const { record } = council('54', primary)
      const event = await deriveEvent(record)
      expect(event.hold).toBeDefined()
      expect(event.rollCall).toBeUndefined()
      expect(event.tally).toBeUndefined()
    }
    const { record } = council('54', before)
    expect(
      (
        await deriveEvent({
          ...record,
          evidenceText: '[[Page 32]]\n' + after + '\n\n' + before,
        })
      ).hold,
    ).toBe('tally_needs_evidence')
    const unknown = await deriveEvent(
      council(
        '54',
        before,
        'Council approved the agreement.',
        'No vote totals stated.',
      ).record,
    )
    expect(unknown.hold).toBeUndefined()
    expect(unknown.tally).toBeUndefined()
  })
  test('a second count elsewhere in the primary motion can prevent release', async () => {
    const text = nola['54'].itemText + 'Correction: The motion passed 4-1.'
    const { record } = council('54', text)
    const event = await deriveEvent(record)
    expect(event.hold).toBe('multiple_tallies')
    expect(event.tally).toBeUndefined()
  })
  test.each([
    ['Members voted 5 to 1.', 'The proposal passed.', 'tally_needs_evidence'],
    [
      'Council recorded 4 yeas, 1 nay.',
      'The proposal passed.',
      'tally_needs_evidence',
    ],
    [
      'The proposal passed.',
      'The result was a 4-1 vote.',
      'tally_needs_evidence',
    ],
    [
      'The proposal passed.',
      'The vote passed with Harris and Hughes absent.',
      'absence_needs_evidence',
    ],
    [
      'The proposal passed.',
      'Three council members were absent.',
      'absence_needs_evidence',
    ],
  ])(
    'unproved vote claims stay held in summaries and bullets (%s, %s)',
    async (summary, bullet, reason) => {
      const { record } = council('54', undefined, summary, bullet)
      expect((await deriveEvent(record)).hold).toBe(reason)
    },
  )
  test.each([true, false])(
    'a changed roll call is a conflict even if the count stayed fixed (%s)',
    async (sameCount) => {
      const { save } = setup()
      const { record } = council('58')
      const original = await save(record)
      const text = nola['58'].itemText
        .replace(
          'King III, Hughes - 2',
          sameCount ? 'King III, Harris - 2' : 'King III - 1',
        )
        .replace('NAYS: 0', sameCount ? 'NAYS: 0' : 'NAYS: Hughes - 1')
        .replace(
          'YEAS: Harris,',
          'YEAS: ' + (sameCount ? 'Hughes' : 'Harris') + ',',
        )
      const altered = council(
        '58',
        text,
        sameCount ? 'The vote passed 5-0.' : 'The vote passed 5-1.',
      ).record
      if (sameCount)
        altered.receipt.citations[1].quote =
          altered.receipt.citations[1].quote.replace('Harris', 'Hughes')
      const changed = await save({
        ...altered,
        itemKey: 'revised',
        versionKey: 'replacement',
      })
      expect(changed.result.held).toBe(true)
      expect(changed.event?.tally).toBe(sameCount ? '5-0' : '5-1')
      expect(changed.result.matterKey).toBe(original.result.matterKey)
      expect(changed.result.eventKey).not.toBe(original.result.eventKey)
      expect(changed.matter?.hold).toBe('conflicting_records')
      expect(changed.matter?.currentEventKey).toBeUndefined()
      expect(original.evidence.rollCall?.absent).toEqual(['King III', 'Hughes'])
    },
  )
})

// The Bossier ordinance spans two pages. Plaquemines includes only its
// printed identifier and complete vote excerpt. Lafayette includes the
// table header and one row, which the reader kept in separate segments.
const local = {
  bossier: {
    sourceSlug: 'bossier-city',
    title: 'December 1, 2026 City Council minutes',
    url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-825',
    itemText:
      '[[Page 3]]\nThe following ordinance offered and adopted:\nORDINANCE NO. 160 OF 2026\nAN ORDINANCE AMENDING ORDINANCE NO. 133 OF 2018, BY CHANGING THE\nZONING CLASSIFICATION OF A CERTAIN TRACT OF LAND FROM R-LD\n(RESIDENTIAL LOW DENSITY) TO B-2 (LIMITED BUSINESS) BEING 1.960 ACRES,\nMORE OR LESS, GENERALLY LOCATED AT 2909 OLD MINDEN ROAD, BOSSIER\nCITY, LOUSIANA FOR FUTURE DEVELOPMENT OR SALES PURPOSES.\n\n[[Page 4]]\nSECTION 1. BE IT ORDAINED by the City Council of Bossier City, Louisiana, in regular session\nconvened, that Ordinance No. 133 of 2018 of the City Council of the City of Bossier City, Louisiana, is\nhereby amended to provide that the zoning classification is hereby changed from R-LD (Residential Low\nDensity) to B-2 (Limited Business) for the following:\n1.960 acres, more or less, generally located at 2909 Old Minden Road, Bossier City Louisiana, more\nparticularly described as:\nBAILEY SUBDIVISION, LOT 4, a subdivision of Bossier City, Louisiana.\nThe above and foregoing Ordinance was discussed and opened for public comment in open and\nlegal session convened, was adopted on a motion by Mr. Chris Smith and seconded by Mr. Brian Hammons\nand adopted on the 1\nst\nday of December 2026, with the votes listed below. Further this Ordinance will\npublish on December 9, 2026 and become legal 10 days following publication.\nAYES: Mr. Chris Smith, Mr. Hammons, Mrs. Ross, Mr. Cliff Smith, and Mr. Girouard\nNAYS: Mr. Cochran\nABSENT: Mr. Maggio\nABSTAIN: None\n___________________________________ _______________________________\nBrian Hammons, President Phyllis McGraw, City Clerk\nC-ZON-000178-2026\n',
    quotes: [
      'AN ORDINANCE AMENDING ORDINANCE NO. 133 OF 2018, BY CHANGING THE ZONING CLASSIFICATION OF A CERTAIN TRACT OF LAND FROM R-LD (RESIDENTIAL LOW DENSITY) TO B-2 (LIMITED BUSINESS) BEING 1.960 ACRES, MORE OR LESS, GENERALLY LOCATED AT 2909 OLD MINDEN ROAD, BOSSIER CITY, LOUSIANA FOR FUTURE DEVELOPMENT OR SALES PURPOSES.',
      'AYES: Mr. Chris Smith, Mr. Hammons, Mrs. Ross, Mr. Cliff Smith, and Mr. Girouard',
      'NAYS: Mr. Cochran',
      'Further this Ordinance will publish on December 9, 2026 and become legal 10 days following publication.',
    ],
  },
  plaquemines: {
    sourceSlug: 'plaquemines-parish',
    title: 'December 10, 2026 Parish Council minutes',
    url: 'https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Minutes/_12102026-702',
    itemText:
      '[[Page 24]]\nORDINANCE NO. 26-193\n[[Page 26]]\nThe foregoing Ordinance having been submitted to a vote, the vote resulted as follows:\nYEAS: Council Members Tyronne Edwards, Brian Champagne, Chris Schulz, Ronnie\nNewsom, Mitch Jurisich, Carlton M. LaFrance and Mark Cognevich\nNAYS: None\nABSENT: Council Members Stuart J. Guey and Patricia L. McCarty\nPRESENT BUT NOT VOTING: None\nAnd the Ordinance was adopted on this the 10th day of December, 2026.\n',
    quotes: [
      'And the Ordinance was adopted on this the 10th day of December, 2026.',
    ],
  },
  budget: {
    sourceSlug: 'lafayette-parish',
    title: '2026–2027 adopted operating and capital improvement budget',
    url: 'https://www.lafayettela.gov/media/kqndor2e/adopted-operating-five-year-capital-improvement-budget-by-department-web12-7.pdf',
    itemText:
      '[[Page 493]]\nSA 1\nPARISH RUBIN – Create a PARC O&M line\nitem to fund summer camps in the amount\nof $90,000 from the Parish General Fund;\nStansbury objected (PARC)\nFAILED\n',
    quotes: [
      '09-10-2026 Final Adoption',
      'SA 1 PARISH RUBIN – Create a PARC O&M line item to fund summer camps in the amount of $90,000 from the Parish General Fund; Stansbury objected (PARC) FAILED',
    ],
    evidenceText:
      '[[Page 493]]\n493\nLafayette Consolidated Government (LCG)\nFY 26/27 General Amendments and Separate Amendments (Final Adoption)\n09-10-2026 Final Adoption\n# GENERAL AMENDMENTS SEPARATE AMENDMENTS #\n\n\n[[Page 493]]\nSA 1\nPARISH RUBIN – Create a PARC O&M line\nitem to fund summer camps in the amount\nof $90,000 from the Parish General Fund;\nStansbury objected (PARC)\nFAILED\n',
  },
}

function localResult(
  key: keyof typeof local,
  summary: string,
  bullet: string,
): VerifiedHistoryInput {
  const fixture = local[key]
  const { itemText, sourceSlug, title, quotes } = fixture
  const budget = key === 'budget'
  return {
    generation,
    sourceSlug,
    jurisdictionSlug: sourceSlug,
    verifiedAt,
    itemKey: key,
    versionKey: key,
    url: fixture.url,
    title,
    meetingDate: budget
      ? undefined
      : key === 'bossier'
        ? '2026-12-01'
        : '2026-12-10',
    recordKind: budget ? 'other' : 'minutes',
    receipt: cleanDraft({
      headline: 'Decision',
      status: budget ? 'denied' : 'approved',
      plainEnglishSummary: summary,
      tldrBullets: [bullet],
      citations: quotes.map((quote) => ({ quote })),
      heatReason:
        key === 'plaquemines'
          ? 'The council adopted a 70-30 split of an estimated $15,000,000 a year in existing 1% sales tax revenues for fire protection and EMS.'
          : 'No score.',
      nextDeadline: { date: null, action: null },
      moneyImpact: {
        summary: 'See the record.',
        amountUsd: budget ? 90000 : null,
      },
    }),
    itemText,
    evidenceText: 'evidenceText' in fixture ? fixture.evidenceText : itemText,
  }
}

test('Bossier 160 anchors its adoption and absence to the cited voter list on page 4', async () => {
  const input = localResult(
    'bossier',
    'Council voted 5-1.',
    'Council members voted 5-1, with Mr. Cochran voting no and Mr. Maggio absent.',
  )
  const event = await deriveEvent(input)
  expect(event.hold).toBeUndefined()
  expect(event.tally).toBe('5-1')
  expect(event.ids).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ value: '160/2026', primary: true }),
      expect.objectContaining({ value: '133/2018', primary: false }),
    ]),
  )
  expect(event.rollCall).toMatchObject({
    citationIndex: 5,
    anchorIndex: 1,
    nays: ['Mr. Cochran'],
    absent: ['Mr. Maggio'],
  })
  expect(event.citations.at(-1)?.pageOrSection).toBe('Page 4')
  expect(event.citations.at(-1)?.quote).toContain(
    'was adopted on a motion by Mr. Chris Smith',
  )
  const text = input.itemText!.replace(
    'was adopted on a motion',
    'was not adopted on a motion',
  )
  const uncertain = await deriveEvent({
    ...input,
    itemText: text,
    evidenceText: text,
  })
  expect(uncertain.hold).toBe('result_needs_evidence')
  expect(uncertain.rollCall).toBeUndefined()
})

test('Plaquemines 26-193 separates a 70-30 tax split from a 7-0 vote and two absences', async () => {
  const input = localResult(
    'plaquemines',
    'The parish council voted 7-0.',
    'The vote passed with two members absent.',
  )
  const event = await deriveEvent(input)
  expect(event.hold).toBeUndefined()
  expect(event.tally).toBe('7-0')
  expect(event.rollCall).toMatchObject({
    citationIndex: 2,
    anchorIndex: 0,
    nays: [],
    absent: ['Stuart J. Guey', 'Patricia L. McCarty'],
  })
  expect(event.rollCall?.yeas).toHaveLength(7)
  expect(event.citations.at(-1)?.pageOrSection).toBe('Page 26')
  expect(
    (await deriveEvent({ ...input, meetingDate: '2026-12-09' })).hold,
  ).toBe('date_needs_evidence')
  expect(
    (await deriveEvent({ ...input, bodyKey: 'plaquemines-port' })).rollCall,
  ).toBeUndefined()
  const text = input.itemText!.replace(
    'And the Ordinance was adopted',
    '[[Page 27]]\nAnd the Ordinance was adopted',
  )
  expect(
    (await deriveEvent({ ...input, itemText: text, evidenceText: text })).hold,
  ).toBe('tally_needs_evidence')
})

test('the Lafayette final budget table supplies an explicit failure and date without a vote count or expenditure', async () => {
  const input = localResult(
    'budget',
    'The proposed amendment failed.',
    'The minutes do not give a vote count.',
  )
  const event = await deriveEvent(input)
  expect(event.hold).toBeUndefined()
  expect(event.action).toBe('denied')
  expect(event.occurredDate).toBe('2026-09-10')
  expect((await setup().save(input)).evidence.meetingDate).toBe('2026-09-10')
  expect(event.amountUsd).toBe(90000)
  expect(event.tally).toBeUndefined()
  expect(event.rollCall).toBeUndefined()
  for (const evidenceText of [
    input.evidenceText.replace('[[Page 493]]', '[[Page 492]]'),
    input.evidenceText.replace('(Final Adoption)', '(Preliminary)'),
    input.evidenceText + 'SA 2\nCITY TERM\nPASSED',
  ]) {
    const itemText = evidenceText.slice(
      evidenceText.lastIndexOf('[[Page 493]]'),
    )
    expect(
      (await deriveEvent({ ...input, evidenceText, itemText })).hold,
    ).toBeDefined()
  }
  const invented = localResult(
    'budget',
    'The amendment failed 3-2.',
    'The vote failed.',
  )
  expect((await deriveEvent(invented)).hold).toBe('tally_needs_evidence')
})

test('the quoted PSC 3:1 tally and named absence need no supplement', async () => {
  const quote =
    'After discussion, on motion of Vice Chairman Coussan, seconded by Chairman Skrmetta, with Commissioner Francis concurring, Commissioner Lewis opposing, and Commissioner Campbell absent, the Commission voted to reverse the Tribunal’s ruling and vacate the subpoena, rendering the motion to quash moot. The motion passed 3:1.'
  const text =
    '[[Page 6]]\nEx. 20 U-37882 - Entergy Louisiana, LLC, ex parte.\n' + quote
  const input = {
    ...council('54').record,
    sourceSlug: 'lpsc',
    jurisdictionSlug: 'louisiana',
    url: 'https://lpsc.louisiana.gov/docs/minutes/August_12_2026_Minutes.pdf',
    title: 'August 12, 2026 minutes',
    meetingDate: '2026-08-12',
    itemText: text,
    evidenceText: text,
    receipt: cleanDraft({
      headline: 'LPSC votes 3-1 to cancel subpoena',
      plainEnglishSummary:
        'The commission voted 3 to 1. Foster Campbell was absent.',
      tldrBullets: ['Campbell was absent.'],
      citations: [{ quote }],
      moneyImpact: { amountUsd: null, summary: 'No cost stated.' },
      nextDeadline: { date: null, action: null },
    }),
  }
  const event = await deriveEvent(input)
  expect(event.hold).toBeUndefined()
  expect(event.tally).toBe('3-1')
  expect(event.rollCall).toBeUndefined()
  const changed = quote.replace('Campbell absent', 'Campbell present')
  const primary = text.replace(quote, changed)
  expect(
    (
      await deriveEvent({
        ...input,
        evidenceText: primary,
        itemText: primary,
        receipt: { ...input.receipt, citations: [{ quote: changed }] },
      })
    ).hold,
  ).toBe('absence_needs_evidence')
})

test('strict negative check: Lafayette CR-019-2026 claiming 5-0 without citing NAYS is held', async () => {
  const itemQuote =
    'AGENDA ITEM NO. 4: CR-019-2026 A resolution of the Lafayette City Council approving water services outside of the corporate limits of the City of Lafayette.'
  const yeasQuote = 'YEAS: Broussard, Naquin, Hebert, Hooks, Boudreaux'
  const passQuote = 'Motion to adopt was approved.'
  const itemText =
    '[[Page 2]]\n' +
    itemQuote +
    '\n' +
    yeasQuote +
    '\nNAYS: None\nABSENT: None\nABSTAIN: None\n' +
    passQuote
  const input = {
    ...council('54').record,
    sourceSlug: 'lafayette-parish',
    jurisdictionSlug: 'lafayette-parish',
    url: 'https://apps.lafayettela.gov/obcouncil/api/Document/2602338/',
    title: 'Lafayette City Council Minutes November 10, 2026',
    meetingDate: '2026-11-10',
    recordKind: 'minutes' as const,
    itemText,
    evidenceText: itemText,
    receipt: cleanDraft({
      headline: 'Lafayette City Council approves water services outside city limits',
      plainEnglishSummary:
        'Council members voted 5-0 to adopt CR-019-2026 on November 10, 2026.',
      tldrBullets: ['Passed 5-0.'],
      citations: [
        { quote: itemQuote },
        { quote: yeasQuote },
        { quote: passQuote },
      ],
      moneyImpact: { amountUsd: null, summary: 'No dollar amount stated.' },
      nextDeadline: { date: null, action: null },
    }),
  }
  expect((await deriveEvent(input)).hold).toBe('tally_needs_evidence')
})
