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

const STOP_WORDS = new Set([
  'a',
  'about',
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
  'did',
  'do',
  'does',
  'for',
  'from',
  'get',
  'gets',
  'getting',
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
  'louisiana',
  'me',
  'month',
  'most',
  'my',
  'new',
  'now',
  'of',
  'on',
  'or',
  'our',
  'parish',
  'parishes',
  'recent',
  'recently',
  'right',
  's',
  'so',
  'the',
  'there',
  'thing',
  'things',
  'this',
  'that',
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
