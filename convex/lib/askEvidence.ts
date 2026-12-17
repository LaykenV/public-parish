import { formatCalendarDay } from '../../src/lib/chicago-day'
import { parseQuestion } from '../askQuery'
import { readMoney, sameValue, SCREENS_OFF } from '../receipts/money'
import { appearsVerbatim, foldForMatch } from '../receipts/quotes'

// A match on the board name, docket, or the fact that there was a vote
// cannot establish which motion passed.
const PROCEDURE = new Set([
  'accept',
  'adopt',
  'agenda',
  'approve',
  'approved',
  'board',
  'commission',
  'council',
  'day',
  'decide',
  'decided',
  'decision',
  'denied',
  'docket',
  'filing',
  'hearing',
  'item',
  'meeting',
  'motion',
  'order',
  'pass',
  'passed',
  'record',
  'result',
  'says',
  'vote',
  'voted',
])
const RESULT =
  /\b(?:accepted|adopted|approved|authorized|awarded|cancelled|canceled|carried|cleared|decided|defeated|deferred|denied|failed|granted|lost|paid|passed|prevailed|postponed|rejected|rescheduled|resolved|signed|tabled|unanimous(?:ly)?|vetoed|voted|went through|took place|withdrew|withdrawn|won)\b|\b\d+\s*(?:[-–—]|to)\s*\d+\b/i

function terms(text: string) {
  return new Set(
    parseQuestion(text)
      .terms.split(' ')
      .filter((word) => /^[a-z]{3,}$/.test(word) && !PROCEDURE.has(word)),
  )
}

function figures(text: string) {
  return readMoney(text, SCREENS_OFF).figures
}

// Prefer an explicit passage. A real but unrelated line from another
// motion, the cover sheet or an archive heading cannot be a default quote.
export function relevantQuote(answer: string, quote: string) {
  if (!quote.trim()) return false
  if (
    appearsVerbatim(answer, quote) ||
    (quote.length >= 16 && appearsVerbatim(quote, answer))
  )
    return true
  const words = terms(answer)
  const overlap = [...terms(quote)].filter((word) => words.has(word))
  const amounts = figures(answer)
  const quoted = figures(quote)
  if (amounts.length) {
    return (
      overlap.length > 0 &&
      quoted.some((figure) =>
        amounts.some((amount) => sameValue(figure.value, amount.value)),
      )
    )
  }
  return overlap.length >= 2
}

// A reply like "Yes, it went through" is still a result even when the
// model avoids the words in the source. Require direct evidence for a
// question about the outcome of a specific vote.
function asksForResult(question: string) {
  return (
    !/^(?:how (?:do|does|can|to)|what is a)\b/i.test(question) &&
    (/\b(?:pass|approve|adopt|accept|decide|reject|deny|result|outcome|tally|decision|happened)\b/i.test(
      question,
    ) ||
      /\b(?:did|has|was|how did)\b.*\bvote\b/i.test(question) ||
      RESULT.test(question))
  )
}

export function supportedAnswer(
  question: string,
  answer: string,
  quotes: readonly string[],
  recordText?: string,
) {
  if (!quotes.length) return false
  const money = readMoney(answer, SCREENS_OFF)
  if (money.unreadable.length) return false
  const cited = quotes.flatMap(figures)
  if (
    !money.figures.every((amount) =>
      cited.some((figure) => sameValue(figure.value, amount.value)),
    )
  )
    return false

  // A result or aggregate must be stated as such in one passage. Matching
  // the numbers separately (or matching a different vote) is insufficient.
  const asksResult = asksForResult(question)
  const combined =
    /\b(?:combined|altogether|in all|across|total(?:s|ed|ing)?)\b/i
  const sentences = answer.split(/(?<=[.!?])\s+(?=[A-Z0-9$])/)
  for (const sentence of sentences) {
    if (
      !asksResult &&
      !RESULT.test(sentence) &&
      !(combined.test(sentence) && figures(sentence).length)
    )
      continue
    // Match whole sentences. A substring such as "approved the plan"
    // inside "the board never approved the plan" reverses the evidence.
    const claim = normalizeSentence(sentence)
    const completeSentence = (text: string) =>
      text
        .split(/(?<=[.!?])\s+|\n+/)
        .some((line) => normalizeSentence(line) === claim)
    if (!quotes.some(completeSentence)) return false
    // Models can trim "never" or "if" from a direct record quote.
    if (recordText !== undefined && !completeSentence(recordText)) return false
    if (!asksResult && !RESULT.test(sentence)) continue
    const topic = terms(question)
    const target = terms(sentence)
    if (asksResult && ![...topic].every((word) => target.has(word)))
      return false
    if (
      !figures(sentence).length &&
      topic.size &&
      ![...target].some((word) => topic.has(word))
    )
      return false
    const identifiers = question.match(
      /\b(?:exhibit|item|docket|motion)\s+#?[a-z-]*\d[\w-]*/gi,
    )
    if (identifiers?.some((id) => !claim.includes(id.toLowerCase())))
      return false
  }
  return true
}

function normalizeSentence(sentence: string) {
  return foldForMatch(sentence)
    .replace(/[.!?]$/, '')
    .toLowerCase()
}

// A zero-citation reply may explain process, never a specific outcome.
export function civicOnly(question: string, answer: string) {
  return (
    !asksForResult(question) &&
    /^(?:In Louisiana\b|Under Louisiana\b)/i.test(answer) &&
    !RESULT.test(answer) &&
    !/\$|\b\d{4}\b|\b(?:today|tonight|tomorrow)\b/i.test(answer)
  )
}

// A stored agenda passage can support the schedule only when it names
// both the subject and the actual day. Never default to the first quote.
export function supportsSchedule(
  headline: string,
  date: string,
  quote: string,
) {
  if (!relevantQuote(headline, quote)) return false
  if (!/\b(?:agenda|discussion|hearing|meeting|scheduled|vote)\b/i.test(quote))
    return false
  if (RESULT.test(quote.replaceAll(date, ''))) return false
  const [month, day, year] = formatCalendarDay(date)
    .replace(/[.,]/g, '')
    .split(' ')
  const fullDate = new RegExp(
    `\\b${month}[a-z]*\\s+${day},?\\s+${year}\\b`,
    'i',
  )
  return quote.includes(date) || fullDate.test(quote)
}

// On notices, use only a sentence already checked on this receipt. The
// rest of a packet can describe votes on other questions. Keep invitations
// and relative dates out of this historical detail.
export function noticeFact(
  answer: string,
  quotes: readonly string[],
  checked: readonly string[],
) {
  const invitation =
    /\b(?:today|tonight|tomorrow|yesterday|attend|comment|speak|sign up|upcoming|coming|scheduled|deadline|hearing|vote|voting|meeting|next|can still|will|must|should)\b/i
  const sentences = answer.split(/(?<=[.!?])\s+/)
  for (const sentence of sentences) {
    if (RESULT.test(sentence) || invitation.test(sentence)) continue
    if (!checked.some((line) => foldForMatch(line) === foldForMatch(sentence)))
      continue
    const source = quotes.find(
      (quote) =>
        relevantQuote(sentence, quote) &&
        supportedAnswer('', sentence, [quote]),
    )
    if (source) return { sentence, source }
  }
  return null
}
