# Can a resident follow a vote from notice to outcome?

December 17, 2026. [Proposed pipeline](pipeline-plan.md) ·
[20 actions checked](pipeline-pilot-2026-12-17.md) ·
[Independent check](pipeline-and-expansion.md#independent-20-decision-check)

A resident following Meta's power project could find an August procedural vote.
The same tracker missed the December settlement agenda. The reader had to know
Entergy's name and hunt for a different receipt. Even a perfect summary of that
agenda would leave them asking what happened on December 16.

Start by measuring which agenda items we saw, which we read and which still need
an outcome. Preserve the dated receipts. Make an old link answer today's
question without rewriting what the earlier record said.

## What the database shows

Read-only production snapshot, December 17, 11:38 a.m. Central. The tables were
read separately over nine seconds. Retained rows begin December 6 and include
older documents, manual imports, repairs and several model versions. This is a
count of stored work. It cannot measure how many decisions exist outside the
database.

| Check          | Observation                                                                                                                                                                                  | What it means                                                                                                                                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sources        | 29 source rows, 28 active. The Joint Legislative Committee on the Budget was failing. Its last successful check was December 13.                                                             | The last fetch error reported a file over the fallback reader’s 50 MiB limit. Track oversized packets separately from broken listings. The registry covers six statewide sources and 23 local sources in 13 parishes. One local body says little about the rest of its parish. |
| Runs           | 172 of 186 succeeded. Of those, 11 also recorded an error, failed fetch or failed extraction.                                                                                                | Show which part worked. A successful listing check can leave work unfinished.                                                                                                                                                                                                  |
| Reading        | 70 of 308 documents carry the truncation flag, including all seven New Orleans council documents and all six Bond Commission documents. 80 documents lack a publication date.                | Check the unseen pages and the meaning of the dates. The flag alone cannot tell us which votes we missed.                                                                                                                                                                      |
| Selection      | 262 documents produced drafts. 166 produced exactly three, the current limit. 47 of those 166 also carry the truncation flag.                                                                | Inventory the items first. A document at the limit might contain exactly three relevant items.                                                                                                                                                                                 |
| Review         | 630 drafts, 482 verified with publication dates, 148 flagged, none pending at cutoff. 240 documents had a public receipt. Of the other 68, 46 had no drafts and 22 had only flagged drafts.  | Keep review independent. Separate an intentional archive, no eligible item, incomplete text and an evidence problem. A flag is neither a proven error nor a reason to publish.                                                                                                 |
| Evidence       | 166 verified receipts had at least one citation with “Not stated” as its page or section.                                                                                                    | The quote may still be useful. Test whether a reader can locate it, especially in repeated tables.                                                                                                                                                                             |
| Dates          | 271 verified receipts say “Vote coming.” 265 listed dates had passed. Of those, 240 were already past when published and 25 were published ahead of the date. Six dates were today or later. | 209 of the 240 predate December 6. Measure notices residents could have seen in time separately from historical imports. A past date alone cannot establish a vote or a missing result.                                                                                        |
| Routing        | 390 verified receipts had no tracker, 90 had one, two had two. All 97 verified receipts from statewide sources carry only the statewide jurisdiction.                                        | Many items need no tracker. Check the ones people would expect there. A state filing can affect multiple parishes without establishing local monitoring.                                                                                                                       |
| Instant alerts | 35 verified receipts reached 80. For 12 of those, the stored document day was over 14 days before publication, using UTC days.                                                               | This is a retrospective eligibility screen. It says nothing about actual sends, preferences or inbox delivery. Check fresh outcomes in late minutes.                                                                                                                           |
| Model cost     | The source ledger recorded 1,418 calls and $36.29 in charges. Extraction accounted for $28.60 and review $7.50.                                                                              | Mixed history, including retries. This excludes Ask, retrieval, hosting and labor. Measure incremental cost per new verified change in replay before expanding.                                                                                                                |

### The case that exposed the gap

Three verified receipts quote **U-37882**. None included 37882 in the text used
for search and tracker matching.

| Public receipt                                                                                                                              | What the record established                                                                         | Tracker links at cutoff |
| ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------- |
| [August minutes](https://www.publicparish.com/receipt/lpsc-votes-3-1-to-vacate-subpoena-in-entergy-louisiana-case-involving-meta-platforms) | The commission voted on a subpoena. Meta was named.                                                 | Meta and utilities      |
| [Legal services](https://www.publicparish.com/receipt/lpsc-approves-up-to-998-000-contract-for-fishman-haygood-in-entergy-case)             | The commission authorized up to $998,000 for counsel.                                               | Neither                 |
| [December agenda](https://www.publicparish.com/receipt/lpsc-could-vote-on-entergy-louisiana-power-project-settlement-and-landowner-request) | Exhibit 7 concerned joining the case. Exhibit 8 concerned the settlement. Both were possible votes. | Utilities only, heat 40 |

The
[commission report, page 1](https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=j0BgSEfQQco%3D#page=1)
ties this proceeding to Evest, Meta and the proposed plants in Richland and
Pointe Coupee. It distinguishes the earlier U-37425 proceeding. That context can
support a project link once stored and checked. An approval for counsel cannot
establish approval of the settlement. A vote on exhibit 8 cannot resolve
exhibit 7.

The app fetched the
[agenda](https://lpsc.louisiana.gov/docs/agenda/Dec_16_2026_Agenda.pdf#page=2)
December 9. It produced three verified receipts and carried no truncation flag.
The [commission listing](https://lpsc.louisiana.gov/Agenda) showed a revision
December 11 at that same URL. The separate supplemental agenda was fetched
December 11. We did not establish what changed in the main file.

On December 17 the listing stopped at November minutes. The
[docket](https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/DocketDetails?docketId=32728)
returned 156 entries, with two December 17 oppositions and no new order
documenting the December 16 result in that listing. The commission posted
[a recording](https://www.youtube.com/watch?v=EkRYKPxt-8A). We did not verify a
motion or tally against the recording. Treat news and screenshots as leads. Keep
the outcome open in this audit.

The
[Meta tracker](https://www.publicparish.com/tracker/meta-richland-parish-data-center)
had four receipts. Its stored label said
“$10B across 4 receipts.” Only one
had a numeric amount. A later announcement described over $50
billion in prose. Neither adding the headlines nor displaying the lone numeric
field tells a reader what ratepayers owe.

### Where the current design loses information

Code inspected at `e08884b`, cross-checked against local `origin/main` at
`6fc3978`. Main adds public partial-check reporting and email changes. The
deployed commit was not independently identified.

| Stage                 | Observed behavior and test to run                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery             | [Run limits](../convex/sources/run.ts) bound a tick to eight sources and consider 15 entries per listing before removing known URLs. [Lafayette OnBase](../convex/sources/adapters.ts) selects the two most recent dates at or before now. Test a new item at position 16 and a meeting next week. Check actual pre-meeting document availability.                                                                           |
| Versions              | [Storage](../convex/sources/store.ts) skips known URLs and duplicates. [Fetch](../convex/sources/fetchNode.ts) hashes extracted text. Change only page 21 under the old URL. Detect it and keep both versions.                                                                                                                                                                                                               |
| Reading and selection | [Text limits](../convex/sources/textConstants.ts) cap a normal pass at 20 pages or 80,000 characters. [Triage](../convex/receipts/triageGate.ts) chooses a lane for the whole file. [Extraction](../convex/receipts/extractionPrompt.ts) asks for at most three receipts. [Claims](../convex/receipts/store.ts) block normal reprocessing once drafts exist. Check a fourth item, a split table and a hearing with no price. |
| Recovery              | [Run completion](../convex/sources/store.ts) can precede extraction. [Scheduled work](../convex/crons.ts) has no general sweep for abandoned extractions or pending reviews. The December 17 recovery cleared 50 reviews, 40 verified and 10 flagged. It could not discover new records. Simulate a stalled reviewer and an expired worker returning late.                                                                   |
| Links                 | [Receipt text](../convex/receipts/pipeline.ts) omits citations. [Linking](../convex/trackerLinks.ts) adds phrase or category matches and does not remove obsolete ones in that path. [Automatic trackers](../convex/trackerLifecycle.ts) can age out while a matter waits. Test a corrected link and a ruling after 100 quiet days.                                                                                          |
| Status and totals     | [Tracker labels](../convex/trackerLinks.ts) use publication order, the earliest future date and a sum of distinct absolute amounts. [Share cards](../src/features/share-card/draw-share-card.ts) consume that total. Test a late agenda, a superseded date and two unrelated equal awards.                                                                                                                                   |
| Search and Ask        | [Ask](../convex/ask.ts) treats tracker labels as facts. Its general archived search considers at most two no-receipt records when direct hits are scarce. Receipt answers can fall back to the first citation if no proposed quote checks out. Test a true but unrelated quote and a missing outcome.                                                                                                                        |
| Presentation          | The [feed](../convex/receipts/public.ts) normally takes a heat-ranked window of 240 before [grouping](../convex/receipts/ranking.ts). A later hearing can lose to an approval in a cluster. The [receipt stamp](../src/components/receipt-entry.tsx) can say “Vote coming” beside a past-date message. Test an urgent hearing below the window.                                                                              |
| Delivery              | [Instant mail](../convex/email/alerts.ts) applies heat and age before matching followers. It deduplicates by receipt. Test a low-scoring result, repeated notice, correction, late minutes and multiple follows for one person.                                                                                                                                                                                              |

### Reproducing the snapshot

Use read-only `convex data --prod --format jsonl --limit N TABLE` with owner
access. Keep raw rows local and private. Do not print provider errors, prompts
or credentials. No subscriber or delivery tables are needed.

| Table               | Limit | Rows returned |
| ------------------- | ----: | ------------: |
| sources             |   250 |            29 |
| trackers            |   250 |             6 |
| receipts            | 5,000 |           630 |
| ingestionRuns       | 2,500 |           186 |
| sourceFetchAttempts | 1,000 |             5 |
| sourceDocuments     | 2,000 |           308 |
| aiUsageLogs         | 6,000 |         1,472 |

All reads ended below their limits. For a later audit record the cutoff and use
a paged read if a table hits the limit. Join by source and document IDs. Count
all drafts per document, then separately count verified rows with `publishedAt`.
Compare ISO deadline days with the Chicago day of publication. Count a partial
success once if a successful run has any failed fetches, failed extractions or
nonempty error. Sum `chargedMicros` for scope `sources` and divide by one
million. Match identifiers in individual quoted citations and check the
corresponding receipt's search text and tracker IDs.

As a narrow test, the pattern `\b[A-Z]-[0-9]{5}\b` matched quoted text on 29 of
the 97 statewide receipts and zero of the 385 local receipts. This tests only
one identifier format. Local bodies use other systems. The independent sample
even found the same short numbers in unrelated records. A body, action and cited
passage matter as much as the number.

These figures describe the pipeline from the inside. Keep the independent
official-record sample and the real-phone check separate.
