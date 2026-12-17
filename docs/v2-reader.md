# Read a full packet and recover scans

A meeting agenda can list two decisions on the same docket. A new PDF can
move just one of them. [The reader](../convex/pipeline/reading.ts) hashes
the original bytes and gives each passage its own page references and
digest. It runs before [model checks](v2-models.md). Reading a packet does
not establish that a public body acted, that every posted record was found
or that a draft should go live.

## Word documents and large scans

The [Word reader](../convex/pipeline/readingWord.ts) checks the DOCX media
type, the Office package and each entry's checksum. Each nonempty paragraph
gets a section number in document order. Cite the section and quote. Word
pagination varies by renderer. The reader handles plain paragraphs and
explicit single-level decimal lists. It holds legacy DOC files, tables,
images, tracked edits, hidden or struck text, external links, text-bearing
headers and footers, and numbering it cannot resolve. A failed check leaves
the entire file out of the model queue. Limits are 2 MiB per file or
expanded part, 8 MiB expanded across up to 96 parts and 4,096 sections.

A scan above the PDF decoder's 16-million-pixel limit can leave an empty
list of drawing instructions. For an apparently empty page, a second pass
checks for omitted drawing instructions with image decoding disabled.
If it finds any, that page needs OCR. The second pass supplies no text.

## Replay the public records

Use a private directory outside the checkout for PDFs, OCR and readings.
A record can contain contact details, signatures and other personal data.
The [fixture list](../scripts/v2-read-fixtures.ts) pins each official URL,
filename and SHA-256. Only `--download` fetches missing files. The script
fails if an agency replaces a file at the same URL. Keep the old bytes for
replay. Treat the revision as a new version.

```sh
cache="$HOME/.cache/public-parish-v2/read"
npx jiti scripts/v2-read-pilot.ts "$cache" --download
npx jiti scripts/v2-read-pilot.ts "$cache" --download --ocr --dockets
npx jiti scripts/v2-read-pilot.ts "$cache" --archives --dockets
```

The first command checks seven digital PDFs. The second checks 16 PDFs and
uses local Poppler and Tesseract for missing transcripts. The third repeats
all 16 without downloading records or running OCR. Leave off `--dockets`
to run 11 records. These commands do not call Convex or a model.

[The replay](../scripts/v2-read-pilot.ts) passed on December 17, 2026. It
accounted for 937 pages, including 253 OCR pages, and 701 review units.
Those units include headings, continuations and exhibits. Fifteen units
stayed on hold. The tests check known passages and storage boundaries.
They do not measure recall on new meetings.

| Printed record                           | What the replay checks                                                                                                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New Orleans, December 1                  | Pages 32 and 34 have separate 5–0 results for the Arts Council and the audit.                                                                                                                                                                                         |
| LPSC, August and December                | The subpoena passed 3–1. The later agenda lists intervention and settlement separately without either tally.                                                                                                                                                          |
| Bossier City, December 1                 | Two ordinances each keep their own cross-page vote, including the named dissent on the zoning item.                                                                                                                                                                   |
| Plaquemines, December 10                 | Item 9a1 carries the withdrawal heading. A later adoption and a separate port action keep distinct numbers and tallies.                                                                                                                                               |
| Gonzales and Tangipahoa schools          | The scans retain neighboring zoning applications and separate school bids, including base bid and alternates.                                                                                                                                                         |
| Lafayette budget                         | The reader retains 498 pages. The failed summer camp amendment stays separate from the adjacent radio proposal.                                                                                                                                                       |
| St. Bernard                              | Thirteen vote forms have placeholders. The reader holds all thirteen.                                                                                                                                                                                                 |
| [LPSC docket records](coverage/state.md) | The report names Evest, Meta, Richland and Pointe Coupee. Footnote 4 refers to U-37425. The signed order gives August 29, 2025, and the 4:1 tally. The later motion, notice and petition are distinct. A sealed attachment and a stamped signature page stay on hold. |

