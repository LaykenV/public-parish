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

// Explicit parish cues (tier 1) always take precedence over bare city/short
// cues (tier 2), so "What do sulphur emissions mean for Ascension Parish?" or
// "What changed on Monroe Street in New Orleans?" resolves to the named place.
// Ambiguous common English words and surnames ("grant", "union", "allen",
// "sulphur", "monroe", "hammond", "gonzales", "crowley", "livingston",
// "central", "walker", "scott") are NEVER matched bare.
const EXPLICIT_PARISH_CUES: Array<[string, JurisdictionSlug]> = [
  ['east baton rouge parish', 'east-baton-rouge-parish'],
  ['east baton rouge', 'east-baton-rouge-parish'],
  ['west baton rouge parish', 'west-baton-rouge-parish'],
  ['west baton rouge', 'west-baton-rouge-parish'],
  ['lafayette parish', 'lafayette-parish'],
  ['rapides parish', 'rapides-parish'],
  ['orleans parish', 'orleans-parish'],
  ['ascension parish', 'ascension-parish'],
  ['livingston parish', 'livingston-parish'],
  ['vermilion parish', 'vermilion-parish'],
  ['jefferson parish', 'jefferson-parish'],
  ['jefferson davis parish', 'jefferson-davis-parish'],
  ['st tammany parish', 'st-tammany-parish'],
  ['saint tammany parish', 'st-tammany-parish'],
  ['st tammany', 'st-tammany-parish'],
  ['saint tammany', 'st-tammany-parish'],
  ['caddo parish', 'caddo-parish'],
  ['calcasieu parish', 'calcasieu-parish'],
  ['ouachita parish', 'ouachita-parish'],
  ['terrebonne parish', 'terrebonne-parish'],
  ['tangipahoa parish', 'tangipahoa-parish'],
  ['bossier parish', 'bossier-parish'],
  ['lafourche parish', 'lafourche-parish'],
  ['iberia parish', 'iberia-parish'],
  ['st landry parish', 'st-landry-parish'],
  ['saint landry parish', 'st-landry-parish'],
  ['st landry', 'st-landry-parish'],
  ['saint landry', 'st-landry-parish'],
  ['st charles parish', 'st-charles-parish'],
  ['saint charles parish', 'st-charles-parish'],
  ['st bernard parish', 'st-bernard-parish'],
  ['saint bernard parish', 'st-bernard-parish'],
  ['st bernard', 'st-bernard-parish'],
  ['saint bernard', 'st-bernard-parish'],
  ['st martin parish', 'st-martin-parish'],
  ['saint martin parish', 'st-martin-parish'],
  ['st mary parish', 'st-mary-parish'],
  ['saint mary parish', 'st-mary-parish'],
  ['st james parish', 'st-james-parish'],
  ['saint james parish', 'st-james-parish'],
  ['st john the baptist parish', 'st-john-the-baptist-parish'],
  ['saint john the baptist parish', 'st-john-the-baptist-parish'],
  ['st john the baptist', 'st-john-the-baptist-parish'],
  ['saint john the baptist', 'st-john-the-baptist-parish'],
  ['st helena parish', 'st-helena-parish'],
  ['saint helena parish', 'st-helena-parish'],
  ['plaquemines parish', 'plaquemines-parish'],
  ['iberville parish', 'iberville-parish'],
  ['natchitoches parish', 'natchitoches-parish'],
  ['acadia parish', 'acadia-parish'],
  ['grant parish', 'grant-parish'],
  ['union parish', 'union-parish'],
  ['lincoln parish', 'lincoln-parish'],
  ['washington parish', 'washington-parish'],
  ['webster parish', 'webster-parish'],
  ['vernon parish', 'vernon-parish'],
  ['beauregard parish', 'beauregard-parish'],
  ['allen parish', 'allen-parish'],
  ['jackson parish', 'jackson-parish'],
  ['franklin parish', 'franklin-parish'],
  ['madison parish', 'madison-parish'],
  ['assumption parish', 'assumption-parish'],
  ['cameron parish', 'cameron-parish'],
  ['pointe coupee parish', 'pointe-coupee-parish'],
  ['pointe coupee', 'pointe-coupee-parish'],
  ['avoyelles parish', 'avoyelles-parish'],
  ['evangeline parish', 'evangeline-parish'],
  ['morehouse parish', 'morehouse-parish'],
  ['sabine parish', 'sabine-parish'],
  ['red river parish', 'red-river-parish'],
  ['de soto parish', 'de-soto-parish'],
  ['desoto parish', 'de-soto-parish'],
  ['lasalle parish', 'lasalle-parish'],
  ['la salle parish', 'lasalle-parish'],
  ['winn parish', 'winn-parish'],
  ['east feliciana parish', 'east-feliciana-parish'],
  ['east feliciana', 'east-feliciana-parish'],
  ['west feliciana parish', 'west-feliciana-parish'],
  ['west feliciana', 'west-feliciana-parish'],
  ['east carroll parish', 'east-carroll-parish'],
  ['east carroll', 'east-carroll-parish'],
  ['west carroll parish', 'west-carroll-parish'],
  ['west carroll', 'west-carroll-parish'],
  ['bienville parish', 'bienville-parish'],
  ['caldwell parish', 'caldwell-parish'],
  ['catahoula parish', 'catahoula-parish'],
  ['claiborne parish', 'claiborne-parish'],
  ['concordia parish', 'concordia-parish'],
  ['tensas parish', 'tensas-parish'],
]

