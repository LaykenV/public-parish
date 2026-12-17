// Shared by the reader and callers that select source text for a model.
// Run this on the full source before slicing, then on assembled excerpts.
// Return only a boolean. Never log a matching identifier or phrase.
export function containsPaymentDetails(text: string): boolean {
  const body = text
    .normalize('NFKC')
    .replace(/\[\[(?:Page|Section) \d{1,5}\]\]/gi, ' ')
    .replace(/[\u00ad\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
  // Keep dollar signs, commas and qualifying language. Bank balance
  // thresholds and numbered general ledger accounts are public facts.
  if (
    /\b(?:routing(?:[ /-](?:transit|ABA|ACH))?|ABA(?:[ /-]routing)?|(?:bank|checking|savings|wire|ACH)[ /-](?:account|acct\.?|a\/c)) *(?:no\.?|n(?:umber|br)|#)? *[:#=-]? *(?:\d[ .-]?){6}/i.test(
      body,
    ) ||
    /\bIBAN *(?:number|no\.?)? *[:#=-]? *[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10}/i.test(
      body,
    )
  )
    return true
  return (
    /\b(?:remittance information|(?:payment by|pay via) (?:ACH|wire)|(?:ACH|wire transfer) instructions|(?:bank name|bank address|routing(?: number| no\.?)?) *[:#])/i.test(
      body,
    ) &&
    /\b(?:account|acct\.?|a\/c) *(?:no\.?|n(?:umber|br)|#)? *[:#=-]? *(?:\d[ .-]?){6}/i.test(
      body,
    )
  )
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
      // A complete routing field and an incomplete account field can
      // appear together just before a page break.
      if (
        containsPaymentDetails(tail + '\n' + head) &&
        (!containsPaymentDetails(tail) ||
          /^\s*(?:\d|(?:acct\.?|account|a\/c)\b)/i.test(head)) &&
        (!containsPaymentDetails(head) ||
          /\b(?:routing|account|acct|IBAN)\b/i.test(tail))
      ) {
        flagged.add(previous.number)
        flagged.add(page.number)
      }
    }
    previous = page
  }
  return flagged
}
