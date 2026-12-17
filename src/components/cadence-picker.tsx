import { useId } from 'react'

import type { FollowCadence, MatterChange } from '../../convex/validators'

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
  instantNote,
}: {
  value: FollowCadence
  onChange: (next: FollowCadence) => void
  legend: string
  showLegend?: boolean
  disabled?: boolean
  instantNote?: string
}) {
  const name = useId()
  return (
    <fieldset className="@container min-w-0" disabled={disabled}>
      <legend
        className={
          showLegend ? 'mb-2 text-base font-semibold text-ink' : 'sr-only'
        }
      >
        {legend}
      </legend>
      <div className="segments grid-cols-1 [overflow-wrap:anywhere] @min-[17rem]:grid-cols-3">
        {CADENCE_OPTIONS.map((option) => (
          <label className="segment min-w-0" key={option.value}>
            <input
              checked={value === option.value}
              name={name}
              onChange={() => onChange(option.value)}
              type="radio"
              value={option.value}
            />
            <span className="segment-label text-[0.9375rem]">
              {option.label}
            </span>
            <span className="segment-note text-[0.8125rem]">
              {option.value === 'instant' && instantNote
                ? instantNote
                : option.note}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export type QuestionChoices = {
  changes: MatterChange[]
  cadence: FollowCadence
}

const updates: { value: MatterChange; name: string; label: string }[] = [
  { value: 'date', name: 'Dates', label: 'A new or changed date' },
  {
    value: 'outcome',
    name: 'Outcomes',
    label: 'An outcome, like a vote or decision',
  },
  {
    value: 'correction',
    name: 'Corrections',
    label: 'A correction to an earlier update',
  },
]

export function questionUpdateNames(changes: MatterChange[]) {
  return updates
    .filter(({ value }) => changes.includes(value))
    .map(({ name }) => name)
    .join(' · ')
}

export function QuestionPreferences({
  value: { changes, cadence },
  onChange,
}: {
  value: QuestionChoices
  onChange: (choices: QuestionChoices) => void
}) {
  const hint = useId()
  return (
    <div className="grid min-w-0 gap-5">
      <fieldset className="min-w-0" aria-describedby={hint}>
        <legend className="font-semibold">Which updates?</legend>
        <p className="mt-0.5 mb-2 text-sm text-ink-soft" id={hint}>
          Choose at least one.
        </p>
        <div className="divide-y divide-line border-y border-line">
          {updates.map(({ value, label }) => (
            <label
              className="flex min-h-12 cursor-pointer items-center justify-between gap-3 py-2 has-disabled:cursor-default"
              key={value}
            >
              {label}
              <input
                checked={changes.includes(value)}
                className="size-5 shrink-0 accent-violet"
                onChange={(event) => {
                  const checked = event.target.checked
                  onChange({
                    changes: updates
                      .map((update) => update.value)
                      .filter((kind) =>
                        kind === value ? checked : changes.includes(kind),
                      ),
                    cadence,
                  })
                }}
                type="checkbox"
                value={value}
              />
            </label>
          ))}
        </div>
      </fieldset>
      <CadencePicker
        instantNote="Each update"
        legend="How often"
        onChange={(next) => onChange({ changes, cadence: next })}
        showLegend
        value={cadence}
      />
    </div>
  )
}
