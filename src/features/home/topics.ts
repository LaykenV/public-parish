import type { ReceiptCategory } from '../../../convex/validators'
import { CATEGORY_ORDER } from '../../lib/labels'

// Single-topic links keep working. Share multiple topics in one query parameter.
export function parseTopics(value: unknown): Array<ReceiptCategory> {
  const requested = typeof value === 'string' ? value.split(',') : []
  return CATEGORY_ORDER.filter((topic) => requested.includes(topic))
}
