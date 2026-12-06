import type { HeatSignal, ReceiptDraft } from '../validators'
import { HEAT_SIGNAL_MINIMUM_USD } from '../validators'
import { SCREENS_OFF, SCREENS_ON } from './money'
import { cleanDraft } from './testDocument.fixture'
import {
  amountMatchesText,
  applySignalMinimums,
  unmatchedDollarFigures,
} from './validation'

// For tests only. The property that makes a screen a screen (round 7):
// screens only subtract. A draft that passes the money check with screens
// on passes with screens off, an amountUsd kept with screens on is kept
// with screens off, and so is every threshold signal.

export type ScreenCase = { record: string; draft: ReceiptDraft }

const THRESHOLD_SIGNALS = Object.keys(HEAT_SIGNAL_MINIMUM_USD) as HeatSignal[]

export function screenViolations({ record, draft }: ScreenCase): string[] {
  const found: string[] = []
  const on = unmatchedDollarFigures(draft, record, SCREENS_ON)
  const off = unmatchedDollarFigures(draft, record, SCREENS_OFF)
  if (on.length === 0 && off.length > 0) {
    found.push(`passes with screens on, fails with them off: ${off.join(' ')}`)
  }
  const amount = draft.moneyImpact.amountUsd
  if (
    amount !== null &&
    amountMatchesText(amount, record, SCREENS_ON) &&
    !amountMatchesText(amount, record, SCREENS_OFF)
  ) {
    found.push(`amountUsd ${amount} kept only with screens on`)
  }
  const keptOff = new Set(
    applySignalMinimums(THRESHOLD_SIGNALS, draft, record, SCREENS_OFF).signals,
  )
  for (const signal of applySignalMinimums(
    THRESHOLD_SIGNALS,
    draft,
    record,
    SCREENS_ON,
  ).signals) {
    if (!keptOff.has(signal)) found.push(`${signal} kept only with screens on`)
  }
  return found.map((problem) => `${JSON.stringify(record)}: ${problem}`)
}

// A case for an amountUsd check that has no draft of its own.
export function amountCase(record: string, amountUsd: number): ScreenCase {
  return {
    record,
    draft: cleanDraft({ moneyImpact: { amountUsd, summary: 'A cost.' } }),
  }
}
