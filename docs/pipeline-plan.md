# Follow a public decision from notice to outcome

[V2 launch and restart](v2-launch.md) · [Production audit](pipeline-audit-2026-12-17.md) ·
[20 actions](pipeline-pilot-2026-12-17.md) ·
[Existing pipeline](pipeline-and-expansion.md)

A parent follows a school boundary change. On Monday the board moves the
hearing. The original link now shows the new date and the notice that changed
it. After the meeting, the link says which record we are checking. When the
board publishes its vote, that same link shows the result. The parent can open
the cited page and see the vote. If the board later corrects the minutes, the
parent can see what changed.

Build this experience on the live receipts and trackers. Keep the current URLs,
subscription choices, Convex database, adapters, independent review,
deterministic checks and spending controls. Add the following pieces in small
releases. Keep mobile and parish expansion moving. Each new source should name
the decisions it can establish and where outcomes appear.

## What the reviews changed

Gemini Neon challenged whether linking could help if a reader never reached the
vote. That moved page coverage, version checks and retry accounting ahead of
automatic linking. Opus pointed out that a single docket can contain unrelated
actions, and that expanding alerts would change what people signed up for. That
led to separate questions, explicit consent and a smaller pilot with limits on
review time.

## Where to start

Limit the first pilot to **New Orleans City Council and the LPSC**. The
[20-action check](pipeline-pilot-2026-12-17.md) found two adopted New Orleans
items beyond the page limit. LPSC tests the opposite problem. The reader reached
the text but the system missed the connection. Use Bossier and Plaquemines as
held examples for replay. Do not add live connectors for them as part of this
pilot.

In the first week, spend the first work session saving the fixtures below with a
manifest and expected answers. Use the second for the expired-date display and
the third to inventory the 43-page New Orleans minutes without calling a model.
Review the first differences before building tables for later stages. The data
model below describes where the pieces fit. Build only the rows each release
reads.

## First change to put in front of residents

Stop saying “Vote coming” once the listed day has passed. On every surface, use
“Was scheduled for Dec. 16” until we have evidence of a different date or
outcome. If no outcome is linked, say “We have the agenda. We haven't verified
the result.” Include the original record and a correction link. Only claim an
active search if a real check ran. Preserve the historical headline, publication
date, quote and slug. Label historical imports as such.

Start with a shared display function for the receipt, feed, tracker, share card,
Ask context and email. Pass the same Chicago day to each. Refresh at local
midnight and when a phone wakes. Handle date-only events through the end of
their day. Keep unknown dates unknown. Suppress stale calls to action in new
drafts. Test held mail on synthetic data. Do not edit or resend already queued
messages during migration. Never turn elapsed time into a vote. This small
change can ship independently of the rest.

Also stop presenting mixed tracker totals as facts in Ask and share cards. Keep
cited amounts on the original receipts. Give each change its own tests and
review.

## What we store

One dated receipt tells readers what a record establishes. A tracker groups a
broader subject, such as electricity bills. Between those, keep a history of the
specific question being followed. A docket can contain several questions. A
question can cross agencies. Keep this history behind the existing product. No
separate public decision feed or revival of retired modules.

