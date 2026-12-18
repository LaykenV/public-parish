// @vitest-environment node
import type { TextItem } from 'unpdf/pdfjs'
import { expect, test } from 'vitest'

import { locateQuote } from '../receipts/locators'
import { readPacket } from './reading'
import { renderAmendments } from './readingAmendments'
import { MAX_PAGE_BYTES } from './readingOcr'
import {
  assembleEvidence,
  MAX_PACKET_ITEMS,
  MAX_PACKET_PAGES,
  primaryEvidence,
  statusEvidence,
} from './segments'
import type { PacketItem, PacketReading } from './segments'

function read(text: string, sourceSlug = 'council') {
  return readPacket(new TextEncoder().encode(text), {
    sourceSlug,
    title: 'Test',
    contentType: 'text/plain',
  })
}

function item(r: PacketReading, label: string): PacketItem {
  const rows = r.items.filter((i) => i.label === label)
  expect(rows).toHaveLength(1)
  return rows[0]
}

test('the same docket can have separate actions and different outcomes', async () => {
  const r = await read(
    'Commission Meeting\nEx. 6 U-37882 - vacate a subpoena\nMotion passed 3:1.\nEx. 7 U-37882 - possible late intervention\nEx. 8 U-37882 - proposed settlement\nEx. 9 U-99999 - different docket',
    'lpsc',
  )
  expect(r.complete).toBe(true)
  const vote = item(r, 'Ex. 6')
  expect(vote.evidence).toContain('Motion passed 3:1')
  expect(vote.evidence).not.toContain('late intervention')
  const proposal = item(r, 'Ex. 8')
  expect(proposal.evidence).toContain('Commission Meeting')
  expect(primaryEvidence(proposal)).not.toContain('Commission Meeting')
  expect(primaryEvidence(proposal)).toContain('proposed settlement')
  expect(proposal.evidence).not.toMatch(/passed|subpoena|intervention|99999/)
  expect(() =>
    primaryEvidence({ ...proposal, evidence: proposal.evidence + 'x' }),
  ).toThrow()
  expect(() =>
    assembleEvidence(r.pages, [
      { page: 1, start: 0, end: 50_000, role: 'item' },
    ]),
  ).toThrow()
})

test('a tally on the next page stays with its ordinance, despite an earlier reference and a name', async () => {
  const r = await read(
    'Regular meeting\nThe following Ordinance offered and adopted:\nORDINANCE NO. 158 OF 2026\nThis supersedes\nOrdinance No. 152 of 2025, as amended by\nM. Ford Services.\fAYES: Six members\nNAYS: None\nThe following ordinance offered and adopted:\nORDINANCE NO. 160 OF 2026\nAYES: Five members\nNAYS: Mr. C.',
    'bossier-city',
  )
  const one = item(r, 'ORDINANCE NO. 158 OF 2026')
  expect(locateQuote('NAYS: None', one.evidence)).toBe('Section 2')
  expect(one.evidence).toContain('M. Ford Services.')
  expect(one.evidence).not.toContain('Mr. C.')
  expect(item(r, 'ORDINANCE NO. 160 OF 2026').evidence).not.toContain(
    'NAYS: None',
  )
})

test('nested agenda labels and withdrawals preserve their heading and stop before adoption', async () => {
  const agenda = await read(
    'Council meeting\n9. Ordinances\na. Fees\n1. Emergency services fee\n2. Other fee',
    'plaquemines-parish',
  )
  expect(item(agenda, '9a1').evidence).toContain('a. Fees')
  expect(item(agenda, '9a1').evidence).not.toContain('Other fee')
  const minutes = await read(
    'Council meeting\nThe following items were withdrawn:\n• 9a1, Emergency services fee\n• 9b, Other changes\nR E S O U L U T I O N NO. 26-345\nThe resolution was adopted.',
    'plaquemines-parish',
  )
  expect(item(minutes, '9a1').evidence).toContain('withdrawn')
  expect(item(minutes, '9a1').evidence).not.toContain('adopted')
  const next = item(minutes, 'R E S O U L U T I O N NO. 26-345')
  expect(next.evidence).toContain('adopted')
  expect(next.evidence).not.toContain('withdrawn')
})

test('a printed school attachment pointer survives scanned addresses and keeps the school name', async () => {
  const r = await read(
    'School Board\n7. Board actions\na. School A\nCosts up to $500\nLetter A.pdf\n2\nb. School B\nCosts at least $500\nLetter B.pdf\n3\fRecommendation for A\n9. Amite, LA\fRecommendation for B\n2. Amite, LA\n$500',
    'tangipahoa-school-board',
  )
  expect(item(r, '7a').evidence).not.toContain('at least')
  const second = item(r, 'Attachment on Section 3')
  expect(second.evidence).toContain('b. School B')
  expect(second.evidence).not.toContain('School A')
  expect(primaryEvidence(second)).toContain('2. Amite, LA')
  expect(primaryEvidence(second)).not.toContain('b. School B')
  const missing = await read(
    'School board\n5. Construction\nContract.pdf\n12',
    'tangipahoa-school-board',
  )
  expect(missing.complete).toBe(false)
  expect(item(missing, '5').issues).toContain('missing_attachment')
})

