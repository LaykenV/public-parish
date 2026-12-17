# Private item review and cost controls

The item worker uses Gemini Decision for triage, Hydrogen for standard
extraction, Neon for high-impact extraction and Muse Ember 1.1 on OpenRouter
for review. It checks those four roles before it spends. The December 16
prompts, schemas, low extraction effort, high review effort and maximum of
three receipts per response match the document path.

The reader holds pages containing payment instructions. The receipt
workers also check the full stored text before slicing it for triage,
assembled excerpts, repair drafts and review requests. If they find
payment details, they stop before the provider call. A provider that
returns those details still incurs its charge. The worker discards the
answer and records a generic failure without the matched text. Keep all
such documents out of public examples.

## Run the comparison

The regular test suite uses a made-up council record, fake providers and a
fake development ledger. It needs no keys.

```sh
npx vitest run convex/pipeline/models.test.ts evals/v2-model*.test.ts
```

The following check also reads the three original PDFs used by
[scripts/replay-pilot.ts](../scripts/replay-pilot.ts). Put them in
`~/.cache/public-parish-v2/read/` under their original filenames. The
runner verifies all three SHA-256 digests and the five expected passages
before it starts either path. It never downloads a replacement.

```sh
RUN_V2_MODEL_COMPARISON=fixtures npx vitest run evals/v2-model.test.ts --maxWorkers=1
```

For a separately approved paid comparison, use a new run name. Only the
explicit dev tests spend. They read provider keys from the development
project's local environment file. The installed Convex CLI must be signed in
to the Public Parish development deployment.

```sh
RUN_V2_MODEL_COMPARISON=dev V2_MODEL_COMPARISON_ID=pilot-01 \
  npx vitest run evals/v2-model.test.ts --maxWorkers=1 -t 'active dev source allowance'
```

The document path reads up to 20 pages. The item path reads all 43 New
Orleans pages and the two LPSC packets, then sends only the five controls
and their context to the models. Both use the same providers and prompts.
The comparison holds receipts in local `convex-test` tables. It sends only
usage accounting to the existing development ledger. No deployment,
production write, public receipt, email or retrieval service is involved.

The runner checks the development guard and source balance. It reserves
each call against both the local budget and the dev source allowance
before dispatch. It keeps $0.50 of monitoring headroom in its dev balance
check. The existing dev API checks its own allowance again when it
reserves. Unlike the new worker transaction, that older API cannot
atomically enforce the extra headroom against other concurrent dev work.
The two paths share a $0.50 limit per PDF. Each path has a $2.50 limit and
the whole experiment has a $5 limit across all runs. A large maximum output
reservation can block an extraction even when its expected cost is lower.
A blocked action is unfinished work.

The private directory `~/.cache/public-parish-v2/models/` holds two files
per run. The exclusive `.jsonl` journal records each intent, dev usage log
ID, dispatch digest and settlement. A fresh run cannot overwrite it.
The `.json` report records the input digests, reader and model settings,
costs, token counts, outcomes, citations and flagged drafts. Only
aggregate costs and counts appear on the terminal.

Check both 5–0 adoptions on pages 32 and 34. Check the August subpoena
decision and 3–1 tally on page 6. The December agenda on page 2 lists
intervention and settlement separately. It establishes neither result.
The report's text matches are aids for inspection. Compare each claim,
status and quote with the original page before counting a correct result.
This small controlled comparison cannot estimate recall across a parish
or the full cost of reading every item.

On a stopped run, inspect the last journal events before starting another.
An `intent` without a reservation ID means the dev mutation might have
committed before the CLI lost its response. Check the dev usage log for
the recorded time, role and amount. A `reserved` or `sent` entry without
`settled` requires checking the dev ledger and provider usage. Keep the
whole reservation charged until the cost is known. The harness never
retries an ambiguous request. A local test report is separate from a
deployed generation's replay cache.

## Compare additional packets

