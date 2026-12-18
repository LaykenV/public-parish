// @vitest-environment node
import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { convexTest } from 'convex-test'
import { internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import { createHash } from 'node:crypto'
import { claimStage } from './testHelpers.fixture'
import { readPacket, primaryEvidence } from './reading'
import { DOCX } from './readingWord'

const options = { sourceSlug: 'parish', title: 'Minutes', contentType: DOCX }
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships'
const office =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'
const types = 'http://schemas.openxmlformats.org/package/2006/content-types'
function doc(
  body: string,
  parts: Record<string, string> = {},
  type = '',
  relation = '',
) {
  const files = {
    '[Content_Types].xml':
      '<Types xmlns="' +
      types +
      '"><Override PartName="/word/document.xml" ContentType="' +
      DOCX +
      '.main+xml"/>' +
      type +
      '</Types>',
    '_rels/.rels':
      '<Relationships xmlns="' +
      rel +
      '"><Relationship Id="r1" Type="' +
      office +
      '" Target="word/document.xml"/>' +
      relation +
      '</Relationships>',
    'word/document.xml':
      '<w:document xmlns:w="' +
      w +
      '"><w:body>' +
      body +
      '<w:sectPr/></w:body></w:document>',
    ...parts,
  }
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])),
  )
}
const record = '<w:p><w:r><w:t>Minutes &amp; exhibits</w:t></w:r></w:p>'
const motion =
  '<w:p><w:r><w:t>1. Consider road </w:t></w:r><w:r><w:t>repairs</w:t><w:tab/><w:t>$4,500</w:t><w:br/><w:t>Motion failed</w:t></w:r></w:p>'

test('quotes Word paragraphs by section, joins formatting runs and keeps the vote and amount', async () => {
  const r = await readPacket(doc(record + '<w:p/>' + motion), options)
  expect(r.issues).toEqual([])
  expect(r.pages.map((p) => [p.locator, p.text])).toEqual([
    ['Section 1', 'Minutes & exhibits'],
    ['Section 2', '1. Consider road repairs\t$4,500\nMotion failed'],
  ])
  expect(primaryEvidence(r.items.at(-1)!)).toBe(
    '[[Section 2]]\n' + r.pages[1].text,
  )
})

test('uses the explicit decimal list definition and holds ambiguous numbering', async () => {
  const p =
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>Motion</w:t></w:r></w:p>'
  const list =
    '<w:numbering xmlns:w="' +
    w +
    '"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="8"/></w:lvlOverride></w:num></w:numbering>'
  const r = await readPacket(
    doc(p + p, { 'word/numbering.xml': list }),
    options,
  )
  expect(r.pages.map((page) => page.text)).toEqual(['8. Motion', '9. Motion'])
  for (const definition of [
    '',
    list.replace('decimal', 'upperRoman'),
    list.replace('%1.', '%1.%2'),
  ]) {
    const held = await readPacket(
      doc(p, definition ? { 'word/numbering.xml': definition } : {}),
      options,
    )
    expect(held.issues).toContain('docx_numbering_review')
    expect(held.items).toEqual([])
  }
})

test('legacy DOC, arbitrary ZIPs and renamed files cannot claim Word evidence', async () => {
  const legacy = new Uint8Array([208, 207, 17, 224, 161, 177, 26, 225])
  for (const [bytes, contentType] of [
    [legacy, DOCX],
    [doc(record), 'application/msword'],
    [doc(record), 'application/zip'],
    [zipSync({ 'word/document.xml': strToU8(record) }), DOCX],
    [doc(record, { '_rels/.rels': '<unrelated/>' }), DOCX],
  ] as const) {
    const held = await readPacket(bytes, { ...options, contentType })
    expect(held.complete).toBe(false)
    expect(held.pages).toEqual([])
  }
})

test('does not pass through partial text, revisions, table cells, hidden runs or attachments', async () => {
  for (const unsafe of [
    doc(record + '<w:tbl/>'),
    doc(record + '<w:del/>'),
    doc(
      record + '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>yes</w:t></w:r></w:p>',
    ),
    doc(record, {
      'word/styles.xml':
        '<w:styles xmlns:w="' +
        w +
        '"><w:style w:styleId="Normal"><w:rPr><w:strike/></w:rPr></w:style></w:styles>',
    }),
    doc(record, { 'word/media/image1.png': 'file' }),
    doc(record, {
      'word/header1.xml': '<w:hdr xmlns:w="' + w + '"><w:t>DRAFT</w:t></w:hdr>',
    }),
    doc(record, {
      'word/_rels/document.xml.rels':
        '<Relationships xmlns="' +
        rel +
        '"><Relationship TargetMode="External" Target="https://example.test/file"/></Relationships>',
    }),
    doc(record, {
      'word/document.xml': '<!DOCTYPE x [<!ENTITY x "approved">]><x>&x;</x>',
    }),
    doc(record, { 'word/vbaProject.bin': 'macro' }),
  ]) {
    const held = await readPacket(unsafe, options)
    expect(held.complete).toBe(false)
    expect(held.items).toEqual([])
  }
})