test('a renumbering can suggest a match but cannot reuse changed proof', async () => {
  const before = item(await read('Council\n1. Costs up to $57'), '1')
  const moved = item(await read('Revised Council\n2. Costs up to $57'), '2')
  const changed = item(
    await read('Revised Council\n2. Costs at least $57'),
    '2',
  )
  expect(before.fingerprint).toBe(moved.fingerprint)
  expect(before.digest).not.toBe(moved.digest)
  expect(moved.fingerprint).not.toBe(changed.fingerprint)
  expect(moved.digest).not.toBe(changed.digest)
})

test('a budget keeps adjacent years with the figures and holds a forced motion split', async () => {
  const page =
    'Account Description\nActual\nFY 24\nAdopted\nvs\nCurrent\n' +
    'Fire engine $503,000.00\n'.repeat(1010)
  const r = await read(page + '\f' + 'Ambulance $85,000.00\n'.repeat(1000))
  expect(r.complete).toBe(true)
  expect(r.items).toHaveLength(2)
  expect(r.items[1].evidence).toContain('FY 24')
  expect(primaryEvidence(r.items[1])).not.toContain('FY 24')
  const fragment = await read(
    '17. Contract terms\n' + page + '\f' + 'Other terms '.repeat(500),
  )
  expect(fragment.complete).toBe(false)
  expect(
    fragment.items.every((i) => i.issues.includes('unresolved_split')),
  ).toBe(true)
  const word = await read('a'.repeat(25_999) + '🚌'.repeat(200))
  expect(word.complete).toBe(false)
  expect(word.items.every((i) => !i.evidence.includes('\uFFFD'))).toBe(true)
})

test('page, item, and text limits stay visible as gaps', async () => {
  expect((await read('item\f'.repeat(MAX_PACKET_PAGES))).issues).toContain(
    'page_limit',
  )
  const huge = await read('A'.repeat(MAX_PAGE_BYTES))
  expect(huge.complete).toBe(false)
  expect(huge.pages[0].issues).toContain('page_size_limit')
  const labels = await read('1. Proposed action\n'.repeat(MAX_PACKET_ITEMS + 1))
  expect(labels.complete).toBe(false)
  expect(labels.issues).toContain('item_limit')
  expect(labels.items).toHaveLength(MAX_PACKET_ITEMS)
})

function printed(str: string, x: number, y: number, width = 20): TextItem {
  return {
    str,
    dir: 'ltr',
    transform: [10, 0, 0, 10, x, y],
    width,
    height: 10,
    fontName: 'F1',
    hasEOL: false,
  }
}

test('amendment numbers anchor their rows even when the PDF draws labels first and stamps last', async () => {
  const runs = [
    printed('General Amendments and Separate Amendments', 100, 730),
    printed('1', 70, 660),
    printed('2', 70, 580),
    printed('1', 530, 660),
    printed('2', 530, 580),
    printed('CITY', 100, 580),
    printed('Second project', 140, 580),
    printed('GA', 95, 660),
    printed('SA', 315, 660),
    printed('PARISH', 340, 660),
    printed('up to $90,000', 380, 660, 80),
    printed('JOINT', 130, 660),
    printed('Radio project', 180, 660, 70),
    printed('FAILED', 360, 650),
    printed('FAILED', 360, 650),
    printed('0,000', 420, 660.0001),
  ]
  const text = renderAmendments(runs, 612)!
  const r = await read(text, 'lafayette-parish')
  const joint = item(r, '1 GA')
  const parish = item(r, 'SA 1')
  expect(joint.evidence).toContain('Radio project')
  expect(joint.evidence).not.toMatch(/FAILED|90,000/)
  expect(parish.evidence).toContain('up to $90,000')
  expect(parish.evidence.match(/FAILED/g)).toHaveLength(1)
  expect(parish.evidence.match(/0,000/g)).toHaveLength(1)
  expect(parish.evidence).not.toMatch(/Radio project|Second project/)
  expect(item(r, '2 2').evidence).toContain('Second project')
  expect(
    renderAmendments(
      runs.filter((i) => i.str !== 'SA'),
      612,
    ),
  ).toBeNull()
  expect(
    renderAmendments(
      runs.filter((i) => i.transform[4] !== 530),
      612,
    ),
  ).toBeNull()
  expect(
    renderAmendments([...runs, printed('ambiguous', 308, 666)], 612),
  ).toBeNull()
})

