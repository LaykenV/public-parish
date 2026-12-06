import { HEAT_SIGNAL_BANDS } from '../validators'
import type { HeatSignal } from '../validators'

export type HeatBand = { min: number; max: number }

export type HeatDecision = {
  score: number
  modelScore: number
  signals: HeatSignal[]
  strongest: HeatSignal
  band: HeatBand
  clamped: boolean
}

// The strongest signal is the one with the highest band. A receipt with no
// signals is scored in the routine band.
export function strongestSignal(signals: readonly HeatSignal[]): HeatSignal {
  let strongest: HeatSignal = 'routine'
  for (const signal of signals) {
    if (HEAT_SIGNAL_BANDS[signal].min > HEAT_SIGNAL_BANDS[strongest].min) {
      strongest = signal
    }
  }
  return strongest
}

// The model picks a spot inside the band. Code owns the band: a score
// outside it is clamped to the nearest edge and marked as clamped.
export function enforceHeatBand(
  modelScore: number,
  signals: readonly HeatSignal[],
): HeatDecision {
  const unique = [...new Set(signals)]
  const strongest = strongestSignal(unique)
  const band = HEAT_SIGNAL_BANDS[strongest]
  const rounded = Number.isFinite(modelScore)
    ? Math.round(modelScore)
    : band.min
  const score = Math.min(Math.max(rounded, band.min), band.max)
  return {
    score,
    modelScore,
    // With no signal left the score falls in the routine band, but routine
    // is a scoring rule here, not a signal. It is stored only when the
    // draft listed it and the reviewer confirmed it.
    signals: unique,
    strongest,
    band,
    clamped: score !== modelScore,
  }
}
