# Review the history of a public decision

The worker saves a reviewed draft, the event and its citations together. An
owner can review a running or paused generation. Sealing freezes reviews in
that generation. The separate record of decisions on old shared links stays
available across a switch or rollback. A reviewed correction can appear on
the old receipt. These commands leave the original receipt, evidence and
subscriptions intact. They send no mail.

## Find the question

Replace `pilot` with the generation under review. Run the queries against the
deployment that holds that generation.

```sh
npx convex run pipeline/historyViews:holds '{"generation":"pilot","paginationOpts":{"numItems":20,"cursor":null}}'
npx convex run pipeline/historyViews:byIdentifier '{"generation":"pilot","bodyKey":"lpsc","scheme":"docket","value":"U-37882","paginationOpts":{"numItems":20,"cursor":null}}'
npx convex run pipeline/historyViews:byMeeting '{"generation":"pilot","bodyKey":"plaquemines-parish","meetingDate":"2026-12-10","paginationOpts":{"numItems":20,"cursor":null}}'
npx convex run pipeline/historyViews:escalations '{"generation":"pilot","paginationOpts":{"numItems":20,"cursor":null}}'
```

For a paged result, pass `continueCursor` into the next call until `isDone`.
A page can be empty after filtering. The meeting query includes unresolved
records. It helps an owner compare an unnumbered proposal with the minutes.

- Use `historyViews:matter` with `generation` and `matterKey`. Follow
  `currentEventKey` for the current answer. The compact view follows internal
  redirects. If `truncated` is true, inspect `historyViews:events` by the
  resolved key and page through the whole history. More than 100 events on
  one question requires review.
- Use `historyViews:evidence`, `links` and `reviews` with `generation`,
  `eventKey` and `paginationOpts`. Compare the stored version, page or
  section, quotation, authority and date. Multiple documents can support
  one event. Count distinct event keys when comparing actions.
- A printed item heading can add an identifier even when the model quoted
  only a vote. A matching LPSC caption or a numbered order page can supply
  the docket. `headingCitationIndex` points to that separate passage. It
  cannot establish an outcome, amount or effective date. The event keeps
  the vote or order date separate from an announced date, posting date,
  first observation and verification time. An effective date in relative
  terms remains in the quotation.

## Check a vote

Read the original citations in order. A separate printed heading may follow.
When the New Orleans, Bossier City or Plaquemines minutes give a complete
roll call, `rollCall.anchorIndex` identifies the original quotation and
`rollCall.citationIndex` points to the full block on that same page.
The block preserves the printed names and includes the decision. For example,
New Orleans items 54 and 58 cite five yeas. Pages 32 and 34 respectively
supply zero nays and list King III and Hughes as absent.

Do not infer zero nays from a list of yeas. The worker holds an unsupported
count or absence for review. If two versions give different voters for
the same result, inspect both, even if the totals agree. In Lafayette's
final amendment table a complete row ending in `FAILED` can establish the
outcome alongside the dated caption. It gives no vote count.

## Resolve conflicting accounts

Each `pipeline/historyReview` mutation needs `generation`, `reviewer`,
`reason`, `evidenceId` and a zero-based `citationIndex`. Point to the
evidence for the change being made. Record what the passage proves and why
the two actions belong together or apart.

| Action for `reviewEvent` | Effect                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `link`                   | Move a separate event to the question containing `targetEventKey`. Keep both events.                                            |
| `update`                 | Record a later development that replaces the earlier state, such as a rescheduled hearing. Supply `targetEventKey`.             |
| `correction`             | Mark `targetEventKey` as incorrect and retain the original evidence.                                                            |
| `split`                  | Separate an event and undo its replacement of an earlier event. Start with the newest replacement.                              |
| `hold`, `release`        | Set or remove an owner hold. A missing quotation, unsupported result or ambiguous locator still needs a new independent review. |

A cross-agency change also needs `crossReference` with the other event's
`evidenceId`, `citationIndex` and the exact official reference in `phrase`.
Compare the action and subject on both sides. A board name, date, amount
or contractor alone cannot establish a match.