test('only an immediately adjacent group heading can qualify a printed withdrawal or deferral', () => {
  const member = '[[Page 1]]\n\uF0B7 9a1, Emergency services fee change'
  const heading = '[[Page 1]]\nThe following items were withdrawn:'
  const context = '[[Page 1]]\nCouncil meeting'
  const scoped = heading + '\n\n' + member
  expect(statusEvidence(context + '\n\n' + scoped, member)).toBe(scoped)
  expect(
    statusEvidence(scoped.replace('withdrawn', 'deferred'), member),
  ).toContain('deferred')
  expect(
    statusEvidence(heading + '\n\n' + context + '\n\n' + member, member),
  ).toBe(member)
  expect(statusEvidence(scoped.replace('withdrawn', 'approved'), member)).toBe(
    member,
  )
  expect(statusEvidence(scoped.replace('9a1', 'other'), member)).toBe(member)
  const unrelated = '[[Page 1]]\nOrdinance 20'
  expect(statusEvidence(heading + '\n\n' + unrelated, unrelated)).toBe(
    unrelated,
  )
  const distant = member.replace('Page 1', 'Page 3')
  expect(statusEvidence(heading + '\n\n' + distant, distant)).toBe(distant)
  expect(statusEvidence(scoped + '\n\n' + context, member)).toBe(member)
})

test('a PSC report keeps the previous docket footnote with the jurisdiction and generator count', async () => {
  const r = await read(
    'LOUISIANA PUBLIC SERVICE COMMISSION\nDOCKET NUMBER U-37882\nREPORT OF PROCEEDINGS\nBY THE ADMINISTRATIVE LAW JUDGE\nA data center in Richland Parish.\n4 Order No. U-37425 concerns a different customer.\fProcedural History\n1. First filing\n2. Second filing\nContested Issues\nThe amount is contested.\fService List for U-37882\nNames',
    'lpsc-u-37882',
  )
  expect(item(r, 'Report of Proceedings').evidence).toContain('U-37425')
  const history = item(r, 'Procedural History')
  expect(history.evidence).toContain('DOCKET NUMBER U-37882')
  expect(history.evidence).not.toContain('U-37425')
  expect(primaryEvidence(history)).toContain('2. Second filing')
  expect(history.evidence).not.toContain('amount is contested')
})

test('PSC separates the motion, term sheet, and sealed stub and preserves prior signed order vote', async () => {
  const motion =
    'MOTION FOR APPROVAL OF SETTLEMENT PURSUANT TO ORDER NO. U-37882'
  const r = await read(
    'Cover letter\fBEFORE THE\nLOUISIANA PUBLIC SERVICE COMMISSION\nDOCKET NO. U-37882\n' +
      motion +
      '\nEntergy requests approval.\fExhibit A\nFINAL STIPULATED SETTLEMENT TERM SHEET\nOther terms.\fExhibit A\nATTACHMENT 3\nFILED UNDER SEAL\nINTENTIONALLY OMITTED',
    'lpsc-u-37882',
  )
  expect(r.complete).toBe(false)
  expect(item(r, motion).status).toBe('ready')
  expect(item(r, motion).evidence).not.toContain('Other terms')
  expect(item(r, 'ATTACHMENT 3').issues).toContain('sealed_attachment')
  const old = await read(
    'LOUISIANA PUBLIC SERVICE COMMISSION\nORDER NUMBER U-37425\nDecided August 20, 2025\f1 The term appears in the Final Stipulated Settlement Term Sheet.\fThe motion passed 4:1 on August 20.\nBY ORDER OF THE COMMISSION\nAugust 29, 2025\fExhibit A - Final Stipulated Settlement\nTerms',
    'lpsc-u-37425',
  )
  const order = item(old, 'ORDER NUMBER U-37425')
  expect(order.evidence).toContain('4:1')
  expect(order.evidence).not.toContain('Exhibit A -')
})

test('a form cannot supply a yes/no decision to the enclosing council resolution', async () => {
  const r = await read(
    'ITEM NO. A04/C06\nRESOLUTION NO. JR-022-2026\nApprove questionnaire\fJR-022-2026\nThe motion was made.\fLOUISIANA COMPLIANCE QUESTIONNAIRE\n1. Disclosure forms?\nYes[X] No[ ] N/A[ ]\fAGENDA ITEM SUBMITTAL FORM\nAction requested: adoption',
    'lafayette-parish',
  )
  expect(item(r, 'RESOLUTION NO. JR-022-2026').status).toBe('ready')
  expect(item(r, 'LOUISIANA COMPLIANCE QUESTIONNAIRE').issues).toContain(
    'form_marks_require_review',
  )
  expect(item(r, 'AGENDA ITEM SUBMITTAL FORM').status).toBe('ready')
})

test('Metro Council minutes split on printed separators, not ordinance sections or persons', async () => {
  const sep = '. . . . . . . . . . . . . . . . . . . .'
  const r = await read(
    'METROPOLITAN COUNCIL\nOctober 14, 2026\n' +
      sep +
      '\nThe following proposed ordinance was introduced.\nORDINANCE 19973\n1. Water\n2. Sewer\fYeas: 12\nNays: 0\n' +
      sep +
      '\nORDINANCE 19974\nReferred to the committee.',
    'ebr-metro',
  )
  expect(item(r, 'ORDINANCE 19973').evidence).toContain('Yeas: 12')
  expect(item(r, 'ORDINANCE 19974').evidence).not.toContain('Yeas: 12')
  expect(item(r, 'ORDINANCE 19974').evidence).toContain('October 14, 2026')
})

