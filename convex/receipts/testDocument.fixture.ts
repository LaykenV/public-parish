import type { ReceiptDraft } from '../validators'
import type { ReviewResult } from './reviewPrompt'
import { draftStatements } from './statements'
import type { StatementId } from './statements'

// A short made-up record and a clean draft of it, for tests only.
export const TEST_DOCUMENT_TEXT = [
  'RESOLUTION 2026-114',
  'The Parish Council approved a contract with Gulf Paving LLC in the amount',
  'of $1,250,000 to repave Main Street between First and Fifth Avenue.',
  'Work begins February 1, 2027. A public hearing on the second phase is set',
  'for January 15, 2027 at 6:00 p.m. in the council chamber.',
].join('\n')

export function cleanDraft(
  overrides: Partial<Omit<ReceiptDraft, 'moneyImpact'>> & {
    moneyImpact?: Omit<ReceiptDraft['moneyImpact'], 'items'> & {
      items?: ReceiptDraft['moneyImpact']['items']
    }
  } = {},
): ReceiptDraft {
  const { moneyImpact, ...rest } = overrides
  return {
    headline: 'Parish pays $1.25 million to repave Main Street',
    category: 'contracts_spending',
    plainEnglishSummary:
      'The Parish Council hired Gulf Paving LLC to repave Main Street. The work runs from First to Fifth Avenue and begins February 1, 2027.',
    tldrBullets: [
      'The Parish Council hired Gulf Paving LLC for $1,250,000.',
      'The work covers Main Street from First to Fifth Avenue.',
    ],
    moneyImpact: {
      items: [],
      amountUsd: 1_250_000,
      summary: 'The parish will pay $1,250,000 for the repaving.',
      ...moneyImpact,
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
      },
      {
        quote:
          'A public hearing on the second phase is set for January 15, 2027',
      },
      { quote: 'to repave Main Street between First and Fifth Avenue' },
    ],
    videoBrief: {
      hook: 'Your parish just signed a $1.25 million paving deal.',
      beats: [
        { text: 'Gulf Paving LLC got the contract.', citationIndex: 0 },
        { text: 'It covers First to Fifth Avenue.', citationIndex: 2 },
        { text: 'A hearing is set for January 15.', citationIndex: 1 },
      ],
      angle: 'What $1.25 million buys on one street.',
    },
    ...rest,
  }
}

// A passage from TEST_DOCUMENT_TEXT for each kind of statement, so a stubbed
// reviewer can answer for every ID with text that is really there.
const PASSAGES: Partial<Record<StatementId, string>> = {
  plain_summary: 'to repave Main Street between First and Fifth Avenue',
  deadline: 'A public hearing on the second phase is set for January 15, 2027',
  bullet_2: 'to repave Main Street between First and Fifth Avenue',
  who_affected: 'to repave Main Street between First and Fifth Avenue',
  signal_infrastructure_project:
    'to repave Main Street between First and Fifth Avenue',
}
const DEFAULT_PASSAGE =
  'approved a contract with Gulf Paving LLC in the amount of $1,250,000'

// What a careful reviewer returns for a draft: for every statement, one
// supported span that covers all of it, with a passage copied from the
// record, and a supported verdict. A beat's passage is its own cited quote.
export function supportedReview(
  draft: ReceiptDraft = cleanDraft(),
): ReviewResult {
  return {
    results: draftStatements(draft).map((statement) => ({
      id: statement.id,
      claims: [
        {
          span: statement.text,
          status: 'supported' as const,
          supportingPassage:
            statement.citedPassage ?? PASSAGES[statement.id] ?? DEFAULT_PASSAGE,
          note: null,
        },
      ],
      verdict: 'supported' as const,
      verdictNote: null,
    })),
  }
}
