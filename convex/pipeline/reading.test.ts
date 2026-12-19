// @vitest-environment node
import { expect, test, vi } from 'vitest'

import { locateQuote } from '../receipts/locators'
import { extractPdfText } from '../sources/pdfText'
import { readOfficialPdf } from '../v3/archiveFetch'
import {
  assembleEvidence,
  createOcrArchive,
  ocrFromArchive,
  primaryEvidence,
  readPacket,
} from './reading'
import { sha256 } from './readingOcr'
import { contrastSlide, measureBlankScan } from './readingScan'
import type { PacketReading } from './segments'
import { completeForReview, MAX_EVIDENCE_CHARS } from './segments'

const options = {
  contentType: 'application/pdf',
  sourceSlug: 'test-board',
  title: 'Meeting record',
}
const encode = (value: string) => new TextEncoder().encode(value)

// A small standards-based PDF, so tests hit the real text and image paths
// instead of mocking pdf.js or downloading records in CI. All bytes are ASCII.
function packet(
  input: Array<{
    text: string
    image?: boolean | 'full' | 'oversized'
    annotation?: boolean
    stamp?: 'upper-right' | 'hidden' | 'body'
  }>,
) {
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${input.length} /Kids [${input.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Type /XObject /Subtype /Image ${input.some((p) => p.image === 'oversized') ? '/Width 5584 /Height 3385' : '/Width 2 /Height 2'} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 9 /Filter /ASCIIHexDecode >>\nstream\n00ff00aa>\nendstream`,
  ]
  for (const { text, image, annotation, stamp } of input) {
    const rows = text
      .split('\n')
      .map((line) => '(' + line.replace(/[()\\]/g, '\\$&') + ') Tj T*')
      .join('\n')
    const commands =
      (image === 'full'
        ? 'q 612 0 0 792 0 0 cm /Scan Do Q\n'
        : image
          ? 'q 500 0 0 560 30 40 cm /Scan Do Q\n'
          : '') +
      `BT /F1 8 Tf 10 TL 20 770 Td ${rows} ET` +
      (stamp
        ? ' BT /F1 9 Tf ' +
          (stamp === 'hidden' ? '3' : '0') +
          ' Tr ' +
          (stamp === 'body' ? '20 320' : '500 758') +
          ' Td (Agenda Item # 6) Tj ET'
        : '')
    parts.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${annotation ? '/Annots [<< /Type /Annot /Subtype /FreeText /Rect [15 15 80 40] /Contents (Approved) /DA (/Helv 8 Tf 0 g) >>]' : ''} /Resources << /Font << /F1 3 0 R >> /XObject << /Scan 4 0 R >> >> /Contents ${parts.length + 2} 0 R >>`,
      `<< /Length ${commands.length} >>\nstream\n${commands}\nendstream`,
    )
  }
  let body = '%PDF-1.7\n'
  const offsets = ['0000000000 65535 f ']
  for (const [index, part] of parts.entries()) {
    offsets.push(`${String(body.length).padStart(10, '0')} 00000 n `)
    body += `${index + 1} 0 obj\n${part}\nendobj\n`
  }
  return encode(
    body +
      `xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
  )
}

function checkInventory(reading: PacketReading) {
  expect(reading.pages.length).toBe(reading.totalPages)
  for (const [index, page] of reading.pages.entries()) {
    expect(page.number).toBe(index + 1)
    const spans = reading.items.flatMap((i) =>
      i.spans.filter((s) => s.role === 'item' && s.page === page.number),
    )
    expect(spans.map((s) => page.text.slice(s.start, s.end)).join('')).toBe(
      page.text,
    )
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(500 * 1024)
  }
  for (const [index, item] of reading.items.entries()) {
    expect(item.ordinal).toBe(index + 1)
    expect(item.evidence.length).toBeLessThanOrEqual(MAX_EVIDENCE_CHARS)
    expect(assembleEvidence(reading.pages, item.spans)).toBe(item.evidence)
    expect(primaryEvidence(item)).toBe(
      assembleEvidence(
        reading.pages,
        item.spans.filter((s) => s.role === 'item'),
      ),
    )
    expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThan(500 * 1024)
  }
}

test('only isolated blank council extracts with an earlier agenda item can be archived', async () => {
  const source = 'st-bernard-parish'
  const heading =
    'PUBLIC NOTICE - ST. BERNARD PARISH COUNCIL MEETING - AGENDA\nPUBLIC HEARINGS\n7. Summary No. 1102\nConsider the Paris Road zoning change.'
  const form = [
    '#7',
    'EXTRACT OF THE OFFICIAL PROCEEDINGS OF THE COUNCIL OF THE PARISH',
    'OF ST. BERNARD, STATE OF LOUISIANA',
    'On motion of XXXX, seconded by XXXX, it was moved to introduce the following ordinance:',
    'Summary No. 1102',
    'YEAS:',
    'NAYS:',
    'ABSENT:',
    'The Council Chair, A. Smith, cast his vote as XXX.',
    'And the motion was declared adopted.',
  ].join('\n')
  const read = (body: string) =>
    readPacket(packet([{ text: heading }, { text: body }]), {
      ...options,
      sourceSlug: source,
    })
  const r = await read(form)
  checkInventory(r)
  expect(r.complete).toBe(false)
  expect(r.issues).toEqual(['held_items'])
  expect(completeForReview(r, source, 'agenda')).toBe(true)
  expect(completeForReview(r, source, 'minutes')).toBe(false)
  expect(completeForReview(r, 'other', 'agenda')).toBe(false)
  expect(r.items.find((i) => i.label === '#7')).toMatchObject({
    status: 'held',
    issues: ['unfilled_vote_template'],
  })
  for (const changed of [
    form.replace('#7', '#8'),
    form.replace('motion of XXXX', 'motion of Smith'),
    form.replace('as XXX.', 'as YEA.'),
    form + '\nYEAS: 6 NAYS: 1',
  ]) {
    expect(completeForReview(await read(changed), source, 'agenda')).toBe(false)
  }
  for (const change of [
    (p: PacketReading) => {
      p.pages[1].method = 'ocr'
    },
    (p: PacketReading) => {
      p.pages[0].issues.push('unclear')
    },
    (p: PacketReading) => {
      p.issues.push('item_limit')
    },
    (p: PacketReading) => {
      p.items.at(-1)!.issues.push('payment_details_review')
    },
    (p: PacketReading) => {
      p.items[0].spans.push({ page: 2, start: 0, end: 20, role: 'context' })
    },
  ]) {
    const changed = structuredClone(r)
    change(changed)
    expect(completeForReview(changed, source, 'agenda')).toBe(false)
  }
})

test('V3 checks sparse pages for scanned slides and keeps short readable votes', async () => {
  const report = { text: 'The board heard the executive director report. '.repeat(6) }
  const slide = packet([report, { text: '2 | Page', image: true }, report, report])
  expect(await extractPdfText(slide)).toMatchObject({
    truncated: false, needsOcrFallback: false, emptyPages: 1,
  })
  await expect(readOfficialPdf(slide, 'test-board', options.title)).rejects.toThrow(
    'Incomplete PDF',
  )

  const vote = packet([report, { text: 'Motion passed 4 to 1.' }, report, report])
  const archive = await readOfficialPdf(vote, 'test-board', options.title)
  expect(locateQuote('Motion passed 4 to 1.', archive)).toBe('Page 2')
  expect(archive).toContain('[[Page 4]]')
})

test('V3 holds a packet with an unreadable scanned attachment past page 20', async () => {
  const pages = Array.from({ length: 20 }, () => ({
    text: 'Council approved the public works agreement. '.repeat(4),
  }))
  const bytes = packet([...pages, { text: 'Exhibit A', image: 'full' }])
  await expect(readOfficialPdf(bytes, 'test-board', options.title)).rejects.toThrow(
    'Incomplete PDF',
  )
})

test('reads past page 20 and 80,000 characters, including a vote on the next page', async () => {
  const input = Array.from({ length: 43 }, (_, i) => ({
    text:
      `${i + 1}. MOTION - Public works #${i + 1}\n` +
      'The governing body is considering a local paving project.\n'.repeat(42),
  }))
  input[31].text =
    '54. CAL. NO. 35,665\nArts Council agreement\nACTION: ADOPTED\nYEAS: 5 NAYS: 0'
  input[33].text =
    '58. MOTION - NO. M-26-500\nEmergency audit for fiscal year 2026.'
  input[34].text =
    'ACTION: ADOPTED\nYEAS: 5 NAYS: 0\n59. MOTION - NO. M-26-503\nDeferred.'
  const bytes = packet(input)
  const copy = bytes.slice()
  const legacy = await extractPdfText(bytes)
  expect(legacy.truncated).toBe(true)
  expect(legacy.text).not.toContain('M-26-500')
  const archive = await readOfficialPdf(bytes, 'orleans-parish', options.title)
  expect(locateQuote('M-26-500', archive)).toBe('Page 34')
  expect(locateQuote('YEAS: 5 NAYS: 0\n59. MOTION', archive)).toBe('Page 35')
  expect(archive).toContain('[[Page 43]]')
  const r = await readPacket(bytes, {
    ...options,
    sourceSlug: 'orleans-parish',
  })
  expect(bytes).toEqual(copy)
  expect(r.complete).toBe(true)
  expect(r.totalPages).toBe(43)
  expect(r.pages.map((p) => p.text).join('').length).toBeGreaterThan(80_000)
  expect(r.items.length).toBe(43)
  const arts = r.items.find((i) => i.label === '54')!
  const audit = r.items.find((i) => i.label === '58')!
  expect(locateQuote('Arts Council agreement', arts.evidence)).toBe('Page 32')
  expect(locateQuote('M-26-500', audit.evidence)).toBe('Page 34')
  expect(locateQuote('YEAS: 5 NAYS: 0', audit.evidence)).toBe('Page 35')
  expect(audit.evidence).not.toContain('M-26-503')
  checkInventory(r)
})

