import { useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})

export function HomePage() {
  const feed = useQuery(api.receipts.public.feed, {
    paginationOpts: { numItems: 10, cursor: null },
  })
  const receipts = feed?.page ?? []

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">
        What Louisiana government is doing with your money.
      </h1>
      <p className="mt-3 text-lg text-muted-foreground">
        Plain English. Every claim linked to the official document.
      </p>
      <p className="mt-6 rounded-lg border border-border bg-card p-4">
        A new version of Public Parish is on the way. This page shows checked
        receipts as they come in.
      </p>
      {receipts.length > 0 ? (
        <ul className="mt-8 space-y-4">
          {receipts.map((receipt) => (
            <li
              className="rounded-lg border border-border bg-card p-4"
              key={receipt._id}
            >
              <h2 className="text-lg font-semibold">{receipt.headline}</h2>
              {receipt.moneyImpact.amountUsd !== undefined ? (
                <p className="mt-1 font-medium text-primary">
                  {usd.format(receipt.moneyImpact.amountUsd)}
                </p>
              ) : null}
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {receipt.tldrBullets.map((bullet) => (
                  <li key={bullet}>{bullet}</li>
                ))}
              </ul>
              {receipt.citations[0] ? (
                <a
                  className="mt-3 inline-block text-sm underline"
                  href={receipt.citations[0].url}
                  rel="noreferrer"
                  target="_blank"
                >
                  Open the official document
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}