const CITY_AND_SHORT_CUES: Array<[string, JurisdictionSlug]> = [
  ['baton rouge', 'east-baton-rouge-parish'],
  ['ebr', 'east-baton-rouge-parish'],
  ['zachary', 'east-baton-rouge-parish'],
  ['lafayette', 'lafayette-parish'],
  ['broussard', 'lafayette-parish'],
  ['youngsville', 'lafayette-parish'],
  ['carencro', 'lafayette-parish'],
  ['rapides', 'rapides-parish'],
  ['alexandria', 'rapides-parish'],
  ['pineville', 'rapides-parish'],
  ['new orleans', 'orleans-parish'],
  ['orleans', 'orleans-parish'],
  ['nola', 'orleans-parish'],
  ['city of gonzales', 'ascension-parish'],
  ['donaldsonville', 'ascension-parish'],
  ['prairieville', 'ascension-parish'],
  ['denham springs', 'livingston-parish'],
  ['vermilion', 'vermilion-parish'],
  ['abbeville', 'vermilion-parish'],
  ['metairie', 'jefferson-parish'],
  ['kenner', 'jefferson-parish'],
  ['gretna', 'jefferson-parish'],
  ['marrero', 'jefferson-parish'],
  ['westwego', 'jefferson-parish'],
  ['slidell', 'st-tammany-parish'],
  ['covington', 'st-tammany-parish'],
  ['mandeville', 'st-tammany-parish'],
  ['caddo', 'caddo-parish'],
  ['shreveport', 'caddo-parish'],
  ['calcasieu', 'calcasieu-parish'],
  ['lake charles', 'calcasieu-parish'],
  ['city of sulphur', 'calcasieu-parish'],
  ['ouachita', 'ouachita-parish'],
  ['west monroe', 'ouachita-parish'],
  ['city of monroe', 'ouachita-parish'],
  ['terrebonne', 'terrebonne-parish'],
  ['houma', 'terrebonne-parish'],
  ['tangipahoa', 'tangipahoa-parish'],
  ['city of hammond', 'tangipahoa-parish'],
  ['ponchatoula', 'tangipahoa-parish'],
  ['bossier city', 'bossier-parish'],
  ['bossier', 'bossier-parish'],
  ['lafourche', 'lafourche-parish'],
  ['thibodaux', 'lafourche-parish'],
  ['new iberia', 'iberia-parish'],
  ['opelousas', 'st-landry-parish'],
  ['luling', 'st-charles-parish'],
  ['destrehan', 'st-charles-parish'],
  ['chalmette', 'st-bernard-parish'],
  ['breaux bridge', 'st-martin-parish'],
  ['morgan city', 'st-mary-parish'],
  ['laplace', 'st-john-the-baptist-parish'],
  ['plaquemines', 'plaquemines-parish'],
  ['belle chasse', 'plaquemines-parish'],
  ['iberville', 'iberville-parish'],
  ['plaquemine', 'iberville-parish'],
  ['port allen', 'west-baton-rouge-parish'],
  ['natchitoches', 'natchitoches-parish'],
  ['city of crowley', 'acadia-parish'],
  ['ruston', 'lincoln-parish'],
  ['bogalusa', 'washington-parish'],
  ['minden', 'webster-parish'],
  ['leesville', 'vernon-parish'],
  ['deridder', 'beauregard-parish'],
  ['jefferson davis', 'jefferson-davis-parish'],
  ['avoyelles', 'avoyelles-parish'],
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

  // Explicit parish names take precedence over bare city/short cues. Within
  // the same tier, the place named earliest in the question wins (longest cue
  // breaking ties at the same word index).
  const pickPlace = (cues: ReadonlyArray<[string, JurisdictionSlug]>) => {
    let best: { slug: JurisdictionSlug; at: number; length: number } | null =
      null
    for (const [cue, slug] of cues) {
      const at = cueAt(words, cue)
      if (at < 0) continue
      if (
        best === null ||
        at < best.at ||
        (at === best.at && cue.length > best.length)
      ) {
        best = { slug, at, length: cue.length }
      }
    }
    return best?.slug
  }
  const bestPlace =
    pickPlace(EXPLICIT_PARISH_CUES) ?? pickPlace(CITY_AND_SHORT_CUES)

  const terms = [...new Set(words.filter((word) => !STOP_WORDS.has(word)))]
    .slice(0, MAX_SEARCH_TERMS)
    .join(' ')

  return { terms, categories, jurisdictionSlug: bestPlace }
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