The `extended` selection reads four new PDFs from the same private cache.
Use one of `bossier`, `plaquemines`, `gonzales` or `budget` for a single
PDF. Run the offline checks before the paid step. The first verifies the
files and exercises both paths with fake providers. The second checks
the prior journals. Neither reads development credentials.

```sh
RUN_V2_MODEL_COMPARISON=fixtures V2_MODEL_BATCH=extended \
  npx vitest run evals/v2-model.test.ts --maxWorkers=1
RUN_V2_MODEL_COMPARISON=preflight V2_MODEL_BATCH=extended \
  npx vitest run evals/v2-model.test.ts --maxWorkers=1 -t 'unprocessed comparison batch'
```

| PDF                            | Controls                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Bossier City minutes 825       | Keep ordinance 158 and its 6–0 vote separate from ordinance 160 and its 5–1 vote.                          |
| Plaquemines Parish minutes 702 | Check the shared withdrawal heading for 9a1, ordinance 26-193 and resolution 26-353.                       |
| Gonzales agenda                | Keep the staff recommendations for items 17 and 18 separate. Neither proves a council vote.                |
| Lafayette budget               | Check the radio fund, failed $90,000 camp amendment and $100,000 traffic calming row on pages 493 and 497. |

The candidate reads the archived `.pdf.ocr.json` sidecars for Gonzales
and Lafayette. It checks the PDF digest, transcript digest, individual
pages, and reader version before dispatch. The original 20-page reader
needs external OCR for Gonzales. The experiment records
`held_ocr_required` instead of retrieving a substitute or billing for
blank text.

A paid run acquires a single local lock and rechecks earlier settlements,
costs by path and PDF, and unresolved attempts. The preflight rejects
a repeated PDF, even with a new run name. Keep all journals together. A
crash can leave `.active` behind. Check for a running process, unresolved
charges and any unfinished journal before clearing a stale lock. Removing
the lock cannot override the settlement checks.

```sh
RUN_V2_MODEL_COMPARISON=dev V2_MODEL_BATCH=extended V2_MODEL_COMPARISON_ID=extended-01 \
  npx vitest run evals/v2-model.test.ts --maxWorkers=1 -t 'active dev source allowance'
```

## Measure the three blocked PSC requests separately

The first comparison exhausted the available reservation room for each
PSC extraction after triage. It stored the chosen Neon route and cost
records, but no reusable decision replies. This separate test forces only
those three recorded high-heat routes. It skips the document path and
triage. It rejects changed evidence, a different prompt or role, a
previously served extraction or another run against the same PDF. It
keeps all earlier charges against the original limits.

The test sends a real 8,000-token maximum to Neon and reserves at that
maximum. The review settings and the deployed worker's 24,000-token
maximum stay unchanged. Report this as a second experiment. Keep the
original blocked results when comparing the two paths.

```sh
RUN_V2_MODEL_PSC=preflight V2_MODEL_FIRST_RUN=pilot-01 \
  npx vitest run evals/v2-model-psc.test.ts -t 'original three blocked'
RUN_V2_MODEL_COMPARISON=dev RUN_V2_MODEL_PSC=dev V2_MODEL_FIRST_RUN=pilot-01 \
  V2_MODEL_COMPARISON_ID=psc-02 npx vitest run evals/v2-model-psc.test.ts -t 'three forced PSC'
```

## December 17 comparison results

The development ledger estimates costs in US dollars. The first
comparison covered five actions in three PDFs. Its two paths ran
independently.
The PSC follow-up changed the output limit and skipped triage.