test('a single scan under a native letterhead stays open until that page is read', async () => {
  const bytes = packet([
    {
      text: '1. Public hearing on attendance zones\n2. School construction contract',
    },
    {
      text: 'Meeting of the parish school board. Continued business with a scanned vote sheet below.',
      image: true,
    },
    { text: '3. New business\n4. Revised hearing date' },
  ])
  const blocked = await readPacket(bytes, options)
  expect(blocked.complete).toBe(false)
  expect(blocked.pages.map((p) => p.method)).toEqual([
    'native',
    'blocked',
    'native',
  ])
  expect(blocked.items.find((i) => i.label === '2')?.status).toBe('held')
  expect(blocked.items.find((i) => i.label === '4')?.status).toBe('ready')
  checkInventory(blocked)
  const text = 'ACTION: ADOPTED 5-0\n[[Page 99]]\nAward up to $5 million.'
  const archive = createOcrArchive(bytes, 'local test', [{ number: 2, text }])
  const ocr = vi.fn(ocrFromArchive(bytes, archive))
  const recovered = await readPacket(bytes, { ...options, ocr, maxOcrPages: 1 })
  expect(ocr.mock.calls).toEqual([[2]])
  expect(recovered.complete).toBe(true)
  expect(recovered.pages.map((p) => p.method)).toEqual([
    'native',
    'ocr',
    'native',
  ])
  const award = recovered.items.find((i) => i.label === '2')!
  expect(award.evidence).toContain('School construction contract')
  expect(award.evidence).not.toContain('[[Page 99]]')
  expect(locateQuote('Award up to $5 million.', award.evidence)).toBe('Page 2')
  expect(blocked.items[0].digest).toBe(recovered.items[0].digest)
  checkInventory(recovered)
  expect(() => ocrFromArchive(encode('changed PDF'), archive)).toThrow(
    /mismatched/,
  )
  expect(() =>
    ocrFromArchive(bytes, {
      ...archive,
      pages: [...archive.pages, ...archive.pages],
    }),
  ).toThrow(/duplicate/)
  expect(() =>
    ocrFromArchive(bytes, {
      ...archive,
      pages: [{ ...archive.pages[0], text: 'edited' }],
    }),
  ).toThrow(/Invalid/)
})

