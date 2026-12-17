'use node'

import { crc32 } from 'node:zlib'
import { unzipSync } from 'fflate'
import { SaxesParser } from 'saxes'
import type { SaxesTagNS } from 'saxes'

import { MAX_PACKET_PAGES } from './segments'

export const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const OFFICE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'

class Review extends Error {}
function check(value: unknown, issue = 'invalid_docx'): asserts value {
  if (!value) throw new Review(issue)
}

// Accept ordinary single-volume Office archives only. Check size before
// inflation and the central-directory CRC afterwards. Never unpack to disk.
function packageFiles(bytes: Uint8Array) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = data.length - 22
  check(data.length <= 2 * 1024 * 1024, 'docx_size_limit')
  check(
    end > 0 &&
      data.readUInt32LE(0) === 0x04034b50 &&
      data.readUInt32LE(end) === 0x06054b50 &&
      !data.readUInt32LE(end + 4) &&
      !data.readUInt16LE(end + 20),
  )
  const count = data.readUInt16LE(end + 10)
  let offset = data.readUInt32LE(end + 16)
  check(
    count === data.readUInt16LE(end + 8) && count > 0 && count <= 96,
    'docx_size_limit',
  )
  check(offset + data.readUInt32LE(end + 12) === end)
  const expected = new Map<string, { crc: number; size: number }>()
  let total = 0
  const files = unzipSync(bytes, {
    filter({ name, size, originalSize, compression }) {
      total += originalSize
      check(
        originalSize <= 2 * 1024 * 1024 && total <= 8 * 1024 * 1024,
        'docx_size_limit',
      )
      check(
        data.readUInt32LE(offset) === 0x02014b50 &&
          !(data.readUInt16LE(offset + 8) & ~0x806),
      )
      check((compression === 0 && size === originalSize) || compression === 8)
      check(name.length <= 160 && !name.includes('..') && !expected.has(name))
      check(
        /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:core|app|custom)\.xml|docProps\/thumbnail\.(?:emf|jpeg)|customXml\/(?:item(?:Props)?\d+\.xml|_rels\/item\d+\.xml\.rels)|word\/(?:_rels\/document\.xml\.rels|(?:document|fontTable|settings|styles|webSettings|numbering|theme\/theme\d+|header\d+|footer\d+|footnotes|endnotes)\.xml))$/.test(
          name,
        ),
        'docx_attachment_review',
      )
      // Data descriptors, ZIP64 and renamed/mismatched local entries
      // require a different parser. Reject before touching the payload.
      const local = data.readUInt32LE(offset + 42)
      const width = data.readUInt16LE(local + 26)
      const crc = data.readUInt32LE(offset + 16)
      check(
        data.readUInt32LE(local) === 0x04034b50 &&
          data.readUInt16LE(local + 6) === data.readUInt16LE(offset + 8) &&
          data.readUInt16LE(local + 8) === compression &&
          data.readUInt32LE(local + 14) === crc &&
          data.readUInt32LE(local + 18) === size &&
          data.readUInt32LE(local + 22) === originalSize &&
          data.toString('utf8', local + 30, local + 30 + width) === name &&
          local + 30 + width + data.readUInt16LE(local + 28) + size <= offset,
      )
      expected.set(name, { crc, size: originalSize })
      offset +=
        46 +
        data.readUInt16LE(offset + 28) +
        data.readUInt16LE(offset + 30) +
        data.readUInt16LE(offset + 32)
      return true
    },
  })
  check(offset === end && expected.size === count)
  for (const [name, { crc, size }] of expected)
    check(files[name].length === size && crc32(files[name]) === crc)
  return files
}

type Part = { tag: SaxesTagNS; children: Part[]; text: string }
function word(p: Part, name: string) {
  return p.tag.uri === W && p.tag.local === name
}
function child(p: Part, name: string) {
  return p.children.find((x) => word(x, name))
}
function attr(p: Part | undefined, name = 'val') {
  return (
    p &&
    Object.values(p.tag.attributes).find((a) => a.uri === W && a.local === name)
      ?.value
  )
}
function property(part: Part, name: string) {
  return Object.values(part.tag.attributes).find(
    (a) => !a.uri && a.local === name,
  )?.value
}
function visit(part: Part, fn: (item: Part) => void) {
  fn(part)
  for (const c of part.children) visit(c, fn)
}