test('a school index can point at embedded minutes without a filename', async () => {
  const r = await read(
    'Regular Meeting - Dec 17 2026 Agenda\nPage\nB. Minutes\n1. Approve last month’s minutes\nRegular Meeting - Nov 19 2026 - Minutes\n2\nC. Information Only\n1. Personnel Report\nPersonnel Changes\n3\nPage 1 of 3\fRegular Meeting - Nov 19 2026 Minutes\nThursday, November 19, 2026\nA. Opening\n2. Discussion\nYea: 12\fPersonnel Changes\n1. Appointment\n2. Resignation',
    'ebr-school-agendas',
  )
  const discussion = item(r, '2')
  expect(discussion.evidence).toContain('November 19')
  expect(discussion.evidence).not.toContain('Dec 17')
  expect(item(r, 'Attachment on Section 3').evidence).not.toContain('Yea: 12')
  expect(item(r, 'Attachment on Section 3').evidence).toContain(
    '2. Resignation',
  )
})

test('many standard clauses do not create thousands of unrelated contract motions', async () => {
  const r = await read(
    'Parish of Ascension\n(5) Renewals\n(6) Work orders\fDescription: Drainage contract renewals\nATTACHMENTS:\n1. Contract A\n2. Contract B\fPROFESSIONAL SERVICES CONTRACT | Revised: July 2024\nRenewal of\nMASTER CONTRACT\nFirst consultant\n1. Engineering\n2. Site visits\fPROFESSIONAL SERVICES CONTRACT | Revised: July 2024\nRenewal of\nMASTER CONTRACT\nSecond consultant\n1. Engineering',
    'east-ascension-drainage-packets',
  )
  const first = r.items.find((i) =>
    primaryEvidence(i).includes('First consultant'),
  )!
  expect(first.evidence).toContain('Drainage contract renewals')
  expect(first.evidence).toContain('2. Site visits')
  expect(first.evidence).not.toContain('Second consultant')
  expect(r.items.filter((i) => i.label === '1')).toHaveLength(0)
})

test('fund numbers in a long operating budget stay with the published financial schedules', async () => {
  const budget =
    'Operating Budget\nLocal schools\n' +
    Array.from(
      { length: 11 },
      (_, i) =>
        '\fFUND ' +
        i +
        ' - Maintenance\n#33\n' +
        'Proposed $19,100\n'.repeat(200),
    ).join('')
  const r = await read(budget, 'livingston-school-finances')
  expect(r.complete).toBe(true)
  expect(r.items.every((i) => i.kind === 'unstructured')).toBe(true)
  expect(r.items).toHaveLength(12)
})

test('Calcasieu bond forms hold each continuation without tainting signed minutes or unrelated annexes', async () => {
  const r = await read(
    [
      'School board packet\n1. Communications',
      'DATE, TIME, PLACE OF MEETING\n1. School repairs\nYEAS: 4\nNAYS: 2\nABSENT: 1\nMeeting adjourned.',
      'TO: Members, Calcasieu Parish School Board\nFROM: Treasurer\nSUBJECT: Insurance',
      'Lake Charles, Louisiana\nNovember 10, 2026\nThe following resolution was adopted:\nABSENT: ___\nYEAS:\nNAYS: __\nRESOLUTION\nBond issue',
      '1. An ordinary bond definition.\n'.repeat(700),
      '2. A second definition.\n'.repeat(510),
      'EXHIBIT A\nFORM OF BOND\nNot a vote',
      '9/8/26, 8:35 PM 2026 Legislative Update - Part I\nJDE\nExpulsion\nREDLINE\n1. A policy clause.',
      'ITEM 9.A.\nMemorandum\nFour after-school coaches.',
    ].join('\f'),
    'calcasieu-school-board',
  )
  const minutes = r.items.find((i) =>
    primaryEvidence(i).includes('School repairs'),
  )!
  expect(minutes.status).toBe('ready')
  expect(minutes.evidence).not.toContain('Insurance')
  expect(r.complete).toBe(false)
  const bond = r.items.filter((i) =>
    i.label.startsWith('Lake Charles, Louisiana'),
  )
  expect(bond.length).toBeGreaterThan(1)
  for (const part of bond) {
    expect(part.issues).toContain('unfilled_vote_template')
    expect(part.evidence).not.toContain('FORM OF BOND')
  }
  expect(item(r, 'JDE Expulsion').evidence).toContain('1. A policy clause')
  expect(item(r, 'ITEM 9.A.').status).toBe('ready')
})

