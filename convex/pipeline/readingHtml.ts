'use node'

import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

import { BLOCKED_PAGE } from '../sources/http'
import { MAX_PACKET_PAGES } from './segments'

const invisible = new Set([
  'head',
  'script',
  'style',
  'template',
  'noscript',
  'svg',
])
const blocks = new Set([
  'address',
  'br',
  'div',
  'dl',
  'dt',
  'dd',
  'p',
  'li',
  'tr',
  'hr',
  'pre',
  'blockquote',
])
const hiddenStyle =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i
const IMAGE_EVIDENCE_RE =
  /(?:agenda|vote|table|minutes|ordinance|budget|exhibit|signature|draft|approved)/i
const ABS_POS_RE = /(?:^|;)\s*position\s*:\s*absolute\b/i
const SVG_IMAGE_TAGS = new Set(['text', 'foreignObject', 'image'])
const EMBEDDED_TAGS = new Set(['iframe', 'embed', 'object', 'canvas'])
const LINKED_EXT_RE = /\.(?:pdf|docx?|xlsx?)(?:[?#]|$)/i
const HEADING_TAG_RE = /^h[1-6]$/

// Diligent sometimes places a faint, wide stamp over the page. The same
// template can carry different words, including "Draft". Never interpret
// its contents from size, style, link text or the presence of signatures.
export function needsImageReview(attrs: Record<string, string | undefined>) {
  return (
    IMAGE_EVIDENCE_RE.test(attrs.alt ?? '') ||
    (!attrs.src?.startsWith('data:') &&
      IMAGE_EVIDENCE_RE.test(attrs.src ?? '')) ||
    Number(attrs.height) >= 360 ||
    (Number(attrs.width) >= 450 && ABS_POS_RE.test(attrs.style ?? ''))
  )
}

// This is an inert parse of the exact archived HTTP response. No scripts,
// links, images or embeds are fetched. Sections are numbered in source order.
export function htmlSections(html: string) {
  // Cap the tree before allocating millions of nodes in a small but
  // deeply packed response. Every such rejection remains an open reading.
  let tags = 0
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i + 1)) {
    const c = html.charCodeAt(i + 1)
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
      if (++tags > 75_000) return { sections: [], issues: ['html_limit'] }
    }
  }
  const doc = parse(html)
  const sections: string[] = []
  const issues = new Set<string>()
  let parts: string[] = []

  function flush() {
    const text = parts
      .join('')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n[ \n]*/g, '\n')
      .trim()
    if (text) sections.push(text)
    parts = []
  }
  function walk(node: DefaultTreeAdapterTypes.Node, depth: number) {
    if (depth > 128 || sections.length > MAX_PACKET_PAGES) {
      issues.add('html_limit')
      return
    }
    if ('value' in node) {
      parts.push(node.value.replace(/\s+/g, ' '))
      return
    }
    if (!('childNodes' in node)) return
    const tag = node.nodeName
    if ('attrs' in node) {
      if (
        tag === 'svg' &&
        node.childNodes.some((child) => SVG_IMAGE_TAGS.has(child.nodeName))
      ) {
        issues.add('image_content')
      }
      if (
        invisible.has(tag) ||
        node.attrs.some(
          ({ name, value }) =>
            name === 'hidden' || (name === 'style' && hiddenStyle.test(value)),
        )
      )
        return
      if (EMBEDDED_TAGS.has(tag)) issues.add('embedded_content')
      if (
        tag === 'a' &&
        node.attrs.some(
          ({ name, value }) => name === 'href' && LINKED_EXT_RE.test(value),
        )
      )
        issues.add('linked_attachment')
      if (tag === 'img') {
        const imgAttrs: Record<string, string> = {}
        for (const { name, value } of node.attrs) imgAttrs[name] = value
        if (needsImageReview(imgAttrs)) issues.add('image_content')
      }
    }
    const heading = HEADING_TAG_RE.test(tag)
    if (heading || tag === 'article' || tag === 'section') flush()
    if (blocks.has(tag)) parts.push('\n')
    for (const child of node.childNodes) walk(child, depth + 1)
    if (blocks.has(tag) || heading) parts.push('\n')
    if (tag === 'td' || tag === 'th') parts.push(' ')
  }
  walk(doc, 0)
  flush()
  if (sections.some((s) => BLOCKED_PAGE.test(s))) {
    return { sections: [], issues: ['blocked_response'] }
  }
  return { sections, issues: [...issues] }
}