## Recover a mixed PDF

[The file reader](../scripts/v2-read.ts) takes a local file, source slug and
optional expected digest. File output uses mode 0600 and fails on an existing
path. Without `--out`, stdout contains just the JSON summary. A complete
inventory exits 0. Exit 2 means some work remains. An invalid digest, path,
archive or argument fails before a successful reading. A page limit counts
new OCR attempts. Reused pages do not spend the limit.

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

The first read should exit 2 with page 2 blocked. The second reuses page 1,
reads page 2, and saves both. The third checks the archive with the same
reader that runs in the hosted action. The script accepts `--type text/html`,
`text/plain` and `text/markdown` for non-PDF originals.

Local OCR requires `pdftoppm`, `tesseract` and English language data. The
December check used Tesseract 5.5.0. [The OCR helper](../scripts/v2-read-ocr.ts)
pipes one 2,800-pixel grayscale page to the engine. It limits each command
to 13 seconds, one OCR thread and bounded output. It writes no temporary
images. It retries sparse pages and side-by-side PSC captions with automatic
layout detection. A changed layout can still lose a word or misread a stamp.

The reader holds obvious OCR noise, including maps and sideways tables
that return hundreds of disconnected marks. For a sideways Lafayette
budget adjustment, install the local Tesseract orientation data (`osd`)
and add `--recover-rotation` to an OCR run. This retries noisy pages
from `--from-ocr` within the same page limit. The retry must recover the
authorization title, adjustment codes and total. The reader still holds
the signature fields for review. A readable amount cannot establish that
someone approved the adjustment.

For a dark presentation slide with a sparse heading, add `--recover-slides`
to a local OCR run. Only after both ordinary layouts yield no letters or
digits does the helper try a contrast mask on a centered gray panel. It
accepts at most three short lines. Check the exact heading on the original.
On the November 18 New Orleans water board packet this recovered titles on
pages 27, 34, 36, 40 and 47. The original PDF and signature holds stayed
unchanged.

## Attach an archive to a held reading

1. Retrieve the exact original from private storage. Compare its SHA-256
   with the version under review. An updated download needs a new version.
2. Run the local file reader. Open the suspect pages in the original,
   particularly for names, amounts, fine print, signatures and vote marks.
   Check that each amount keeps its qualifier and each vote its motion.
3. Store the generated `.ocr.json` in the same private deployment as the
   held job. Use [`pipeline/queue:retry`](../convex/pipeline/queue.ts) on
   that generation's held **read** job with `generation`, `jobId` and
   `ocrStorageId`. Use the storage ID of the OCR archive. The worker
   checks that archive against the original bytes before it reads the
   packet again.
4. Verify the new reading, blocked pages, held items and later review jobs.
   A missing attachment, an ambiguous stamp or a sealed exhibit can keep a
   record open after OCR succeeds. Keep the old reading for comparison.

[The archive contract](../convex/pipeline/readingOcr.ts) is a UTF-8 JSON
object. Text digests cover the exact UTF-8 bytes before marker escaping.

```ts
type OcrArchive = {
  format: 'public-parish-ocr/1'
  readerVersion: string
  digest: string // SHA-256 of the original PDF bytes
  engine: string
  pages: Array<{
    number: number // physical page, starting at 1
    text: string | BlankScan
    digest: string // SHA-256 of text or JSON.stringify(blankScan)
  }>
}
```

The worker rejects mismatched versions, duplicate pages and corrupt hashes.
It only requests pages that need OCR. A missing page still needs work.
Hashes detect changes. They cannot authenticate who produced a transcript or
establish that it is accurate. Use only trusted private transcripts.

