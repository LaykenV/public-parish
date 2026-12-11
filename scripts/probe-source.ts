// Zero-token, zero-Firecrawl-credit local source probe.
// Imports the exact production listing adapters, SSRF checks, and direct PDF
// extractor so every new source is verified before spending AI tokens or
// Firecrawl Cloud credits.
//
// Usage:
//   npm run probe:source -- orleans-parish state-bond-commission
//   npm run probe:source -- --all

import { probeSourceListings } from '../convex/sources/adapters'
import {
  fetchAllowed,
  isPdfBytes,
  MAX_PDF_BYTES,
  readBoundedBytes,
  USER_AGENT,
} from '../convex/sources/http'
import { extractPdfText, MAX_PDF_PAGES } from '../convex/sources/pdfText'
import { SOURCES, sourceConfig } from '../convex/sources/registry'

const args = process.argv.slice(2)
const slugs = args.includes('--all')
  ? SOURCES.map((source) => source.slug)
  : args.filter((arg) => !arg.startsWith('-'))

if (slugs.length === 0) {
  console.error(
    `Usage: npm run probe:source -- <slug...> | --all\nAvailable: ${SOURCES.map((s) => s.slug).join(', ')}`,
  )
  process.exit(1)
}

const now = new Date()
let failures = 0

for (const slug of slugs) {
  const config = sourceConfig(slug)
  if (!config) {
    console.error(`Unknown source: ${slug}`)
    failures += 1
    continue
  }
  console.log(`\n=== ${config.slug} (${config.name}) ===`)
  const probed = await probeSourceListings(config, now)
  failures += probed.failures
  for (const entry of probed.listings) {
    if (entry.error) {
      console.error(`  [${entry.kind}] ${entry.label}: ERROR: ${entry.error}`)
      if (!entry.found.length) continue
    }
    console.log(`  [${entry.kind}] ${entry.label}: ${entry.found.length} links`)
    for (const doc of entry.found.slice(0, 3)) {
      console.log(
        `    - ${doc.publishedDate ?? 'no-date'} | ${doc.title.slice(0, 70)} | ${doc.url.slice(0, 80)}`,
      )
    }
  }
  if (probed.sampleDocs.length === 0) {
    console.error('  No candidate document found.')
    if (!probed.failures) failures += 1
    continue
  }
  for (const sampleDoc of probed.sampleDocs) {
    try {
      const { response } = await fetchAllowed(
        sampleDoc.url,
        { headers: { 'User-Agent': USER_AGENT } },
        config.allowedHosts,
        30_000,
      )
      if (!response.ok) {
        console.error(
          `  Direct fetch HTTP ${response.status} for ${sampleDoc.url} (would use Firecrawl fallback)`,
        )
        failures += 1
        continue
      }
      const bytes = await readBoundedBytes(
        response,
        sampleDoc.url,
        MAX_PDF_BYTES,
      )
      if (!isPdfBytes(bytes)) {
        console.log(
          `  Direct fetch OK (${bytes.byteLength} bytes, non-PDF -> would use Firecrawl fallback)`,
        )
        continue
      }
      const extracted = await extractPdfText(bytes, MAX_PDF_PAGES)
      const status = extracted.needsOcrFallback
        ? 'NEEDS FIRECRAWL OCR FALLBACK'
        : 'DIRECT PDF OK (0 Firecrawl credits)'
      console.log(
        `  ${status}: ${(bytes.byteLength / 1024).toFixed(1)} KiB, ${extracted.parsedPages}/${extracted.totalPages} pages, ${extracted.emptyPages} low-text pages, ${extracted.text.length} chars`,
      )
      console.log(
        `  Preview: ${extracted.text.replace(/\s+/g, ' ').slice(0, 180)}`,
      )
    } catch (error) {
      console.error(
        `  Direct fetch failed (${error instanceof Error ? error.message : String(error)})`,
      )
      failures += 1
    }
  }
}

process.exit(failures > 0 ? 1 : 0)