| Run and path            | Calls | Reviews | Input tokens | Output tokens |   Charged | Controlled results                                                                  |
| ----------------------- | ----: | ------: | -----------: | ------------: | --------: | ----------------------------------------------------------------------------------- |
| Pilot, whole document   |    15 |       9 |      119,161 |        66,054 | $0.271754 | Three PSC actions verified. The first 20 pages omit both New Orleans votes.         |
| Pilot, individual items |     9 |       2 |       21,803 |        17,348 | $0.052287 | Both New Orleans adoptions verified. Three PSC extractions blocked before dispatch. |
| Separate PSC follow-up  |     6 |       3 |       24,316 |        26,844 | $0.159634 | All three verified and reproduced offline from recorded replies.                    |

Together these runs charged $0.483675. The two pilot paths used
different amounts of source text, and the follow-up used a different
limit. Do not use this sample to budget a whole parish. The December 16
agenda proves only what the commission proposed. Check for later minutes
before reporting an outcome or giving a future meeting reminder.

The recorded 3–1 subpoena vote passed its independent review. A second
check found one unsupported bullet. The reviewer cited a 31-character
heading for a participant list spread across two pages. The text and
citations do not say that 23 people attended, spoke or represented the
groups in the bullet. Counting lines would include wrapped entries.
The private preview keeps the vote and its proof, uses the exact opening
attendance header to expand surnames in the vote, and drops the third
bullet from both display and search. The untouched draft keeps the
original words and the omitted index for audit. An unsupported headline,
summary or money claim keeps the whole result out of the preview.

### Four additional packets

The second comparison covered ten controls from Bossier City,
Plaquemines Parish, Gonzales and Lafayette. The private replay reproduced
all original outcomes offline, including the six holds and one blocked
reservation.

| Path             | Calls | Reviews | Input tokens | Output tokens |   Charged | Controlled results                                                      |
| ---------------- | ----: | ------: | -----------: | ------------: | --------: | ----------------------------------------------------------------------- |
| Whole document   |    15 |       6 |      275,991 |        53,938 | $0.345740 | The baseline matched Bossier 158. Its scan fallback needed OCR.         |
| Individual items |    30 |       9 |      104,156 |        80,405 | $0.274343 | The review verified Bossier 160, Plaquemines 26-193 and Lafayette SA 1. |

Nine item drafts matched their subject and expected page. Matching those
two fields does not establish the result.

| Format                    | Held controls            | Evidence needed to release a corrected draft                                                                                                                                                                                                                                        |
| ------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Minutes                   | Bossier 158              | The reviewer returned no claim for the headline. Match the camera access ordinance to its motion and tally on pages 2–3. Require a new independent verdict with a passage supporting the headline.                                                                                  |
| Minutes                   | Plaquemines 9a1          | The clerk listed a withdrawal on page 1. The draft marked the matter completed. Keep the specific fee item beside its withdrawal header, represent withdrawal separately from adoption or completion and review the corrected status.                                               |
| Scanned agenda            | Gonzales 17 and 18       | Each draft used a shared hearing heading as the status citation. Check each application number against the original scan on page 2. Tie each proposal to the hearing by its own item text or a verified list boundary. The planning recommendations do not establish council votes. |
| Budget amendment schedule | Lafayette 1 GA and 52 GA | Both drafts inferred individual approvals from a budget adoption heading. Check each amendment against its row on page 493 or 497 and the corresponding recorded vote. Remove or independently substantiate the rejected second video claim on 1 GA.                                |

The operator must review any corrected draft against the original
evidence. A successful offline replay reproduces the recorded holds.

The three experiments together recorded $1.103758 in estimated charges,
including the earlier pilot and the separate PSC trial. This is the
amount for the selected controls and baseline calls only.

### Separate Plaquemines follow-up

The 13 settled calls on this PDF cost $0.186883 across both paths.
Resolution 26-353 incurred only a $0.000176 decision. Its $0.432492 Neon
reservation failed the shared $0.50 packet limit before any extraction
request left the harness. Sending the same prompt with an 8,000-token
maximum instead of 24,000 requires a $0.192492 reservation. That leaves
$0.120625 even if Neon uses the full amount. Each independent review
still needs its own reservation at the usual 16,000-token limit.

