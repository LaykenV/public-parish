import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { PublicReceipt } from '../../lib/types'
import {
  ArchiveNotice,
  DecisionHistory,
  RecordStatus,
} from './decision-history'

const time = Date.parse('2026-12-18T01:00:00Z')
const citation = {
  url: 'https://example.gov/record.pdf',
  quote: 'Ayes 5. Nays 0. Motion carried.',
  pageOrSection: 'Page 7',
}
const version = {
  matterKey: '7',
  eventKey: 'e',
  question: 'What happened with the bus contracts?',
  asOfDay: '2026-12-17',
  recordKind: 'minutes' as const,
  updatedAt: time,
  archived: false,
}
const nextCheck = {
  expected: 'result' as const,
  dueAt: time,
  lastCheckedAt: time - 86400000,
}
function status(
  change: Partial<PublicReceipt['decision']>,
  today = '2026-12-17',
) {
  const receipt = {
    sourceName: 'School Board',
    decision: { ...version, ...change },
  } as PublicReceipt
  return renderToStaticMarkup(<RecordStatus receipt={receipt} today={today} />)
}
test('the status gives a dated watch with a Chicago deadline and no invented outcome', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(time - 1)
  try {
    const s = status({ nextCheck })
    expect(s).toContain('School Board')
    expect(s).toContain('Dec. 16, 2026')
    expect(s).toContain('Dec. 17, 2026')
    expect(s).toContain('7:00 PM')
    expect(s).toContain('Central')
    expect(s).not.toContain('Recorded vote')
    expect(status({ nextCheck }, '2026-12-18')).toContain('overdue')
    clock.mockReturnValue(time)
    expect(status({ nextCheck })).toContain('overdue')
  } finally {
    clock.mockRestore()
  }
})
test('an old shared link preserves the verified tally without promising future checks', () => {
  const html = status({ nextCheck, tally: '5–0', archived: true })
  expect(html).toContain('Archived record')
  expect(html).toContain('Recorded vote · 5–0')
  expect(html).not.toContain('Next check')
  expect(html).not.toContain('overdue')
})
test('a recordDay correction is visible on the receipt page with original date and reason', () => {
  const html = status({
    recordDay: '2026-10-14',
    recordDayCorrection: {
      previousRecordDay: '2027-10-14',
      recordDay: '2026-10-14',
      reason: 'Page 1 minutes header states Wednesday, October 14, 2026.',
      correctedAt: time,
    },
  })
  expect(html).toContain('Date corrected on')
  expect(html).toContain('Oct. 14, 2027')
  expect(html).toContain(
    'Page 1 minutes header states Wednesday, October 14, 2026.',
  )
})
test('history keeps a superseded proposal and a correction linked to different records', () => {
  const history: NonNullable<PublicReceipt['history']> = [
    {
      eventKey: 'first',
      action: 'scheduled',
      headline: 'Scheduled vote',
      date: '2026-11-28',
      replaced: true,
      citations: [
        {
          ...citation,
          url: 'https://example.gov/notice.pdf',
          quote: 'The board will hear item 7.',
        },
      ],
    },
    {
      eventKey: 'later',
      action: 'approved',
      headline: 'Board approved the new contract',
      date: '2026-12-17',
      tally: '5–0',
      change: 'correction',
      replaced: false,
      citations: [citation],
    },
  ]
  const html = renderToStaticMarkup(<DecisionHistory history={history} />)
  for (const text of [
    'Nov. 28, 2026',
    'Dec. 17, 2026',
    'Replaced',
    'Correction',
    '5–0',
    'https://example.gov/notice.pdf',
    citation.url,
    'Page 7',
    citation.quote,
  ])
    expect(html).toContain(text)
  expect(html).not.toContain('id="quote-')
  expect(renderToStaticMarkup(<DecisionHistory history={[]} />)).toBe('')
})
test('a new amount and the original are labeled separately, with cents, the last review and proof', () => {
  const archive: NonNullable<PublicReceipt['archive']> = {
    state: 'review',
    publishedAt: time - 86400000,
    notices: [
      {
        kind: 'correction',
        claimKey: 'amount',
        previous: '240000',
        text: '24500.05',
        reviewedAt: time,
        citation: { ...citation, quote: 'Contract total $24,500.05' },
      },
    ],
  }
  const html = renderToStaticMarkup(<ArchiveNotice archive={archive} />)
  for (const s of [
    'Correction',
    '$240,000',
    '$24,500.05',
    'Originally reported',
    'Corrected',
    'Dec. 17, 2026',
    'Dec. 16, 2026',
    'Page 7',
    citation.url,
    'checking part',
  ])
    expect(html).toContain(s)
  expect(html.indexOf('$24,500.05')).toBeLessThan(html.indexOf('$240,000'))
})
test('a superseded date is an update instead of a correction', () => {
  const html = renderToStaticMarkup(
    <ArchiveNotice
      archive={{
        state: 'superseded',
        publishedAt: time,
        notices: [
          {
            kind: 'superseded',
            claimKey: 'date',
            previous: '2026-12-17',
            text: '2026-12-29',
            reviewedAt: time,
            citation,
          },
        ],
      }}
    />,
  )
  expect(html).toContain('Later update')
  expect(html).toContain('Dec. 29, 2026')
  expect(html).not.toContain('Correction')
})
