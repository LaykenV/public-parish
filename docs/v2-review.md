# History, local evidence and legacy link review

Review runs against a `running` or `paused` generation; sealing freezes all
reviews in that generation. Original published receipts, evidence and
subscriptions remain intact across switches and rollbacks, and review commands
never send mail.

## Matter and event history review

Inspect holds, identifiers, meetings and escalations (replace `pilot` with your
generation; paginate with `continueCursor` until `isDone`):

```sh
npx convex run pipeline/historyViews:holds '{"generation":"pilot","paginationOpts":{"numItems":20,"cursor":null}}'
npx convex run pipeline/historyViews:byIdentifier '{"generation":"pilot","bodyKey":"lpsc","scheme":"docket","value":"U-37882","paginationOpts":{"numItems":20,"cursor":null}}'
npx convex run pipeline/historyViews:byMeeting '{"generation":"pilot","bodyKey":"plaquemines-parish","meetingDate":"2026-12-10","paginationOpts":{"numItems":20,"cursor":null}}'
npx convex run pipeline/historyViews:escalations '{"generation":"pilot","paginationOpts":{"numItems":20,"cursor":null}}'
```

- **Drill down:** `historyViews:matter` (`generation`, `matterKey`; follow
  `currentEventKey` and page `historyViews:events` if `truncated` is true),
  plus `historyViews:evidence`, `links`, `reviews`, `candidates`, `byName`,
  `projects` and `total`.
- **Identifiers & roll calls:** A printed heading (`headingCitationIndex`) can
  supply a docket/item identifier, never an outcome, amount or effective date.
  For roll calls, `rollCall.anchorIndex` and `rollCall.citationIndex` point to
  the full printed tally block on the same page; never infer zero nays from a
  list of yeas.
- **Resolve conflicts** via `pipeline/historyReview:reviewEvent` (requires
  `generation`, `reviewer`, `reason`, `evidenceId`, zero-based `citationIndex`;
  cross-agency actions also require `crossReference` with the other event's
  `evidenceId`, `citationIndex` and exact `phrase`):

  | Action            | Effect                                                                                                   |
  | ----------------- | -------------------------------------------------------------------------------------------------------- |
  | `link`            | Move a separate event onto the matter containing `targetEventKey`; keep both events.                     |
  | `update`          | Record a later development replacing `targetEventKey` (e.g., rescheduled hearing or vote).               |
  | `correction`      | Mark `targetEventKey` incorrect while preserving the original evidence.                                  |
  | `split`           | Separate an event and undo its replacement of an earlier event (start from newest).                      |
  | `hold`, `release` | Set or clear an owner hold. Unsupported claims or missing quotes still require a new independent review. |

- **Close a held worker job:** After resolving conflicts, call
  `historyReview:reconcileJob` with `jobId` and a held-draft citation. Never
  display `historical` (superseded) drafts as the current answer.
- **Projects, places & amounts:** Confirm or revoke candidate links with
  `historyReview:reviewLink` (`confirm` with role, or `withdraw`—revoking the
  last auto-join identifier holds the event), add missed names with `citeName`,
  and attach docket+party anchors to a tracker with `connectProject` (e.g.,
  U-37882 vs. separate U-37425, keeping counsel, subpoena, intervention and
  settlement as separate matters). For money, tag `kind`, `scope`, `period`,
  `obligation` and `replaces` for amendments; `historyViews:total` returns
  `null` if obligations are mixed, duplicated or missing revisions.
- **Follow-up schedule:** Check `pipeline/followups:due` (`generation`, `now`)
  and `historyViews:checks` (`generation`, `followupId`, `paginationOpts`).
  Dated notices check every 6 hours through the Chicago meeting day; result
  checks run at local midnight, noon, days 3 and 7, then weekly (escalating
  after 3 consecutive problems or 62 days, then biweekly). Never claim "checked,
  no result found" without a successful scan of the named source.

## Automatic tracker links

The preview, release builder and alert checks use the same verified draft.
[The matcher](../convex/pipeline/historyTrackers.ts) checks rules from the six
seeded trackers and active tracker phrases against individual reviewed quotes.
A headline, uncited packet text or two separate quotes cannot supply a missing
phrase. A parish tracker requires a receipt from that parish.

LPSC records join the Meta tracker when the draft carries a verified primary
docket number from the Commission. The two watched dockets have separate
evidence.

- [U-37882, filing 182562, page 1](https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=j0BgSEfQQco%3D)
  identifies Evest as a Meta subsidiary and places the new data center in
  Richland Parish.
- [U-37425, order 176967, page 1](https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=nDWn%2Fjuc2%2BA%3D)
  identifies Laidley as the subsidiary for the earlier project.

A cited heading may establish the docket. A reference to the earlier order
cannot. Each motion keeps its own outcome and dollar amounts.
A new LPSC docket needs its own evidence before it can join this tracker.

Use the private preview to see the resulting tracker slugs. The
`historyViews:projects` query shows active reviewer links and their supporting
identifiers. `historyViews:reviews` keeps the review history. Reviewer decisions
take priority. Withdrawing a project or its supporting identifier or party
blocks automatic restoration on that proceeding in the generation.