| Record                      | Identity and evidence                                                                                                                                                      | Read path                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Body and listing            | Stable body ID, jurisdiction, aliases, record kind, adapter, allowed hosts, expected schedule, revision policy, result source, last attempted and last complete check      | Body and record kind. Keep gaps per listing even when another listing works.                                             |
| Document version            | Listing, official record ID or normalized URL, observed time, official posting time if known, raw digest, previous version, stored file when available                     | By source and record key, then observed time. A URL can have many versions.                                              |
| Reading and item            | Version, reader version, page or section, offsets, text digest, item label, quoted evidence, page coverage and disposition                                                 | By version and ordered range. A better parse of the same bytes is a new reading.                                         |
| Matter                      | Stable internal ID and plain question. An evidence link records the issuing body, identifier scheme, year where needed, normalized value, role, citation and review state. | By body, scheme and value. Allow multiple matters for one identifier and multiple identifiers per matter.                |
| Event and evidence          | Matter, acting body, action or motion, date or interval, stage, disposition, effective date, receipt links, citations and any corrected or superseded event                | By matter and occurrence time. Multiple documents can substantiate the same event. One receipt can describe two motions. |
| Places, parties and amounts | Separate cited links for site, service area, payer, recipient, authority, amount type, period, currency, scope, estimate or ceiling and replacement relationship           | By affected place, entity or obligation. Keep the issuing jurisdiction separately.                                       |
| Follow-up and work          | Target item or matter, expected record, due time, last check, next attempt, claim token, stage, error class and cost                                                       | By state and due time. Show overdue and blocked work in Studio.                                                          |
| Public view and delivery    | Latest verified change per question, open dates, supporting receipt IDs and view version. One delivery intent per subscriber, event, channel and material revision.        | By receipt, matter, tracker and place. Index pending sends independently of feed rank.                                   |

Use small indexed join rows for relationships. Keep pages and original files out
of hot feed rows. Use paginated background work and bounded transactions.
Version parsers and prompts. Write a candidate, its evidence and the work to
check it together. Accept a result only from the worker that still owns the
claim. A repeat run with identical inputs reuses its result. Keep generated
candidates private until verified.

## From a listing to a verified change

### 1. Find new and revised records

Maintain a checklist per body. For LPSC, list agendas, supplements, docket
filings, orders, recordings and approved minutes separately. A filing proves
what a party requested. A signed order establishes its terms. Minutes can
establish a recorded vote. Recordings are leads in the first release. Before
using one as evidence require an archived official copy, time range, motion,
tally and human verification. Transcripts alone are insufficient.

Follow listing pages with a saved cursor and overlap. Save discovered URLs
before applying work limits. Rotate fairly across bodies. Reserve capacity for
notices and overdue outcomes before historical imports. Record why a candidate
was skipped, delayed or rejected. Detect an empty listing after a layout change.
Test Lafayette future dates against actual posted files.

Recheck mutable entries around meetings. Prefer conditional requests with
occasional full comparisons. Hash full bytes before parsing. Retain each version
and detect differences at the item level. Consolidate mirrors without losing
their origins. A changed footer alone needs no resident update. Use body,
meeting ID, session and record kind to recognize a renamed revision. Where IDs
are absent, treat a shared meeting date as a lead because a body can meet twice.
Keep supplements distinct. Compare normalized text after removing only known
boilerplate. Retain original dates, signs, columns and votes. Compare page
images when text is unreliable. Use identifiers and matching passages to
recognize a renumbered item. Hold ambiguous matches apart. Even unchanged claims
need a valid locator when pagination changes.

Keep the original allowed-host, redirect, file-size and spending protections.
For legacy files without original bytes record the gap and fetch a current
version separately. Never claim the two versions were identical.

### 2. Account for the entire packet

Use direct text first. Build a page inventory from the full file. Read in
bounded windows with overlap at split motions and tables. Route low-text pages
and scans to OCR within budget. Track missing attachments, unreadable pages,
page counts, repeated headers and unresolved boundaries. For HTML, store a dated
snapshot and stable section locator. Unknown page count means incomplete until
checked.

Identify each item before deciding whether to write about it. Prefer printed
item labels and structured rows. A model can propose boundaries where needed.
Carry headings and table columns into review with their original locations. Each
item gets a disposition such as verified, duplicate evidence, archived with
reason, held for review or blocked on missing text. A packet with 30 items may
take ten batches of three. Leave unfinished batches in the queue. No model can
silently declare an unread page routine.

Route by item. Always consider changed dates, outcomes for followed items,
hearings, withdrawals, corrections and deadlines, including those with no dollar
figure. Sample archived items for false negatives. Reuse quote, money, date and
statement checks and a separate provider for review. Verify each claim against
its own version and locator. A supported summary does not validate a proposed
project link or an inferred parish.

