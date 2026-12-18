import { changeReviewVersion } from '../pipeline/reviewVersion'
import { v } from 'convex/values'

import type { QueryCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import { storedCitation, storedMoneyImpact } from '../validators'
import { deriveCitations, parseRecord } from './locators'

// The two Lafayette FY 2026-27 budget editions published before spending
// items. Pin the original snapshots and preserve citation order for video beats.
const editions = [
  {
    slug: 'lafayette-adopts-fy-2026-2027-budget-with-3-raises-and-11m-for-parks',
    reparsedHash:
      '0466f3821d3df7a7da0b6fa5056b4c0259f8edc019fe85d469fe8bb4b4cdb36f',
    hash: '8a9e28bd13c33f9d197c0caaf392fdf113a545fe302ea7709f9ea8a808f08a4c',
  },
  {
    slug: 'lafayette-adopts-2026-2027-budget-with-3-pay-raise-and-road-drainage-and-park-funding',
    reparsedHash:
      '4f3dac0d051d94f53228bbc619c3d460f2b4ff06c7331809fd566545509f3604',
    hash: '7a1f52a9b8d2e83c1b06b8676d9dfe0750aaee4a209ce92cdc03e4469d4f6f30',
  },
]

// The first edition mentions traffic signals in its summary. Its original
// citation stopped one sentence before that allocation on page 18.
const traffic =
  'Key investments include $750,000 for design and engineering of the E. Broussard Road widening, more than $500,000 for pedestrian safety improvements near schools, and $1 million for parishwide traffic signal optimization.'
const parks = {
  label: 'Parks and recreation improvements',
  amount: 'approximately $11 million',
  citationIndex: 4,
}
const first = [
  parks,
  {
    label: 'Traffic signal optimization',
    amount: '$1 million',
    citationIndex: 1,
  },
  {
    label: 'Home elevations, buyouts and drainage',
    amount: '$1 million',
    citationIndex: 5,
  },
]
const second = [
  {
    label: 'Transportation',
    amount: 'approximately $70.2 million',
    citationIndex: 1,
  },
  {
    label: 'Drainage and flood protection',
    amount: 'approximately $29 million',
    citationIndex: 2,
  },
  parks,
]

async function load(ctx: QueryCtx, slug: string) {
  const edition = editions.find((entry) => entry.slug === slug)
  if (!edition) throw new Error('Unknown budget')
  const row = await ctx.db
    .query('receipts')
    .withIndex('by_slug', (q) => q.eq('slug', slug))
    .unique()
  if (
    !row ||
    row.reviewState !== 'verified' ||
    !row.publishedAt ||
    row.jurisdictionSlug !== 'lafayette-parish'
  )
    throw new Error('Expected a published Lafayette budget')
  const doc = await ctx.db.get('sourceDocuments', row.documentId)
  if (
    !doc?.storageId ||
    doc.sourceId !== row.sourceId ||
    doc.contentHash !== edition.hash
  )
    throw new Error('Budget snapshot changed')
  return { row, doc, storageId: doc.storageId }
}

export const archives = internalQuery({
  args: {},
  returns: v.array(v.object({ slug: v.string(), storageId: v.id('_storage') })),
  handler: async (ctx) =>
    Promise.all(
      editions.map(async ({ slug }) => ({
        slug,
        storageId: (await load(ctx, slug)).storageId,
      })),
    ),
})

export const result = v.array(
  v.object({
    slug: v.string(),
    status: v.union(
      v.literal('preview'),
      v.literal('corrected'),
      v.literal('unchanged'),
    ),
    citations: v.array(storedCitation),
    moneyImpact: storedMoneyImpact,
  }),
)

function compact(text: string) {
  return text.replace(/\s/g, '')
}

// Recover word boundaries from the PDF, never by guessing at the language.
// Accept only a unique match on the same page, down to the punctuation.
export function restoreQuote(quote: string, page: string) {
  const target = compact(quote)
  const chars = compact(page)
  const start = chars.indexOf(target)
  if (!target || start < 0 || start !== chars.lastIndexOf(target))
    throw new Error('Expected one matching passage')
  const positions = [...page.matchAll(/\S/g)]
  return page
    .slice(
      positions[start].index,
      positions[start + target.length - 1].index + 1,
    )
    .replace(/\s+/g, ' ')
}

export const apply = internalMutation({
  args: { commit: v.boolean(), texts: v.array(v.string()) },
  returns: result,
  handler: async (ctx, { commit, texts }) => {
    const results = []
    for (const [i, { slug }] of editions.entries()) {
      const { row, doc } = await load(ctx, slug)
      if (row.moneyImpact.items?.length) {
        results.push({
          slug,
          status: 'unchanged' as const,
          citations: row.citations,
          moneyImpact: row.moneyImpact,
        })
        continue
      }
      const text = texts[i]
      // Whitespace savings can expose more text at the 80,000 character cap.
      if (
        (await sha256HexOfText(text)) !== editions[i].reparsedHash ||
        !compact(text).startsWith(compact(doc.extractedText)) ||
        doc.reparsedText !== undefined ||
        row.moneyImpact.amountUsd !== undefined ||
        row.citations.length !== (i === 0 ? 6 : 5)
      )
        throw new Error('Budget or evidence changed')
      const pages = parseRecord(text).segments
      const quotes = row.citations.map((citation, index) => {
        const page = pages.find(
          (segment) => segment.locator === citation.pageOrSection,
        )
        if (!page || citation.url !== doc.url)
          throw new Error('Budget source changed')
        let quote = restoreQuote(citation.quote, page.text)
        if (i === 0 && index === 1) quote += ' ' + traffic
        return { quote }
      })
      const citations = deriveCitations(quotes, {
        extractedText: text,
        url: doc.url,
      })
      const items = i === 0 ? first : second
      if (
        (i === 0 &&
          !citations[5].quote.includes(
            '$1 million to continue home elevations',
          )) ||
        citations.some(
          (c, j) => c.pageOrSection !== row.citations[j].pageOrSection,
        ) ||
        !citations[0].quote.includes(
          'approximately $845 million adopted budget',
        ) ||
        items.some(
          (item) => !citations[item.citationIndex].quote.includes(item.amount),
        )
      )
        throw new Error('Missing budget evidence')
      const moneyImpact = {
        summary: 'Lafayette adopted a budget of approximately $845 million.',
        items,
      }
      if (commit) {
        await changeReviewVersion(ctx)
        await ctx.db.patch('sourceDocuments', doc._id, { reparsedText: text })
        await ctx.db.patch('receipts', row._id, {
          citations,
          moneyImpact,
          searchText: [
            row.searchText,
            moneyImpact.summary,
            ...items.map((item) => item.amount + ' ' + item.label),
          ].join('\n'),
        })
      }
      results.push({
        slug,
        status: commit ? ('corrected' as const) : ('preview' as const),
        citations,
        moneyImpact,
      })
    }
    return results
  },
})