test('blank vote and signature templates can print the fields out of order', async () => {
  for (const template of [
    'The vote was as follows:\nYea: Nay: Absent: Abstain:\nAdopted.',
    'NAYS: __\nABSTAINED:\nAYES: ______\nADOPTED.',
  ]) {
    const r = await read(template)
    expect(r.items[0].issues).toContain('unfilled_vote_template')
  }
  for (const template of [
    'DATE: _________\nAuthorized signature: __________',
    '____ Signature    ______ Date',
    'APPROVED AND ADOPTED THIS ____ DAY OF DECEMBER',
    'AUTHORIZATION FOR BUDGETARY REVISIONS\n2027 Budget Adjustment Codes:\nTotal Adjustments',
  ]) {
    const r = await read(template)
    expect(r.items[0].issues).toContain('signature_requires_review')
  }
  const signed = await read(
    'YEAS: 8\nNAYS: 1\nABSENT: none\nSignature: A. Smith\nDate: 12/08/2026',
  )
  expect(signed.complete).toBe(true)
})

test('a cross-reference after a line break stays with the Gonzales proposal', async () => {
  const r = await read(
    'Public hearing\n1. Adoption of Ordinance No. 4311: adjustment provided by\nOrdinance No. 4310; and to provide for related matters.\n2. New business',
    'ascension-gonzales',
  )
  expect(item(r, '1').evidence).toContain('4310; and to provide')
  expect(primaryEvidence(item(r, '2'))).not.toContain('4310')
})

test('audited financial statement covers keep numbered notes and long comparisons together', async () => {
  for (const [source, heading] of [
    ['plaquemines-audit', 'Primary Government Financial Statements'],
    [
      'livingston-school-finances',
      'REPORT ON AUDIT OF BASIC FINANCIAL STATEMENTS',
    ],
  ]) {
    const r = await read(
      [
        heading,
        'INDEPENDENT AUDITOR’S REPORT\nAudit opinion',
        'Notes to Financial Statements\n2. Grant Revenue',
        ...Array(6).fill('Local revenue $2,000\n'.repeat(340)),
      ].join('\f'),
      source,
    )
    expect(r.complete).toBe(true)
    expect(r.items.every((i) => i.kind === 'unstructured')).toBe(true)
    expect(r.items.some((i) => i.evidence.includes('2. Grant Revenue'))).toBe(
      true,
    )
  }
})

test('a Bossier packet keeps the earlier vote apart from staff approval and a blank adoption form', async () => {
  const agenda = [
    'AGENDA\nRegular Council Meeting\nDecember 15, 2026\nVIII. APPROVE MINUTES\n2 - 3 1. Approve December 1 meeting minutes\nIX. PUBLIC HEARING\n4 - 5 1. Adopt a budget amendment',
    'PROCEEDINGS OF THE CITY COUNCIL OF BOSSIER CITY\nDECEMBER 1, 2026\nORDINANCE NO. 158 OF 2026\nApproved by a vote of 5 to 2.',
    'RESOLUTION NO. 62 OF 2026\nVote in favor is unanimous.',
    'City of Bossier City\nITEM FACT SHEET\nTITLE:\nIntroduce a budget amendment\nReviewed By:\nFinance Director Approved - Dec 08 2026',
    'The following Ordinance offered and adopted:\nOrdinance No. Of 2026\nAdopted on the ___ day of ____ by the following vote:\nAYES:\nNAYS:\nABSENT:',
  ]
  const r = await read(agenda.join('\f'), 'bossier-city-agendas')
  const proposal = item(r, 'IX.1')
  expect(primaryEvidence(proposal)).toContain('Adopt a budget amendment')
  expect(proposal.evidence).not.toContain('5 to 2')
  const passed = item(r, 'ORDINANCE NO. 158 OF 2026')
  expect(passed.status).toBe('ready')
  expect(locateQuote('Approved by a vote of 5 to 2.', passed.evidence)).toBe(
    'Section 2',
  )
  expect(passed.evidence).not.toContain('December 15')
  const next = item(r, 'RESOLUTION NO. 62 OF 2026')
  expect(locateQuote('Vote in favor is unanimous.', next.evidence)).toBe(
    'Section 3',
  )
  expect(locateQuote('DECEMBER 1, 2026', next.evidence)).toBe('Section 2')
  expect(next.evidence).not.toContain('Introduce a budget amendment')
  const sheet = item(r, 'IX.1 Fact sheet')
  expect(sheet.evidence).toContain('4 - 5 1. Adopt a budget amendment')
  expect(sheet.evidence).not.toContain('Director Approved')
  expect(item(r, 'IX.1 Staff review').issues).toContain('staff_signoff')
  expect(item(r, 'IX.1 Proposed text').issues).toContain(
    'unfilled_vote_template',
  )
  const missing = await read(
    agenda.slice(0, -1).join('\f'),
    'bossier-city-agendas',
  )
  expect(
    missing.items.every((i) => i.issues.includes('ambiguous_attachment')),
  ).toBe(true)
})

