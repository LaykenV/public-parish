# Packet reader, OCR and local recovery

[The packet reader](../convex/pipeline/reading.ts) hashes original bytes,
accounts for every page or section, and assigns each item its own page
locators and digest before [model checks](v2-models.md). Reading a packet never
proves a vote, complete source coverage or readiness to publish.

## Evidence rules and hard limits

- **Size & structure limits:** PDFs ≤25 MiB, HTML ≤4 MiB, extracted text or OCR
  archive ≤12 MiB, page text ≤128 KiB, packets ≤4,096 pages / 4,096 review
  units, assembled evidence ≤32,000 UTF-16 code units. Exceeding any limit
  raises an explicit hold.
- **Word (`.docx`)** ([readingWord.ts](../convex/pipeline/readingWord.ts)):
  ≤2 MiB per file/part, ≤8 MiB expanded across ≤96 parts, ≤4,096 sections.
  Handles plain paragraphs and explicit first-level decimal or lettered lists
  through A–Z or a–z. Each list instance keeps its own counter. The reader
  accepts a text-free Office classification label with zero content bits.
  Legacy `.doc`, tables, images, tracked edits, hidden or struck text,
  external links, header or footer text, nested lists and ambiguous numbering
  stay held. Exercise changed readings in a fresh generation.
- **Large scans:** Pages above the PDF decoder's 16M-pixel limit get a second
  pass with image decoding disabled; omitted drawing instructions flag the page
  for OCR.
- **Provenance & holds:** Primary spans must cover every stored character once;
  [packets.ts](../convex/pipeline/packets.ts) independently reconstructs
  evidence bundles before review. Group withdrawal/deferral headers apply only
  to printed members immediately following the heading
  ([segments.ts](../convex/pipeline/segments.ts)). Forced splits inside
  numbered actions, missing exhibits, competing tables, blank vote/signature
  lines, ambiguous checkboxes and unsupported annotations stay held.
- **Payment-detail guard** ([segmentsSensitive.ts](../convex/pipeline/segmentsSensitive.ts)):
  Scans full pages, page breaks and assembled excerpts for bank/routing/remittance
  details and holds every item touching a flagged page. Never copy matched text
  into logs.
- **State Bond Commission packets** ([segmentsBond.ts](../convex/pipeline/segmentsBond.ts)):
  Groups contiguous supplement pages by printed top-right item number (keeping
  the numbered agenda as context and native item-number stamps on mixed scans
  without inheriting across unstamped pages).

## Blank votes in St. Bernard agendas

The council includes unsigned copies of proposed actions in its meeting
agenda. Some already say the motion passed. Keep each copy and its draft
exhibits in the archive with the original `unfilled_vote_template` warning.
They cannot enter a model job or support a published outcome.

The [worker](../convex/pipeline/worker.ts) can queue the remaining items only
when every held copy matches an earlier numbered agenda item and covers
separate native PDF pages. It checks the council heading, blank mover,
second, tally and chair vote. No other item can cite those pages, even as
context. Any other hold, unread page or uncertain match still stops the
packet. Minutes never qualify. The review and publication checks still apply
to each proposed action.

The raw reader and saved OCR keep their original version and warnings. Start
a new generation to apply this rule to a previously recorded partial read.
The December 15 fixture has 75 pages. Without its one OCR page nothing queues.
After OCR, 13 forms stay archived and 62 items can enter review, including
the Paris Road and Hannan Tract hearings. Run the pinned test offline with
the files in `~/.cache/public-parish-v2/read`.

```sh
RUN_V2_ST_BERNARD=1 npx vitest run convex/pipeline/worker.test.ts -t 'St. Bernard archives'
```

## Replay pinned public records

Keep PDFs, OCR archives and readings in a private directory outside the repo
(records may contain personal data). [v2-read-fixtures.ts](../scripts/v2-read-fixtures.ts)
pins official URLs, filenames and SHA-256 digests used by the local reader and
restore drill (`bash scripts/v2-restore-drill.sh "$HOME/.cache/public-parish-v2/read" --captures`).
Never replace pinned bytes silently if an agency modifies a file at the same
URL; treat revisions as new versions.

## Recover a mixed or scanned PDF

[scripts/v2-read.ts](../scripts/v2-read.ts) runs local OCR (`pdftoppm` +
`tesseract` with English data, 2,800px grayscale, 13s timeout, 1 thread) and
writes mode `0600` outputs without overwriting existing files. Exit `0` means
complete; exit `2` means pages remain blocked. `--ocr-pages` caps only new OCR
attempts; `--from-ocr` reuses prior pages. Accepts `--type text/html`,
`text/plain` or `text/markdown` for non-PDFs.

