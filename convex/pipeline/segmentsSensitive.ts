// Shared by the reader and callers that select source text for a model.
// Run this on the full source before slicing, then on assembled excerpts.
// Return only a boolean. Never log a matching identifier or phrase.
const LOCATOR_TAG = /\[\[(?:Page|Section) \d{1,5}\]\]/gi
const INVISIBLE_CHARS = /[\u00ad\u200b-\u200d\ufeff]/g
const MULTI_SPACE = /\s+/g
const DIRECT_PAYMENT_ID =
  /\b(?:routing(?:[ /-](?:transit|ABA|ACH))?|ABA(?:[ /-]routing)?|(?:bank|checking|savings|wire|ACH)[ /-](?:account|acct\.?|a\/c)) *(?:no\.?|n(?:umber|br)|#)? *[:#=-]? *(?:\d[ .-]?){6}/i
const IBAN_ID =
  /\bIBAN *(?:number|no\.?)? *[:#=-]? *[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10}/i
const REMITTANCE_CUE =
  /\b(?:remittance information|(?:payment by|pay via) (?:ACH|wire)|(?:ACH|wire transfer) instructions|(?:bank name|bank address|routing(?: number| no\.?)?) *[:#])/i
const ACCOUNT_ID =
  /\b(?:account|acct\.?|a\/c) *(?:no\.?|n(?:umber|br)|#)? *[:#=-]? *(?:\d[ .-]?){6}/i
const HEAD_CONTINUATION = /^\s*(?:\d|(?:acct\.?|account|a\/c)\b)/i
const TAIL_CUE = /\b(?:routing|account|acct|IBAN)\b/i

export const PAYMENT_HOLD = 'Payment details require a private review.'

export function containsPaymentDetails(text: string): boolean {
  const body = text
    .normalize('NFKC')
    .replace(LOCATOR_TAG, ' ')
    .replace(INVISIBLE_CHARS, '')
    .replace(MULTI_SPACE, ' ')
  // Keep dollar signs, commas and qualifying language. Bank balance
  // thresholds and numbered general ledger accounts are public facts.
  if (DIRECT_PAYMENT_ID.test(body) || IBAN_ID.test(body)) return true
  return REMITTANCE_CUE.test(body) && ACCOUNT_ID.test(body)
}

// Check unescaped source fields and structured drafts before they are
// serialized for a repair or review. A generic message is safe to persist.
export function hasPaymentDetails(value: unknown): boolean {
  if (typeof value === 'string') return containsPaymentDetails(value)
  if (!value || typeof value !== 'object') return false
  return Object.values(value).some(hasPaymentDetails)
}

// A PDF can print the field name above a page break and the value below
// it. Hold every use of a matching sheet, even if a later excerpt drops
// the label, begins halfway through the value, or uses the page as context.
export function paymentDetailPages(
  pages: ReadonlyArray<{ number: number; text: string }>,
) {
  const flagged = new Set<number>()
  let previous: (typeof pages)[number] | undefined
  for (const page of pages) {
    if (containsPaymentDetails(page.text)) flagged.add(page.number)
    if (previous) {
      const tail = previous.text.slice(-512)
      const head = page.text.slice(0, 512)
      if (
        containsPaymentDetails(tail + '\n' + head) &&
        (!containsPaymentDetails(tail) || HEAD_CONTINUATION.test(head)) &&
        (!containsPaymentDetails(head) || TAIL_CUE.test(tail))
      ) {
        flagged.add(previous.number)
        flagged.add(page.number)
      }
    }
    previous = page
  }
  return flagged
}