test('separate water board resolutions do not inherit contract schedules or another change order', async () => {
  const r = await read(
    [
      'Sewerage and Water Board\nAgenda',
      'R-123-2026\nPage 1 of 2\nRatify the drainage change order.',
      'R-123-2026\nPage 2 of 2\n1. Authorize $43,000.',
      'PRIME SUBS BID ACTUAL (as of 11/02/26)\n1. First contractor',
      'Reason for Change:\nWeather',
      'R-124-2026\nPage 1 of 1\nAuthorize the sewer agreement.',
      '1\nBY-LAWS\nOF THE\nSEWERAGE AND WATER BOARD OF NEW ORLEANS',
    ].join('\f'),
    'orleans-swbno-records',
  )
  expect(item(r, 'R-123-2026').evidence).toContain('$43,000')
  expect(item(r, 'R-123-2026').evidence).not.toContain('contractor')
  expect(item(r, 'PRIME SUBS BID ACTUAL').evidence).toContain('Weather')
  expect(item(r, 'R-124-2026').evidence).not.toMatch(/BY-LAWS|drainage/)
})

test('a police jury budget schedule ends before the next printed cover', async () => {
  const columns =
    '(E) Exp. Line Current As\n(R) Rev. Item Description Budget Amended Change'
  const r = await read(
    [
      'Police jury\n1. Agenda',
      'AGENDA ITEM NO. 4.B\nItem Cover Page\nAGENDA SECTION: Finance\nApprove the amendment.',
      columns + '\nGeneral Fund\n1. Grant account',
      columns + '\nService District\n2. City funds',
      'AGENDA ITEM NO. 5.A\nItem Cover Page\nAGENDA SECTION: Procurement\nReview the bid.',
    ].join('\f'),
    'calcasieu-jury-packets',
  )
  const numbers = item(r, 'Item Description Budget Amended Change')
  expect(numbers.evidence).toContain('1. Grant account')
  expect(numbers.evidence).toContain('2. City funds')
  expect(numbers.evidence).not.toMatch(/Approve|Review the bid/)
  expect(item(r, 'AGENDA ITEM NO. 5.A').evidence).toContain('Review the bid')
})

test('an ordinance that says CITY keeps grant conditions out of the council action', async () => {
  const r = await read(
    'ITEM NO. C03\nCITY ORDINANCE NO. CO-021-2026\nCity funding\fCO-021-2026\nSecond page of the ordinance\fAgency terms\n1. Grant conditions\n2. Definitions',
    'lafayette-parish',
  )
  const action = item(r, 'CITY ORDINANCE NO. CO-021-2026')
  expect(action.evidence).toContain('Second page')
  expect(action.evidence).not.toContain('Grant conditions')
})

test('the only preliminary plat includes the printed hearing question as primary evidence', async () => {
  const r = await read(
    'PLANNING COMMISSION MEETING\nNovember 18, 2026 - 6:00 PM\nAGENDA\n(1) Call to Order\f(11) Public Hearing to Approve or Deny the Following Family Partitions:\nA. West parcel\nB. East parcel\n(12) Public Hearing to Approve or Deny the Following Preliminary Plats:\nA. Maple Glen Subdivision\nSurveyor\n(13) Adjourn',
    'ascension-parish',
  )
  const plat = item(r, '12.A')
  const excerpt =
    'Public Hearing to Approve or Deny the Following Preliminary Plats: A. Maple Glen Subdivision'
  expect(locateQuote(excerpt, primaryEvidence(plat))).toBe('Section 2')
  expect(plat.evidence).not.toMatch(/East parcel|Adjourn/)
  expect(primaryEvidence(item(r, '11.B'))).not.toMatch(/West parcel|Maple Glen/)
  expect(item(r, '11.A').evidence).toContain('Family Partitions')
  expect(r.complete).toBe(true)
})

test('an Ascension planning vote stays with the right plat across staff conditions', async () => {
  const r = await read(
    [
      'MINUTES\nPLANNING COMMISSION\nNovember 18, 2026\nI. Called to Order\nX. Consent Agenda\nA. Mortgage affidavit\nB. Also on consent\nCommission Action: Approve consent.',
      'XI. Public Hearing to Approve or Deny the Following Family Partitions:\nA. Farm partition\nCommission Action: Table.\nXII. Public Hearing to Approve or Deny the Following Preliminary Plat:\nA. Maple Glen Subdivision',
      'Preliminary Plat:\n1. Show the road name.\n2. Submit final plat in CAD.',
      'Commission Action: this preliminary plat was approved by the following roll call vote\nXIII. Adjourn',
      'November 2026\nSubdivision status\nSeparate report',
    ].join('\f'),
    'ascension-parish',
  )
  const plat = item(r, 'XII.A')
  expect(primaryEvidence(plat)).toContain('Maple Glen')
  expect(primaryEvidence(plat)).toContain('2. Submit final plat')
  expect(
    locateQuote(
      'this preliminary plat was approved by the following roll call vote',
      primaryEvidence(plat),
    ),
  ).toBe('Section 4')
  expect(plat.evidence).not.toMatch(
    /Separate report|Adjourn|Table\.|Farm partition/,
  )
  expect(primaryEvidence(item(r, 'X.B'))).not.toContain('Approve consent')
  expect(item(r, 'X Consent vote').status).toBe('ready')
})