The offline check reopens the exact PDF and compares the original model
identity, decision request, stored answer, high-impact route and both
paths' charges. The paid step uses only that decision and allows a single
new extraction of 26-353. It never sends the decision or a repair. An
existing follow-up blocks a second one. The deployed bound remains 24,000.

```sh
RUN_V2_MODEL_PLAQ=preflight V2_MODEL_FIRST_RUN=extended-01 \
  npx vitest run evals/v2-model-plaq.test.ts -t 'cap stop offline'
RUN_V2_MODEL_COMPARISON=dev RUN_V2_MODEL_PLAQ=dev V2_MODEL_FIRST_RUN=extended-01 \
  V2_MODEL_COMPARISON_ID=plaq-02 npx vitest run evals/v2-model-plaq.test.ts -t 'approved Plaquemines follow-up'
```

The December 17 follow-up used one Neon call, 5,848 input tokens and
3,582 output tokens. It cost $0.071274. The third quotation ran to 735
characters, past the 600-character maximum. Video beat 3 relied on it.
The single-extraction experiment stopped the $0.209733 repair request
before dispatch. The packet still had $0.241843 available. The generic
worker allowance message covers both kinds of stop. The journal records
the specific reason as `single_extraction_limit`.

A separate experiment allowed just the unsent repair and one independent
review. Before dispatch the harness reproduced both original responses,
checked the 735-character quote against the 600-character limit, verified
the exact error list and counted $0.258157 already spent on the packet
across both paths. Reserving $0.209733 left $0.032110. The repair kept
the 8,000-token limit and the reviewer kept 16,000. A completed repair
blocks another attempt. These are the commands used for this separate
experiment. They cannot repeat a completed request.

```sh
RUN_V2_MODEL_PLAQ=repair-preflight V2_MODEL_REPAIR_FROM=plaq-02 \
  npx vitest run evals/v2-model-plaq.test.ts -t 'repair was never sent'
RUN_V2_MODEL_COMPARISON=dev RUN_V2_MODEL_PLAQ=repair-dev V2_MODEL_REPAIR_FROM=plaq-02 \
  V2_MODEL_COMPARISON_ID=plaq-03 npx vitest run evals/v2-model-plaq.test.ts -t 'one approved Plaquemines repair'
```

The repair cost $0.051039 and the review cost $0.002605. The new
quotation used 585 characters and cited the approval on page 28.
The reviewer's returned statement spans did not match the summary and
the second video beat. The draft stayed held. Releasing it requires an
independent review that covers the exact corrected wording. The first
decision and extraction incurred no repeat charge.

All five comparisons recorded $1.228676 in estimated charges, $0.617494
on whole documents and $0.611182 on individual items. These are measured
samples. They exclude unread material and the cost of correcting holds.

## Rehearse a recorded comparison locally

New reports have format `local-model-comparison/2`. The file digest in
the journal covers the whole report. The `observations` array records
each PDF and its two paths. Each candidate has its item fingerprint,
request identity, disposition and complete private receipts. The
`recordings` array follows `calls` in order and contains the structured
provider replies, including the reviewer's individual claims. It omits
API keys, HTTP headers and raw provider errors. The original `pilot-01`
report predates this format. Its notes cannot reproduce a full review.

Rehearsal rereads the original bytes and pinned OCR. It runs both
validators and the review decisions in memory with recorded responses.
Only the fresh random prompt fences may differ. A changed request,
evidence fingerprint, answer, disposition or spend fails the check.
No replay contacts a provider or writes to a deployment.

