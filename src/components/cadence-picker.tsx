import { useId } from 'react'

import type { FollowCadence } from '../../convex/validators'

export const CADENCE_OPTIONS: ReadonlyArray<{
  value: FollowCadence
  label: string
  note: string
}> = [
  { value: 'instant', label: 'Instant', note: 'Major items' },
  { value: 'weekly', label: 'Weekly', note: 'Monday roundup' },
  { value: 'both', label: 'Both', note: 'Instant + weekly' },
]

// Instant, Weekly, or Both, as three segments. The sign-up form and the
// manage page share it.
export function CadencePicker({
  value,
  onChange,
  legend,
  showLegend = false,
  disabled = false,
}: {
  value: FollowCadence
  onChange: (next: FollowCadence) => void
  legend: string
  showLegend?: boolean
  disabled?: boolean
}) {
  const name = useId()
  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <legend
        className={
          showLegend ? 'mb-2 text-[15px] font-[600] text-ink' : 'sr-only'
        }
      >
        {legend}
      </legend>
      <div className="segments">
        {CADENCE_OPTIONS.map((option) => (
          <label className="segment" key={option.value}>
            <input
              checked={value === option.value}
              name={name}
              onChange={() => onChange(option.value)}
              type="radio"
              value={option.value}
            />
            <span className="segment-label">{option.label}</span>
            <span className="segment-note">{option.note}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
