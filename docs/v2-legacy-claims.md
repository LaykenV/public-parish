# Check old shared links before the switch

The December 17, 2026 publication index contained **493 verified receipts**.
They made **4,781 claims** and included **1,530 citations**. This check
includes every published receipt at the watermark. It does not require
a tracked visit, a recent source date or a saved PDF. The comparison
makes no decisions. All 4,781 claims still need review.

Start with deadlines. Of 282 receipts labeled `upcoming_vote`, 251 gave
a deadline before their Chicago publication date. By December 17,
276 had a deadline before the day of this check. Look up the result,
cancellation or new notice for that exact question. A passed date does
not tell us what the body did.

## What the archived links cover

All 493 publication dates were within 30 days. The source date on 235
receipts fell before November 18. Another 137 lacked a usable source
date. A 30-day document search alone cannot recover the archive.

The table counts receipts. The claims column counts individual fields
from [the review ledger](../convex/pipeline/historyLegacy.ts). A page
match means every citation appeared once at its declared page or
section, with the same URL, body and parish in a complete current
reading. The deadline column counts upcoming votes already past their
deadline at publication. Neither check validates a claim on its own.

| Jurisdiction        | Receipts | Claims | All pages matched | Deadline already past |
| ------------------- | -------: | -----: | ----------------: | --------------------: |
| Ascension           |       30 |    314 |                20 |                    24 |
| Bossier             |       50 |    488 |                15 |                    11 |
| Calcasieu           |       53 |    555 |                29 |                    37 |
| East Baton Rouge    |       39 |    368 |                 8 |                     5 |
| Lafayette           |       21 |    200 |                 4 |                     8 |
| Livingston          |       23 |    221 |                11 |                    14 |
| Orleans             |       35 |    329 |                16 |                    21 |
| Ouachita            |       38 |    370 |                12 |                    22 |
| Plaquemines         |       19 |    203 |                 4 |                    19 |
| Rapides             |       42 |    389 |                 0 |                    29 |
| St. Bernard         |       19 |    198 |                 0 |                    16 |
| Tangipahoa          |       20 |    188 |                15 |                     9 |
| Vermilion           |        6 |     58 |                 5 |                     4 |
| Louisiana statewide |       98 |    900 |                 4 |                    32 |
| Total               |      493 |  4,781 |               143 |                   251 |

### Official records and passages

- Of 245 original documents, 77 had no saved file reference. The
  production queries returned only public fields and source metadata.
  They did not check whether stored files still open.
- The local manifest listed 224 URLs under the original source and
  six under a different source. Ten were absent from complete lists
  and five had unresolved listing coverage. An absent URL does not
  mean the agency removed a file.
- Local comparison reached 141 documents. There were 120 complete and
  17 partial readings under the original source, three complete readings
  from other sources and one historical fixture. Five of the 120 complete
  readings came from incomplete listings. A complete packet cannot
  establish coverage of its listing.
- The old `contentHash` covers extracted text. For direct PDFs the check
  reruns the old reader on the cached bytes, capped at 20 pages and
  80,000 characters. It found 44 equal text hashes and 54 differences.
  A different reader or parsing result can change the hash. Seven
  readings used a different method, 36 had an unknown old method and
  104 files had no comparison. Never compare that hash to a PDF hash.
- Of 1,530 citations, 574 gave no page or section. The locator found
  519 exact matches at a declared location, 206 unique leads for
  unlocated quotes, 43 ambiguous hits and 75 missing passages. Another
  687 could not be checked. Nine table quotes had a unique cell lead
  despite missing the full quotation. A new locator or table cell
  alone cannot establish what an old link cited.
- A passage can appear on more than one page. Of the 519 exact matches,
  41 also appeared elsewhere. Open the cited page and motion. Check the
  other occurrences before assigning a result or amount.

### What the claim counts mean

Each field gets one reason to guide the next check. The original
quotation may support another field on the same receipt. Only 1,331
fields had a direct pointer or a possible textual, date, action or
currency match to an old citation. The other 3,450 use receipt-level
citations as search leads. These counts do not measure factual errors.

