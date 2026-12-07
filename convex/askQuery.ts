import type { JurisdictionSlug, ReceiptCategory } from './validators'

// Turns a resident's question into what Ask retrieval can use: the words
// worth searching for, the receipt categories it is about, and the place
// it names. "Who got the biggest ITEP tax breaks recently?" searches for
// "itep tax breaks" and reads the tax_breaks receipts, since the records
// say "ad valorem tax exemption", not "ITEP".

export type AskQuery = {
  // The question's useful words, lowercased and joined by spaces. Empty
  // when every word is a stop word.
  terms: string
  categories: Array<ReceiptCategory>
  jurisdictionSlug: JurisdictionSlug | undefined
}

// Convex full-text search reads at most 16 terms.
export const MAX_SEARCH_TERMS = 16
// A question that trips many categories reads the first three it names.
export const MAX_CATEGORIES = 3

// Words that say nothing about which record fits. Conversational filler
// ("tell", "explain", "how does it work") goes too, so "Tell me about the
// Meta data center" searches "meta data center", not "tell".
const STOP_WORDS = new Set([
  'a',
  'about',
  'affect',
  'affects',
  'all',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'been',
  'biggest',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'explain',
  'find',
  'for',
  'from',
  'get',
  'gets',
  'getting',
  'give',
  'going',
  'got',
  'happen',
  'happened',
  'happening',
  'has',
  'have',
  'how',
  'i',
  'in',
  'is',
  'it',
  'its',
  'latest',
  'list',
  'louisiana',
  'louisianas',
  'many',
  'me',
  'mean',
  'means',
  'month',
  'most',
  'much',
  'my',
  'new',
  'now',
  'of',
  'on',
  'or',
  'our',
  'parish',
  'parishes',
  'people',
  'please',
  'recent',
  'recently',
  'residents',
  'right',
  's',
  'should',
  'show',
  'so',
  'tell',
  'that',
  'the',
  'there',
  'thing',
  'things',
  'this',
  'to',
  'up',
  'was',
  'we',
  'week',
  'were',
  'what',
  'whats',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'work',
  'working',
  'works',
  'would',
  'year',
  'you',
])

// Cues are whole words or phrases. Order sets which category comes first
// when a question trips several.
const CATEGORY_CUES: Array<[ReceiptCategory, Array<string>]> = [
  [
    'tax_breaks',
    [
      'itep',
      'tax break',
      'tax breaks',
      'tax relief',
      'exemption',
      'exemptions',
      'incentive',
      'incentives',
      'rebate',
      'rebates',
      'board of commerce',
    ],
  ],
  [
    'utilities',
    [
      'electric',
      'electricity',
      'utility',
      'utilities',
      'power',
      'water',
      'bill',
      'bills',
      'rate',
      'rates',
      'lpsc',
      'entergy',
      'cleco',
      'swepco',
      'atmos',
    ],
  ],
  [
    'audit_waste',
    [
      'audit',
      'audits',
      'auditor',
      'auditors',
      'waste',
      'findings',
      'lla',
      'mismanagement',
    ],
  ],
  [
    'coastal_infra',
    [
      'drainage',
      'flood',
      'flooding',
      'coastal',
      'levee',
      'levees',
      'road',
      'roads',
      'traffic',
      'bridge',
      'bridges',
      'cpra',
    ],
  ],
  [
    'industry_land',
    [
      'meta',
      'spacex',
      'data center',
      'data centers',
      'land',
      'zoning',
      'rezoning',
      'annex',
      'annexation',
      'industrial',
      'spaceport',
    ],
  ],
  [
    'contracts_spending',
    [
      'budget',
      'budgets',
      'contract',
      'contracts',
      'spending',
      'pay raise',
      'pay raises',
      'jlcb',
    ],
  ],
]

// Longer names first, so "east baton rouge" wins over "baton rouge".
const PLACE_CUES: Array<[string, JurisdictionSlug]> = [
  ['east baton rouge', 'east-baton-rouge-parish'],
  ['baton rouge', 'east-baton-rouge-parish'],
  ['ebr', 'east-baton-rouge-parish'],
  ['lafayette', 'lafayette-parish'],
  ['rapides', 'rapides-parish'],
  ['alexandria', 'rapides-parish'],
  ['pineville', 'rapides-parish'],
]

// Lowercase words, with apostrophes dropped so "what's" reads "whats" and
// other punctuation turned into spaces. Dollar figures keep their digits.
export function questionWords(question: string): Array<string> {
  return question
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9$.,]+/g, ' ')
    .replace(/(?<!\d)[.,]|[.,](?!\d)/g, ' ')
    .split(' ')
    .filter((word) => word.length > 0)
}

// The index of the first place a cue appears as whole words, or -1.
function cueAt(words: Array<string>, cue: string): number {
  const parts = cue.split(' ')
  for (let at = 0; at + parts.length <= words.length; at += 1) {
    if (parts.every((part, offset) => words[at + offset] === part)) return at
  }
  return -1
}

export function parseQuestion(question: string): AskQuery {
  const words = questionWords(question)

  const hits: Array<{ category: ReceiptCategory; at: number }> = []
  for (const [category, cues] of CATEGORY_CUES) {
    const at = Math.min(
      ...cues.map((cue) => cueAt(words, cue)).filter((index) => index >= 0),
    )
    if (Number.isFinite(at)) hits.push({ category, at })
  }
  const categories = hits
    .sort((left, right) => left.at - right.at)
    .slice(0, MAX_CATEGORIES)
    .map((hit) => hit.category)

  const place = PLACE_CUES.find(([cue]) => cueAt(words, cue) >= 0)

  const terms = [...new Set(words.filter((word) => !STOP_WORDS.has(word)))]
    .slice(0, MAX_SEARCH_TERMS)
    .join(' ')

  return { terms, categories, jurisdictionSlug: place?.[1] }
}

// The most single words Ask also searches one at a time.
export const MAX_SIGNAL_TERMS = 4
// Shorter words are too common to search alone.
const MIN_SIGNAL_LENGTH = 4

// The question's highest-signal words, longest first: up to
// MAX_SIGNAL_TERMS words of at least MIN_SIGNAL_LENGTH characters. Empty
// when the terms have fewer than two words, since the full search already
// covers one. Dollar figures stay out, since search text spells them many
// ways.
export function signalTerms(terms: string): Array<string> {
  const words = terms.split(' ').filter((word) => word.length > 0)
  if (words.length < 2) return []
  return words
    .filter((word) => word.length >= MIN_SIGNAL_LENGTH && /^[a-z]/.test(word))
    .map((word, at) => ({ word, at }))
    .sort(
      (left, right) =>
        right.word.length - left.word.length || left.at - right.at,
    )
    .slice(0, MAX_SIGNAL_TERMS)
    .map((entry) => entry.word)
}