```sh
RUN_V2_MODEL_COMPARISON=replay V2_MODEL_COMPARISON_ID=extended-01 \
  npx vitest run evals/v2-model.test.ts -t 'prior complete report'
RUN_V2_MODEL_PSC=replay V2_MODEL_COMPARISON_ID=psc-02 \
  npx vitest run evals/v2-model-psc.test.ts -t 'recorded PSC follow-up'
RUN_V2_MODEL_PLAQ=replay V2_MODEL_COMPARISON_ID=plaq-02 \
  npx vitest run evals/v2-model-plaq.test.ts -t 'recorded Plaquemines follow-up'
RUN_V2_MODEL_PLAQ=repair-replay V2_MODEL_COMPARISON_ID=plaq-03 \
  npx vitest run evals/v2-model-plaq.test.ts -t 'replays the Plaquemines repair'
RUN_V2_MODEL_PROJECTION=captures \
  npx vitest run evals/v2-model-projection.test.ts
RUN_V2_MODEL_EXTENDED_JOURNEY=captures \
  npx vitest run evals/v2-model-extended-journey.test.ts
```

The extended rehearsal uses the four staged originals, 535 pages in all.
It reads 93 pages from the two pinned OCR archives. It verifies the
item text, model identity, receipt, reviewer and history projection for
each of ten controls. Only Bossier 160 (5–1), Plaquemines 26-193 (7–0)
and the failed Lafayette SA 1 reach private detail. The seven other
drafts stay out of preview, search and history. The budget has no
meeting date in the saved listing and stays in the unresolved selection.
The rehearsal leaves other items queued. It cannot establish full
coverage of those four sources or the cost to finish them.

## Price a saved manifest

Run this after the comparison journals close. This worksheet reads the
private listings and reader snapshots on disk. It never starts a worker,
contacts a provider or opens an allowance.

```sh
npx jiti evals/v2-model-forecast.ts \
  --dir "$HOME/.cache/public-parish-v2/manifest/2026-12-17" --sources
```

The worksheet checks the active listing keys and labels, original bytes,
page text and item boundaries. It assigns no price to a partial packet,
including its readable items. Missing and renamed listings appear separately.
Each parish and the state have their own totals. Omit `--sources` to
hide the per-source rows. If a reader is still updating the inventory,
`--exclude-stale` counts snapshots with mismatched totals separately
and omits them from the price scenarios. Rerun without this switch once
the reader finishes. Pass `--previous` with an earlier manifest
directory to measure changes. A prior file proves only that the reader saw
it. A worker still needs a matching, validated provider reply to save a call.

Each scenario multiplies the count of distinct ready requests by mean
charges from settled item calls. The output uses millionths of a US dollar.
One scenario covers triage alone. The others add a single extraction and
one review. The 8,000-token trials stay separate from the ordinary Neon route. A missing rate stays
null. The worksheet counts held items, unread files, incomplete listings,
OCR pages and old snapshot names separately. It cannot price their recovery,
additional reviews, repairs or provider failures. Refresh old snapshots
before choosing a budget.

The seven-day and 30-day sections include only known posting or revision
dates through the as-of day. They exclude inferred dates and scheduled
meetings without a known post. They measure the observed sample. A
monthly funding decision still needs continuous monitoring and actual
charges, including failures and OCR.

## Set a private worker budget

The commands below require the v2 functions on the selected development
deployment. They are separate from the local comparison above. Every new
generation starts with paid work off. Use a named private generation
created by `pipeline/queue:start`. These examples assume `council-pilot`
already exists.

```sh
npx convex run --deployment dev pipeline/modelLedger:authorize \
  '{"generation":"council-pilot","enabled":true}'
npx convex run --deployment dev pipeline/queue:setState \
  '{"generation":"council-pilot","state":"running","allowPaid":true}'
npx convex run --deployment dev pipeline/worker:step \
  '{"generation":"council-pilot"}'
npx convex run --deployment dev pipeline/modelLedger:status \
  '{"generation":"council-pilot","state":"uncertain","limit":10}'
```

The pilot defaults to $5 total, $5 per jurisdiction, $0.50 per source URL
and $0.50 retained for routine monitoring. It expires after one day.
The global spending guard and an active `sources` allowance are also
required. A private budget never funds or enables that allowance. Setting
a new cap preserves all previous charges. A manual step runs one job.
Automatic workers also need the generation's automatic setting and
`PIPELINE_SHADOW_ENABLED=true`.

