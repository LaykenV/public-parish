import type { AskOptions } from './ask-provider'
import type { AskResult } from '../../lib/types'

export type Focus = Pick<AskResult['citations'][number], 'slug' | 'headline'>
export type Turn = {
  question: string
  focus?: Focus
  result?: AskResult
  error?: string
}
export type Conversation = {
  draft: string
  turns: Turn[]
  focus?: Focus
}

export function scopeKey(options: AskOptions) {
  if (options.receiptSlug) return 'receipt:' + options.receiptSlug
  if (options.trackerSlug) return 'tracker:' + options.trackerSlug
  return options.place ?? 'all'
}

// Each endpoint answers one question. A follow-up on a citation goes to
// the record itself. Never append another answer to the reader's question.
export function askTarget(options: AskOptions, focus?: Focus) {
  const receiptSlug = focus?.slug || options.receiptSlug
  if (receiptSlug) return { receiptSlug }
  if (options.trackerSlug) return { trackerSlug: options.trackerSlug }
  return options.place ? { jurisdictionSlug: options.place } : {}
}
