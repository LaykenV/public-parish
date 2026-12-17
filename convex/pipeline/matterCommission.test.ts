import { test, expect } from 'vitest'
import { cleanDraft } from '../receipts/testDocument.fixture'
import { deriveEvent } from './matterEvidence'
import type { VerifiedHistoryInput } from './matterEvidence'

const group = 'Items 3 through 27 were approved.'
const withdrawn = 'Item 13 was being withdrawn at the meeting.'
function fixture(
  quote = group,
  headline = 'The commission approved items 3 through 27',
  record = 'Speaker DeVillier moved approval, seconded by President Henry, and without objection, ' +
    quote,
): VerifiedHistoryInput {
  const evidenceText = '[[Page 1]]\n' + record
  return {
    generation: 'commission',
    sourceSlug: 'state-bond-commission-outcomes',
    jurisdictionSlug: 'louisiana',
    bodyKey: 'state-bond-commission',
    itemKey: 'old-application',
    versionKey: 'v1',
    verifiedAt: Date.parse('2026-12-17T18:00:00Z'),
    meetingDate: '2026-11-19',
    title: 'State Bond Commission minutes',
    url: 'https://treasury.example.gov/commission.pdf',
    recordKind: 'minutes',
    receipt: cleanDraft({
      headline,
      status: 'approved',
      citations: [{ quote }],
      moneyImpact: { amountUsd: null, summary: '' },
      nextDeadline: { date: null, action: null },
    }),
    evidenceText,
    itemText: evidenceText,
  }
}
test('a named range in the commission minutes is an approval of the group and supplies no tally', async () => {
  const answer = await deriveEvent(fixture())
  expect(answer.hold).toBeUndefined()
  expect(answer.action).toBe('approved')
  expect(answer.tally).toBeUndefined()
  expect(answer.occurredDate).toBe('2026-11-19')
})
test('an explicit withdrawal cannot establish adoption', async () => {
  const input = fixture(
    withdrawn,
    'Item 13 was withdrawn',
    'Ms. Folse advised ' + withdrawn,
  )
  input.meetingDate = '2026-12-10'
  expect((await deriveEvent(input)).hold).toBeTruthy()
  input.receipt.status = 'ongoing'
  const answer = await deriveEvent(input)
  expect(answer.action).toBe('withdrawn')
  expect(answer.hold).toBeUndefined()
  input.receipt.headline = 'Item 14 was withdrawn'
  expect((await deriveEvent(input)).hold).toBeTruthy()
})
test('the stated condition is required on a conditional approval', async () => {
  const condition =
    'Speaker DeVillier moved approval of Item 14 contingent upon receipt of a commitment letter for the financing. The motion was seconded by President Henry, and without objection, Item 14 was conditionally approved.'
  const input = fixture(condition, 'Item 14 was approved', condition)
  expect((await deriveEvent(input)).hold).toBeTruthy()
  input.receipt.headline =
    'Item 14 received conditional approval pending a commitment letter'
  expect((await deriveEvent(input)).hold).toBeUndefined()
  input.receipt.citations = [{ quote: 'Item 14 was conditionally approved.' }]
  expect((await deriveEvent(input)).hold).toBeTruthy()
})
test.each([
  'The commission approved Item 30',
  'Voters approved item 27',
  'The commission unanimously approved the request',
  'Items 3 through 29 passed',
])('blocks unsupported scope or outcome in %s', async (headline) => {
  expect((await deriveEvent(fixture(group, headline))).hold).toBeTruthy()
})
test.each([
  'If ' + group,
  'The prior board noted ' + group,
  group + ' Except item 11.',
  group + ' Subject to a second vote.',
  'Previously, without objection, ' + group,
  group + ' ' + group,
])('a hypothetical or ambiguous minutes result is held in %s', async (text) => {
  expect((await deriveEvent(fixture(group, undefined, text))).hold).toBeTruthy()
})
test('the same wording in an agenda, draft, unattributed action or another issuer is insufficient', async () => {
  for (const changes of [
    { recordKind: 'agenda' as const },
    { title: 'Draft minutes' },
    { meetingDate: undefined },
    { bodyKey: 'district' },
    { itemText: undefined },
    { sourceSlug: 'other' },
  ]) {
    expect((await deriveEvent({ ...fixture(), ...changes })).hold).toBeTruthy()
  }
})
