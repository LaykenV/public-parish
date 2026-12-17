import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

type Node = DefaultTreeAdapterTypes.Node
type Link = { url: string; title: string }

export function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function text(node: Node): string {
  if ('value' in node) return node.value
  if (
    !('childNodes' in node) ||
    /^(script|style|template)$/.test(node.nodeName)
  )
    return ''
  return node.childNodes.map(text).join('')
}

// The print link may end in .docx?handle=... but opens the same HTML as
// /document/{id}. GUID exhibits have no reliable filename or extension.
function documentUrl(href: string, origin: string) {
  let url: URL
  try {
    url = new URL(href, origin)
  } catch {
    return
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname !== new URL(origin).hostname
  )
    return
  const guid =
    /^\/document\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/?$/i.exec(
      url.pathname,
    )
  if (guid && !url.search) return origin + '/document/' + guid[1].toLowerCase()
  const file = /^\/document\/(\d+)(?:\/[^/]+\.docx)?\/?$/i.exec(url.pathname)
  if (
    file &&
    isId(Number(file[1])) &&
    (!url.search || /^\?handle=[\da-f]{32}$/i.test(url.search))
  ) {
    return origin + '/document/' + Number(file[1])
  }
}

// Read the portal's embedded identity as data. A meeting page, sign-in
// prompt or redirect to another meeting must not donate links to this one.
export function meetingOutput(html: string, origin: string) {
  if ((html.match(/<[a-z]/gi)?.length ?? 0) > 25_000)
    throw new Error('Too many HTML tags.')
  const links = new Map<string, Link>()
  let identity: { documentId: number; meetingId: number } | undefined
  let title = ''
  function visit(node: Node, depth: number) {
    if (depth > 100) throw new Error('Nested HTML limit.')
    if (!('childNodes' in node) || node.nodeName === 'template') return
    if (node.nodeName === 'script') {
      for (const child of node.childNodes) {
        if (!('value' in child)) continue
        const match = /\bMeetingOutputPage\.load\(\s*(\{[\s\S]*?\})\s*\)/.exec(
          child.value,
        )
        if (!match) continue
        const value: unknown = JSON.parse(match[1])
        if (
          identity ||
          !value ||
          typeof value !== 'object' ||
          !('documentId' in value) ||
          !isId(value.documentId) ||
          !('meetingId' in value) ||
          !isId(value.meetingId)
        )
          throw new Error('Invalid meeting identity.')
        identity = { documentId: value.documentId, meetingId: value.meetingId }
      }
      return
    }
    for (const child of node.childNodes) visit(child, depth + 1)
    if (node.nodeName === 'title') title = text(node).trim()
    if (node.nodeName !== 'a' || !('attrs' in node)) return
    const href = node.attrs.find((a) => a.name === 'href')?.value
    const url = href && documentUrl(href, origin)
    if (!url || links.has(url)) return
    links.set(url, {
      url,
      title: text(node).replace(/\s+/g, ' ').trim().slice(0, 500),
    })
  }
  visit(parse(html), 0)
  if (!identity || !title) throw new Error('Missing meeting identity.')
  return { ...identity, title, links: [...links.values()] }
}
