// @vitest-environment node
import { expect, test } from 'vitest'
import sample from '../../../evals/parish-sample.json'
import { localOcr } from '../../../scripts/v2-read-ocr'
import { fetchAllowed, readBoundedBytes, USER_AGENT } from '../../sources/http'
import { discoverListing } from '../discovery'
import { readPacket } from '../reading'
import type { PacketReading } from '../reading'
import { sources } from './diligent'

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim()

// The sample is only used after discovery. Fetch exactly the files returned
// by the adapters, once per version, and compare bytes before looking for text.
test.runIf(process.env.RUN_DILIGENT_SAMPLE === '1')(
  'finds two regular cycles per district and the frozen evidence in ready reader items',
  async () => {
    const packets = new Map<string, PacketReading>()
    let matched = 0
    for (const source of sources) {
      const problems: string[] = []
      const { documents } = await discoverListing(
        source,
        0,
        '2026-12-17',
        (m) => problems.push(m),
      )
      expect(problems, source.slug).toEqual([])
      const cycles = new Set(
        documents
          .filter(
            (d) =>
              d.recordKind === 'agenda' &&
              /- Html$/i.test(d.title) &&
              !/committee|special|appeal/i.test(d.title),
          )
          .map((d) => d.meetingDay?.slice(0, 7)),
      )
      expect(cycles.has('2026-11') && cycles.has('2026-12'), source.slug).toBe(
        true,
      )
      const targets = sample.filter(
        (t) => new URL(t.url).hostname === source.allowedHosts[0],
      )
      for (const target of targets) {
        const url = new URL(target.url)
        const print = /^(\/document\/\d+)\/[^/]+\.docx$/i.exec(url.pathname)
        const doc = documents.find(
          (d) => d.url === (print ? url.origin + print[1] : target.url),
        )
        if (!doc) throw new Error('Missing sampled document for ' + target.id)
        expect(doc.meetingDay, target.id).toBe(target.date)
        let packet = packets.get(doc.url)
        if (!packet) {
          const { response, finalUrl } = await fetchAllowed(
            doc.url,
            { headers: { 'User-Agent': USER_AGENT } },
            source.allowedHosts,
          )
          expect(response.status).toBe(200)
          const bytes = await readBoundedBytes(response, finalUrl)
          packet = await readPacket(bytes, {
            contentType: response.headers.get('content-type') ?? '',
            title: doc.title,
            sourceSlug: source.slug,
            maxOcrPages: 4,
            ocr: (page) => localOcr(bytes, page),
          })
          packets.set(doc.url, packet)
        }
        expect(packet.digest, target.id).toBe(target.sha256)
        const blocked = packet.pages
          .filter((page) => page.method === 'blocked')
          .map((page) => [page.locator, ...page.issues])
        expect(blocked, target.id).toEqual([])
        const quote = normalized(target.quote)
        expect(
          packet.items.some(
            (item) =>
              item.status === 'ready' &&
              normalized(item.evidence).includes(quote),
          ),
          target.id,
        ).toBe(true)
        matched++
      }
    }
    expect(packets.size).toBe(8)
    expect(matched).toBe(10)
  },
  240_000,
)
