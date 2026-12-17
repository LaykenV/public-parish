import {
  BLOCKED_PAGE,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import type { ExtraSource } from './types'

export type Discover = NonNullable<ExtraSource['discover']>
export type Report = Parameters<Discover>[2]

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function readListing(
  source: SourceConfig,
  url: string,
  headers: Record<string, string> = { 'User-Agent': USER_AGENT },
  limit = 2 * 1024 * 1024,
  timeoutMs = 12_000,
): Promise<string> {
  const { response } = await fetchAllowed(
    url,
    { headers },
    source.allowedHosts,
    timeoutMs,
  )
  if (!response.ok) throw new Error('Listing returned HTTP ' + response.status)
  const text = new TextDecoder().decode(
    await readBoundedBytes(response, url, limit),
  )
  const start = text.slice(0, 5000)
  if (
    BLOCKED_PAGE.test(start) ||
    /Pardon Our Interruption|Incapsula incident ID|<title>Access Denied/i.test(
      start,
    )
  ) {
    throw new Error('The portal returned an access check.')
  }
  return text
}

export async function getJson(
  source: SourceConfig,
  url: string,
  headers?: Record<string, string>,
): Promise<unknown> {
  return JSON.parse(await readListing(source, url, headers)) as unknown
}