After reviewing a conflict, check both histories and their watches. If a
worker job was held for that conflict, call `historyReview:reconcileJob` with
its `jobId` and a citation from the held draft. This checks every sibling
draft, the sealed input and any replacement before closing the job. The
original held attempt stays in the log. `historical` counts released drafts
that already have a replacement. Never display those as the current answer.
The job stays on hold if a draft is flagged, its evidence has changed or
its stored model names fail the independent review check.

## Review projects, places and amounts

Use `historyViews:candidates` by generation to inspect unconfirmed links.
With `historyReview:reviewLink`, pass `linkId`, action `confirm` and the
supported role. Confirm a prior case as `reference` to keep it out of
the primary docket. Use action `withdraw` to revoke a link. Withdrawing
the last identifier behind an automatic join places the event on hold for
review. If the name was missed,
`historyReview:citeName` accepts an exact `raw` name, `relation` and `role`.
A parish needs a separate citation for its role as a site or service area.
`historyViews:byName` finds reviewed links by `relation` and stored `value`.

For U-37882, compare the primary docket heading, the named party and the
project description in the same filing. `historyReview:connectProject` takes
the reviewed `identifierId`, `partyId` and `trackerSlug` with the party
citation. Check `historyViews:projects` for each event. Withdrawing an anchor
removes inherited links. Intervention, settlement, legal counsel and the
subpoena are separate questions. A reference to U-37425 cannot attach that
docket to this project. Its own records need a separate review.

For money, pass `money` with `kind`, `scope`, `period`, `obligation` and
the earlier amount's link ID in `replaces` for an amendment. The scope and
period must appear in the citations. The amount's own passage must support
the kind of money. A plant investment cannot establish what customers pay
on their bills. Use one stable obligation for each
award across revisions. `historyViews:total` takes `generation`, the complete
list of `linkIds` for the chosen obligations and a `group` containing
`kind`, `currency` (`USD`), `scope` and `period`. The result cites each
contribution in cents. A null result means the set cannot support that sum.
Mixing payments with awards, omitting a revision or counting the same
obligation twice fails the check. A selected subtotal says nothing about
other items outside that selection.

## Reconcile published links

```sh
npx convex run pipeline/historyLegacy:audit '{"generation":"pilot","paginationOpts":{"numItems":20,"cursor":null}}'
```

1. Run `historyLegacy:byReceipt` with `generation` and `receiptSlug`.
   Retain the returned digest. Page through `historyLegacy:candidates` for
   evidence from that same official source and URL.
2. Compare each published claim against the archived source, the old
   citation and a fresh version. Use `historyLegacy:link` with the receipt
   slug, generation, reviewer, reason, `expectedDigest`, `evidenceId`,
   `citationIndex`, `legacyCitationIndex`, `claimKeys` and a verbatim
   shared `passage` of at least 24 characters and four words. A receipt
   covering two motions needs a different citation and a separate set of
   claims for each link. Count each claim once.
3. Run the audit again. Review every `unlinked`, `partial` or `conflict`
   row. An incorrect original claim cannot be carried forward by a later
   correction. A valid historical claim can coexist with a later update.
4. To undo an association, use `historyLegacy:revoke` with `generation`,
   `linkId`, `reviewer` and `reason`. The original review stays in the log.
   The public receipt and source remain unchanged throughout.

### Review what a shared link can show

The crosswalk above records which question a receipt concerns. Review
each published claim separately before switching, including receipts with
no recorded opens and those older than the current feed. A claim can stay
on a dated archive even when no new record covers it.

```sh
npx convex run pipeline/historyLegacyReview:audit '{"generation":"pilot","paginationOpts":{"numItems":2,"cursor":null}}'
```

Run the audit for both the candidate and the rollback generation. Follow
`continueCursor` through `isDone`, even if a page is empty. The query
reads at most two receipts per page because retained documents can be
large. Add each page's `totals` once. Review the `mapping` and individual
claims together. A confirmed correction can explain a conflict with the
original quotation. A change that lacks a reviewed notice blocks the
affected claims. Require zero `unresolved` claims and `blockedReceipts`
across both runs. Repeat after any changes to the underlying records.

