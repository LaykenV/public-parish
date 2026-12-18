// @vitest-environment node
import { expect, test } from 'vitest'
import { readPacket } from './reading'
import { containsPaymentDetails, paymentDetailPages } from './segmentsSensitive'

// Synthetic, deliberately grouped identifiers. Never include a real account.
test('a labelled payment identifier keeps its meaning across lines and markers', () => {
  for (const sample of [
    'Routing No.: 000 111 222',
    'ACH Routing Number\n000-111-222',
    'Bank account # 0000000000',
    'Bank name: Example\nAccount No.: \n[[Page 12]]\n000 000 000',
    'Payment by ACH\nAcct. number: 0000000000',
    'Wire transfer instructions\nA/C # 000 000 000',
    'ＡＢＡ #: ０００ ０００ ０００',
    'IBAN: XX00 0000 0000 0000 00',
  ])
    expect(containsPaymentDetails(sample)).toBe(true)
  for (const sample of [
    'Bank accounts with balances over $100,000 require collateral.',
    'Maintain a bank account of 1000000 or more.',
    'Authorize the bank account up to $1,200,000.',
    'Fund 55 GL Account No.: 0000000000. Bank interest earned.',
    'Routing No.: to be supplied by the successful vendor.',
    'Deposit in the checking account: $1000000',
    'Appropriate $50,000 to open a new ACH payment account.',
  ])
    expect(containsPaymentDetails(sample)).toBe(false)
})

test('a split remittance field holds the adjacent pages and the excerpts that reuse them', async () => {
  expect([
    ...paymentDetailPages([
      { number: 1, text: 'Routing No.: 000 111 222\nAccount No.:' },
      { number: 2, text: '000 000 000\nOther terms' },
    ]),
  ]).toEqual([1, 2])
  const pages = [
    'City council meeting\n1. Unrelated public announcement',
    '2. Agreement\nRouting number:',
    '000 111 222\nGeneral conditions\n3. Payment terms',
    '4. Unrelated traffic hearing',
  ]
  const flagged = paymentDetailPages(
    pages.map((text, i) => ({ number: i + 1, text })),
  )
  expect([...flagged]).toEqual([2, 3])
  const r = await readPacket(new TextEncoder().encode(pages.join('\f')), {
    sourceSlug: 'council',
    title: 'Board packet',
    contentType: 'text/plain',
  })
  expect(r.complete).toBe(false)
  expect(
    r.items
      .filter((i) => i.issues.includes('payment_details_review'))
      .map((i) => i.label),
  ).toEqual(['2', '3'])
  expect(r.items.find((i) => i.label === '4')?.status).toBe('ready')
})
