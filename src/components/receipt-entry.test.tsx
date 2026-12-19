import { getFunctionName } from 'convex/server'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { ReceiptPage } from '../features/receipt/receipt-page'
import { TrackerPage } from '../features/tracker/tracker-page'
import {
  cardFromReceipt,
  cardFromTracker,
  drawShareCard,
} from '../features/share-card/draw-share-card'
import type { PublicReceipt, Tracker } from '../lib/types'
import { ReceiptEntry } from './receipt-entry'

const { query } = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('convex/react', () => ({ useQuery: query }))
vi.mock('./alert-signup', () => ({ AlertSignup: () => null }))
vi.mock('./tracker-art', () => ({ TrackerArt: () => null }))
vi.mock('../features/ask/ask-provider', () => ({ useAsk: () => ({}) }))
vi.mock('@tanstack/react-router', () => ({
  useLocation: () => '',
  useRouter: () => ({}),
  Link: ({
    children,
    to,
    params,
    hash,
  }: {
    children: ReactNode
    to: string
    params?: { slug: string }
    hash?: string
  }) => (
    <a
      href={to.replace('$slug', params?.slug ?? '') + (hash ? '#' + hash : '')}
    >
      {children}
    </a>
  ),
}))

const receipt: PublicReceipt = {
  _id: 'example' as Id<'receipts'>,
  slug: 'utility-settlement',
  headline: 'The commission could vote on a settlement',
  jurisdictionSlug: 'louisiana',
  category: 'utilities',
  sourceName: 'Utility commission',
  moneyImpact: {
    amountUsd: 5_000_000,
    summary: 'The proposal costs $5 million.',
  },
  status: 'upcoming_vote',
  nextDeadline: { date: '2026-12-16', action: 'Sign up to speak tonight' },
  tldrBullets: ['The commission listed the motion.'],
  publishedAt: Date.parse('2026-12-16T05:59:59Z'),
  citizenHeatScore: 80,
  heatSignals: [],
  trackerIds: [],
  citations: [
    {
      quote: 'Exhibit 8. Discussion and possible vote on the settlement.',
      pageOrSection: 'Page 2',
      url: 'https://example.org/agenda.pdf#page=2',
    },
  ],
}

const tracker = {
  _id: 'test' as Id<'trackers'>,
  _creationTime: 0,
  slug: 'utility-bills',
  title: 'Utility bills',
  category: 'utilities',
  jurisdictionSlug: 'louisiana',
  summaryPlainEnglish: 'This tracker follows utility bills.',
  updatedAt: 0,
  // Legacy data should be ignored even in a cached response.
  statusLabel: 'Latest: Vote coming',
  totalDollarsLabel: '$60M across 3 receipts',
  nextMilestone: 'Speak at the old meeting',
} as const satisfies Tracker & {
  statusLabel: string
  totalDollarsLabel: string
  nextMilestone: string
}