For a larger backfill, start with the pilot limits on a generation whose
mode is `backfill`. Price the remaining unique items and reviews against
actual pilot usage. Check available monitoring funds, unresolved provider
charges and flagged drafts before each increase. Supply all four limits
in whole microdollars and an expiration in Unix milliseconds. This example
raises an existing backfill generation's cumulative limit to $10, with
$1 per packet, $2 per jurisdiction and $2 retained for monitoring.

```sh
expires=$(node -p 'Date.now() + 86400000')
npx convex run --deployment dev pipeline/modelLedger:authorize \
  "{\"generation\":\"backfill-batch-01\",\"enabled\":true,\"mode\":\"backfill\",\"totalMicros\":10000000,\"packetMicros\":1000000,\"parishMicros\":2000000,\"liveReserveMicros\":2000000,\"expiresAt\":$expires}"
```

The existing maximum is $100 for up to 90 days. Each reservation checks
the source balance, monitoring headroom, generation, jurisdiction, URL
and current worker lease in one transaction. It also checks the archived
version, sealed reading, source item, primary span and evidence digest. It records the attempt before
the provider receives anything. Settlement records the charge once in
all ledgers, even when the worker has lost its lease. Pausing the
generation prevents the next reservation. A request already sent can
still cost money.

## Inspect and resume a hold

Use `pipeline/modelLedger:status` with the generation and one of
`in_flight`, `cached`, `retry`, `blocked`, `held`, `uncertain` or
`released`. Pass the returned `cursor` to read another page while
`more` is true. The response omits claim tokens and model output. Stage
totals include reserved amounts until settlement. A job counts once per
reused call. The budget, stage and jurisdiction totals are different
views of the same charges. Do not add them together.

1. Pause the generation with `pipeline/queue:setState` and
   `state: "paused"` if a provider, allowance or configuration is in doubt.
   The worker timeout is 75 seconds. `pipeline/modelLedger:holdExpired`
   can mark an abandoned attempt `uncertain` after another 30 seconds.
   The scheduled sweep runs every ten minutes.
2. Check the provider invoice or incident. A rejected transient request
   with a confirmed zero charge can retry at most three attempts per
   stage. Timeouts and missing usage retain the full reservation. An
   identical call cannot start in another generation while its charge
   is open.
3. For an uncertain charge, call `pipeline/modelLedger:resolve` with
   `attemptId`, an invoice or incident `reference`, `confirmedMicros`
   and a `decision`. Use `use_reply` only when the provider returned a
   valid saved response under the working lease. Use `retry` to permit a
   new paid attempt. For a known charge on a blocked or held attempt,
   omit `confirmedMicros`. Resolution records one adjustment and never
   starts another job.
4. Resume the generation with the required paid setting. Call
   `pipeline/queue:retry` with `generation` and the blocked `jobId`.
   The worker reuses earlier successful stages. An editorial hold, an
   unclear citation or an empty extraction needs evidence review. A
   billing resolution cannot approve a draft.

## Replay existing replies

Pause or seal the source generation. Create a separate generation in
`replay` mode, stage the same original files with `pipeline/archive:stage`
and bind the source once before stepping the worker.

```sh
npx convex run --deployment dev pipeline/modelLedger:bindReplay \
  '{"generation":"council-replay","sourceGeneration":"council-pilot"}'
```

The binding freezes the settlement cutoff. Later responses stay out of
the replay. The worker checks the source URL, title, date, record kind,
primary text, context, page markers, reader, prompt, model, request and
response fingerprints. A metadata-only rewrite can reuse a reply with
identical evidence. A page move or text change cannot. Every cached reply
passes its schema and deterministic citation checks again. Missing or
changed replies remain blocked. Replay cannot authorize paid calls.