A release has room for five trackers per receipt. Reviewed links come first,
then seeded matches, then active rule matches by slug. The matcher reads the
first 200 active rows by slug and always checks all six seeds. Archived
trackers receive no automatic links. Run the offline checks with
`npx vitest run convex/pipeline/historyTrackers.test.ts`.

## State decisions in parish feeds

The preview and release builder automatically place a state vote in a parish
feed when a single, complete minutes sentence approves a supported project
at a named parish site or a grant directly to that parish. The matcher checks
the dated minutes, body, original file, sealed reading and independent review.
It rejects duplicate votes, multiple places, conditions and withdrawn links.
The card keeps the state body, date, event and amount. The quote establishes
only the site or grant recipient. It cannot establish a rate impact, service
area, permit, payment or local board decision.

The automated rule covers the Public Service Commission, coastal board,
Board of Commerce and Industry and budget committee. The budget committee
rule handles direct grants only. The Bond Commission and DOTD fixtures need
additional records and remain outside this rule. An owner can still review
separate evidence or withdraw a link. Use the signed-in owner functions in
[historyReview.ts](../convex/pipeline/historyReview.ts) on an unsealed
generation and keep contact information out of `reason`.

1. Call `inspectLocal` with `generation`, `parish`, `role` (`site` or
   `service_area`), match kind, and `{evidenceId, citationIndex}` for both
   `decision` and `effect`. A `null` result stays out of the parish feed.
2. Verify the full motion, conditions and scope, then call `confirmLocal` with
   the same selection, `expectedDigest` from `inspectLocal` and a private
   `reason`.
3. Call `withdrawLocal` with `generation`, `linkId` and `reason` to remove a
   placement (use normal corrections + a new release after sealing).

| Match kind    | Required evidence                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `direct`      | One primary minutes passage states both the approval and the site/service list (cite twice).                               |
| `case`        | Commission minutes explicitly approve `caseId`; the same meeting's final agenda names the district/service area.           |
| `agenda`      | `caseId`, agenda `item` and inclusive minutes range (`first`..`last`); conditional approvals must include the condition.   |
| `certificate` | Signed credit decision + parish column in its incorporated Exhibit A row starting with 6-digit `caseId` + amount columns.  |
| `letting`     | DOTD dated low bid and proposal detail agree on `caseId`, parish, description, first-ranked bidder and amount (not award). |

[historyLocal.ts](../convex/pipeline/historyLocal.ts) re-validates independent
review, complete sealed readings, retained originals and current status on
every preview/release read. Partial approvals (e.g., Orleans L26-308A) stay
held until the authorized amount and withdrawal are separated.

```sh
npx vitest run convex/pipeline/historyLocal*.test.ts
```

## Reconcile legacy shared links

At the Dec. 17, 2026 production watermark, **493 published receipts** contained
**4,781 claims** and **1,530 citations** (including 251 `upcoming_vote`
receipts whose deadline had already passed at publication, 235 with source
dates before Nov. 18, 137 undated and 77 of 245 originals missing a stored file
reference). Every published claim must be reviewed before cutover; require zero
`unresolved` claims and zero `blockedReceipts` in **both** the candidate and
rollback generations.

### 1. Crosswalk old receipts to new evidence

```sh
npx convex run pipeline/historyLegacy:audit '{"generation":"pilot","paginationOpts":{"numItems":20,"cursor":null}}'
```

Page `historyLegacy:byReceipt` (`generation`, `receiptSlug`) and
`historyLegacy:candidates`, then link supported claims with `historyLegacy:link`
(`expectedDigest`, `evidenceId`, `citationIndex`, `legacyCitationIndex`,
`claimKeys` and a verbatim shared `passage` of ≥24 chars and ≥4 words; split
multi-motion receipts separately). Undo with `historyLegacy:revoke`.

### 2. Record claim-level decisions

```sh
npx convex run pipeline/historyLegacyReview:audit '{"generation":"pilot","paginationOpts":{"numItems":2,"cursor":null}}'
```

Using `pipeline/historyLegacyReview`:

1. Call `inspect` (`receiptId`) and `inspectSource` (`receiptId`,
   `expectedDigest`, `reading: 'extracted' | 'reparsed'`, paged at 8,000 chars).
2. For event-backed replacements, updates or corrections, call `inspectTarget`
   (`receiptId`, `linkId`, `evidenceId`, `draftId`).
3. Call `decide` (`receiptId`, `expectedDigest`, `reviewer`, `reason`,
   `decisions[]`). Each claim needs `claimKey`, exact `previous`, `source`
   citation and `kind`: `archive` (supported historical claim), `replacement`
   (identical claim), `superseded` (later development) or `correction`
   (confirmed error; use `correctedText` for archive-only transcription fixes,
   unformatted numbers like `4980000` for `amount`). Review every affected
   receipt individually—no wildcards.
4. Undo with `revoke` (`decisionId`, `reviewer`, `reason`), re-inspect, and
   pass the revocation ID as `priorId` on a replacement decision. Inspect the
   trail with `history`.

Redirect a legacy slug/ID only when **every** claim resolves to one
independently reviewed draft verified in the serving generation; otherwise
render the dated archive with reviewed notices and citations. Never reissue an
expired notice into the feed.

### 3. Local review & legacy tests

Run the offline history, local-evidence, worker and legacy-review tests:

```sh
npx vitest run convex/pipeline/history*.test.ts convex/pipeline/worker.test.ts
```