function surfaces(row: PublicReceipt) {
  const feed = renderToStaticMarkup(<ReceiptEntry receipt={row} />)
  query.mockImplementation((ref: unknown) => {
    const name = getFunctionName(ref as never)
    if (name === 'v3/public:getCutoverConfig') {
      return { readerMode: 'v2', alertsMode: 'paused', updatedAt: 0 }
    }
    if (name === 'receipts/public:byTracker') return [row]
    if (name === 'receipts/public:overview') {
      return {
        trackers: [{ trackerId: tracker._id, receipts: 3, dollars: 60_000_000 }],
      }
    }
    return undefined
  })
  const page = renderToStaticMarkup(
    <ReceiptPage slug={row.slug} initial={row} />,
  )
  const timeline = renderToStaticMarkup(
    <TrackerPage slug={tracker.slug} initial={tracker} />,
  )
  return [feed, page, timeline].map((html) => html.replaceAll('&#x27;', "'"))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-17T06:00Z'))
})
afterEach(() => {
  query.mockReset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('receipt, feed, Saved and tracker preserve the original evidence with the same current status', () => {
  const views = surfaces(receipt)
  for (const html of views) {
    expect(html).toContain(receipt.headline)
    expect(html).toContain('Dec. 15, 2026')
    expect(html).toContain('Was scheduled for Dec. 16, 2026')
    expect(html).toContain("We haven't verified the result.")
    expect(html).toContain('/receipt/utility-settlement#correction')
    expect(html).not.toMatch(
      /Vote coming|Sign up to speak|Speak at the old meeting|\$60M/,
    )
  }
  expect(views[1]).toContain('id="correction"')
  expect(views[1]).toContain(receipt.citations[0].quote)
  expect(views[1]).toContain(receipt.citations[0].url)
  expect(views[2]).toContain('3 receipts')
  expect(views[2]).not.toContain('What’s next')
})

test('all surfaces keep a date-only vote active through 11:59 pm in Chicago', () => {
  vi.setSystemTime(Date.parse('2026-12-17T05:59:59.999Z'))
  for (const html of surfaces(receipt)) {
    expect(html).toContain('Vote coming')
    expect(html).toContain('Dec. 16, 2026')
    expect(html).not.toContain('Was scheduled')
  }
  expect(cardFromReceipt(receipt).status).toContain('Vote coming')
  expect(cardFromTracker(tracker, [receipt]).status).toContain('Vote coming')
})

test.each([
  [{ ...receipt, nextDeadline: {} }, 'Vote date unknown'],
  [
    { ...receipt, publishedAt: Date.parse('2026-12-17T06:01Z') },
    'Historical notice',
  ],
] as const)(
  'the same unknown or historical notice appears on each surface',
  (row, label) => {
    for (const html of surfaces(row)) {
      expect(html).toContain(label)
      expect(html).not.toContain('Vote coming')
    }
    for (const card of [
      cardFromReceipt(row),
      cardFromTracker(tracker, [row]),
    ]) {
      expect(card.status).toContain(label)
      expect(card.status).toContain("We haven't verified the result.")
    }
  },
)

test('the original amount survives on a receipt card and no mixed total survives on a tracker card', () => {
  const original = cardFromReceipt(receipt)
  expect(original.figure).toBe('$5 million')
  expect(original.verified).toBe(false)
  expect(original.path).toBe('/receipt/utility-settlement')
  expect(original.status).toContain('Was scheduled for Dec. 16, 2026')
  expect(original.status).toContain("We haven't verified the result.")
  const story = cardFromTracker(tracker, [receipt])
  expect(story.figure).toBeNull()
  expect(story.path).toBe('/tracker/utility-bills')
  expect(story.status).toContain('Was scheduled for Dec. 16, 2026')
  expect(JSON.stringify([story, cardFromTracker(tracker)])).not.toMatch(
    /\$60M|Vote coming|old meeting/,
  )
})

test('a receipt card without a dollar figure keeps the schedule and the caveat in view', () => {
  const card = cardFromReceipt({
    ...receipt,
    moneyImpact: { summary: 'Sign up to speak tonight' },
  })
  expect(card.status).toContain('Was scheduled for Dec. 16, 2026')
  expect(card.moneyText).toContain("We haven't verified the result.")
  expect(JSON.stringify(card)).not.toMatch(/Vote coming|Sign up to speak/)
})

test.each(['4:5', '9:16'] as const)(
  'the %s canvas prints the full caveat and correction address on a narrow line',
  async (format) => {
    vi.stubGlobal(
      'Image',
      class {
        decode() {
          return Promise.reject(new Error('No image in this test'))
        }
      },
    )
    const written: string[] = []
    const ctx = {
      font: '',
      measureText(text: string) {
        const size = Number(this.font.match(/(\d+)px/)?.[1] ?? 30)
        return { width: 0.6 * size * text.length }
      },
      fillText(text: string) {
        written.push(text)
      },
      fillRect() {},
      beginPath() {},
      roundRect() {},
      fill() {},
    }
    const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
    const card = cardFromReceipt(receipt)
    await drawShareCard(canvas, card, format)
    const text = written.join(' ')
    expect(text).toContain(card.status)
    expect(text).toContain('Records and corrections')
    expect(text).toContain('publicparish.com/receipt/utility-settlement')
    expect(text).not.toMatch(/Vote coming|Verified|Sign up to speak/)
  },
)