A [blank scan](../convex/pipeline/readingScan.ts) records the raster digest,
dimensions, ink counts and largest connected mark. By default, the reader
accepts this only for a final sheet with no native or hidden text, no annotations and
one image covering at least 95% of the page. Both OCR layouts must find no
letters or digits. The measurement rejects faint text, long strokes and
dense marks above its thresholds. It permits isolated dust and pale scanner
seams. A blank scan contributes zero citable words. This check cannot
identify every faint or handwritten mark. Review doubtful pages visually.

## Repair held pages without replacing the archive

[The local repair command](../scripts/v2-ocr-repair.ts) reads a finished
manifest and its original objects. It writes candidates, per-document OCR
changes and a report into a separate private directory. It makes no network
requests. Use a new directory for each run. The directory can also resume
a stopped run against the same input.

```sh
umask 077
npx jiti scripts/v2-ocr-repair.ts --manifest "$manifest" --dir "$repair" \
  --source lafayette-parish --source bossier-city-finance \
  --limit 600 --seconds 2400
```

The cap counts attempted new page scans and independent orientation
checks. Each scan uses one Tesseract process at a time, one thread,
a 15-second limit per layout and a 2,800-pixel grayscale render. If a limit
interrupts a document, the tool saves the candidates and defers that
document's delta. Rerun the same command to resume. Cached candidates
cost no new OCR. Add `--replay-only` to recheck those candidates
without starting Tesseract. A replay still uses Poppler to verify the
raster against the original PDF. It reports the affected document and
page counts without printing transcripts.

- Each `<sha>-ocr.json` delta pins the PDF, reader version, SHA-256 of
  the JSON-serialized parent archive or its absence, and the prior digest
  of each changed page. Keep the parent, the delta and the report. A
  missing delta leaves that document alone. A stale or mismatched pin
  fails the replay. Never substitute the delta alone for an OCR archive.
- A rotated budget authorization must include the printed title, codes,
  total and review fields. The reader must hold every item using it for a
  signature check. No recovered line amount can bypass that review.
- A Bossier City finance narrative must have the department goals or
  administrative activities heading. Automatic orientation and a separate
  clockwise layout must agree on every word and punctuation mark after
  whitespace normalization. The check excludes monetary amounts, digits,
  charts, table cues and low confidence. Other financial layouts stay open.
- The tool can opt in to a blank interior back with `duplexBack: true`.
  The sheet must be even-numbered and internal to an even-length scan of
  at least four pages. The reader checks a full image and readable OCR on
  each adjoining front. On the back itself, three OCR layouts must find no
  letters or digits. At most 12 pixels may differ from white. No dark mark
  can extend beyond three pixels. The final-page annotation and hidden
  text checks still apply. Ruled stationery fails this check.

The tool runs the full packet reader before accepting any change. It
rejects a result that changes a previously readable page. To apply the
private repairs to a **working copy** of the same manifest, run the
[manifest command](../scripts/v2-manifest.ts) offline. This updates the
working listings and reading snapshots while preserving the original PDF
and OCR archives. Supply the date of the archived listings.

```sh
npx jiti scripts/v2-manifest.ts --dir "$working_copy" --day "$day" \
  --source lafayette-parish --source bossier-city-finance --all-selected \
  --offline --from-listings --reread --ocr-repair "$repair"
```

On December 17 the Lafayette pass examined 234 distinct blocked pages
across 96 PDFs. It recovered 40 authorization forms and six blank sheets.
Repeated postings accounted for 52 page references, reducing blocked page
references from 266 to 214. Two dense pages timed out. At Bossier City,
32 of 70 candidate narratives passed both layouts. The others stayed open.
These numbers measure text recovery. They do not establish a vote.

## Check State Bond Commission attachments

