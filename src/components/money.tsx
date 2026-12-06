import { formatAmountShort } from '../lib/format'
import { PLACE_LABELS, STATUS_LABELS } from '../lib/labels'
import type { PublicReceipt } from '../lib/types'

// The highlighter swipe. Only ever wraps a dollar figure.
export function Highlight({ children }: { children: React.ReactNode }) {
  return <span className="hl">{children}</span>
}

// A tracker's running total gets the swipe only when it is a dollar figure.
export function TotalLabel({ label }: { label: string }) {
  return label.startsWith('$') ? <Highlight>{label}</Highlight> : <>{label}</>
}

// The money slip: register tape stapled to the receipt page.
export function MoneySlip({ receipt }: { receipt: PublicReceipt }) {
  const amount = receipt.moneyImpact.amountUsd
  return (
    <section aria-labelledby="money-label" className="slip">
      <h2 className="label" id="money-label">
        The money
      </h2>
      {amount === undefined ? (
        <p className="mt-3 text-[22px] leading-[1.3] font-bold">
          {receipt.moneyImpact.summary}
        </p>
      ) : (
        <>
          <p className="figure mt-2 text-[clamp(2.5rem,12vw,4.5rem)] leading-[1.05]">
            <Highlight>{formatAmountShort(amount)}</Highlight>
          </p>
          <p className="reading mt-3">{receipt.moneyImpact.summary}</p>
        </>
      )}
      <dl className="mt-5 space-y-2">
        <Leader label="Status" value={STATUS_LABELS[receipt.status]} />
        <Leader label="Where" value={PLACE_LABELS[receipt.jurisdictionSlug]} />
        {receipt.sourceName ? (
          <Leader label="Record from" value={receipt.sourceName} />
        ) : null}
      </dl>
    </section>
  )
}

function Leader({ label, value }: { label: string; value: string }) {
  return (
    <div className="leader">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

export function VerifiedStamp() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <span className="stamp">Verified</span>
      <p className="max-w-[36ch] text-[15px] leading-snug font-semibold text-verified">
        Extracted by AI, independently fact-checked against source PDF
      </p>
    </div>
  )
}
