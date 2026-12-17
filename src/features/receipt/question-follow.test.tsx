import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'

import { AlertSignup } from '../../components/alert-signup'
import { questionUpdateNames } from '../../components/cadence-picker'
import { QuestionFollow } from './question-follow'

const { request, enabled } = vi.hoisted(() => ({
  request: vi.fn(),
  enabled: vi.fn(),
}))
vi.mock('convex/react', () => ({
  useQuery: enabled,
  useAction: () => request,
  useMutation: () => request,
}))
vi.mock('../../components/alert-signup', { spy: true })

const question = 'Will the school board change the attendance zones?'
const matterKey = 'board:2026:zones:final-map'

afterEach(() => {
  vi.clearAllMocks()
})

test('the receipt explains the pause and local Save before asking for email', () => {
  const html = renderToStaticMarkup(
    <QuestionFollow matterKey={matterKey} question={question} />,
  )
  expect(html).toContain(question)
  expect(html).toContain('Question alerts are paused')
  expect(html).toContain('on this device only')
  expect(html).toContain('Follow this question')
  expect(html).toMatch(/<details[^>]*><summary[^>]*aria-describedby=/)
  expect(html).toContain('Choose at least one')
  expect(html.match(/type="checkbox"/g)).toHaveLength(3)
  expect(html.match(/type="radio"/g)).toHaveLength(3)
  for (const change of ['date', 'outcome', 'correction']) {
    expect(html).toContain(`value="${change}"`)
  }
  expect(html).toContain('Monday roundup')
  expect(html).not.toContain('Major items')
  expect(html).toContain('type="email"')
  expect(html).toMatch(/<label[^>]*for="[^"]+-email">Email address<\/label>/)
  expect(html).toContain('Send code')
  expect(html).toContain('six-digit code')
  expect(html).not.toContain(matterKey)
  expect(request).not.toHaveBeenCalled()
})

test('the verification summary names only the requested updates in form order', () => {
  expect(questionUpdateNames(['correction'])).toBe('Corrections')
  expect(questionUpdateNames(['outcome', 'date'])).toBe('Dates · Outcomes')
  expect(questionUpdateNames(['date', 'outcome', 'correction'])).toBe(
    'Dates · Outcomes · Corrections',
  )
})

test('the existing signup gets only the durable key and waits for an explicit choice', () => {
  renderToStaticMarkup(
    <QuestionFollow matterKey={matterKey} question={question} />,
  )
  const [props] = vi.mocked(AlertSignup).mock.calls[0]
  expect(props.targets).toEqual([
    { targetType: 'matter', targetKey: matterKey, changes: [] },
  ])
  expect(props.disabled).toBe(true)
  expect(props.cadence).toBe('both')
  expect(request).not.toHaveBeenCalled()
})

test('only a live delivery permit removes the paused notice', () => {
  enabled.mockReturnValueOnce(true)
  const html = renderToStaticMarkup(
    <QuestionFollow matterKey={matterKey} question={question} />,
  )
  expect(html).toContain('which changes to get by email')
  expect(html).not.toContain('Question alerts are paused')
  expect(request).not.toHaveBeenCalled()
})