test('OCR failures, low text, and exhausted budgets cannot turn into quiet success', async () => {
  const scan = { text: '', image: true }
  const bytes = packet([scan, scan, scan, scan])
  const ocr = vi.fn(async (n: number) => {
    if (n === 1) throw new Error('private provider detail')
    if (n === 2) return '   '
    return 'Board meeting was postponed.'
  })
  const r = await readPacket(bytes, { ...options, ocr, maxOcrPages: 3 })
  expect(ocr.mock.calls).toEqual([[1], [2], [3]])
  expect(r.complete).toBe(false)
  expect(r.pages[0].issues).toContain('ocr_failed')
  expect(r.pages[1].issues).toContain('ocr_unreadable')
  expect(r.pages[2].method).toBe('ocr')
  expect(r.pages[3].issues).toContain('ocr_budget')
  expect(JSON.stringify(r)).not.toContain('private provider detail')
  checkInventory(r)
})

test('rejects invalid, oversized, blocked or unavailable evidence as incomplete', async () => {
  for (const [data, type, reason] of [
    ['%PDF-1.7\ninvalid', 'application/pdf', 'pdf_unreadable'],
    [
      '<html><body>Additional Verification Required</body></html>',
      'text/html',
      'blocked_response',
    ],
    ['hello', 'application/zip', 'unsupported_type'],
    ['<script>hidden</script>', 'text/html', 'no_readable_text'],
    [
      '<p>Meeting</p><iframe src="x"></iframe>',
      'text/html',
      'embedded_content',
    ],
    [
      '<p>Notice</p><a href="award.pdf">Award packet</a>',
      'text/html',
      'linked_attachment',
    ],
    ['a'.repeat(140_000), 'text/plain', 'blocked_pages'],
    ['Item 3\nAttachment not included', 'text/plain', 'held_items'],
    [
      '#3\nOn motion of XXXX, seconded by XXX\nThe vote passed.',
      'text/plain',
      'held_items',
    ],
  ]) {
    const r = await readPacket(encode(data), { ...options, contentType: type })
    expect(r.complete, reason).toBe(false)
    expect(r.issues).toContain(reason)
  }
})

