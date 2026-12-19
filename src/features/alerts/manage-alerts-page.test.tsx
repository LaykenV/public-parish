import { getFunctionName } from 'convex/server'
import type { ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'

import type { Id } from '../../../convex/_generated/dataModel'
import { AlertSignup } from '../../components/alert-signup'
import { FollowingPage } from './following-page'
import { AlertPreferences } from './manage-alerts-page'
import { UnsubscribePage } from './unsubscribe-page'

const { query, request } = vi.hoisted(() => ({
  query: vi.fn(),
  request: vi.fn(),
}))
vi.mock('convex/react', () => ({
  useAction: () => request,
  useMutation: () => request,
  useQuery: query,
}))
vi.mock('../../components/alert-signup', { spy: true })
vi.mock('../../components/tracker-art', () => ({ TrackerArt: () => null }))
vi.mock('@tanstack/react-router', () => ({ Link: () => null }))

type Follow = ComponentProps<typeof AlertPreferences>['follows'][number]
const question = {
  followId: 'test-question' as Id<'follows'>,
  targetType: 'matter',
  targetKey: 'board:2026:zones:final-map',
  question: 'Will the school board change the attendance zones?',
  changes: ['date', 'correction'],
  cadence: 'weekly',
} satisfies Follow
const place = {
  followId: 'test-place' as Id<'follows'>,
  targetType: 'jurisdiction',
  targetKey: 'orleans-parish',
  cadence: 'instant',
} satisfies Follow
const tracker = {
  followId: 'test-tracker' as Id<'follows'>,
  targetType: 'tracker',
  targetKey: 'louisiana-utility-bill-hikes',
  cadence: 'both',
} satisfies Follow

function preferences(follows: Follow[]) {
  return renderToStaticMarkup(
    <AlertPreferences follows={follows} save={request} saving={null} />,
  )
}

function checkedValues(html: string) {
  return [...html.matchAll(/<input\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => tag.includes('checked=""'))
    .map((tag) => tag.match(/value="([^"]+)"/)?.[1])
}

afterEach(() => {
  vi.resetAllMocks()
})

test('settings separate questions from parish and tracker timing', () => {
  query.mockReturnValue([{ slug: tracker.targetKey, title: 'Utility bills' }])
  const html = preferences([place, question, tracker])
  const [questions, others] = html.split('Places and trackers')
  expect(questions).toContain('Questions you follow')
  expect(questions).toContain('Question alerts are paused')
  expect(questions).toContain(question.question)
  expect(questions).toContain(`aria-label="Remove ${question.question}"`)
  expect(questions).toContain('Save changes')
  expect(questions).not.toContain('automatically')
  expect(checkedValues(questions)).toEqual(['date', 'correction', 'weekly'])
  expect(others).toContain('Orleans Parish')
  expect(others).toContain('Utility bills')
  expect(others).toContain('Changes save automatically')
  expect(others).not.toContain('checkbox')
  expect(checkedValues(others)).toEqual(['instant', 'both'])
  expect(request).not.toHaveBeenCalled()
})

test('a question remains editable without a public page or tracker lookup', () => {
  const html = preferences([
    { ...question, changes: ['outcome'], cadence: 'instant' },
  ])
  expect(checkedValues(html)).toEqual(['outcome', 'instant'])
  expect(html).toContain(question.question)
  expect(html).not.toContain(question.targetKey)
  expect(html).not.toContain('Places and trackers')
  expect(html).not.toContain('href=')
  expect(query).toHaveBeenCalledWith(expect.anything(), 'skip')
  expect(request).not.toHaveBeenCalled()
})

test('a legacy following link still selects only its parish and tracker', () => {
  query.mockImplementation((ref: unknown) => {
    const name = getFunctionName(ref as never)
    if (name === 'v3/public:getCutoverConfig') {
      return { readerMode: 'v2', alertsMode: 'paused', updatedAt: 0 }
    }
    if (name === 'trackers:featured') {
      return [{ slug: tracker.targetKey, title: 'Utility bills' }]
    }
    return undefined
  })
  const html = renderToStaticMarkup(
    <FollowingPage place="orleans-parish" tracker={tracker.targetKey} />,
  )
  const [props] = vi.mocked(AlertSignup).mock.calls[0]
  expect(props.targets).toEqual([
    { targetType: 'jurisdiction', targetKey: place.targetKey },
    { targetType: 'tracker', targetKey: tracker.targetKey },
  ])
  expect(props.disabled).toBe(false)
  expect(html).not.toContain('Following a question')
  expect(query).toHaveBeenLastCalledWith(expect.anything(), 'skip')
  expect(html).toContain('Major items')
  expect(checkedValues(html)).toEqual(['both'])
  expect(request).not.toHaveBeenCalled()
})

test('opening an unsubscribe link explains its scope without stopping email', () => {
  const html = renderToStaticMarkup(<UnsubscribePage token="sample" />)
  expect(html).toContain('every question, place and tracker')
  expect(html).toContain('Saved receipts stay on this device')
  expect(html).toContain('Unsubscribe from all email')
  expect(request).not.toHaveBeenCalled()
})

test.each([false, true, undefined])(
  'a released feed describes the current sender permission (%s)',
  (live) => {
    query.mockImplementation((ref: unknown) => {
      const name = getFunctionName(ref as never)
      if (name === 'v3/public:getCutoverConfig') {
        return { readerMode: 'v2', alertsMode: 'paused', updatedAt: 0 }
      }
      if (name === 'trackers:featured') return []
      if (name === 'receipts/public:overview') {
        return {
          hasQuestions: true,
          cells: [],
          places: [],
          trackers: [],
          sources: [],
        }
      }
      if (name === 'email/matterPublic:alertsEnabled') return live
      return undefined
    })
    const html = renderToStaticMarkup(
      <FollowingPage place={undefined} tracker={undefined} />,
    )
    expect(html).toContain('Following a question')
    expect(html.includes('Question alerts are paused')).toBe(live !== true)
    expect(request).not.toHaveBeenCalled()
  },
)
