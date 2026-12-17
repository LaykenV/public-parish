import {
  amountExact,
  readMoney,
  sameValue,
  SCREENS_OFF,
} from '../../../convex/receipts/money'
import { formatAmountShort } from '../../lib/format'
import type { PublicReceipt } from '../../lib/types'

function checkedAmount(amountUsd?: number) {
  if (amountUsd === undefined) return
  const amount = amountExact(amountUsd)
  return 'value' in amount ? amount.value : undefined
}

function amounts(text: string) {
  return readMoney(text, SCREENS_OFF).figures.filter(
    (f) => f.qualifier === null,
  )
}

// Compare the full value. "$1 million" can be written "$1,000,000" in a
// quote, and must never match the start of "$10 million".
export function evidenceQuote({
  headline,
  citations,
  moneyImpact,
}: Pick<PublicReceipt, 'headline' | 'citations' | 'moneyImpact'>) {
  const headlineAmount = amounts(headline)[0]?.value
  const checked = checkedAmount(moneyImpact.amountUsd)
  for (const target of [headlineAmount, checked]) {
    if (!target) continue
    const citation = citations.find((c) =>
      amounts(c.quote).some((f) => sameValue(f.value, target)),
    )
    if (citation) return citation
  }
  return citations[0]
}

export function missingAmount(
  amountUsd: number | undefined,
  ...visible: string[]
) {
  if (amountUsd === undefined) return
  const target = checkedAmount(amountUsd)
  if (
    target &&
    !visible.some((text) =>
      amounts(text).some((f) => sameValue(f.value, target)),
    )
  )
    return formatAmountShort(amountUsd)
}
