// Ask takes a question of 3 to 300 characters. convex/ask.ts enforces it.
export const MIN_QUESTION = 3
export const MAX_QUESTION = 300

// Reads a ?q= value. The router parses "2026" as a number and "true" as a
// boolean, so those come back as the text the reader typed.
export function parseQuestion(value: unknown): string | undefined {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : ''
  const trimmed = text.trim().slice(0, MAX_QUESTION).trim()
  return trimmed || undefined
}

// A linked question long enough to ask runs on its own. A shorter one only
// fills the box.
export function canAsk(question: string): boolean {
  return question.trim().length >= MIN_QUESTION
}

// An answered question with no receipt behind it is civic background, such
// as what ITEP is. Say so instead of showing an empty sources list.
export const BACKGROUND_NOTE =
  'General background on how Louisiana government works. No record on file is cited.'