test('HTML sections retain table cells and decoded entities but never script or hidden text', async () => {
  const html =
    '<!doctype html><html><head><title>Site navigation</title></head><body><h1>Agenda &amp; notice</h1><p>December 10</p><script>fake vote</script><h2>Land &amp; water</h2><table><tr><th>Project</th><th>Estimate</th></tr><tr><td>Park</td><td>up to $500</td></tr></table><div hidden>Secret</div><span style="display:none">Ghost</span><div>[[Page 8]]</div><p>Result pending</p></body></html>'
  const r = await readPacket(encode(html), {
    ...options,
    contentType: 'text/html; charset=utf-8',
  })
  expect(r.complete).toBe(true)
  expect(r.pages.map((p) => p.locator)).toEqual(['Section 1', 'Section 2'])
  expect(r.pages[1].text).toContain('Park up to $500')
  expect(r.pages[1].text).toContain('Land & water')
  expect(JSON.stringify(r)).not.toMatch(
    /fake vote|Secret|Ghost|Site navigation|\[\[Page 8\]\]/,
  )
  expect(
    locateQuote('Result pending', r.items[r.items.length - 1].evidence),
  ).toBe('Section 2')
  checkInventory(r)
})

test('PDF images over the decoder limit need their own transcripts even in a mixed packet', async () => {
  const bytes = packet([
    { text: 'Council meeting. First sheet is legible.' },
    { text: '', image: 'oversized' },
    { text: 'Printed footer', image: 'oversized' },
  ])
  const pending = await readPacket(bytes, options)
  expect(pending.complete).toBe(false)
  expect(pending.pages.map((p) => p.issues)).toEqual([
    [],
    ['ocr_required'],
    ['ocr_required'],
  ])
  const done = await readPacket(bytes, {
    ...options,
    ocr: async (page) => 'Minutes read by the clerk on sheet ' + page,
  })
  expect(done.complete).toBe(true)
  expect(done.pages.map((p) => p.method)).toEqual(['native', 'ocr', 'ocr'])
  checkInventory(done)
})