test('bounds expanded bytes and XML depth and checks the directory CRC', async () => {
  const over = doc(record, {
    'word/settings.xml': 'a'.repeat(2 * 1024 * 1024 + 1),
  })
  const deep = doc(record + '<w:p>'.repeat(52) + '</w:p>'.repeat(52))
  for (const bytes of [over, deep]) {
    const r = await readPacket(bytes, options)
    expect(r.issues).toContain('docx_size_limit')
  }
  const bad = Buffer.from(doc(record))
  const directory = bad.readUInt32LE(bad.length - 6)
  bad[directory + 16] ^= 1
  expect((await readPacket(bad, options)).issues).toContain('invalid_docx')
})

test('independent lettered lists resume in order and reject rollover or ambiguous counters', async () => {
  const p = (id: number) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>Motion</w:t></w:r></w:p>`
  const level =
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1)"/></w:lvl>'
  const list = `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level}</w:abstractNum><w:num w:numId="4"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
  const read = (xml: string, body = p(4) + p(5) + p(4)) =>
    readPacket(doc(body, { 'word/numbering.xml': xml }), options)
  expect((await read(list)).pages.map((page) => page.text)).toEqual([
    'a) Motion',
    'a) Motion',
    'b) Motion',
  ])
  for (const held of [
    await read(list.replace(level, level + level)),
    await read(list.replace('val="1"', 'val="26"')),
    await read(list.replace('%1)', '%1.%2')),
    await read(list, p(4).replace('val="0"', 'val="1"')),
  ])
    expect(held.issues).toContain('docx_numbering_review')
})

test('only an explicitly linked, text-free Office classification label is metadata', async () => {
  const path = 'docMetadata/LabelInfo.xml'
  const type = `<Override PartName="/${path}" ContentType="application/vnd.ms-office.classificationlabels+xml"/>`
  const link = `<Relationship Id="r2" Type="http://schemas.microsoft.com/office/2020/02/relationships/classificationlabels" Target="${path}"/>`
  const label =
    '<labelList xmlns="http://schemas.microsoft.com/office/2020/mipLabelMetadata"><label contentBits="0"/></labelList>'
  const read = (xml: string, rels = link) =>
    readPacket(doc(record, { [path]: xml }, type, rels), options)
  expect((await read(label)).pages.map((p) => p.text)).toEqual([
    'Minutes & exhibits',
  ])
  for (const held of [
    await read(label, ''),
    await read(label.replace('="0"', '="1"')),
    await read(label.replace('/>', '>Missing motion</label>')),
    await read(label.replace('/>', '><object/></label>')),
  ]) {
    expect(held.issues).toContain('docx_attachment_review')
    expect(held.items).toEqual([])
  }
})

test('an unreadable DOCX holds the actual listing scan after successful discovery', async () => {
  const t = convexTest(schema, modules)
  const { queue, worker, archive } = internal.pipeline
  const generation = 'word-status'
  const sourceSlug = 'port-manchac-notices'
  await t.mutation(queue.start, {
    generation,
    mode: 'backfill',
    sourceSlugs: [sourceSlug],
  })
  await t.mutation(queue.refresh, { generation, sourceSlug })
  const { ticket } = await claimStage(t, generation, 'discover')
  const url = 'https://www.doa.la.gov/media/test/agenda-12-16-26.docx'
  await t.mutation(archive.discoverBatch, {
    ...ticket,
    last: true,
    incomplete: false,
    documents: [
      { url, title: 'Agenda', recordKind: 'agenda', meetingDay: '2026-12-16' },
    ],
  })
  const bytes = doc(record, { 'word/media/image1.png': 'unsupported' })
  const storageId = await t.run((ctx) =>
    ctx.storage.store(new Blob([Uint8Array.from(bytes)])),
  )
  const raw = {
    storageId,
    bytes: bytes.length,
    digest: createHash('sha256').update(bytes).digest('hex'),
    finalUrl: url,
    contentType: DOCX,
  }
  await t.mutation(archive.acceptFetch, {
    ...(await claimStage(t, generation, 'fetch')).ticket,
    raw,
  })
  await t.action(
    worker.process,
    (await claimStage(t, generation, 'read')).ticket,
  )
  await t.run(async (ctx) => {
    expect(await ctx.db.query('pipelineScans').unique()).toMatchObject({
      held: 1,
      pending: 0,
    })
    const listing = await ctx.db.query('pipelineListings').unique()
    expect(listing?.lastProblem).toBe('incomplete_review')
    expect(listing?.lastCompleteAt).toBeUndefined()
    expect(await ctx.db.query('pipelineItems').first()).toBeNull()
  })
})
