// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { hash, validatePacket } from '../../../scripts/v2-evidence'
import { configuration } from '../catalog'
import { discoverListing } from '../discovery'
import { authority } from '../policy'
import { ocrFromArchive, readPacket } from '../reading'
import { sources } from './stateOutcomes'
import { discoverLettings } from './stateOutcomesDotd'
import type { ExtraSource } from './types'

const DOTD_LETTINGS_URL = 'https://wwwapps.dotd.la.gov/engineering/lettings/'
const dotdBenchmarkSource: ExtraSource = {
  slug: 'dotd-lettings',
  name: 'Louisiana DOTD construction notices, addenda and bid results',
  jurisdictionSlug: 'louisiana',
  category: 'budget',
  rootUrl: DOTD_LETTINGS_URL,
  allowedHosts: [new URL(DOTD_LETTINGS_URL).hostname],
  cadenceHours: 6,
  maxDocsPerRun: 8,
  firecrawl: 'never',
  listings: [],
  discover: discoverLettings,
}

const originals = join(
  homedir(),
  '.cache',
  'public-parish-v2',
  'state-effects',
  'objects',
)

// Read the real indexes before opening the benchmark. A fresh ASP.NET
// response may have different bytes. Only the pinned copy can prove an
// exact reference. Use the title and source slug from private discovery.
test.runIf(process.env.RUN_STATE_OUTCOMES_SAMPLE === '1')(
  'finds each state effect document once and locates all passages in ready items',
  async () => {
    const found = []
    for (const source of [
      ...sources.map(({ slug }) => configuration(slug)),
      dotdBenchmarkSource,
    ]) {
      const { slug } = source
      const issues: string[] = []
      const result = await discoverListing(
        source,
        0,
        '2026-12-17',
        (problem) => issues.push(problem),
      )
      expect(issues, slug).toEqual([])
      expect(result.incomplete, slug).toBe(false)
      found.push(...result.documents.map((doc) => ({ slug, doc })))
    }

    const { default: fixture } =
      await import('../../../evals/state-effects.json')
    const { locateStateQuote, stateEffectTargets } =
      await import('../../../scripts/v2-state-effects-lib')
    const references = stateEffectTargets().flatMap((t) => [
      t,
      t.stateEffect,
      ...t.support,
    ])
    let located = 0
    for (const [name, r] of Object.entries(fixture.documents)) {
      const matched = found.filter(({ doc }) => doc.url === r.url)
      expect(matched, name).toHaveLength(1)
      const [{ slug, doc }] = matched
      const html = r.kind === 'tabulation'
      expect(authority(slug, slug + ':0', doc), name).toBe(
        html ? 'dotd-lettings' : 'state-bond-commission',
      )
      expect(doc.meetingDay, name).toBe(r.date)
      expect(doc.recordKind, name).toBe(
        html || r.kind === 'certificate' ? 'other' : r.kind,
      )
      expect(doc.postedDay, name).toBeUndefined()
      expect(doc.revisedDay, name).toBeUndefined()
      const bytes = await readFile(join(originals, r.sha256))
      expect(hash(bytes), name).toBe(r.sha256)
      let ocr
      if ('ocrSha256' in r) {
        const archive = await readFile(join(originals, r.sha256 + '-ocr.json'))
        expect(hash(archive), name).toBe(r.ocrSha256)
        ocr = ocrFromArchive(bytes, JSON.parse(archive.toString('utf8')))
      }
      const packet = await readPacket(bytes, {
        sourceSlug: slug,
        title: doc.title,
        contentType: html ? 'text/html' : 'application/pdf',
        ...(ocr && { ocr, maxOcrPages: r.units }),
      })
      validatePacket(packet, r.sha256, slug)
      expect(packet.complete, name).toBe(true)
      expect(packet.totalPages, name).toBe(r.units)
      for (const ref of references.filter((item) => item.source === name)) {
        expect(locateStateQuote(packet, ref).source).toBe(name)
        located++
      }
    }
    expect(located).toBe(60)
    expect(located).toBe(references.length)
  },
  210_000,
)
