import { containsPaymentDetails } from './segmentsSensitive'

export const PAYMENT_HOLD = 'Payment details require a private review.'

// Check unescaped source fields and structured drafts before they are
// serialized for a repair or review. A generic message is safe to persist.
export function hasPaymentDetails(value: unknown): boolean {
  if (typeof value === 'string') return containsPaymentDetails(value)
  if (!value || typeof value !== 'object') return false
  return Object.values(value).some(hasPaymentDetails)
}
