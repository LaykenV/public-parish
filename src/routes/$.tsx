import { createFileRoute, redirect } from '@tanstack/react-router'

import { NotFound } from '../components/site-shell'

// v1 paths that people may still have saved, by first path segment.
const MOVED: Record<string, '/' | '/studio' | '/following'> = {
  explore: '/',
  'for-you': '/',
  statewide: '/',
  issues: '/',
  decisions: '/',
  meetings: '/',
  stories: '/',
  ballot: '/',
  coverage: '/',
  operations: '/studio',
  account: '/following',
  alerts: '/following',
  follow: '/following',
}

// A matched catch-all keeps the SPA shell on unknown URLs.
export const Route = createFileRoute('/$')({
  beforeLoad: ({ location }) => {
    const first = location.pathname.split('/')[1] ?? ''
    const to = Object.hasOwn(MOVED, first) ? MOVED[first] : undefined
    if (to) throw redirect({ to, replace: true })
  },
  head: () => ({ meta: [{ title: 'Page not found | Public Parish' }] }),
  component: NotFound,
})
