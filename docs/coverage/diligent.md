# Diligent school board records

On Dec. 17, 2026 the five [private listings](../../convex/pipeline/coverage/diligent.ts)
found all eight official files behind the ten Diligent claims in the
[frozen parish sample](../../evals/parish-sample.json). All eight SHA-256
digests matched. With local OCR, the reader put each quoted passage in a
ready item. This checks retrieval and reading only. Three sampled minutes
still need image review.

## What the existing packets covered

I compared the sample to the Dec. 17 private manifest, including the cited
stage and surrounding text. Eight quotes matched on one page after collapsing
whitespace. A ninth crossed a page break. The Nov. 19 East Baton Rouge
agenda was the one missing stage. Finding the same contract in the minutes
would not verify that it appeared on the agenda.

| Board and meeting         | Existing PDF evidence                                                                                                                                                                                        | Web record or separate file                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Bossier, Dec. 10          | Packet 16612, page 14, recommends the $17,970,000 JMAC bid.                                                                                                                                                  | Agenda 16610 links bid 27-03. The letter is on page 2 of the exhibit. Page 1 needed OCR.                                                        |
| East Baton Rouge, Nov. 19 | Packet 33380 exceeded the 25 MiB limit. Minutes 33396 split the $100,000 Broadmoor contract between pages 2 and 3. Page 2 records the 7 to 0 consent vote. Page 4 has the separate 5 to 3 Great Hearts vote. | Agenda 33379, section 23, lists Broadmoor as F.6. Minutes 33395, section 22, have the contract under F.5. Section 29 has the Great Hearts vote. |
| Lafayette, Nov. 12        | Minutes 39221, page 4, record the salary schedule change. Agenda 37865 also contains the proposal.                                                                                                           | Minutes 38786, section 28, contain the $2,000 stipend passage.                                                                                  |
| Lafayette, Dec. 10        | Revised packet 39093, pages 1 and 3, records the removal and lists the transfer.                                                                                                                             | Agenda 39091, sections 5 and 24, has the Comeaux removal and the $75,000 fire alarm proposal.                                                   |
| Tangipahoa, Dec. 8        | Packet 30361, page 2, lists the Loranger bid.                                                                                                                                                                | Agenda 30360, section 23, lists the $15,397,000 proposal and links the recommendation letter.                                                   |
| Vermilion, Nov. 18        | Packet 11493, page 2, lists a new bid request for Meaux. The full packet had a partial read. Minutes 11644, page 2, record approval.                                                                         | Agenda 11490, section 24, and minutes 11606, section 1, keep the proposal and vote separate.                                                    |

Section numbers refer to the [HTML reader](../../convex/pipeline/readingHtml.ts).
The sample's named items and motions remain the locators on the portal.
The three sampled minutes with an `image_content` flag are 33395, 38786
and 11606. Their text passed the quote check. The [December 17 image
review](../v2-reader.md#december-17-2026-check) identified a Draft watermark
on all three. The review lists the later copies separately.

## Two regular meetings per district

I used Firecrawl Local first, then tested the public meeting service and
the files directly. The dates below are the November and December regular
meetings checked in each district. Counts cover the full Oct. 12, 2026 to
Feb. 15, 2027 service query, including published committee and special
meetings. Each row uses the corresponding `-school-documents` slug.

| Slug prefix | Regular meetings | Published meetings | HTML versions | Additional PDFs | Linked files | Unique URLs |
| ----------- | ---------------- | -----------------: | ------------: | --------------: | -----------: | ----------: |
| bossier     | Nov. 19, Dec. 10 |                  7 |            18 |              11 |           17 |          46 |
| ebr         | Nov. 19, Dec. 17 |                  4 |             8 |               2 |          136 |         146 |
| lafayette   | Nov. 12, Dec. 10 |                  4 |             9 |               6 |           46 |          61 |
| tangipahoa  | Nov. 17, Dec. 8  |                 11 |            26 |              14 |           74 |         114 |
| vermilion   | Nov. 18, Dec. 16 |                  9 |            13 |               9 |           59 |          81 |
| Total       |                  |                 35 |            74 |              42 |          332 |         448 |

All five listing checks finished without a reported gap. The reader
completed 63 HTML files and flagged images in 11. All 42 additional PDFs
opened, with 42 distinct byte hashes. I spot-checked linked exhibits across
all ten meetings. Of 16 responses, 14 served PDF and two served HTML under
Word labels. I stopped one PDF check at 2 MiB. The 332 links are discovery
counts. Most exhibits still need a full read.

## Versions and overlap

- The existing listings selected 56 PDF URLs in the same date range. None
  reappeared in these 448 URLs. The [adapter](../../convex/pipeline/coverage/diligentDiscovery.ts)
  applies the configured meeting filters and the same PDF selection function
  to the public document list. This leaves 27 lower IDs under repeated titles
  and 15 additional PDFs from meetings the filters skipped. Eleven of the
  lower-ID PDFs contain a draft mark. A higher ID alone cannot establish approval.
- The four sampled print links ending in `.docx?handle=…` returned the same
  bytes as the numeric HTML URLs. Three sampled GUID links to prior minutes
  also matched their numeric HTML copies. The eighth file was the Bossier
  bid exhibit. It has its own GUID. The adapter reads the embedded meeting
  and file IDs without running the page scripts. Eleven linked HTML minutes
  resolved to listed IDs, saving a second lookup for each. It leaves the
  actual evidence download to the archive worker.
- Separate uploads can still repeat bytes. The Oct. 15 Bossier transportation
  committee minutes, PDF 16325, also appear under a different name and GUID
  in the regular minutes. Both files were 399,071 bytes with the same digest.
  The portal supplied different timestamps and no content hash. Both origins
  remain discoverable. The [archive](../../convex/pipeline/archive.ts)
  shares storage by digest after downloading them. Equal lengths or titles
  cannot safely identify a duplicate.
- The Nov. 19 East Baton Rouge agenda links both an
  [original Inspire memo](https://ebr-schools.community.diligentoneplatform.com/document/69b4d0cc-b63e-4f58-9ce3-5080acb611c8)
  recommending three years and a
  [revised memo](https://ebr-schools.community.diligentoneplatform.com/document/5e01d05f-daf7-4e61-9278-46949cc7b3f6)
  recommending four. Both links survived. Vermilion minutes 11103 and
  11108 for Oct. 21 also differ. The adjournment line changes meeting
  number 3 to 4. The service supplies no reliable posting time for these edits.

## Limits and repeat check

Each district checks 66 days back and 60 ahead. It reads up to 20 published
meetings, 20 service rows per meeting, 36 HTML pages and 160 separate links.
Each index response has a 1 MiB ceiling and a 12-second timeout within a
90-second listing budget. A failed child read or limit leaves the check
incomplete and keeps its successful siblings. Only same-district document
links qualify. A linked set of prior minutes keeps its own meeting day.
The service can remove old versions. A meeting date cannot establish when
a file was posted.

Run the offline checks from the repository root.

```sh
npx vitest run convex/pipeline/coverage/diligent.test.ts
```

The opt-in check reads the public portals and uses local Poppler and
Tesseract with English language data. It needs no service key. It checks
the two regular meeting months, the meeting days, byte hashes and all
ten ready-item quotes. A changed file needs comparison with the frozen
record before anyone calls it a correction.

```sh
RUN_DILIGENT_SAMPLE=1 npx vitest run convex/pipeline/coverage/diligent.sample.test.ts
```