### 3. Connect records without collapsing different actions

Extract identifiers from cited spans, preserve the raw spelling and validate
against the stored reading. Scope them to the issuer and scheme. Distinguish an
item's own identifier from a citation to a prior case. A verified primary docket
can group records under a proceeding. It cannot merge votes. Link an item to an
existing question only with evidence of the same subject, action and authority.
Check explicitly for amendments, resubmissions and appeals.

Where no identifier exists, a matching address, parcel, board, meeting sequence
or named project can suggest a link. Require a checked cross-reference or manual
confirmation for ambiguous matches. Keep both visible while unsure. Never join
on a dollar figure, vendor name or language similarity alone. Store reviewer,
reason and evidence for merges and splits. Recompute every affected view when a
link is withdrawn. Keep an audit trail and redirects.

For U-37882, start with the three receipts in the audit. Establish the project
relationship from a stored, reviewed filing. Show counsel, subpoena,
intervention and settlement as separate actions. Keep U-37425 separate under the
same project. A Richland plant and a Pointe Coupee plant can both appear locally
with individual citations. Do not infer a bill change from a plant approval.

### 4. Resolve what happened and what remains open

| Evidence                                                    | Public treatment                                                             | Work it creates                                                                             |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Dated notice                                                | Scheduled, with exact action and participation details when cited            | Recheck for changes and seek the result after the meeting                                   |
| Deferral, cancellation or withdrawal                        | Retire the old date. Show the replacement only if stated.                    | Cancel superseded reminders. For an undated deferral check future agendas.                  |
| Day passed without a verified outcome                       | Last known action, record still needed and last actual check                 | Look for actions, minutes or orders. Distinguish an unavailable record from a failed check. |
| Verified vote                                               | Outcome and tally only to the extent documented                              | Seek any separate written terms or later action                                             |
| Later order, appeal, award, contract, payment or completion | Separate dated events with their own evidence                                | Keep outstanding questions open independently                                               |
| Conflicting accounts or correction                          | Show the last uncontested facts and identify the dispute. Keep both records. | Hold disputed claims, escalate and rebuild dependent views after review                     |

Order events by documented occurrence and explicit supersession. Store the
meeting day, publication day, effective date, first observation and verification
time separately. A late import cannot undo a vote. Only a supported change can
reopen a resolved question. Hide stale tracker dates even if the original
receipt remains accessible.

For the pilot, check at the end of the meeting day, the next day, then on days
3, 7 and weekly through the next scheduled meeting. Batch by listing and adjust
to each body's posting pattern. After two meeting cycles escalate to the owner
and keep a lower-frequency watch. A quiet tracker cannot retire an open
follow-up. Show “checked, no result found” only after a successful check of the
named source. Invite an official link. Never publish a tip automatically.

### 5. Answer the same way everywhere

- Open any old receipt at the latest verified change, with the original dated
  receipt intact below it. Let a resident see why it belongs here, read the
  evidence, follow the question and report an error.
- Build the feed from separate indexed candidate lists for imminent actions,
  local changes, followed outcomes and broad significance before ranking.
  Collapse copies of an event. Preserve new dates, separate votes, payments and
  corrections. Show affected places without counting a state agency as local
  coverage.
- Search exact official identifiers before text, including in Ask. Return
  verified event history and the supporting passages. For background or archived
  records retain the existing evidence boundaries. Drop an unsupported sentence
  or say what evidence is missing. Never substitute an unrelated citation. Keep
  web, email replies and mobile on the same version.
- Show company investment, tax relief, approved limits, actual payments and bill
  effects separately. Aggregate only comparable obligations with a known scope
  and period. Replace amended amounts, keep independent equal payments and
  retain reversals. Never add a contract ceiling to its invoices. Show the
  calculation and citations or omit the total.
