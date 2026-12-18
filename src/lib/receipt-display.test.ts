import { afterEach, describe, expect, test, vi } from 'vitest'
import { trackerDisplay } from '../../convex/trackerStats'
import { chicagoDay, isCalendarDay } from './chicago-day'
import { formatTimestamp } from './format'
import { answerForDay, receiptDisplay, noticeHeadline } from './receipt-display'
import { subscribeChicagoDay, subscribeDueTime } from './use-chicago-day'

const today = '2026-12-17'
const notice = {
  status: 'upcoming_vote' as const,
  publishedAt: Date.parse('2026-12-16T06:00:00Z'),
  nextDeadline: { date: '2026-12-16', action: 'Speak at the hearing' },
}

describe('Chicago day', () => {
  test.each([
    ['2026-12-17T05:59:59.999Z', '2026-12-16', 'Dec. 16, 2026'],
    ['2026-12-17T06:00:00Z', today, 'Dec. 17, 2026'],
    ['2026-07-04T04:59:59.999Z', '2026-07-03', 'July 3, 2026'],
    ['2026-07-04T05:00:00Z', '2026-07-04', 'July 4, 2026'],
    ['2027-01-01T00:00:00Z', '2026-12-31', 'Dec. 31, 2026'],
  ])('%s uses the same day for publication and deadline', (iso, day, label) => {
    expect(chicagoDay(Date.parse(iso))).toBe(day)
    expect(formatTimestamp(Date.parse(iso))).toBe(label)
  })

  test('validates calendar days without rolling into the next month', () => {
    expect(isCalendarDay('2028-02-29')).toBe(true)
    for (const date of [
      '2026-02-29',
      '2026-13-01',
      '2026-09-31',
      'tomorrow',
      '',
    ]) {
      expect(isCalendarDay(date)).toBe(false)
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  test.each([
    ['2026-03-08T06:00:00Z', 23, '2026-03-09'],
    ['2026-11-01T05:00:00Z', 25, '2026-11-02'],
    ['2026-12-16T06:00:00Z', 24, today],
  ] as const)(
    'one timer rolls the page at midnight from %s',
    (start, hours, tomorrow) => {
      vi.useFakeTimers()
      vi.setSystemTime(Date.parse(start))
      vi.stubGlobal('window', new EventTarget())
      vi.stubGlobal('document', new EventTarget())
      const observed: string[] = []
      const endFeed = subscribeChicagoDay(() => observed.push(chicagoDay()))
      const endSaved = subscribeChicagoDay(() => observed.push(chicagoDay()))
      try {
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(hours * 3_600_000 - 1)
        expect(observed).toEqual([])
        vi.advanceTimersByTime(1)
        expect(observed).toEqual([tomorrow, tomorrow])
        expect(vi.getTimerCount()).toBe(1)
      } finally {
        endFeed()
        endSaved()
      }
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  test('a timed follow-up becomes overdue at its exact minute, including after a sleeping phone wakes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-17T14:00:00Z'))
    vi.stubGlobal('document', new EventTarget())
    vi.stubGlobal('window', new EventTarget())
    const notify = vi.fn()
    const first = subscribeDueTime(Date.now() + 1000, notify)
    vi.advanceTimersByTime(999)
    expect(notify).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(notify).toHaveBeenCalledTimes(1)
    first()
    const second = subscribeDueTime(Date.now() + 5000, notify)
    vi.setSystemTime(Date.now() + 3600000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(notify).toHaveBeenCalledTimes(2)
    second()
    window.dispatchEvent(new Event('focus'))
    expect(notify).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('waking, restoring from history and refocusing refresh and reschedule', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    vi.setSystemTime(Date.parse('2026-12-16T18:00Z'))
    const observed: string[] = []
    const unsubscribe = subscribeChicagoDay(() => observed.push(chicagoDay()))
    try {
      vi.setSystemTime(Date.parse('2026-12-17T07:00Z'))
      document.dispatchEvent(new Event('visibilitychange'))
      vi.setSystemTime(Date.parse('2026-12-19T07:00Z'))
      window.dispatchEvent(new Event('pageshow'))
      vi.setSystemTime(Date.parse('2026-12-21T05:59:59Z'))
      window.dispatchEvent(new Event('focus'))
      vi.advanceTimersByTime(1000)
      expect(observed).toEqual([
        today,
        '2026-12-19',
        '2026-12-20',
        '2026-12-21',
      ])
    } finally {
      unsubscribe()
    }
    window.dispatchEvent(new Event('focus'))
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('scheduled steps and verified results', () => {
  test('keeps the original on file and retires a past invitation', () => {
    expect(receiptDisplay(notice, today)).toMatchObject({
      status: 'Original notice',
      historical: false,
      note: "Was scheduled for Dec. 16, 2026. We have the agenda. We haven't verified the result.",
    })
    expect(notice.nextDeadline.action).toBe('Speak at the hearing')
  })

  test.each(['2026-12-15', '2026-12-16'])(
    'keeps the vote current on %s',
    (day) => {
      expect(receiptDisplay(notice, day)).toMatchObject({
        status: 'Vote coming',
        inactive: false,
        result: null,
        note: 'Dec. 16, 2026: Speak at the hearing',
      })
    },
  )

  test.each([undefined, 'pending', '2026-02-30', '2026-12-16T12:00:00Z'])(
    'no reminder or inferred date from %s',
    (date) => {
      const display = receiptDisplay(
        { ...notice, nextDeadline: { date, action: 'Speak tonight' } },
        today,
      )
      expect(display.deadline?.kind).toBe('unknown')
      expect(display.note).toContain('unknown')
      expect(JSON.stringify(display)).not.toMatch(
        /Speak tonight|Vote coming|Was scheduled/,
      )
    },
  )

  test('a missing vote date stays unknown even without an action', () => {
    expect(
      receiptDisplay({ ...notice, nextDeadline: {} }, today).note,
    ).toContain('Vote date unknown')
    expect(
      receiptDisplay({ status: 'proposed', nextDeadline: {} }, today).note,
    ).toBeNull()
  })

  test('a hearing is separate from a vote and a later deadline cannot erase an approval', () => {
    const hearing = receiptDisplay({ ...notice, status: 'proposed' }, today)
    expect(hearing.note).toContain('We have the notice.')
    expect(hearing.note).not.toMatch(/vote|agenda/i)
    expect(
      receiptDisplay({ ...notice, status: 'approved' }, today),
    ).toMatchObject({
      status: 'Approved',
      result: null,
      inactive: true,
    })
  })

  test('an overnight Ask answer no longer tells residents they can act', () => {
    const result = { answer: 'Vote coming', citations: [{ schedule: notice }] }
    expect(answerForDay(result, '2026-12-16')).toBe(result.answer)
    expect(answerForDay(result, today)).toContain(
      "We haven't verified the result.",
    )
    expect(answerForDay(result, today)).not.toContain('Vote coming')
  })

  test('a late import does not displace a decision or create a tracker deadline', () => {
    const late = { ...notice, publishedAt: Date.parse('2026-12-17T06:00:00Z') }
    expect(receiptDisplay(late, today).historical).toBe(true)
    const approved = {
      ...notice,
      status: 'approved' as const,
      nextDeadline: {},
    }
    const tracker = trackerDisplay([late, approved], today)
    expect(tracker.latest?.receipt).toBe(approved)
    expect(tracker.next).toBeUndefined()
    expect(trackerDisplay([late], today).statusLabel).toMatch(/Historical/)
  })
})

test('the headline qualifies an old notice without rewriting the source or a verified decision', () => {
  const text = 'The commission may vote on Friday'
  expect(noticeHeadline(text, receiptDisplay(notice, today))).toBe(
    'Result unverified · “' + text + '”',
  )
  expect(noticeHeadline(text, receiptDisplay(notice, '2026-12-16'))).toBe(text)
  expect(
    noticeHeadline(
      text,
      receiptDisplay({ ...notice, status: 'approved' }, today),
    ),
  ).toBe(text)
})
