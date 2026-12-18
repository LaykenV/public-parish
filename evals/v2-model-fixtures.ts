// Run the reader on the original bytes each time. The candidate alone may
// use the archived local OCR. Never download a fallback for the comparison.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ModelInput } from '../convex/pipeline/modelSchema'
import {
  ocrFromArchive,
  primaryEvidence,
  readPacket,
} from '../convex/pipeline/reading'
import { statusEvidence } from '../convex/pipeline/segments'
import type { PacketSpan } from '../convex/pipeline/segments'
import { extractPdfText } from '../convex/sources/pdfText'
import { fixtures as originals } from '../scripts/v2-read-fixtures'
import type { Fixture } from '../scripts/v2-read-fixtures'
import { digest } from './v2-model-budget'

export const cache = join(homedir(), '.cache', 'public-parish-v2')
export type Target = {
  id: string
  label: string
  page: number
  subject: RegExp
  anchor: RegExp
  vote: RegExp | null
  outcome?: 'approved' | 'withdrawn' | 'denied' | 'proposed' | 'inspect'
  exclude?: RegExp
}
type Scenario = {
  fixture: Fixture
  packet: string
  title: string
  recordKind: NonNullable<ModelInput['recordKind']>
  cases: Target[]
  ocrDigest?: string
}
type Item = Target & {
  ordinal?: number
  spans?: PacketSpan[]
  text: string
  itemText: string
  itemFingerprint: string
}
export type Packet = {
  bytes?: Uint8Array<ArrayBuffer>
  packet: string
  sourceSlug: string
  title: string
  pages: number
  url: string
  sha: string
  items: Item[]
  readerVersion: string
  recordKind?: ModelInput['recordKind']
  ocrDigest?: string
  ocrPages?: number
  baseline: {
    text: string
    truncated: boolean
    parsedPages: number
    needsOcrFallback?: boolean
  }
}
const pilot: Scenario[] = [
  {
    packet: 'nola-dec',
    fixture: originals.council,
    title: 'December 1, 2026 City Council minutes',
    recordKind: 'minutes',
    cases: [
      {
        id: 'NOLA-54',
        label: '54',
        page: 32,
        subject: /Arts Council|public art/i,
        anchor:
          /35,665.*Arts Council.*ACTION: ADOPTED YEAS: [^:]+ - 5 NAYS: 0\b/,
        vote: /\b5\s*(?:[-–:]|to)\s*0\b/i,
      },
      {
        id: 'NOLA-58',
        label: '58',
        page: 34,
        subject:
          /audit(?:ing)? services|emergency (?:accounting|audit)|M-26-500/i,
        anchor:
          /M-26-500.*auditing services for fiscal year 2026.*ACTION: ADOPTED YEAS: [^:]+ - 5 NAYS: 0\b/,
        vote: /\b5\s*(?:[-–:]|to)\s*0\b/i,
      },
    ],
  },
  {
    packet: 'lpsc-aug',
    fixture: originals.august,
    title: 'August 12, 2026 minutes',
    recordKind: 'minutes',
    cases: [
      {
        id: 'PSC-37882-subpoena',
        label: 'Ex. 20',
        page: 6,
        subject: /subpoena/i,
        anchor:
          /Ex\. 20 U-37882.*Meta Platforms.*vacate the subpoena.*passed 3:1/,
        vote: /\b3\s*(?:[-–:]|to)\s*1\b/i,
      },
    ],
  },
  {
    packet: 'lpsc-dec',
    fixture: originals.december,
    title: 'December 16, 2026 agenda',
    recordKind: 'agenda',
    cases: [
      {
        id: 'PSC-37882-intervention',
        label: 'Ex. 7',
        page: 2,
        subject: /late interven|Landowners Coalition/i,
        anchor: /Ex\. 7 U-37882.*possible vote on late intervention/,
        vote: null,
        exclude:
          /Meta Platforms|motion passed|voted to|Motion for Approval of Settlement/i,
      },
      {
        id: 'PSC-37882-settlement',
        label: 'Ex. 8',
        page: 2,
        subject: /settlement/i,
        anchor:
          /Ex\. 8 U-37882.*possible vote on Motion for Approval of Settlement/,
        vote: null,
        exclude: /Meta Platforms|motion passed|voted to|late intervention/i,
      },
    ],
  },
]
const extended: Scenario[] = [
  {
    packet: 'bossier',
    fixture: originals.bossier,
    title: 'December 1, 2026 City Council minutes',
    recordKind: 'minutes',
    cases: [
      {
        id: 'BOS-158',
        label: 'ORDINANCE NO. 158 OF 2026',
        page: 3,
        subject: /camera access|cameras?|158 of 2026/i,
        anchor: /CAMERA ACCESS.*NAYS: None/,
        exclude: /NAYS: Mr\. Cochran/,
        vote: /\b6\s*(?:[-–:]|to)\s*0\b/i,
      },
      {
        id: 'BOS-160',
        label: 'ORDINANCE NO. 160 OF 2026',
        page: 4,
        subject: /zon(?:ed|ing)|160 of 2026/i,
        anchor: /ZONING CLASSIFICATION.*NAYS: Mr\. Cochran/,
        exclude: /NAYS: None/,
        vote: /\b5\s*(?:[-–:]|to)\s*1\b/i,
      },
    ],
  },
  {
    packet: 'plaquemines',
    fixture: originals.minutes,
    title: 'December 10, 2026 Parish Council minutes',
    recordKind: 'minutes',
    cases: [
      {
        id: 'PLAQ-9a1',
        label: '9a1',
        page: 1,
        subject: /emergency medical|ambulance|EMS\b/i,
        anchor: /9a1,.*fee schedule.*Emergency Medical Services/i,
        vote: null,
        outcome: 'withdrawn',
      },
      {
        id: 'PLAQ-26-193',
        label: 'ORDINANCE NO. 26-193',
        page: 26,
        subject: /26-193|rededicat|sales tax/i,
        anchor: /one percent.*Ordinance was adopted/i,
        vote: /\b7\s*(?:[-–:]|to)\s*0\b/i,
      },
      {
        id: 'PLAQ-26-353',
        label: 'R E S O L U T I O N NO. 26-353',
        page: 28,
        subject: /26-353|partial settlement/i,
        anchor: /26-353/i,
        vote: null,
        outcome: 'approved',
      },
    ],
  },
  {
    packet: 'gonzales',
    fixture: originals.gonzales,
    title: 'December 14, 2026 public hearing and city council agenda',
    recordKind: 'agenda',
    ocrDigest:
      '61220b736c4c4aa8ffd6d4391470200136f07772419e3193904fb8775f6747aa',
    cases: [
      {
        id: 'GON-17',
        label: '17',
        page: 2,
        subject: /Purpera|2026-375/i,
        anchor: /2026-375.*Purpera.*deny/i,
        exclude: /2026-378/,
        vote: null,
      },
      {
        id: 'GON-18',
        label: '18',
        page: 2,
        subject: /103[- ]acre|2026-378/i,
        anchor: /2026-378.*103-acre.*approve/i,
        exclude: /2026-375/,
        vote: null,
      },
    ],
  },
  {
    packet: 'budget',
    fixture: originals.budget,
    title: '2026–2027 adopted operating and capital improvement budget',
    recordKind: 'other',
    ocrDigest:
      '626b2bddb7a1cc29163b72596f812ad228107acaa56ad9a6098db6fe26a19469',
    cases: [
      {
        id: 'LAF-1GA',
        label: '1 GA',
        page: 493,
        subject: /radio communications/i,
        anchor: /Radio Communications Fund/,
        exclude: /FAILED|90,000/,
        vote: null,
        outcome: 'inspect',
      },
      {
        id: 'LAF-SA1',
        label: 'SA 1',
        page: 493,
        subject: /summer camps?/i,
        anchor: /summer camps.*90,000.*FAILED/i,
        exclude: /Radio Communications Fund/,
        vote: null,
        outcome: 'denied',
      },
      {
        id: 'LAF-52GA',
        label: '52 GA 52',
        page: 497,
        subject: /traffic calming/i,
        anchor: /(?=.*Traffic Calming)(?=.*100,000)/i,
        vote: null,
        outcome: 'inspect',
      },
    ],
  },
]