- Offer explicit updates for changed dates, outcomes and corrections on a
  followed question regardless of general heat. Keep current preferences until a
  resident opts in. Give each matter its own follow and unsubscribe control.
  Offer one combined daily message by default for new matter follows with an
  explicit instant choice. Do not change parish or tracker consent. Distinguish
  late confirmation from historic imports. An agenda and a vote are distinct
  events. A second copy of the vote adds proof without another alert. Recheck
  consent, dates and supersession at send time. Group matching follows into one
  delivery. Never resend on replay.

## Pilot fixtures and limits

Freeze the comparison before implementation. Record the baseline Git SHA (start
with `6fc3978`), deployed SHA if known, official URLs, fetch times, byte
digests, stored readings, parser and model versions, prompts, reviewer outputs,
expected citations and the simulated Chicago clock. Label fresh downloads and
unavailable historical inputs. Never substitute today's document for a missing
prior version. Use minimal public excerpts or synthetic data in repository
tests. Run deterministic tests in `npm run verify`. Keep any paid experiment
separate and log variance across runs.

| Fixture             | Pass condition                                                                                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NOLA-54 and NOLA-58 | All 43 pages accounted for. Recover both December 1 adoptions, pp. 32 and 34, 5–0 each. Keep both existing verified items. The summary cannot generate duplicate events.                                                                              |
| PSC-37882           | Three existing receipt URLs resolve to the proceeding. Exhibit 7, exhibit 8, the subpoena and counsel stay distinct. No settlement tally from the agenda. U-37425 remains separate.                                                                   |
| PLAQ-702            | Replay agenda, then minutes. Show 26-193 adopted, 26-353 adopted and 9a1 withdrawn. Keep the port district meeting 703 separate.                                                                                                                      |
| BOS-158 and BOS-160 | Preserve both findings, 6–0 and 5–1, source locators and original links. Find each through its parish and subject.                                                                                                                                    |
| LOCAL-DATE          | Synthetic board with no ID. Insert a new item above a hearing, defer the hearing, submit corrected minutes and import the old agenda last. One new date, old reminder canceled, correction visible. No join to a different board with the same topic. |
| MONEY               | Two separate $5M awards stay distinct. One award revised to $4.98M replaces its earlier ceiling. Payments and rejected requests stay out of award totals.                                                                                             |
| RECOVERY            | Change only page 21, repeat a metadata-only change, time out a paid attempt and let a stale worker return. Only the substantive change reaches review again. No duplicate public event or delivery.                                                   |

Proposed pilot limits for a part-time owner, subject to revision after replay.
Start with zero incremental paid calls. For a later live comparison propose a
$5 total model budget within the existing allowance and at most $0.50 per
packet. Stop at either limit or any unbudgeted retrieval cost. Track partial
work explicitly. Budget three owner hours per week for review. If the queue
exceeds that, pause expansion, group repetitive failures and simplify the
review. Inspect any item taking over 20 minutes. If the fraction flagged
increases against the same frozen items, classify every additional hold before
widening. Never relax evidence checks to hit a target.

## Build and release in small steps