test('a printed water board certificate cannot promote a proposal or obscure a failed vote', async () => {
  const r = await read(
    [
      'AGENDA\nNovember 18, 2026',
      'R-095-2026\nPage 1 of 1\nAUTHORIZATION OF CONTRACT\nWHEREAS, estimated not to exceed $5,400,000.00 annually\nNOW, THEREFORE BE IT RESOLVED, the board hereby approves\n____________________\nI, the Director, do hereby certify that this is a copy of a\nResolution adopted at the Regular Monthly Meeting.\n________________________',
      'Monthly report\n1. Credits issued',
    ].join('\f'),
    'orleans-swbno-records',
  )
  const recital = item(r, 'R-095-2026')
  expect(recital.status).toBe('ready')
  expect(recital.evidence).toContain(
    'estimated not to exceed $5,400,000.00 annually',
  )
  expect(recital.evidence).not.toMatch(/adopted|approves|Monthly report/)
  expect(
    r.items.find((i) => i.evidence.includes('hereby approves'))?.issues,
  ).toContain('signature_requires_review')
  const later = await read(
    'MINUTES\nEXECUTIVE SESSION\nThe motion carried.\nACTION ITEMS\n- Resolution (R-095-2026) Authorization of a contract\n6 abstains. The motion failed.\nINFORMATION ITEMS\nA. Report',
    'orleans-swbno-records',
  )
  expect(item(later, 'R-095-2026').evidence).toContain('The motion failed')
  expect(item(later, 'R-095-2026').evidence).not.toMatch(
    /motion carried|A\. Report/,
  )
})

test('a waterworks project does not inherit amounts from neighboring Calcasieu procurements', async () => {
  const r = await read(
    'Police Jury\n7. Procurement\n7.C Install equipment\n$180,000\n7.D Adopt a resolution for a water line\nR. D. Builder $1,205,000\n7.E Approve a different bid\n$190,000',
    'calcasieu-jury-packets',
  )
  const project = item(r, '7.D')
  expect(primaryEvidence(project)).toContain('R. D. Builder $1,205,000')
  expect(project.evidence).not.toMatch(/180,000|190,000/)
})

test('November minutes inside a December SWBNO packet use the right date and only the failed motion', async () => {
  const r = await read(
    [
      'Board of Directors\nDecember 16, 2026\n1. December meeting agenda',
      '1 | P a g e\nBO A R D O F D I R E C T O R S’ M E E T I N G\nNovember 18, 2026\nM EET I N G M IN U TE S\nEXECUTIVE SESSION\nThe motion carried.',
      '2 | P a g e\nACTION ITEMS\n- Resolution (R-095-2026) Authorization of a contract\n6 abstains. The motion failed.\n- Appointment of the permanent Special Counsel\nThe motion carried.\nINFORMATION ITEMS\nA. Report',
    ].join('\f'),
    'orleans-swbno-records',
  )
  const proposal = item(r, 'R-095-2026')
  expect(proposal.evidence).toContain('November 18, 2026')
  expect(primaryEvidence(proposal)).toContain('The motion failed')
  expect(proposal.evidence).not.toMatch(
    /December 16|motion carried|Special Counsel/,
  )
})

test('Bossier keeps the recommended bid separate from the full bid tabulation', async () => {
  const r = await read(
    'Bid Tabulation\nOther bid $2,000,000\fRecommendation for Acceptance of Bid\nThe low bid is $1,000,000 with a $75,000 alternative.',
    'bossier-school-documents',
  )
  const recommendation = item(r, 'Recommendation for Acceptance of Bid')
  expect(recommendation.evidence).toContain('$75,000')
  expect(recommendation.evidence).not.toContain('Other bid')
})

test('Vermilion minutes keep separate board motions apart in a single HTML section', async () => {
  const r = await readPacket(
    new TextEncoder().encode(
      '<p>Vermilion Parish School Board</p><p>On motion of A, the board approved a classroom.</p><p>On motion of B, the board approved re-advertising the bids for Meaux Elementary.</p><p>On motion of C, the board approved a new lease.</p>',
    ),
    {
      sourceSlug: 'vermilion-school-documents',
      contentType: 'text/html',
      title: 'Minutes',
    },
  )
  const motion = r.items.find((i) => primaryEvidence(i).includes('Meaux'))!
  expect(motion.evidence).not.toMatch(/lease|classroom/)
  expect(
    locateQuote(
      'the board approved re-advertising the bids for Meaux Elementary.',
      motion.evidence,
    ),
  ).toBe('Section 1')
})

