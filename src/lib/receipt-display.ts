import type { ReceiptStatus } from '../../convex/validators'
import { chicagoDay, formatCalendarDay, isCalendarDay } from './chicago-day'

const STATUS_LABELS: Record<ReceiptStatus, string> = {
  proposed: 'Proposed',
  upcoming_vote: 'Vote coming',
  approved: 'Approved',
  denied: 'Denied',
  completed: 'Completed',
  audit_finding: 'Audit finding',
  ongoing: 'Ongoing',
}

export type DatedReceipt = {
  status: ReceiptStatus
  nextDeadline: { date?: string; action?: string }
  publishedAt?: number
}

type Deadline =
  | { kind: 'upcoming'; date: string; text: string }
  | { kind: 'past'; date: string; text: string }
  | { kind: 'unknown'; text: string }

export function describeDeadline(
  { date, action }: DatedReceipt['nextDeadline'],
  today: string,
): Deadline | null {
  if (!date && !action?.trim()) return null
  if (!isCalendarDay(date)) return { kind: 'unknown', text: 'Date unknown' }
  const when = formatCalendarDay(date)
  if (date < today) {
    return { kind: 'past', date, text: `Was scheduled for ${when}` }
  }
  return {
    kind: 'upcoming',
    date,
    text: action?.trim() ? `${when}: ${action.trim()}` : when,
  }
}

// A date describes a scheduled step. It can expire without changing the
// underlying receipt or establishing what happened at the meeting.
export function receiptDisplay(receipt: DatedReceipt, today: string) {
  const vote = receipt.status === 'upcoming_vote'
  const deadline =
    describeDeadline(receipt.nextDeadline, today) ??
    (vote ? { kind: 'unknown' as const, text: 'Vote date unknown' } : null)
  const notice = vote || (receipt.status === 'proposed' && deadline !== null)
  const inactive = deadline?.kind === 'past' || deadline?.kind === 'unknown'
  const historical =
    notice &&
    deadline?.kind === 'past' &&
    receipt.publishedAt !== undefined &&
    chicagoDay(receipt.publishedAt) > deadline.date
  const status =
    inactive && notice
      ? historical
        ? 'Historical notice'
        : 'Original notice'
      : STATUS_LABELS[receipt.status]
  const result =
    notice && inactive
      ? `${vote ? 'We have the agenda.' : 'We have the notice.'} We haven't verified the result.`
      : null
  const note = deadline && [deadline.text, result].filter(Boolean).join('. ')
  return { status, deadline, notice, historical, inactive, result, note }
}

// A drawer can stay open overnight. If an answer cited a then-current
// deadline, stop showing it as actionable without making another paid call.
export function answerForDay(
  result: { answer: string; citations: readonly { schedule?: DatedReceipt }[] },
  today: string,
) {
  for (const { schedule } of result.citations) {
    if (!schedule) continue
    const display = receiptDisplay(schedule, today)
    if (display.inactive) return `${display.status} · ${display.note}`
  }
  return result.answer
}

// Keep the original words together with their status. A copied title can
// outlive the date label, the card and even the page it came from.
export function noticeHeadline(
  headline: string,
  display: ReturnType<typeof receiptDisplay>,
) {
  return display.result ? 'Result unverified · “' + headline + '”' : headline
}