Use the following internal functions in `pipeline/historyLegacyReview`.

1. Give `inspect` the original `receiptId` from the audit. Check its slug,
   publication date, URL, document hash, citations and each claim's text.
   If `missingOriginal` is true, seek the original file. The owner can
   still cite an exact, uniquely located passage in retained text. Use
   `inspectSource` with `receiptId`, `expectedDigest` from `inspect` and
   `reading` set to `extracted` or `reparsed`. Pass its `next` as `cursor`
   until absent. It returns at most 8,000 characters from one page or
   section. Check the full passage and its context before deciding.
2. For a replacement, later result or correction by the agency, call
   `inspectTarget` with `receiptId`, the reviewed `linkId`, `evidenceId`
   and `draftId`. Compare the exact new claim and citation. An update
   or correction needs the corresponding approved event review. An
   unrelated motion at the same URL cannot qualify.
3. Call `decide` with `receiptId`, the archive's `expectedDigest`, your
   `reviewer` name, `reason` and an array of `decisions`. Each decision
   needs the original `claimKey`, exact `previous` text, one `kind` and
   `source` containing `reading` and a `citation` with `url`,
   `pageOrSection` and `quote`. A wildcard cannot cover the rest of a
   receipt. Review each old receipt separately, even when two old links
   contain the same wrong amount.
4. Choose `archive` to retain a supported historical claim. Use
   `replacement` for an identical claim, `superseded` for a later
   development and `correction` for a confirmed error. For an
   event-backed decision, supply `target` with the inspected `linkId`,
   `evidenceId`, `draftId`, target `digest`, matching `claimKey`, exact
   `text` and zero-based `citationIndex`. To correct a transcription error
   from the archive alone, set `correctedText` to the exact source passage.
   For `amount`, use unformatted dollars such as `4980000` and cite the
   corrected figure. Reviewer notes stay private.
5. To undo a decision, pass `decisionId`, `reviewer` and `reason` to
   `revoke`. Inspect again. Supply the revocation's ID as `priorId` on
   the new decision. Use `history` with `receiptId`, optional `claimKey`
   and `paginationOpts` for the dated evidence and full review trail.

A changed archive, revoked association, withdrawn draft or missing target
file stops use of the affected proof. Keep the ledger and all cited
versions through rollback. A public reader can follow a redirect only
when every claim resolves to one exact, independently reviewed draft and
the serving generation can verify that destination. Otherwise show the
old publication date, current notices and their citations on the old link.

## Verify follow-ups

`pipeline/followups:due` takes `generation` and a UTC millisecond timestamp
in `now`. The queue checks related listings. `historyViews:checks` takes
`generation`, `followupId` and `paginationOpts`. Inspect its scan IDs and
outcome before describing any search to a resident.

A dated notice gets checks every six hours through its Chicago meeting day.
Result checks start at local midnight, then noon, days 3 and 7, and weekly.
A scan begun before midnight cannot satisfy the first result check. A late
import starts at the time of verification. An unavailable, partial or failed
check does not advance the last successful check. Three consecutive problems
trigger owner review. The default two-month threshold is 62 calendar days.
Older open questions stay on a two-week schedule. A missing result never
creates a vote. A verified result can open a separate watch for an order.

## Run the local checks

```sh
npx vitest run convex/pipeline/history*.test.ts convex/pipeline/worker.test.ts
```

These tests use short official excerpts, synthetic examples and simulated
reviews. They cover the New Orleans, Plaquemines, Bossier and LPSC cases in
the [pipeline plan](pipeline-plan.md), including replacement votes, withdrawals,
checked dates and recovery of a held worker. Gonzales, St. Bernard, Lafayette
and Tangipahoa examples distinguish the current proposal from older ordinances,
planning recommendations, draft language and committee approvals.

A usable excerpt can exercise a rule while the rest of its packet stays
on hold. These checks cannot confirm a live meeting cycle or a production
backfill.
