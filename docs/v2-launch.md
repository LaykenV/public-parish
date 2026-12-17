# Public Parish V2 launch plan

December 17, 2026 · [Pipeline design](pipeline-plan.md) · [Audit](pipeline-audit-2026-12-17.md) · [Twenty actions](pipeline-pilot-2026-12-17.md)

A resident reads that the school board might change attendance zones. They
should be able to find their school, see when they can speak and follow the
vote without knowing the board's name, agenda number or meeting software.
If the board changes the date or approves a different map, the link they
already have should explain the change.

The [backfill runbook](v2-backfill.md) describes the implemented stages,
verification commands and current release gates. The
[launch scope](coverage/launch.md) covers high-impact bodies in all 13
parishes. The December audit below describes the starting point. A source
in this branch can still be waiting for a complete reading or owner review.

## What a resident should see

Keep the redesigned parish picker, topic filters, mobile navigation, Saved,
Ask, Following, source lookup and email layouts. Change what the shared data
behind them can answer. Avoid a second navigation system for proceedings.

| Resident's question               | Behavior to test                                                                                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What changed near me?             | Remember the chosen parish. Put new local actions and newly confirmed results first. Include state decisions with a cited local effect. Name the place and the acting body. Explain why an item appears here.                                                           |
| Can I still do anything?          | Surface open hearings and deadlines before the general ranking cutoff. Give date, time, place and participation link only when stated. Replace a deferred date wherever it appears.                                                                                     |
| Where is the thing I heard about? | Search by street, school, business, neighborhood, project nickname and official number. Offer a place choice when names collide. Avoid requiring a full home address.                                                                                                   |
| What happened?                    | Keep one shareable link. Lead with the latest verified change and date. Keep the dated history, sources, unresolved questions and corrections one tap away. Separate a vote from a signed contract or payment.                                                          |
| What does it cost me?             | Distinguish project price, public cost, tax relief and a documented household bill impact. When the record gives no household figure, say so. Keep incompatible amounts out of totals.                                                                                  |
| Can you keep me posted?           | Offer “Follow this” on a specific question. Explain that Save stays on this device. Reuse email verification and management. Let people choose a changed date, outcome or correction and when to hear about it. Display existing parish and tracker choices separately. |
| Why is there nothing here?        | Separate no new changes after a complete check from a missing body, overdue check, partial packet or unposted result. Name the record, last actual check, official link and how to send a correction.                                                                   |

The December notice can still tell a reader which result is missing.

> **Entergy's power plan for Meta**
>
> The commission scheduled a vote for Dec. 16. We haven't verified the
> result. The August vote concerned a subpoena.
>
> Read the Dec. 16 agenda · Follow this vote

Only show the project name after verifying the link to the filing. A hearing
on one motion and the outcome of a different motion may belong on the same
timeline. Neither substitutes for the other.

For the phone test, give someone the words a neighbor would use. Without
help, can they find the right change, tell if they can still act, open the
cited passage and choose how to follow it within a minute? Return from the
source to the same place in the feed. Repeat from an old text link and an
email without signing in or installing an app. Test large text and keyboard
navigation. Record failures and time, including searches with no result.

## Keep the model investment

The four production role IDs were checked December 17. Keep Gemini Decision
for triage, Gemini 4 Hydrogen for standard extraction and Ask, Gemini 4 Neon
for high-impact extraction and Muse Ember 1.1 via OpenRouter for independent
review. Preserve low extraction effort, high review effort, the December 16
extraction and review prompts, schemas, deterministic validators, provider
separation, spending ledger and existing golden evaluation set. Pin the
resolved model, settings, prompt and input digests in every comparison.

Rebuild discovery, version tracking, reading, work scheduling, retries,
evidence links, follow-ups, indexing, ranking and notification planning.
Keep effective adapters and page readers as components. Give them explicit
inputs and observable outcomes. A timeout or an unread page is an open job.

1. Run the same frozen inputs through today's path and the candidate. Start
   with local readings and saved model outputs. A replay of cached output
   tests orchestration only. A changed evidence bundle needs a fresh review.
2. Start with structured item labels and original pages. Include headings,
   definitions, relevant footnotes, adjacent continuations and amendments.
   Keep exact source offsets. Never split a vote away from its motion or a
   dollar figure away from its qualifier.