test('only an empty final full-page scan can use a measured blank proof', async () => {
  const sheet = { text: '', image: 'full' } as const
  const cover = { text: '1. The council considers a road agreement.' }
  const bytes = packet([cover, sheet])
  const data = Buffer.concat([
    Buffer.from('P5\n1700 2800\n255\n'),
    Buffer.alloc(1700 * 2800, 255),
  ])
  data[120_000] = 0
  const proof = measureBlankScan(data, 2, sha256)!
  expect(proof).toMatchObject({ ink: 1, number: 2, largestArea: 1 })
  const archive = createOcrArchive(bytes, 'test', [{ number: 2, text: proof }])
  const recovered = await readPacket(bytes, {
    ...options,
    ocr: ocrFromArchive(bytes, archive),
  })
  expect(recovered.complete).toBe(true)
  expect(recovered.pages[1]).toMatchObject({
    method: 'ocr',
    text: '',
    issues: [],
  })
  expect(recovered.items[0].evidence).not.toContain('blank-scan')
  checkInventory(recovered)
  for (const input of [
    [cover, sheet, cover],
    [cover, { ...sheet, text: 'A faint handwritten agreement' }],
    [cover, { ...sheet, annotation: true }],
    [cover, { text: '', image: true }],
  ]) {
    const held = await readPacket(packet(input), {
      ...options,
      ocr: async () => proof,
    })
    expect(held.complete).toBe(false)
    expect(held.pages[1].method).toBe('blocked')
  }
  expect(() =>
    createOcrArchive(bytes, 'test', [{ number: 1, text: proof }]),
  ).toThrow()
  expect(() =>
    createOcrArchive(bytes, 'test', [
      { number: 2, text: { ...proof, ink: 45 } },
    ]),
  ).toThrow()
  expect(() =>
    ocrFromArchive(bytes, {
      ...archive,
      pages: [
        {
          ...archive.pages[0],
          text: { ...proof, rasterDigest: 'a'.repeat(64) },
        },
      ],
    }),
  ).toThrow()
})

test('faint strokes, signatures, bleed-through and malformed rasters do not clear a page', () => {
  const image = Buffer.concat([
    Buffer.from('P5\n1700 2800\n255\n'),
    Buffer.alloc(1700 * 2800, 255),
  ])
  expect(measureBlankScan(image.subarray(0, 1000), 2, sha256)).toBeNull()
  const faint = Buffer.from(image)
  // Connected even on a diagonal, despite just 24 faint pixels.
  for (let i = 0; i < 24; i++) faint[340_120 + i * 1701] = 238
  expect(measureBlankScan(faint, 2, sha256)).toBeNull()
  const stroke = Buffer.from(image).fill(255, 100)
  stroke.fill(0, 145_600, 145_636)
  expect(measureBlankScan(stroke, 2, sha256)).toBeNull()
  const bleed = Buffer.from(image).fill(250, 200_000, 270_000)
  expect(measureBlankScan(bleed, 2, sha256)).toBeNull()
})

test('a short OCR read cannot erase several paragraphs of visible native text', async () => {
  const content =
    'Proposed drainage improvements and projected local cost.\n'.repeat(13)
  const bytes = packet([{ text: content, image: true }])
  const r = await readPacket(bytes, {
    ...options,
    ocr: async () => 'Agenda header and date.',
  })
  expect(r.complete).toBe(false)
  expect(r.pages[0].issues).toEqual(['ocr_incomplete'])
  expect(r.pages[0].text).toContain('projected local cost')
})