export async function fixtures(batch = 'pilot') {
  const selections =
    batch === 'pilot'
      ? pilot
      : batch === 'extended'
        ? extended
        : batch === 'psc-tail'
          ? pilot.slice(1)
          : extended.filter((f) => f.packet === batch)
  if (!selections.length) throw new Error('Unknown comparison batch.')
  const packets: Packet[] = []
  for (const {
    fixture,
    packet,
    title,
    recordKind,
    cases,
    ocrDigest,
  } of selections) {
    const { sourceSlug, name, url, digest: sha, count: pages, scans } = fixture
    const bytes = await readFile(join(cache, 'read', name))
    if (digest(bytes) !== sha)
      throw new Error('Frozen PDF changed for ' + packet)
    let ocr: ReturnType<typeof ocrFromArchive> | undefined
    if (scans) {
      const archive = await readFile(join(cache, 'read', name + '.ocr.json'))
      if (digest(archive) !== ocrDigest)
        throw new Error('Archived OCR changed for ' + packet)
      ocr = ocrFromArchive(bytes, JSON.parse(archive.toString('utf8')))
    }
    const baseline = await extractPdfText(new Uint8Array(bytes), 20)
    const full = await readPacket(new Uint8Array(bytes), {
      sourceSlug,
      title,
      contentType: 'application/pdf',
      ocr,
      maxOcrPages: scans,
    })
    const ocrPages = full.pages.filter((page) => page.method === 'ocr').length
    if (
      !full.complete ||
      full.totalPages !== pages ||
      full.pages.length !== pages ||
      full.digest !== sha ||
      ocrPages !== (scans ?? 0) ||
      baseline.totalPages !== pages ||
      baseline.parsedPages !== Math.min(pages, 20)
    )
      throw new Error('Frozen PDF coverage changed for ' + packet)
    const items = cases.map((target) => {
      const matching = full.items.filter((item) => item.label === target.label)
      const [item] = matching
      if (matching.length !== 1 || item.status !== 'ready')
        throw new Error('Expected one complete item for ' + target.id)
      const itemText = primaryEvidence(item)
      const body = itemText.replace(/\s+/g, ' ')
      if (
        !itemText.includes('[[Page ' + target.page + ']]') ||
        !target.anchor.test(body) ||
        target.exclude?.test(body) ||
        (target.outcome === 'withdrawn' &&
          !/items were withdrawn/i.test(
            statusEvidence(item.evidence, itemText),
          ))
      )
        throw new Error('Evidence mismatch for ' + target.id)
      return {
        ...target,
        text: item.evidence,
        itemText,
        itemFingerprint: item.fingerprint,
        ordinal: item.ordinal,
        spans: item.spans,
      }
    })
    packets.push({
      bytes: new Uint8Array(bytes),
      packet,
      url,
      title,
      sourceSlug,
      sha,
      items,
      pages,
      readerVersion: full.readerVersion,
      recordKind,
      ocrDigest,
      ocrPages,
      baseline,
    })
  }
  return packets
}