function documentParagraphs(files: Partial<Record<string, Uint8Array>>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let nodes = 0
  function parse(name: string) {
    check(files[name])
    const xml = new SaxesParser({ xmlns: true })
    const stack: Part[] = []
    let root: Part | undefined
    xml.on('doctype', () => {
      throw new Review('invalid_docx')
    })
    xml.on('cdata', () => {
      throw new Review('invalid_docx')
    })
    xml.on('opentag', (tag) => {
      check(++nodes <= 40_000 && stack.length < 48, 'docx_size_limit')
      const item: Part = { tag, children: [], text: '' }
      if (!stack.length) root = item
      else stack[stack.length - 1].children.push(item)
      stack.push(item)
    })
    xml.on('text', (text) => {
      if (stack.length) stack[stack.length - 1].text += text
    })
    xml.on('closetag', () => {
      stack.pop()
    })
    xml.write(decoder.decode(files[name])).close()
    check(root)
    return root
  }

  const types = parse('[Content_Types].xml')
  const main = types.children.filter(
    (p) => property(p, 'PartName') === '/word/document.xml',
  )
  check(
    types.tag.uri === TYPES &&
      types.tag.local === 'Types' &&
      main.length === 1 &&
      main[0].tag.uri === TYPES &&
      main[0].tag.local === 'Override' &&
      property(main[0], 'ContentType') === DOCX + '.main+xml',
  )
  const links = parse('_rels/.rels')
  const targets = links.children.filter((p) => property(p, 'Type') === OFFICE)
  check(
    links.tag.uri === RELS &&
      links.tag.local === 'Relationships' &&
      targets.length === 1 &&
      targets[0].tag.uri === RELS &&
      targets[0].tag.local === 'Relationship' &&
      /^\/?word\/document\.xml$/.test(property(targets[0], 'Target') ?? ''),
  )
  for (const name of Object.keys(files)) {
    if (name.endsWith('.rels')) {
      for (const rel of (name === '_rels/.rels' ? links : parse(name))
        .children) {
        check(
          !property(rel, 'TargetMode') &&
            !/^(?:[a-z]+:|\/\/)/i.test(property(rel, 'Target') ?? ''),
          'docx_attachment_review',
        )
      }
    }
    if (/^word\/(?:header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name))
      visit(parse(name), (p) =>
        check(
          !p.text.trim() &&
            !/^(?:drawing|object|pict|fldChar|sym|altChunk|instrText|fldSimple)$/.test(
              p.tag.local,
            ),
          'docx_attachment_review',
        ),
      )
  }
  const root = parse('word/document.xml')
  const body = child(root, 'body')
  check(word(root, 'document') && root.children.length === 1 && body)
  const styles = new Map<string, Part>()
  const used = new Set(['Normal', ''])
  if (files['word/styles.xml']) {
    const s = parse('word/styles.xml')
    check(word(s, 'styles'))
    for (const style of s.children) {
      const name = attr(style, 'styleId')
      if (word(style, 'docDefaults')) styles.set('', style)
      if (name) {
        check(!styles.has(name))
        styles.set(name, style)
        if (/^(?:1|true|on)$/.test(attr(style, 'default') ?? '')) used.add(name)
      }
    }
  }
  const ambiguous =
    /^(?:del|ins|moveFrom|moveTo|strike|dstrike|vanish|webHidden|specVanish|delText|altChunk|sdt|object|drawing|pict|fldChar|instrText|fldSimple|sym|tbl|commentReference|footnoteReference|endnoteReference|AlternateContent|.*PrChange)$/
  visit(root, (part) => {
    check(!ambiguous.test(part.tag.local), 'docx_format_review')
    if (word(part, 'pStyle') || word(part, 'rStyle')) used.add(attr(part) ?? '')
    check(word(part, 't') || !part.text.trim(), 'docx_format_review')
  })
  for (const name of used) {
    const st = styles.get(name)
    if (!st) continue
    visit(st, (p) => {
      if (word(p, 'basedOn')) used.add(attr(p) ?? '')
      check(
        !ambiguous.test(p.tag.local) && !word(p, 'numPr'),
        'docx_format_review',
      )
    })
  }
  const numbering = files['word/numbering.xml']
    ? parse('word/numbering.xml')
    : null
  if (numbering) {
    check(
      word(numbering, 'numbering') && numbering.children.length <= 256,
      'docx_numbering_review',
    )
    const lists = new Set<string>()
    for (const entry of numbering.children) {
      const key =
        entry.tag.local +
        ':' +
        attr(entry, word(entry, 'num') ? 'numId' : 'abstractNumId')
      check(!lists.has(key), 'docx_numbering_review')
      lists.add(key)
    }
  }
  const counters = new Map<string, number>()
  const sections: string[] = []
  let seenText = 0,
    readText = 0
  visit(body, (t) => {
    if (word(t, 't')) seenText++
  })
  for (const p of body.children) {
    if (!word(p, 'p')) {
      check(
        p.tag.uri === W &&
          /^(?:sectPr|bookmarkStart|bookmarkEnd|proofErr)$/.test(p.tag.local),
        'docx_format_review',
      )
      continue
    }
    let text = ''
    for (const item of p.children) {
      if (word(item, 'pPr')) {
        const num = child(item, 'numPr')
        if (num) text += nextNumber(num, numbering, counters)
        continue
      }
      if (!word(item, 'r')) {
        check(
          item.tag.uri === W &&
            /^(?:bookmarkStart|bookmarkEnd|proofErr)$/.test(item.tag.local),
          'docx_format_review',
        )
        continue
      }
      for (const run of item.children) {
        check(run.tag.uri === W, 'docx_format_review')
        switch (run.tag.local) {
          case 't':
            text += run.text
            readText++
            break
          case 'br':
          case 'cr':
            text += '\n'
            break
          case 'tab':
            text += '\t'
            break
          case 'noBreakHyphen':
            text += '\u2011'
            break
          case 'rPr':
          case 'lastRenderedPageBreak':
            break
          default:
            throw new Review('docx_format_review')
        }
      }
    }
    if (text.trim()) sections.push(text.trim())
    check(sections.length <= MAX_PACKET_PAGES, 'page_limit')
  }
  check(seenText === readText && sections.length > 0, 'docx_format_review')
  return sections
}