The [commission's packets](coverage/state-effects.md) put item numbers
in a separate box at the top right. Native PDF extraction often places
that box last in the page text. The [packet outline](../convex/pipeline/segmentsBond.ts)
uses the numbered agenda through adjournment, then groups contiguous
supplement pages carrying the same printed number. The agenda row remains
context. Each page keeps its own primary text and physical page number.

A mixed scan can also carry a visible, separately printed number that OCR
missed. The reader keeps that native stamp on its own line when it can
verify the position and text layer. It preserves the original transcript.
An unstamped page has no inherited number. Conflicting and out-of-range
numbers need review.

In the December 2026 packet, page 4 belongs to item 2, page 25 to item 14
and page 43 to item 18. In November, page 197 belongs to item 52. The
ratings tables on December page 55 and November page 208 remain blocked.
November pages 77 and 195 and October page 85 have no readable item number
in either extracted layer. Keep those three exhibits separate.

## Verify a linked file

[The local link audit](../scripts/v2-read-links.ts) checks a narrow case
that OCR cannot resolve. Hammond attaches PDFs to individual agenda
paragraphs. Some Diligent minutes place a draft stamp in a separate PNG
with empty alt text. The archived HTML identifies the link. Its digest
alone cannot establish what the linked file showed on the meeting date.

Prepare a private JSON array. Supply one object per original, using
`sourceSlug`, `url`, `digest` (the SHA-256 of the original response) and
`file` (the local HTML path). Use the exact URL on the registered host.
Keep the input and evidence outside the checkout. The default command
shows counts and checks source pins without making a request.

```sh
npx jiti scripts/v2-read-links.ts --input "$pins"
npx jiti scripts/v2-read-links.ts --input "$pins" --dir "$new_dir" --download
npx jiti scripts/v2-read-links.ts --input "$pins" --dir "$new_dir" --verify "$digest"
```

Keep the printed report digest separately. The final command uses it to
verify the report, reconstruct the source references and recheck each
captured document offline. An unresolved link remains unresolved after
a successful replay. No command writes a Convex record or closes a hold.

- The audit counts `<p>` tags from one in parsed document order, including
  navigation. It skips links in navigation and hidden markup. Each reference
  carries the parent digest, the paragraph digest, its half-open UTF-16
  range in the original HTML and the opening tag offset. An HTML paragraph
  number can differ from a reader section. Use one-based PDF pages in the
  linked file for any subsequent citation.
- Downloads require the original HTTPS host, a static PDF under
  `/wp-content/uploads/` or a flagged PNG under `/FileStorage/`, no query,
  no redirects and a matching length on HEAD and GET. Each run allows 80
  references, 25 MiB per file and 70,000,000 bytes across attempted GETs.
  It never follows links from an attachment. The report includes a page
  count or pixel dimensions, byte length and SHA-256. Unsupported links
  and inline signatures remain open. A failed or oversized request yields
  no evidence about the contents.
- Inspect PNGs on a light and dark background. Check the alpha channel
  separately. A faint diagonal stamp can disappear against a viewer's
  background. A repeated graphic beside the meeting header might be a
  logo. Blank alt text, size and reuse across districts cannot establish
  that. Compare the exact bytes with the corresponding PDF and later
  meeting records. Never infer a vote from a stamp or signature alone.

### December 17, 2026 check

The [December 8 Hammond agenda](https://hammond.org/hammond-city-council-agenda-december-8-2026/)
has ten PDF references. Nine fit the limit. Paragraph 16 links two
Phoenix Square exhibits. The six-page file has a subdivision recommendation
on pages 1–2 and a plat on page 6. The other file has 33 pages. Paragraph
20 links the EPA lead survey bid record on page 1 and bid tabulation on
page 2. These are supporting records for proposed action. The combined
resolutions 5–9 file in paragraph 22 declared 69,305,503 bytes and stayed
on hold. Paragraph 10 links November minutes.

The following PNGs all appear in paragraph 1. Each hash covers the original
PNG bytes. Compare future downloads with the exact hash before reusing
any observation.

- East Baton Rouge 33395 and Lafayette 38786 both say “Draft” using
  `9504b147210f0917fc93a4fbf5a5d122543ed6b3957767e12f60d45529b0b88c`.
  The maximum opacity is only 12 out of 255.
- Vermilion 11606 says “DRAFT” using
  `fab81cf65c710da9f61d5fd3136b30b3feab40baceeef4408481b3fe2362a33b`.
- Lafayette 39222 uses
  `a3e6644ca86562e8228586f3012197ec22d95a438f58680320853765160e1f2c`.
  Vermilion 11645 uses
  `2af9028461d793b0506ca973a6614579f18f37c3e9011eeb6a942d47a9d13b97`.
  Every pixel in both is transparent. Lafayette 39224 embeds signature
  images in paragraphs 255 and 258.

The [school board listings](coverage/diligent.md) contained no December
minutes confirming adoption of these November minutes as of that check.
Keep the draft and later versions distinct, even when their words match.

- [East Baton Rouge 33396](https://ebr-schools.community.diligentoneplatform.com/document/33396/)
  says “Draft” on all four pages. Pages 2–3 put Broadmoor under the 7–0
  consent vote and exclude Great Hearts. The separate Great Hearts
  substitute motion carried 5–3 on page 4. The December 17 agenda 33575
  proposes approval of the November minutes on page 1.
- [Lafayette 38787](https://lpss-online.community.diligentoneplatform.com/document/38787/)
  says “Draft” on all nine pages. PDFs 39221 and 39223 match page for
  page after removing that label and collapsing whitespace. PDF 39223
  adds two images on page 9. The motion on pages 4–5 to add a previously
  approved $2,000 stipend to the salary schedule carried 7–0. The
  December 10 agenda 39093 proposes approval of the minutes on page 3.
- [Vermilion 11607](https://vpsb-net.community.diligentoneplatform.com/document/11607/)
  says “Draft” on all four pages. PDF 11644 matches each page after
  removing that label and collapsing whitespace. Page 2 records approval
  to advertise again for bids on the Meaux Elementary restroom additions.
  The December 16 agenda 11641 proposes approval of the minutes on page 1.

## Evidence and limits

- Stored one-based page or section numbers identify the original record.
  Spans use half-open UTF-16 offsets in the stored page text. The reader
  neutralizes marker-like source text before measuring offsets. Each
  excerpt begins with its own marker, even on the same page.
- The reader checks that primary spans cover every stored character once.
  The [storage mutations](../convex/pipeline/packets.ts) independently
  reconstruct every evidence bundle from the stored pages before review.
  Context can include a header, printed attachment link, column years or
  a continuation of the same material. The primary citation must still
  come from the item. The [status helper](../convex/pipeline/segments.ts)
  accepts a separate group withdrawal or deferral only for a printed member
  immediately following that heading in the evidence bundle.
- The reader accepts originals up to 25 MiB, HTML up to 4 MiB and extracted
  text or an OCR archive up to 12 MiB. A page has at most 128 KiB of
  serialized text. A packet has at most 4,096 pages and 4,096 review units.
  Evidence uses at most 32,000 UTF-16 code units, including context.
  Reaching a limit that prevents a full reading raises an explicit issue.
- A forced split inside a numbered action, a missing linked exhibit,
  competing table boundaries, empty vote fields in any order, blank
  signature and date lines, checkboxes that require interpretation and
  unsupported annotations need review. The reader
  does not infer a decision from a signature or mark. It does not visit
  links, open embedded documents, or run scripts in a saved HTML response.
- The [payment check](../convex/pipeline/segmentsSensitive.ts) looks for
  bank, routing and remittance fields on full pages, across page breaks
  and in assembled excerpts. It holds every item that uses a flagged
  page. Keep the unabridged source and OCR files private. This detector
  cannot recognize every unlabeled or misread identifier. Report counts
  without copying any matching text into logs.
- Use the exact evidence digest for review reuse. A fingerprint can suggest
  a match after renumbering. It cannot establish equality. Bump the reader
  version before replacing a released parsing or evidence rule.