3. Keep the current three-receipt response size. Schedule more bounded
   requests as needed. Account for every item separately, even if the model
   merges two or returns zero. Reconcile unmatched items before marking the
   packet complete. Skip unchanged work only when context and checks match.
4. Benchmark with the same prompts and providers on both paths. Compare
   retrieval, OCR, tokens, reviews, held drafts and owner minutes per newly
   correct result. Protect routine monitoring funds from backfill. Change a
   prompt or model later only in a separate measured experiment.

The existing [reader replay](../scripts/replay-pilot.ts) checks the first
step. Run `npx jiti scripts/replay-pilot.ts` for three public PDFs or pass
a directory containing the original filenames for offline use. The script
checks SHA-256 before reading and fails on revisions. Both modes passed.

- New Orleans, Dec. 1. The 20-page pass omitted both target items. Reading
  all 43 pages exposed the Arts Council and emergency audit votes, both
  5–0, inside their respective item boundaries on pages 32 and 34.
- LPSC. Page 6 of the August minutes contains the 3–1 subpoena vote and
  Meta's name. Page 2 of the revised December agenda has two separate
  proposed actions, both under the same docket. It gives no settlement tally.

The test looks for known passages. It cannot grade independent extraction,
entity matching, actual review, alerting or comprehension. The 43-page file
fits the existing character budget. A 498-page budget needs paged storage
and bounded work, not a higher global limit.

## Thirteen parishes, with evidence for each one

The current [home count](../src/features/home/overview.ts) can include a
parish once it has receipts. The source lookup on main also shows failed
and partial checks. Use one shared inventory for both. Track **body × kind
of record × meeting or reporting cycle**. One council's success must never
hide another board's outage.

Check parish governments, major cities, all 17 public school systems,
major utilities and ports, and the listed state agencies. Keep the
[active source list](../convex/pipeline/launchScope.ts) explicit. Track
notices, revisions, minutes, outcomes, budgets and supporting records
separately wherever they apply. A source link cannot establish complete
coverage. Document any missing channel and manual review the agency needs.

Smaller municipalities, minor committees and special districts outside the
list are future coverage. Preserve their existing public links and record
the gaps. The current release does not depend on finding every agency in
Louisiana's audit directories.

### Starting inventory

Production counts on December 17. “Cut” means stored text marked truncated.
“Undated” means no stored publication date. The last column combines the
registry, public gap notes and checks to run. Every row still needs the full
body inventory and follow-through tests.

| Parish           | Configs | Documents | Cut | Undated | First work to prove                                                                                                                           |
| ---------------- | ------: | --------: | --: | ------: | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Ascension        |       2 |        19 |   1 |       0 | Add school board coverage. Read Gonzales scans and find outcomes for parish and city hearings.                                                |
| Bossier          |       3 |        32 |   5 |       0 | Find City Council notices before votes. Separate administrative meetings, police jury and water district. Check school results.               |
| Calcasieu        |       3 |        30 |   5 |       0 | Add school board. Connect police jury agendas to actions. Check Lake Charles and Sulphur changes.                                             |
| East Baton Rouge |       2 |        25 |   4 |      18 | Check council and planning results, school notices, historic preservation and the separate municipal and school systems. Verify date sources. |
| Lafayette        |       2 |        24 |   7 |       7 | Catch future meetings and OnBase outages, distinguish city and parish votes, recover scanned items and long school and budget packets.        |
| Livingston       |       1 |        12 |   2 |       0 | Add school board and municipal records including Denham Springs. Follow parish deferrals.                                                     |
| Orleans          |       2 |        19 |   7 |       0 | Complete council packets, add public school records and verify Sewerage & Water Board outcomes. Distinguish city utility authority from LPSC. |
| Ouachita         |       2 |        18 |   1 |       0 | Verify freshness in West Monroe, add Monroe, both school systems and complete police jury history.                                            |
| Plaquemines      |       1 |         6 |   0 |       0 | Pair meeting 702 with minutes, distinguish port meeting 703 and add school board coverage.                                                    |
| Rapides          |       1 |        22 |   3 |      18 | Split Alexandria and police jury health. Restore dates and OCR. Add school board and Pineville.                                               |
| St. Bernard      |       1 |        12 |   9 |       0 | Read long council packets through the last item. Add school board.                                                                            |
| Tangipahoa       |       2 |        16 |   2 |       0 | Add Hammond, track district actions and process school packets past page 20.                                                                  |
| Vermilion        |       1 |         8 |   0 |       0 | Find police jury outcomes, add school board and municipal decisions and check local permits against state records.                            |

