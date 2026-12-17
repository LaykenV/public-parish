import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { chicagoDay, isCalendarDay } from '../../../src/lib/chicago-day'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../../sources/http'

export type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node

// Walk only the published markup. A Wix configuration script can contain
// older versions of the same table, and ASP.NET inputs can contain markup.
function* nodes(root: Node) {
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    if (['script', 'style', 'template', 'noscript'].includes(node.nodeName))
      continue
    yield node
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        stack.push(node.childNodes[i])
    }
  }
}

export function elements(root: Node, tag: string) {
  const found: Element[] = []
  for (const node of nodes(root)) {
    if ('tagName' in node && node.tagName === tag) found.push(node)
  }
  return found
}

export function attr(node: Element, key: string) {
  return node.attrs.find(({ name }) => name === key)?.value ?? ''
}

export function label(root: Node) {
  const parts = []
  for (const node of nodes(root)) if ('value' in node) parts.push(node.value)
  return parts
    .join('')
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function usDay(text: string) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/.exec(text)
  if (!m) return
  const day = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  return isCalendarDay(day) ? day : undefined
}

// Include the whole first month of a six-month lookback and all future rows.
export function windowDays(now: Date) {
  const today = chicagoDay(now.getTime())
  const [year, month] = today.split('-').map(Number)
  const start = new Date(Date.UTC(year, month - 6, 1))
    .toISOString()
    .slice(0, 10)
  return { today, start }
}

// Only fixed messages from this error are safe to show in a scan report.
export class IndexStop extends Error {}

// One serial reader per scan. Retry at most one GET that timed out before
// headers. Never retry a postback, rate limit or access check.
export function indexReader(rootUrl: string, maxBytes: number) {
  const root = new URL(rootUrl)
  const deadline = Date.now() + 90_000
  let remaining = 12 * 1024 * 1024
  let retried = false
  async function request(
    url: string,
    form?: URLSearchParams,
  ): ReturnType<typeof fetchAllowed> {
    const time = deadline - Date.now()
    if (time <= 0 || remaining <= 0)
      throw new IndexStop('State listing limit reached.')
    try {
      return await fetchAllowed(
        url,
        {
          headers: { 'User-Agent': USER_AGENT },
          ...(form && { method: 'POST', body: form }),
        },
        [root.hostname],
        Math.min(time, 30_000),
      )
    } catch (error) {
      if (
        retried ||
        form ||
        !(error instanceof Error) ||
        error.name !== 'TimeoutError'
      )
        throw error
      retried = true
      return request(url)
    }
  }
  return async (url: string, form?: URLSearchParams) => {
    const { response, finalUrl } = await request(url, form)
    if (response.status !== 200 || new URL(finalUrl).origin !== root.origin) {
      await response.body?.cancel()
      const message = 'State listing returned HTTP ' + response.status
      if (
        [401, 403, 429, 503].includes(response.status) ||
        response.headers.has('retry-after')
      )
        throw new IndexStop(message)
      throw new Error(message)
    }
    const limit = Math.min(remaining, maxBytes)
    remaining -= limit
    const bytes = await readBoundedBytes(response, url, limit)
    remaining += limit - bytes.length
    const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (BLOCKED_PAGE.test(html.slice(0, 8000)))
      throw new IndexStop('State listing returned an access check.')
    return parse(html)
  }
}

export type IndexReader = ReturnType<typeof indexReader>