```sh
pdf="$HOME/.cache/public-parish-v2/read/ascension-gonzales-0.pdf"
expected=bc5a1671c505462c7a70f95f864965e33d0b52fa61187ca35aa6058ce1b7b892
npx jiti scripts/v2-read.ts "$pdf" --source ascension-gonzales \
  --sha256 "$expected" --ocr-pages 1 --save-ocr "$pdf.part1.json"
npx jiti scripts/v2-read.ts "$pdf" --source ascension-gonzales \
  --sha256 "$expected" --from-ocr "$pdf.part1.json" \
  --ocr-pages 1 --save-ocr "$pdf.part2.json" --out "$pdf.read.json"
npx jiti scripts/v2-read.ts "$pdf" --source ascension-gonzales \
  --sha256 "$expected" --from-ocr "$pdf.part2.json"
```

- `--recover-rotation` retries noisy sideways pages (e.g., Lafayette budget
  adjustments; requires Tesseract `osd` data; signature fields stay held).
- `--recover-slides` tries a centered contrast mask on dark presentation slides
  when normal layouts return no text (accepts ≤3 short lines; verify visually).
- Blank-page detection ([readingScan.ts](../convex/pipeline/readingScan.ts))
  permits a zero-word blank final sheet only with no native/hidden text, no
  annotations, one ≥95% image and no letters/digits across both OCR layouts.

## Attach an archive to a held reading

1. Retrieve the exact original from private storage and verify its SHA-256.
2. Run `scripts/v2-read.ts` and visually check suspect pages (names, amounts,
   fine print, signatures, vote marks).
3. Upload the `.ocr.json` archive (`format: 'public-parish-ocr/1'`, matching
   `readerVersion`, PDF `digest`, `engine`, and per-page `{number, text, digest}`
   per [readingOcr.ts](../convex/pipeline/readingOcr.ts)) to the same private
   deployment, then call [`pipeline/queue:retry`](../convex/pipeline/queue.ts)
   on the held **read** job with `generation`, `jobId` and `ocrStorageId`.
4. Verify the new reading, remaining holds and downstream review jobs. Keep the
   old reading for comparison.

## Batch OCR repair on a manifest

[scripts/v2-ocr-repair.ts](../scripts/v2-ocr-repair.ts) generates pinned
`<sha>-ocr.json` deltas (rotated budget authorizations, dual-layout finance
narratives, blank interior duplex backs) offline without modifying the source
manifest, then applies them to a **working copy**:

```sh
umask 077
npx jiti scripts/v2-ocr-repair.ts --manifest "$manifest" --dir "$repair" \
  --source lafayette-parish --source bossier-city-finance --limit 600 --seconds 2400
npx jiti scripts/v2-manifest.ts --dir "$working_copy" --day "$day" \
  --source lafayette-parish --source bossier-city-finance --all-selected \
  --offline --from-listings --reread --ocr-repair "$repair"
```

Add `--replay-only` to re-verify cached repair candidates without re-running
Tesseract. Never substitute a delta alone for a parent OCR archive.

## Blocked HTML announcements via Firecrawl Local

[scripts/v2-local-html.ts](../scripts/v2-local-html.ts) provides an optional
local overlay for fetch-blocked announcements using isolated
`firecrawl-local scrape --format rawHtml --public-only --browser never`
(`FIRECRAWL_CLOUD=off`, 0 cloud credits, 4 MiB HTML cap). Active announcement
overlays (`orleans-school-actions:0`, `bossier-jury-updates:1`,
`calcasieu-school-news:0`, `livingston-school-news:0`) are allowlisted in
[scripts/v2-local-html.ts](../scripts/v2-local-html.ts). Local HTML earns
current-evidence credit only, never frozen HTTP archive credit. Inspect
flagged PNG draft watermarks (e.g., Diligent HTML minutes) on both light and
dark backgrounds plus alpha channel before trusting any copy, and keep files
above 25 MiB held outside Convex.

```sh
npx jiti scripts/v2-local-html.ts --dir "$manifest" --source orleans-school-actions --out "$run/overlay" --limit 2
npx vitest run scripts/v2-local-html.test.ts scripts/v2-ocr-repair.test.ts scripts/v2-evidence.test.ts
```
