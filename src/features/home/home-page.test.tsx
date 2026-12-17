import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import { api } from '../../../convex/_generated/api'
import { HomePage } from './home-page'

const { bookmarks, queries } = vi.hoisted(() => ({
  bookmarks: vi.fn(),
  queries: vi.fn(() => ({})),
}))
vi.mock('convex/react', () => ({ useQueries: queries }))
vi.mock('@tanstack/react-router', () => ({ useLocation: () => '/?saved=true' }))
vi.mock('../../components/bookmarks', () => ({ useBookmarks: bookmarks }))

test('Saved uses existing receipt links on this device, without an email signup', () => {
  const slug = 'old-school-board-notice'
  bookmarks.mockReturnValueOnce([slug])
  const html = renderToStaticMarkup(<HomePage saved topics={[]} />)
  expect(queries).toHaveBeenCalledWith({
    [slug]: { query: api.receipts.public.bySlug, args: { slug } },
  })
  expect(html).toContain('Saved on this device only')
  expect(html).toContain('doesn’t sign you up for email')
  expect(html).not.toContain('type="email"')
})
