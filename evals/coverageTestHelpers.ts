import { expect, vi } from 'vitest'
import { hostAllowed } from '../convex/sources/http'
import { SOURCES } from '../convex/sources/registry'
import { discoverListing } from '../convex/pipeline/discovery'
import type { ExtraSource } from '../convex/pipeline/coverage/types'

export const TEST_DAY = '2026-12-17'

export function createCoverageHarness(
  sources: readonly ExtraSource[],
  defaultDay = TEST_DAY,
) {
  function source(slug: string) {
    const found = sources.find((s) => s.slug === slug)
    if (!found) throw new Error('Unknown coverage test source ' + slug)
    return found
  }
  function list(slug: string, index = 0, asOf = defaultDay) {
    return discoverListing(source(slug), index, asOf)
  }
  return { source, list }
}

export function stubFetch(
  handler: (url: string, init: RequestInit) => string | Response,
  defaultHeaders?: HeadersInit,
) {
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    const reply = handler(url, init)
    return typeof reply === 'string'
      ? new Response(reply, defaultHeaders ? { headers: defaultHeaders } : undefined)
      : reply
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

export function stubFetchBody(body: string, headers?: HeadersInit) {
  return stubFetch(() => body, headers)
}

export function stubFetchSequence(...replies: (string | Response | Error)[]) {
  const queue = [...replies]
  const mock = vi.fn(async (_url: string, _init: RequestInit) => {
    const reply = queue.shift()
    if (reply === undefined) throw new Error('Unexpected request.')
    if (reply instanceof Error) throw reply
    return typeof reply === 'string' ? new Response(reply) : reply
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

export function expectValidCoverageSources(
  sources: readonly ExtraSource[],
  parishes?: readonly string[],
) {
  const slugs = new Set(SOURCES.map((s) => s.slug))
  for (const config of sources) {
    expect(slugs.has(config.slug), config.slug).toBe(false)
    slugs.add(config.slug)
    if (parishes) expect(parishes).toContain(config.jurisdictionSlug)
    expect(config.firecrawl).toBe('never')
    expect(Boolean(config.discover)).toBe(!config.listings.length)
    expect(hostAllowed(config.rootUrl, config.allowedHosts)).toBe(true)
    expect(config.allowedHosts.every((h) => !h.includes('*'))).toBe(true)
    for (const listing of config.listings) {
      if (listing.kind === 'html')
        expect(hostAllowed(listing.url, config.allowedHosts)).toBe(true)
    }
  }
  return slugs
}