| Reason         | Claims | What to check                                                                                                                                                                     |
| -------------- | -----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing`      |  1,741 | 1,565 lack a reread outside the window, 175 lack a URL on completed lists and one old bullet has no matching draft slot. Recover the original or retain the unresolved link.      |
| `superseded`   |      0 | This check looks only for an explicit rescheduling or cancellation of the old date in a later revision of the same item. Look separately for minutes, orders and later filings.   |
| `mismatch`     |    329 | Check the source identity for 86 fields. For 243, at least one relevant quotation failed at its declared location. Recheck the old copy and the new page.                         |
| `changed`      |    808 | Compare the 797 fields affected by a change in extracted text and the 11 with different wording in the same draft slot. Verify the meaning and date before labeling a correction. |
| `needs_review` |  1,415 | Read the cited passage, find a missing locator or separate the motions. Matching a quotation does not prove the summary.                                                          |
| `unknown`      |    488 | Listings, blocked or pending files, partial readings or nonunique evidence prevented a conclusion. Leave the affected links open.                                                 |

### Independent checks and possible replacements

Of the 69 [frozen cases](../evals/parish-sample.json), 20 shared a
document URL and parish with an old link. Eleven also appeared in a
published quotation. Six matched the location, file hash and one ready
primary item. Only four had a complete current packet. The two
St. Bernard hearing items were in partial packets.

The offline replay used the pinned `pilot-01`, `psc-02` and `extended-01`
captures. A lead needs the same official source and bytes, the same
ready item and evidence, independent review, current history and display
checks, and a distinctive quotation in just one primary item. These
checks returned four leads on three old links.

- Bossier ordinance 160, `BOS-160`, shared a passage on page 3.
  Review all nine old claims against the ordinance and its continuation.
- The August LPSC subpoena motion, `PSC-37882-subpoena`, shared two
  passages on page 6, exhibit 20. This is a historical fixture outside
  the current window. Check the third bullet separately. The candidate
  has no corresponding bullet.
- The December LPSC link covered intervention and settlement in separate
  motions on page 2, exhibits 7 and 8. Assign its ten claims once each
  to the supported evidence. Keep both motions visible. A docket number
  cannot pick a single redirect.

The two single-motion links had four identical field values, 11 wording
differences and one absent field out of 16 slots. Equal slots do not prove
equivalence. The Lafayette budget and SA1 shared a file without a
distinctive common passage. Abbreviated pilot captures cannot verify
the current item identity. Neither qualifies as a replacement.

## Reproduce the check

The owner-only run directory is
`$HOME/.cache/public-parish-v2/legacy-claims/dec17-01`. Directories use
mode `0700` and files use `0600`. Keep snapshots, queries, lookups and
reports out of Git, public logs and attachments. The commands below
run from the repository root.

The Convex server set the watermark to `1797538263282` on December 17 at
14:11:03.282 Chicago time. The first pass ended at 14:11:40.949.
The repeat ran from 14:28:34.973 through 14:29:06.172 at the same
watermark. Every row and digest matched. We saw no added, changed or
removed records and no publications after the watermark during the checks.
The ordered publication rows have SHA-256
`f6cac07373be853668aaba9082d9c1a0cccf13ea8fe9fa44386a2a526bc7725e`.

The offline report `comparison-review-02.json` finished at 14:28:18.
Its SHA-256 is `2b4373d47f7c33d4ae08b8e2427026dde6b2d78c9bc1ee1e0e929d49a60b035b`.
The wider catalog changed as other listings refreshed. All relevant
listings and file readings stayed stable, and the report matched every
document and claim in the earlier comparison with a stable full catalog.
Coverage here describes those observations only.

Run a lookup offline. Replace `earliest` with `latest`, an exact old
slug or the original receipt ID. The command writes a private lookup
and prints only its filename, count, publication time and review flag.

```sh
export TMPDIR="$HOME/.cache/public-parish-v2/tmp"
node_modules/.bin/jiti scripts/v2-legacy-claims.ts \
  --run dec17-01 --report review-02 --sha256 2b4373d47f7c33d4ae08b8e2427026dde6b2d78c9bc1ee1e0e929d49a60b035b \
  --lookup earliest
