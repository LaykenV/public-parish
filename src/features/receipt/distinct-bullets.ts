// "In plain English" shows the summary first. The bullets were written from
// the same record, so most of them say the summary again in other words.
// This keeps a bullet only when it adds something: a figure or date the
// summary does not have, or mostly new words.
//
// With no summary, every bullet shows.
export function distinctBullets(
  summary: string | undefined,
  bullets: Array<string>,
): Array<string> {
  if (!summary?.trim()) return bullets
  const known = new Set(contentTokens(summary))
  const knownNumbers = new Set(numbers(summary))
  return bullets.filter((bullet) => {
    if (numbers(bullet).some((value) => !knownNumbers.has(value))) return true
    const tokens = [...new Set(contentTokens(bullet))]
    if (tokens.length === 0) return false
    const fresh = tokens.filter((token) => !known.has(token)).length
    return fresh / tokens.length > NEW_SHARE
  })
}

// More than this share of a bullet's words must be new for it to stay.
const NEW_SHARE = 0.5

// Figures with their commas taken out, so "$4,432,150" and "4432150" match.
// A trailing period from the end of a sentence is not part of the figure.
function numbers(text: string) {
  return (text.match(/\d[\d,.]*/g) ?? []).map((value) =>
    value.replace(/[.,]+$/, '').replace(/,/g, ''),
  )
}

function contentTokens(text: string) {
  return (text.toLowerCase().match(/[a-z]+/g) ?? [])
    .filter((word) => word.length > 2 && !STOPWORDS.has(word))
    .map(stem)
}

// A rough stem, enough to match "approve", "approved" and "approves", or
// "fee" and "fees". It only has to agree with itself.
function stem(word: string) {
  return word
    .replace(/(ations?|ings?|ions?|ed|es|ly|s)$/, '')
    .replace(/e$/, '')
    .slice(0, 7)
}

const STOPWORDS = new Set([
  'about',
  'after',
  'all',
  'also',
  'and',
  'any',
  'are',
  'been',
  'before',
  'being',
  'both',
  'but',
  'can',
  'could',
  'did',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'her',
  'his',
  'its',
  'may',
  'more',
  'most',
  'not',
  'now',
  'off',
  'one',
  'only',
  'other',
  'our',
  'out',
  'over',
  'own',
  'said',
  'same',
  'she',
  'should',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'under',
  'until',
  'upon',
  'was',
  'were',
  'what',
  'when',
  'which',
  'while',
  'who',
  'will',
  'with',
  'would',
  'you',
  'your',
])