test('Diligent consent numbers provide context only to an uninterrupted sequence of eligible items', async () => {
  const pages = [
    'Split-screen / Notes',
    'Regular Meeting - Nov 19 2026 Minutes',
    'Consent Agenda',
    'The following items are approved as part of the Consent Agenda, excluding item #1 (Renewal).<br>Moved by: A<br>Motion Carries 7-0<br>1.',
    'School renewal<br>2.',
    'Professional Services Contract<br>$100,000 for ACT instruction<br>G.',
    'Pulled Consent Agenda Items<br>1.',
    'Substitute motion<br>Motion Carries 5-3',
  ]
  const r = await readPacket(
    new TextEncoder().encode(
      pages.map((p) => '<section>' + p + '</section>').join(''),
    ),
    {
      sourceSlug: 'ebr-school-documents',
      contentType: 'text/html',
      title: 'Minutes',
    },
  )
  const act = item(r, 'Section 6')
  expect(locateQuote('Motion Carries 7-0', act.evidence)).toBe('Section 4')
  expect(act.evidence).toContain('excluding item #1')
  expect(act.evidence).toContain('Nov 19 2026')
  expect(primaryEvidence(act)).not.toMatch(/Carries|Renewal|7-0/)
  expect(statusEvidence(act.evidence, primaryEvidence(act))).toBe(
    primaryEvidence(act),
  )
  expect(item(r, 'Section 5').evidence).not.toContain('Carries 7-0')
  expect(item(r, 'Section 8').evidence).not.toContain('Carries 7-0')
  expect(primaryEvidence(item(r, 'Section 8'))).toContain('Carries 5-3')
})

const bondAgenda = [
  '1\nFINAL AGENDA\nSTATE BOND COMMISSION\nDecember 10, 2026\n1. Roll call\n2. Approval of prior minutes',
  '2\n3. Local agency loan application\n4. Local financing request\n5. Adjourn\nNotice is hereby given of the next meeting.',
]
test('Bond Commission numbers belong to the whole stamped page, with the agenda listed separately', async () => {
  const r = await read(
    [
      ...bondAgenda,
      'November 19 meeting minutes\nItem 39 was deferred.\nAgenda Item # 2',
      'Interest rate and maturities\nAgenda Item # 3',
      'Agency debt schedule\nAgenda Item # 3',
      'Agenda Item # 4\nCapital financing proposal',
      '2026 annual amounts by fund\nAgenda Item # 4',
    ].join('\f'),
    'state-bond-commission',
  )
  expect(r.complete).toBe(true)
  expect(primaryEvidence(item(r, '5'))).not.toContain('November')
  expect(primaryEvidence(item(r, 'Agenda Item # 2'))).toContain(
    'Item 39 was deferred.',
  )
  const third = item(r, 'Agenda Item # 3')
  expect(third.evidence).toContain('Local agency loan application')
  const text = primaryEvidence(third)
  expect(text).toContain('[[Section 4]]\nInterest rate')
  expect(text).toContain('[[Section 5]]\nAgency debt')
  expect(text).not.toContain('approval')
  expect(text).not.toContain('Capital financing')
  expect(primaryEvidence(item(r, 'Agenda Item # 4'))).toContain(
    '2026 annual amounts',
  )
  expect(r.pages[3].text.endsWith('Agenda Item # 3')).toBe(true)
})

test('unstamped Bond Commission pages remain separate and conflicting stamps cannot move a vote', async () => {
  const r = await read(
    [
      ...bondAgenda,
      'First exhibit\nAgenda Item # 3',
      'Unnumbered cash table',
      'Agenda Item # 3\nA second exhibit\nAgenda Item # 4',
      'Approval parameters\nSee Agenda Item # 3',
      'Empty request\nAgenda Item # 88',
      'Final loan proposal\nAgenda Item # 4',
      'Out-of-sequence form\nAgenda Item # 2',
    ].join('\f'),
    'state-bond-commission',
  )
  const loose = item(r, 'Unnumbered attachment, page 4')
  expect(loose.spans).toHaveLength(1)
  expect(primaryEvidence(loose)).toContain('Unnumbered cash table')
  expect(primaryEvidence(item(r, 'Agenda Item # 3'))).not.toContain(
    'Unnumbered',
  )
  for (const number of [5, 6, 7, 9]) {
    const row = item(r, 'Unnumbered attachment, page ' + number)
    expect(row.status).toBe('held')
    expect(row.issues).toContain('ambiguous_attachment')
  }
  expect(primaryEvidence(item(r, 'Agenda Item # 4'))).not.toContain(
    'Out-of-sequence',
  )
})

test('a missing Bond Commission index cannot supply its segment numbers', async () => {
  const t = bondAgenda[0] + '\fFinancing request\nAgenda Item # 2'
  const r = await read(t, 'state-bond-commission')
  expect(
    r.items.every((it) => it.issues.includes('ambiguous_attachment')),
  ).toBe(true)
  const regular = await read(t, 'another-board')
  expect(
    regular.items.some((it) => it.issues.includes('ambiguous_attachment')),
  ).toBe(false)
})