```

The earliest receipt was published December 6 at 12:16:42.428 and
still lists November 18. It has ten claims. The latest was published
December 17 at 13:15:57.173 and still lists September 10. It has 12.
For both, the date selector, slug and ID returned the same private file.

Read `receipt.claims` and `review.claims` together by `digest` and `key`.
A claim digest covers the public reference, metadata, citations, field
key, exact value and any item citation pointer. Follow each zero-based
`anchors[].index` into `receipt.citations` and `review.citations`.
When `scope` is `receipt_only`, inspect all citations. For each match
the report records the locator, page hash, count, first UTF-16 offsets
in the folded text and nearby primary item ordinals. It lists at most
eight pages and eight ordinals per match. Open the page in the original.
Offsets in folded text are search aids. `document.observations` records
listing and file times, blocked reads and revisions. `review.candidates`
and `review.samples` show the specific shared passages or case matches.

### Refresh from the publication index

Only the first and last commands in this sequence contact production.
Use a fresh run name and an existing dated local manifest. The middle
command may be repeated offline with a new report name.

```sh
run="archive-$(date -u +%Y%m%d-%H%M%S)"
node_modules/.bin/jiti scripts/v2-legacy-claims-read.ts --read-public-archive --run "$run"
node_modules/.bin/jiti scripts/v2-legacy-claims.ts --run "$run" --day 2026-12-17 --report check
node_modules/.bin/jiti scripts/v2-legacy-claims-read.ts --read-public-archive --run "$run" --repeat
```

Each pass pages the verified publication index in groups of 125,
checks publication and creation times, then rechecks a published
reference per source and document pair. It reads metadata for at most
12 such pairs per query. The two passes each used 25 read-only queries.
The production projection excludes document text, file IDs, unpublished
records, trackers and reader data. The offline step uses existing local
files. It makes no network requests or model calls.

Check `stability.json` for additions, removals and edits at the original
watermark. Check `afterWatermark` for later publications seen on the
repeat. Each query has its own read time.
Repeat in a new run if the inventory changed. In a comparison report
require `stableInputs` for the relevant listings and readings. A false
`stableCatalog` means the broader catalog changed during the check.
Repeat offline when the listings settle. Preserve the printed SHA-256
with the chosen report and use that value for lookups.

## Review a link and keep it usable

1. Follow the [review steps](pipeline-history.md#review-what-a-shared-link-can-show)
   in the authorized review environment. Start with `inspect` and
   `inspectSource` for the old receipt. Use the current `expectedDigest`
   from the ledger. Offline hashes cannot authorize a decision.
2. For any proposed match, inspect the old claim and the exact page,
   body, question, amount, vote and date. Use `inspectTarget` for the
   reviewed new event and draft. Check every old link affected by the
   same error. One decision cannot silently fix a second receipt.
3. If no replacement exists, keep the original slug and ID. Use a dated
   `archive` decision only for supported claims. If original evidence
   is missing, seek the retained source or an explicit correction. Keep
   the review unresolved until it has support. Preserve the old date and
   any reviewed notices. Do not reissue an expired notice in the feed.
4. Use `decide` for each supported archive, replacement, later result
   or correction. Consult `history` and use `revoke` if a decision no
   longer holds. Never delete the cited version or a prior decision.
   Redirect only if every old claim resolves to one approved target
   available in the serving generation.
5. Run every page of `audit` for the candidate and rollback generations,
   including empty pages with a continuation cursor. Check both slug and
   ID routes. Require zero unresolved claims and zero blocked receipts
   under the [launch plan](v2-launch.md). Keep the original evidence,
   decisions and corrections through rollback. This comparison grants
   no approvals, changes no links and sends no notices.

Run the offline tests with
`node_modules/.bin/vitest run scripts/v2-legacy-claims.test.ts`.