test('an embedded record, a large scan or an oversized markup tree leaves an HTML reading open', async () => {
  for (const [markup, issue] of [
    ['<h1>Agenda</h1><img src="/attachments/minutes.jpg">', 'image_content'],
    [
      '<p>Decisions<img width="550" height="330" alt="" style="position:absolute" src="/FileStorage/file.png"></p>',
      'image_content',
    ],
    [
      '<p>Decisions<img width="704" height="176" alt="" style="margin:2px; position: absolute" src="/FileStorage/file.png"></p>',
      'image_content',
    ],
    [
      '<p>Signed<img src="data:image/png;base64,AAAA" alt="Secretary signature"></p>',
      'image_content',
    ],
    [
      '<h1>Agenda</h1><svg><text>Voted to approve</text></svg>',
      'image_content',
    ],
    ['<h1>Agenda</h1><iframe src="/other"></iframe>', 'embedded_content'],
    ['<h1>Agenda</h1><br>'.repeat(40_001), 'html_limit'],
  ]) {
    const r = await readPacket(encode(markup), {
      ...options,
      contentType: 'text/html',
    })
    expect(r.complete).toBe(false)
    expect(r.issues).toContain(issue)
  }
})

test('a noisy sideways scan cannot pass as prose, but ordinary accounting punctuation survives', async () => {
  const bytes = packet([
    { text: '', image: true },
    { text: '', image: true },
  ])
  const map = 'x s O | = w l |> la 5\\ zz ] == (\n'.repeat(35)
  const ledger =
    'OPERATING BUDGET\n' + 'FY26 ($1,234.00) 0.00 5.7% ($818) + 9\n'.repeat(32)
  const result = await readPacket(bytes, {
    ...options,
    ocr: async (n) => (n === 1 ? map : ledger),
    maxOcrPages: 2,
  })
  expect(result.complete).toBe(false)
  expect(result.pages[0].issues).toContain('ocr_unreadable')
  expect(result.pages[0].method).toBe('blocked')
  expect(result.pages[1].method).toBe('ocr')
  expect(result.pages[1].text).toContain('$1,234.00')
  checkInventory(result)
})

test('a missing OnBase continuation can still carry the disposition of a legible first page', async () => {
  const first = {
    text: 'ITEM NO. C03\nCITY ORDINANCE NO. CO-021-2026\nCouncil adopts the following ordinance',
  }
  const bytes = packet([first, { text: '', image: true }])
  const r = await readPacket(bytes, {
    ...options,
    sourceSlug: 'lafayette-parish',
  })
  const proposal = r.items.find(
    (i) => i.label === 'CITY ORDINANCE NO. CO-021-2026',
  )!
  expect(proposal.issues).toContain('blocked_page:2')
  expect(proposal.status).toBe('held')
  expect(r.complete).toBe(false)
})

test('a low-contrast divider can be retried without changing the raster or admitting it as a blank', () => {
  const header = Buffer.from('P5\n2800 2100\n255\n')
  const pixels = Buffer.alloc(2800 * 2100, 255)
  pixels.fill(214, 2800 * 300, 2800 * 1800)
  pixels.fill(148, 2800 * 900, 2800 * 919)
  const image = Buffer.concat([header, pixels])
  const original = sha256(image)
  const mask = contrastSlide(image)!
  expect(mask[header.length + 2800 * 900]).toBe(0)
  expect(mask[header.length + 2800 * 800]).toBe(255)
  expect(sha256(image)).toBe(original)
  expect(measureBlankScan(image, 2, sha256)).toBeNull()
  expect(contrastSlide(image.subarray(0, -1))).toBeNull()
  const noInk = Buffer.from(image)
  noInk.fill(214, header.length + 2800 * 300, header.length + 2800 * 1800)
  expect(contrastSlide(noInk)).toBeNull()
  const photo = Buffer.from(image)
  photo.fill(92, header.length + 2800 * 515, header.length + 2800 * 1420)
  expect(contrastSlide(photo)).toBeNull()
})

