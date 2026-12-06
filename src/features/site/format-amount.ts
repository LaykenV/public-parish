const whole = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})
const withCents = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

// A reviewed amount shows exactly as verified: cents whenever it has a
// fractional part, for any sign. -0.49 is "-$0.49", never "-$0".
export function formatAmount(amountUsd: number): string {
  return Number.isInteger(amountUsd)
    ? whole.format(amountUsd)
    : withCents.format(amountUsd)
}
