import { request } from 'node:http'

interface PortalPage {
  html?: string
  markdown?: string
  links?: string[]
  metadata?: { title?: string; statusCode?: number }
  blocked?: boolean
  source?: string
}

const path = '/v2/scrape'
const maxBytes = 16 * 1024 * 1024

function postToSocket(socketPath: string, body: string, signal: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method: 'POST',
        agent: false,
        signal,
        headers: { host: 'localhost', 'content-type': 'application/json' },
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('error', reject)
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) {
            res.destroy(new Error('Firecrawl Local response too large'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          if (res.statusCode !== 200)
            return reject(new Error('Firecrawl Local HTTP ' + res.statusCode))
          resolve(new Response(Buffer.concat(chunks)))
        })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

// Both the portal scout and outcome hunter need navigation links, including
// those outside the page's main article. Treat an unavailable portal as a
// failed check, never as evidence that no record was posted.
export async function scrapePortal(
  base: string,
  url: string,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<PortalPage> {
  const body = JSON.stringify({
    url,
    formats: ['html', 'links', 'markdown'],
    onlyMainContent: false,
  })
  const signal = AbortSignal.timeout(60_000)
  const response = base.startsWith('unix:')
    ? await postToSocket(new URL(base).pathname, body, signal)
    : await fetchFn(base.replace(/\/+$/, '') + path, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body,
      })
  if (!response.ok) throw new Error('Firecrawl Local HTTP ' + response.status)
  const result = (await response.json()) as {
    success?: boolean
    data?: PortalPage
  }
  const page = result.data
  const status = page?.metadata?.statusCode
  if (
    !result.success ||
    !page ||
    page.blocked ||
    page.source === 'firecrawl-cloud' ||
    (status !== undefined && (status < 200 || status >= 300)) ||
    (!page.html?.trim() && !page.markdown?.trim() && !page.links?.length)
  ) {
    throw new Error('Firecrawl Local returned no usable portal page')
  }
  return page
}
