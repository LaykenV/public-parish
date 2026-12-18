// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

import sample from '../../../evals/parish-sample.json'
import { configuration } from '../catalog'
import { discoverListing } from '../discovery'
import { readPacket } from '../reading'

const originals = join(homedir(), '.cache', 'public-parish-v2', 'independent')
const checks = [
  ['ascension-school-board', 0, 'ass17.pdf', 'minutes'],
  ['bossier-jury-updates', 1, 'boout.bin', 'other'],
  ['calcasieu-school-news', 0, 'caed2.html', 'other'],
  ['livingston-school-news', 0, 'lisdo.bin', 'other'],
  ['st-bernard-school-charters', 0, 'sbchar.pdf', 'other'],
] as const

// Read public listings before consulting the frozen target. The originals
// test the reader independently of outages or edits to the article today.
test.runIf(process.env.RUN_NOTICES_SAMPLE === '1')(
  'discovers the five December sample URLs once apiece and preserves each original passage',
  async () => {
    for (const [slug, index, file, kind] of checks) {
      const source = configuration(slug)
      const { documents } = await discoverListing(source, index, '2026-12-17')
      const url = (
        await readFile(
          join(originals, file.replace(/\.[^.]+$/, '.url')),
          'utf8',
        )
      ).trim()
      const expected = sample.find((row) => row.url === url)
      if (!expected) throw new Error('Unknown frozen record for ' + slug)
      const matches = documents.filter((d) => d.url === url)
      expect(matches, slug).toHaveLength(1)
      const [doc] = matches
      expect(doc.recordKind, slug).toBe(kind)
      if (kind === 'other') expect(doc.meetingDay, slug).toBeUndefined()
      const bytes = await readFile(join(originals, file))
      const packet = await readPacket(Uint8Array.from(bytes), {
        sourceSlug: slug,
        title: doc.title,
        contentType: file.endsWith('.pdf') ? 'application/pdf' : 'text/html',
      })
      expect(packet.digest, slug).toBe(expected.sha256)
      expect(
        packet.items.some(
          (item) =>
            item.status === 'ready' &&
            item.evidence.replace(/\s+/g, ' ').includes(expected.quote),
        ),
        slug,
      ).toBe(true)
    }
  },
  120_000,
)