Integrate into the redesigned main branch with the current email templates.
The first two bodies run privately. Expand private testing one body at a
time, then apply the [13-parish launch checks](v2-launch.md#pass-criteria-before-public-launch)
before making the new generation public. Keep current production monitoring
and verified source improvements running separately.

| Order | Scoped change                                                                                                                   | Evidence required before moving on                                                                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Capture baseline, add fixed examples and fix expired wording. Remove unsupported tracker totals from downstream use separately. | Reproduce the audit cases. Check yesterday, today, tomorrow, missing date and late import across surfaces.                                                                |
| 2     | Add private work accounting and bounded recovery around existing jobs.                                                          | Interrupt extraction, exhaust allowance, fail review, then replay twice. No duplicate publication, repeated settlement of a charge or unreviewed claim.                   |
| 3     | Replay stored packets offline. Add version checks, item inventory and source-specific outcomes in a private pilot.              | Account for every page and expected item in selected fixtures. Show the first missed stage, including absent sources. Compare cost and staff time.                        |
| 4     | Build cited matter links, event history and follow-ups in parallel with the existing output.                                    | Review all proposed merges, splits, status changes and unresolved items. No false joins or unsupported transitions in the pilot. Demonstrate both docket and local cases. |
| 5     | Test the private read view one body at a time. Validate old links in batches.                                                   | Original links and citations resolve. Phone checks pass. New results stay visible after reordering imports. No production emails from backfill.                           |
| 6     | Compare planned notifications in a no-send run. Release opt-in delivery separately.                                             | Exactly one intended alert per material event across overlapping follows. No stale, duplicate, unverified, historical or unsubscribed sends.                              |

For failures, use timeouts, bounded exponential backoff with jitter and a sweep
of expired claims. Pause on invalid model, authentication or budget errors. Keep
flagged drafts out of automatic retries. Escalate repeated failures and the age
of the oldest blocked task in Studio. Track model, OCR, storage, retrieval and
manual review separately. Reserve spend before each call, settle once and
reconcile uncertain outcomes before retrying. Account per external attempt even
when the worker loses its claim. Cache by item fingerprint, full evidence
digest, reader and prompt versions, resolved provider, wire model and settings.
Validate locators again on reuse. A database transaction cannot undo a provider
call. Record intent before calling, use provider idempotency where supported and
hold the maximum reservation for uncertain spend. Do not automatically repeat
ambiguous charges or sends. Reconcile against provider evidence or require
manual resolution. Use a stable delivery key across retries.

Start in a separate replay namespace with no email, production writes or live
model calls. Use recorded inputs and fake providers first. Write the new view
separately by receipt ID. Keep a shared corrections log that both read paths
honor. Require a reviewed, committed change for any production backfill.
Exercise the off switch on a test deployment first. Keep old reads available
behind independent switches for each source, read view and alert path. Preserve
receipt IDs, slugs, subscriptions and publication times. Backfills never enqueue
delivery. On a wrong merge, unsupported claim, runaway cost or duplicate intent,
disable the affected path, cancel pending sends, return to prior reads and
reconcile corrections before retry. Keep verified corrections visible even
during rollback. Log aggregate delivery counts only. Keep subscriber identifiers
and addresses out of fixtures, logs and public views.

## How to decide whether this works

Run the same records through both versions in time order, then out of order and
twice. Compare the resulting verified facts, active dates and links independent
of internal row IDs. Test reminders and delivery separately in observation order
with a simulated clock. Each alert must have been justified by the evidence
available when it was planned and when it was sent. Hold the December sample
fixed for regression tests. Reserve a fresh independently selected set for the
January 11 phone review. Include a small board with no identifiers, a deferred
hearing, a withdrawal, two motions in one docket, an amended packet and an item
beyond page 20.

Report raw counts and unknowns alongside rates. Split by body and by historical
versus live records. For each expected item record the official link, first
known posting, deadline, first check, verification, visible change, correct
place, phone path and whether an alert would have helped.

1. How many known items did we discover, fully read, correctly verify, surface
   in the expected place and follow through? Keep uncovered bodies in the
   overall count and give monitored bodies their own subtotal.
2. Of actions posted while monitored, how many appeared before the deadline?
   Measure time from posting to discovery and from discovery to publication.
   Keep unknown posting times out of delay estimates.
3. Of outcomes publicly available, how many original links show the right
   result? Count false joins, split histories, obsolete dates and missed
   corrections independently. Check all candidate joins during the pilot.
4. Compare intended, missing, duplicate and stale alerts using synthetic
   followers. Record cost and manual minutes per additional correct outcome.

Expand the private pilot only if it improves documented misses, preserves every correct
baseline result and passes the safety checks above. A small sample cannot
establish statewide accuracy. Expand one adapter at a time and repeat the check
with fresh cases. Review evidence on January 11 and March 8. Use those dates to
decide whether to extend the pilot.