The December 17 direct probe used `npm run probe:source --` followed by
the 23 local slugs from the registry. All 27 listings returned candidates.
Of 27 sampled PDFs, six exceeded 20 pages and three returned no text and
needed OCR. The West Monroe sample was dated September 15. Investigate
the listing before calling it current. This test ran without the OCR
fallback, model calls or publication. It cannot certify any parish.

### Prove the existing prompts work with smaller inputs

Use a scan such as Gonzales, a packet over 100 pages such as Lafayette's
budget, and a multi-motion document from each pilot. Freeze human-checked
answers and the exact files first. Compare whole-document and segmented
inputs through the same triage, extraction, independent review and validation
path. Include a heading on the preceding page, a table with a repeated
amount, a vote split across pages, a withdrawal and a negative control.
Require a disposition for every item and a matching version, page and
verbatim passage for every published claim. Reject any invented outcome,
unexplained new hold or misattributed amount. Stop a paid run at the
[experiment limits](pipeline-plan.md#pilot-fixtures-and-limits) and record
unfinished work. If context breaks the prompt, repair assembly first.

### Pass criteria before public launch

- Freeze the dated list of launch sources, channels and intervals with
  `npm run v2:plan -- --sources`. Record future additions separately.
- Reconcile all 13 inventories. For each applicable channel prove successful
  retrieval and complete reading on two recent cycles, including a live
  check. For infrequent actions use the most recent available history and
  a tested watch for the next publication. Document gaps by body. An unknown
  inventory, missing applicable channel or silently skipped item blocks
  a full-support claim.
- Independently enumerate each sampled meeting's items. Account for all pages
  and items. Check a notice before its deadline, the subsequent result
  when published and one revision, withdrawal or correction per parish.
  Use historical examples for rare transitions and label simulations.
  A successful download alone earns no credit.
- For each parish, trace at least one school, land-use, and spending or
  utility example where applicable from official record to phone, Ask and
  synthetic follow. Test a state action in the right local feed separately.
  Every open matter must have a next check or a visible reason it is held.
- Keep the existing 20 actions for regressions. Freeze a fresh independent
  set covering all 13 before looking in the candidate. Report timely
  notices, correct outcomes, findability and follow-through separately
  against the old system. Include both misses and unknowns. Require more
  correct complete journeys, no lost correct baseline journeys, no false
  joins, unsupported results, stale alerts or duplicate sends in the test.
  Recheck every failure after repair. A sample alone cannot certify the
  inventory.
- Require a sustained parallel run across a full monthly cycle. Check
  timeliness against actual posting times. Test an outage, catch-up, spend
  limits and rollback. Record owner hours. If the work cannot fit, improve
  automation or postpone launch. Do not quietly drop bodies to pass.

### Two rollback drills

1. Create a new follow, deliver a synthetic alert, unsubscribe a second
   test reader and switch back. Both versions must resolve the new follow
   and honor the unsubscribe. Key follows to durable question IDs and
   deliveries to stable event IDs and material revisions shared across
   generations. Map old receipt-based delivery keys before switching. A new
   PDF digest, receipt ID or second account of the same vote must not send
   another alert. Keep management and archive routes working on rollback.
2. Compare every previously published claim to its proposed replacement.
   Shared links can exist without any tracking. Review factual differences
   and missing claims. Keep valid history even outside the feed window.
   Show a later development as an update. Show a confirmed error as a
   correction on every affected link, keep the evidence and respect the
   reader's correction preferences. Test one corrected amount, one
   superseded proposal and one old receipt with no replacement in both
   versions. Hold the switch if any claim changes silently.

### Service targets to test in parallel

Proposed starting targets, not measured performance. Check time-sensitive
notice channels at least every six hours and daily otherwise, respecting
portal limits. Use conditional requests and batch shared listings. Report
a missed interval as stale. For each parish, aim for 95% of time-sensitive
notices with known posting times visible within 12 hours and at least 24
hours before the deadline when posted at least 36 hours ahead. Require a
check for outcomes by the next day and a verified update within 24 hours
of an accessible result, or a visible explanation of the hold. Show raw
counts, including late agency posts and unknown times, and investigate
every miss. Never rush uncertain evidence into publication.

Require zero simulated sends for replay, suppressed subscribers or repeated
evidence, including a replay inside both the instant and weekly time windows.
Measure each parish's monthly cost at these intervals, including OCR and
failed calls. Set per-parish limits from the measured workload and confirm
the total fits the funded allowance before enabling live processing.

## A clean feed with a reversible restart

Use **30 days** as the initial public history, plus upcoming events and
unresolved older matters. That window fits more monthly meetings. Rebuild
from original records. Keep older supporting material available as context.
A fresh 30-day feed and a 30-day evidence retention policy are different
decisions.

On December 17, a literal date filter on 308 stored documents returned 41
dated Dec. 4–17 and 92 dated Nov. 18–Dec. 17. Eighty lacked a stored date,
including 15 of 18 LPSC files and 18 of 22 Rapides files. Rapides returned
zero in either window. Only 210 documents had storage references. The
counts measure the weakness of filtering today's archive. They are not
estimates of next month's volume or spending.

1. **Inventory and restore.** Before any destructive step, take a protected
   backup of database and files, capture deployment and model versions,
   verify key availability and restore into an isolated environment with
   outbound actions disabled. Check counts, file digests and representative
   citations. Keep personal data out of test fixtures and logs. Preserve
   normal retention and deletion requirements in backups and restores.
2. **Keep resident and operational state.** Retain auth, subscriptions,
   verified and unsubscribed states, preferences, delivery deduplication,
   unsubscribe and management links, replies, correction history, evidence,
   spending balances and usage ledgers. Keep normal expiration rules.
   Preserve stable receipt and tracker slugs. Bookmarks on devices and old
   emails cannot be migrated by editing a database row. Keep direct legacy
   lookups for old IDs used by deliveries, replies and problem reports.
   Redirect only exact verified matches. Otherwise serve the dated archive
   with any correction and the current status if known.
3. **Build separately.** Use an isolated generation of derived content and
   its own indexes, work queues, tracker links, search and totals. Keep
   incoming tips, corrections and resident settings in one authoritative
   place. Keep production reads on the existing generation. Capture a start
   watermark and consume new and revised records during the rebuild. Deny
   all external delivery from the candidate. Do not copy real recipient
   lists into staging.
4. **Rediscover before filtering.** At cutover use a rolling 30 Chicago-day
   window including the switch day. Include records posted, revised or acted
   on during it, all known future notices and unresolved matters. Look back
   through at least the prior meeting cycle and follow referenced records
   until the active question makes sense. Seek original files where missing.
   Inspect undated items separately. Put older context in history without
   making it look like breaking news. Preserve disclosure of missing versions.
5. **Protect live traffic.** Mark replay, correction, historical context and
   live events explicitly. Both instant and weekly planners must exclude
   replay regardless of publication time. Shadow-test synthetic subscribers.
   Reconcile overlap against delivery history by event, including a real
   change arriving during the rebuild. Assign each eligible event to one
   sender. Do not send a catch-up blast. Test old email reply, unsubscribe,
   saved and shared links and verify corrections survive.
6. **Switch and observe.** Only after the pilot, all parish checks and a
   restore drill pass, prepare a reviewed, committed release and an explicit
   cutover decision. Catch up to the final watermark. Switch the active read
   generation consistently across feed, tracker, Ask, mail and cached pages.
   Keep a single live sender. Smoke-test the same links and synthetic alerts
   again. On a regression stop new sends and restore old reads with current
   consent, correction and delivery state intact. Never restore a stale
   subscriber snapshot over live changes.
7. **Retire later.** Keep the old generation read-only through at least a
   complete meeting cycle. Prove that no live link, pending reply, correction
   or audit dependency needs it. Separately review a deletion manifest and
   restore point before removing obsolete derived rows. A full production
   wipe would also remove evidence and residents' choices. This plan does
   not authorize that operation.

The pilot budget in the [design](pipeline-plan.md#pilot-fixtures-and-limits)
is a proposed experiment limit. Price the full backfill separately from a
manifest of unique changed items, OCR pages and measured model usage. Run
in resumable batches, report actual spend against the estimate and leave
live monitoring capacity available throughout.
