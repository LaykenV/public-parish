import {
  HEAT_SIGNAL_DEFINITIONS,
  HEAT_SIGNALS,
  RECEIPT_STATUS_DEFINITIONS,
} from '../validators'
import type { HeatSignal, ReceiptDraft } from '../validators'
import { amountExact } from './money'

// Code, not the reviewer, decides what must be checked. Every reader-facing
// part of a draft becomes a statement with a stable ID, and the reviewer has
// to answer for each ID. A missing answer flags the receipt.

export const MAX_STATEMENT_BULLETS = 4
export const MAX_STATEMENT_BEATS = 3

export const ITEM_IDS = ['item_1', 'item_2', 'item_3', 'item_4'] as const

export const STATEMENT_IDS = [
  'headline',
  'plain_summary',
  'bullet_1',
  'bullet_2',
  'bullet_3',
  'bullet_4',
  'money_amount',
  'money_summary',
  ...ITEM_IDS,
  'who_affected',
  'deadline',
  'status',
  'video_hook',
  'beat_1',
  'beat_2',
  'beat_3',
  'video_angle',
  ...HEAT_SIGNALS.map((signal) => `signal_${signal}` as const),
] as const
export type StatementId = (typeof STATEMENT_IDS)[number]

export type Statement = {
  id: StatementId
  text: string
  // A spending item or video beat names the citation it rests on. The reviewer checks that
  // this passage, not some other one, supports the beat.
  citedPassage?: string
}

export function signalStatementId(signal: HeatSignal): StatementId {
  return `signal_${signal}`
}

export function signalOfStatement(id: StatementId): HeatSignal | null {
  if (!id.startsWith('signal_')) return null
  const signal = id.slice('signal_'.length)
  return (HEAT_SIGNALS as readonly string[]).includes(signal)
    ? (signal as HeatSignal)
    : null
}

// "$1,250,000", "$12.50", and "-$5,000" for a negative amount. Whole cents
// are read from the number's decimal form, like the money check reads
// them, so 90071992547409.9 shows as .90, not .91.
export function formatUsd(amount: number): string {
  const read = amountExact(amount)
  let digits: string
  let negative: boolean
  if ('value' in read) {
    negative = read.value.units < 0n
    digits = (negative ? -read.value.units : read.value.units)
      .toString()
      .padStart(3, '0')
  } else {
    negative = amount < 0
    digits = Math.abs(amount).toFixed(2).replace('.', '')
  }
  const whole = digits.slice(0, -2)
  const fraction = digits.slice(-2)
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const sign = negative ? '-' : ''
  return fraction === '00'
    ? `${sign}$${grouped}`
    : `${sign}$${grouped}.${fraction}`
}

export function draftStatements(draft: ReceiptDraft): Statement[] {
  const statements: Statement[] = [{ id: 'headline', text: draft.headline }]
  // Empty only on a draft rebuilt from a receipt saved before the summary
  // existed. There is nothing to check then.
  if (draft.plainEnglishSummary.trim().length > 0) {
    statements.push({ id: 'plain_summary', text: draft.plainEnglishSummary })
  }
  draft.tldrBullets.slice(0, MAX_STATEMENT_BULLETS).forEach((bullet, index) => {
    statements.push({ id: `bullet_${index + 1}` as StatementId, text: bullet })
  })
  // Money is two statements, so a reviewer cannot pass the pair on the
  // strength of one half.
  const { amountUsd, summary } = draft.moneyImpact
  if (amountUsd !== null) {
    statements.push({
      id: 'money_amount',
      text: draft.moneyImpact.items.length
        ? `Overall amount: ${formatUsd(amountUsd)}.`
        : `Amount: ${formatUsd(amountUsd)}.`,
    })
  }
  statements.push({ id: 'money_summary', text: summary })
  draft.moneyImpact.items.slice(0, ITEM_IDS.length).forEach((item, index) => {
    statements.push({
      id: ITEM_IDS[index],
      text: `${item.amount} for ${item.label}`,
      citedPassage:
        draft.citations[item.citationIndex]?.quote ?? '(no such citation)',
    })
  })
  if (draft.whoIsAffected !== null) {
    statements.push({ id: 'who_affected', text: draft.whoIsAffected })
  }
  const { date, action } = draft.nextDeadline
  if (date !== null || action !== null) {
    statements.push({
      id: 'deadline',
      text: [
        date === null ? null : `Date: ${date}.`,
        action === null ? null : `What happens: ${action}`,
      ]
        .filter((part) => part !== null)
        .join(' '),
    })
  }
  statements.push({
    id: 'status',
    text: `${draft.status}: ${RECEIPT_STATUS_DEFINITIONS[draft.status]}`,
  })
  statements.push({ id: 'video_hook', text: draft.videoBrief.hook })
  draft.videoBrief.beats
    .slice(0, MAX_STATEMENT_BEATS)
    .forEach((beat, index) => {
      const cited = draft.citations[beat.citationIndex] as
        ReceiptDraft['citations'][number] | undefined
      statements.push({
        id: `beat_${index + 1}` as StatementId,
        text: beat.text,
        citedPassage: cited?.quote ?? '(no such citation)',
      })
    })
  if (draft.videoBrief.angle !== null) {
    statements.push({ id: 'video_angle', text: draft.videoBrief.angle })
  }
  for (const signal of new Set(draft.heatSignals)) {
    statements.push({
      id: signalStatementId(signal),
      text: `${signal}: ${HEAT_SIGNAL_DEFINITIONS[signal]}`,
    })
  }
  return statements
}