// Render only explicit, single-level decimal lists. Inherited or
// multilevel lists need Word layout verification before quoting a label.
function nextNumber(
  num: Part,
  numbering: Part | null,
  counters: Map<string, number>,
) {
  const id = attr(child(num, 'numId'))
  const issue = 'docx_numbering_review'
  check(
    numbering && id && id !== '0' && attr(child(num, 'ilvl')) === '0',
    issue,
  )
  const list = numbering.children.find(
    (x) => word(x, 'num') && attr(x, 'numId') === id,
  )
  check(list, issue)
  const ref = attr(child(list, 'abstractNumId'))
  const def = numbering.children.find(
    (x) => word(x, 'abstractNum') && attr(x, 'abstractNumId') === ref,
  )
  const level = def?.children.find(
    (x) => word(x, 'lvl') && attr(x, 'ilvl') === '0',
  )
  check(level && attr(child(level, 'numFmt')) === 'decimal', issue)
  const pattern = attr(child(level, 'lvlText'))
  check(pattern === '%1.' || pattern === '%1)', issue)
  const override = list.children.find(
    (x) => word(x, 'lvlOverride') && attr(x, 'ilvl') === '0',
  )
  if (override)
    check(!child(override, 'lvl') && child(override, 'startOverride'), issue)
  const start = Number(
    override
      ? attr(child(override, 'startOverride'))
      : attr(child(level, 'start')),
  )
  const value = counters.get(id) ?? start
  check(Number.isSafeInteger(value) && value > 0 && value < 10000, issue)
  counters.set(id, value + 1)
  return String(value) + pattern.slice(2) + ' '
}

export function wordSections(bytes: Uint8Array) {
  try {
    return { sections: documentParagraphs(packageFiles(bytes)), issues: [] }
  } catch (error) {
    return {
      sections: [],
      issues: [error instanceof Review ? error.message : 'invalid_docx'],
    }
  }
}
