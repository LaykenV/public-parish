import type { ReceiptDraft } from '../validators'
import type { ReviewResult } from './reviewPrompt'

// A short made-up record and a clean draft of it, for tests only.
export const TEST_DOCUMENT_TEXT = [
  'RESOLUTION 2026-114',
  'The Parish Council approved a contract with Gulf Paving LLC in the amount',
  'of $1,250,000 to repave Main Street between First and Fifth Avenue.',
  'Work begins February 1, 2027. A public hearing on the second phase is set',
  'for January 15, 2027 at 6:00 p.m. in the council chamber.',
].join('\n')

export function cleanDraft(
  overrides: Partial<ReceiptDraft> = {},
): ReceiptDraft {
  return {
    headline: 'Parish pays $1.25 million to repave Main Street',
    category: 'contracts_spending',
    tldrBullets: [
      'The Parish Council hired Gulf Paving LLC for $1,250,000.',
      'The work covers Main Street from First to Fifth Avenue.',
    ],
    moneyImpact: {
      amountUsd: 1_250_000,
      summary: 'The parish will pay $1,250,000 for the repaving.',
    },
    whoIsAffected: 'People who drive or live on Main Street.',
    status: 'approved',
    nextDeadline: {
      date: '2027-01-15',
      action: 'Speak at the public hearing on the second phase.',
    },
    citizenHeatScore: 65,
    heatSignals: ['contract_over_100k', 'infrastructure_project'],
    heatReason: 'A contract over $100,000 for road work.',
    citations: [
      {
        quote:
          'approved a contract with Gulf Paving LLC in the amount of $1,250,000',
        pageOrSection: 'Resolution 2026-114',
      },
      {
        quote:
          'A public hearing on the second phase is set for January 15, 2027',
        pageOrSection: 'Resolution 2026-114',
      },
    ],
    videoBrief: {
      hook: 'Your parish just signed a $1.25 million paving deal.',
      beats: [
        { text: 'Gulf Paving LLC got the contract.', citationIndex: 0 },
        { text: 'It covers First to Fifth Avenue.', citationIndex: 0 },
        { text: 'A hearing is set for January 15.', citationIndex: 1 },
      ],
      angle: 'What $1.25 million buys on one street.',
    },
    ...overrides,
  }
}

export function supportedReview(): ReviewResult {
  return {
    checks: [
      {
        field: 'moneyImpact',
        claimType: 'dollar_amount',
        claim: '$1,250,000 contract',
        status: 'supported',
        supportingQuote: 'in the amount of $1,250,000',
        note: null,
      },
      {
        field: 'nextDeadline',
        claimType: 'date',
        claim: 'Hearing on January 15, 2027',
        status: 'supported',
        supportingQuote: 'set for January 15, 2027',
        note: null,
      },
    ],
    verdict: 'verified',
    discrepancyNote: null,
  }
}
