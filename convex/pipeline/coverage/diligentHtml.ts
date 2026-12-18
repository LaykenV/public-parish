import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { isId } from './shared'

type Node = DefaultTreeAdapterTypes.Node
type Link = { url: string; title: string }

const SKIP_TEXT = new Set(['script', 'style', 'template'])
const GUID_PATH = /^\/document\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/?$/i
const FILE_PATH = /^\/document\/(\d+)(?:\/[^/]+\.docx)?\/?$/i
const HANDLE_QUERY = /^\?handle=[\da-f]{32}$/i
const OPEN_TAG = /<[a-z]/gi
const LOAD_IDENTITY = /\bMeetingOutputPage\.load\(\s*(\{[\s\S]*?\})\s*\)/
const WHITESPACE = /\s+/g

export { isId }

function text(node: Node): string {
  if ('value' in node) return node.value
  if (!('childNodes' in node) || SKIP_TEXT.has(node.nodeName)) return ''
  return node.childNodes.map(text).join('')
}

function documentUrl(href: string, origin: string, originHost: string) {
  let url: URL
  try {
    url = new URL(href, origin)
  } catch {
    return
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname !== originHost
  )
    return
  const guid = GUID_PATH.exec(url.pathname)
  if (guid && !url.search) return `${origin}/document/${guid[1].toLowerCase()}`
  const file = FILE_PATH.exec(url.pathname)
  if (
    file &&
    isId(Number(file[1])) &&
    (!url.search || HANDLE_QUERY.test(url.search))
  ) {
    return `${origin}/document/${Number(file[1])}`
  }
}

export function meetingOutput(html: string, origin: string) {
  if ((html.match(OPEN_TAG)?.length ?? 0) > 25_000)
    throw new Error('Too many HTML tags.')
  const originHost = new URL(origin).hostname
  const links = new Map<string, Link>()
  let identity: { documentId: number; meetingId: number } | undefined
  let title = ''
  function visit(node: Node, depth: number) {
    if (depth > 100) throw new Error('Nested HTML limit.')
    if (!('childNodes' in node) || node.nodeName === 'template') return
    if (node.nodeName === 'script') {
      for (const child of node.childNodes) {
        if (!('value' in child)) continue
        const match = LOAD_IDENTITY.exec(child.value)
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
    const url = href && documentUrl(href, origin, originHost)
    if (!url || links.has(url)) return
    links.set(url, {
      url,
      title: text(node).replace(WHITESPACE, ' ').trim().slice(0, 500),
    })
  }
  visit(parse(html), 0)
  if (!identity || !title) throw new Error('Missing meeting identity.')
  return { ...identity, title, links: [...links.values()] }
}
