import type { ReceiptCategory } from '../../../convex/validators'

// The starter questions under Ask about this record. Each fits what that
// kind of record can answer, so a tap on one gets an answer, not a refusal.
// "Who pays for this?" left the list: a tax exemption record names who
// asks for the break, not who covers it.
const STARTERS: Partial<Record<ReceiptCategory, Array<string>>> = {
  tax_breaks: [
    'What are the exact dollar numbers?',
    'What happens next?',
    'What else is in this record?',
  ],
  utilities: [
    'How does this affect customers?',
    'What happens next?',
    'What else is in this record?',
  ],
  contracts_spending: [
    'What is this money for?',
    'What happens next?',
    'What else is in this record?',
  ],
  coastal_infra: [
    'What is this money for?',
    'What happens next?',
    'What else is in this record?',
  ],
  audit_waste: [
    'What did auditors find?',
    'Who is involved?',
    'What else is in this record?',
  ],
}

const DEFAULT_STARTERS = [
  'Who is involved?',
  'What happens next?',
  'What else is in this record?',
]

export function receiptStartersFor(receipt: {
  category: ReceiptCategory
}): Array<string> {
  return STARTERS[receipt.category] ?? DEFAULT_STARTERS
}