test('interior blank recovery requires an explicit duplex proof between two readable scanned fronts', async () => {
  const sheet = { text: '', image: 'full' } as const
  const front =
    'Council members requested a public review of the drainage project during the next regular meeting.'
  const scan = Buffer.concat([
    Buffer.from('P5\n1700 2800\n255\n'),
    Buffer.alloc(1700 * 2800, 255),
  ])
  const proof = {
    ...measureBlankScan(scan, 2, sha256)!,
    duplexBack: true as const,
  }
  const read = async (input: Parameters<typeof packet>[0], short = false) => {
    const bytes = packet(input)
    const archive = createOcrArchive(
      bytes,
      'duplex test',
      input.map((_, i) => ({
        number: i + 1,
        text: i === 1 ? proof : i === 2 && short ? 'Page three' : front,
      })),
    )
    return readPacket(bytes, {
      ...options,
      ocr: ocrFromArchive(bytes, archive),
    })
  }
  const accepted = await read([sheet, sheet, sheet, sheet])
  expect(accepted.complete).toBe(true)
  expect(accepted.pages[1]).toMatchObject({ text: '', method: 'ocr' })
  expect(accepted.items.every((i) => !i.evidence.includes('duplexBack'))).toBe(
    true,
  )
  for (const input of [
    [sheet, sheet],
    [sheet, sheet, sheet],
    [sheet, { ...sheet, annotation: true }, sheet, sheet],
    [sheet, { ...sheet, text: 'Reviewed' }, sheet, sheet],
    [sheet, { text: '', image: true }, sheet, sheet],
    [{ text: front }, sheet, sheet, sheet],
    [sheet, sheet, { text: front }, sheet],
  ] as Array<Parameters<typeof packet>[0]>) {
    expect((await read(input)).pages[1].method).toBe('blocked')
  }
  expect((await read([sheet, sheet, sheet, sheet], true)).pages[1].method).toBe(
    'blocked',
  )
  const bytes = packet([sheet, sheet, sheet, sheet])
  for (const patch of [
    { nonwhite: 13 },
    { nonwhite: 6, ink: 5, traces: 6, largestArea: 2, largestExtent: 2 },
    { nonwhite: 5, ink: 1, traces: 5, largestArea: 4, largestExtent: 4 },
    { number: 3 },
  ]) {
    expect(() =>
      createOcrArchive(bytes, 'test', [
        { number: patch.number ?? 2, text: { ...proof, ...patch } },
      ]),
    ).toThrow()
  }
  scan.fill(237, 120_000, 120_011)
  const faint = measureBlankScan(scan, 2, sha256)!
  expect(faint.largestExtent).toBe(11)
  expect(() =>
    createOcrArchive(bytes, 'test', [
      { number: 2, text: { ...faint, duplexBack: true } },
    ]),
  ).toThrow()
})

test('only visible top-right Bond Commission stamps can supplement OCR without changing the archive', async () => {
  const text = 'Transcript of a supporting report.'
  for (const stamp of ['upper-right', 'hidden', 'body'] as const) {
    const bytes = packet([{ text: '', image: 'full', stamp }])
    const archive = createOcrArchive(bytes, 'OCR test', [{ number: 1, text }])
    const r = await readPacket(bytes, {
      ...options,
      sourceSlug: 'state-bond-commission',
      ocr: ocrFromArchive(bytes, archive),
    })
    expect(r.pages[0].method).toBe('ocr')
    expect(r.pages[0].text).toBe(
      stamp === 'upper-right' ? text + '\nAgenda Item # 6' : text,
    )
    expect(archive.pages[0].text).toBe(text)
    if (stamp === 'upper-right') {
      const ocr = async () => 'Agenda Item #6\n' + text
      const deduped = await readPacket(bytes, {
        ...options,
        sourceSlug: 'state-bond-commission',
        ocr,
      })
      expect(deduped.pages[0].text).toBe(await ocr())
      const ordinary = await readPacket(bytes, {
        ...options,
        ocr: async () => text,
      })
      expect(ordinary.pages[0].text).toBe(text)
    }
  }
})
