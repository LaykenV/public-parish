# Private item models, triage and cost controls

The item worker ([models.ts](../convex/pipeline/models.ts)) uses the same four
roles, prompts, schemas, low extraction effort, high review effort and
3-receipt cap per response as production:

- **Triage:** `google/gemini-decision-1` (direct Gemini API, GCP credits)
- **Standard extraction:** `google/gemini-4-hydrogen` (`low`, direct Gemini)
- **High-heat extraction:** `google/gemini-4-neon` (`low`, direct Gemini)
- **Independent review:** `meta/muse-ember-1.1` (`high`, OpenRouter;
  `MUSE_OPENROUTER_MODEL` may point to `:free` during promo)

Before any provider call, [segmentsSensitive.ts](../convex/pipeline/segmentsSensitive.ts)
scans the full stored text and assembled excerpts for bank/routing/remittance
payment details and holds matches before dispatch (discarding any response that
leaks them without logging the matched text).

## Tightened cost and routing gates

1. **Backfill scope (`$0` archive-only defaults):**
   [policy.ts](../convex/pipeline/policy.ts) defaults to a 30-day window
   (`backfillWindowDays`, 1–90). Only `upcoming`, `current` and `unresolved`
   documents enter paid triage/extraction by default; `undated` and older
   `context` archives default to `archive_only` ($0) unless opted in via
   `includeUndatedPaid` / `includeContextPaid`.
2. **`$0` deterministic procedural boilerplate filter:**
   `isProceduralBoilerplate()` matches the entire cleaned item (≤260 chars)
   against a narrow allowlist of pure meeting housekeeping lines (call to order,
   invocation/prayer, pledge, roll call/quorum, agenda/minutes approval,
   adjournment, plus strictly procedural motion suffixes). Anything with extra
   substantive text goes to triage.
3. **Triage thresholds** ([triageGate.ts](../convex/receipts/triageGate.ts)):
   - Move an `archive_only` choice to `standard` when `pImpact >= 0.45`.
   - Gemini uses fractional scores from **0 to 4**. A score of 3 means
     major local impact. At 3 or above, keep at least standard review even
     if the model also labels the item routine.
   - For lower or omitted scores, `pImpact < 0.25 && pRoutine > 0.85` selects
     `archive_only`.
   - A `high_heat` choice runs on Neon when the score is at least 3 or
     omitted. Lower scores run on Hydrogen if the item needs extraction.
     A high score alone cannot upgrade an item to Neon.
4. **Tightened `forceReview`:** Overrides `archive_only` for hearing notices,
   public/zoning/budget/rate/millage hearings, comment/filing/protest/objection
   deadlines, cancellations or reschedulings, and explicitly followed or
   unresolved matters (`forceExtract` / `followup` lane). Keep formal outcomes
   such as adopted ordinances and denied rezoning requests in review even when
   they carry no dollar amount. Votes to close schools and dollar-denominated
   public contracts also qualify. A ceremonial recognition alone does not.
   Every draft still needs independent review.

The live legacy reader keeps its original 0.30 recall floor and existing
high-heat routing during parallel operation. The new packet rules apply to v2.

## Cost forecast

The December 17 cost worksheet has 187 of the 188 sources and 236 of the
237 listings. The Plaquemines port budget check was missing in that replay.
The later targeted discovery checks have no priced readings in this worksheet.
These scenarios multiply item counts by the mean observed charge per call.

| Scope                                     | Eligible items | Triage only | Standard extraction and review for every item |
| ----------------------------------------- | -------------: | ----------: | --------------------------------------------: |
| All eligible items in complete packets    |          6,089 |       $0.72 |                                       $155.24 |
| Explicitly posted/revised in last 30 days |          1,621 |       $0.19 |                                        $41.33 |

The smaller group excludes all eligible items in Lafayette, Plaquemines and
Rapides in this snapshot. Keep it as a cost comparison. Run a capped sample
across parishes to measure actual filtering and charges before budgeting the
full run. Check credit balances and the configured Muse route separately.

Run the offline worksheet
against any private manifest (reads disk only; no Convex/network/spend):

```sh
npx jiti evals/v2-model-forecast.ts \
  --dir "$HOME/.cache/public-parish-v2/scoped/replay-01" --sources
```

The worksheet checks active listing keys, bytes, pages and item spans, prices
only ready items in complete packets, and counts partial packets, held items,
unread files, incomplete listings and OCR pages separately. Use
`--exclude-stale` while a reader is mid-run or `--previous <dir>` to diff
manifests. Unfinished files, retries and repairs are excluded from scenario
totals; verify actual routing on a small paid batch before raising caps.

## Set a private worker budget

Every new generation starts with `allowPaid:false`. Budget caps layer on top of
the global spending guard and active `sources` allowance.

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

- **Pilot defaults:** $5 total, $5 per jurisdiction, $0.50 per source URL,
  $0.50 monitoring headroom, 1-day expiry.
- **Backfill cap:** Pass all four limits in whole microdollars plus `expiresAt`
  (Unix ms), up to $100 total for 90 days. Setting a new cap preserves prior
  charges:
  ```sh
  expires=$(node -p 'Date.now() + 86400000')
  npx convex run --deployment dev pipeline/modelLedger:authorize \
    "{\"generation\":\"backfill-batch-01\",\"enabled\":true,\"mode\":\"backfill\",\"totalMicros\":10000000,\"packetMicros\":1000000,\"parishMicros\":2000000,\"liveReserveMicros\":2000000,\"expiresAt\":$expires}"
  ```
- For a running shadow, choose `mode: "monitor"` and supply the same four
  limits and expiration. This allows a longer funded run without renewing
  a pilot every day. Existing charges still count. No job automatically adds
  money or extends the 90-day limit.
- Each reservation atomically checks source balance, monitoring headroom,
  generation/jurisdiction/URL caps, worker lease and evidence digest before
  dispatch, and settles once even if the lease expires.

### Concurrent publisher and alert checks

Only the active release's approved publisher and current alert monitor can
share a provider reply during live work. Each still has to discover and read
its own source. They need the same version, evidence, reader, model, prompt
and request. Each job checks the reply and its own evidence again. Agreement
between those two readings does not count as a second model review.

While one request is open, its peer retries after the reservation window.
A settled response costs the peer zero and appears in its stage reuse count.
The original charge stays with the worker that requested it. A missing
approval, changed lease or mismatched reply stops reuse. An uncertain bill
still requires reconciliation. Offline replays keep their frozen bindings.

### Inspect holds and uncertain charges

Query `pipeline/modelLedger:status` with `generation` and a state
(`in_flight`, `cached`, `retry`, `blocked`, `held`, `uncertain`, `released`;
paginate via `cursor` while `more` is true). Budget, stage and jurisdiction
totals are views of the same charges—never add them together.

1. Pause the generation (`pipeline/queue:setState`, `state:"paused"`) if a
   provider, allowance or config is in doubt. Worker timeout is 75s;
   `pipeline/modelLedger:holdExpired` (and the 10-minute sweep) marks abandoned
   attempts `uncertain` after 30s more.
2. Check the provider invoice/incident. Confirmed zero-charge transient errors
   retry up to 3 times per stage; timeouts/missing usage retain the full
   reservation and block duplicate dispatch across generations.
3. Call `pipeline/modelLedger:resolve` with `attemptId`, `reference`,
   `confirmedMicros` (omit for known charges on blocked/held attempts) and
   `decision` (`use_reply` only for a valid saved response under lease, or
   `retry` to allow a fresh paid attempt). Billing resolution never approves a
   draft.
4. Resume the generation and call `pipeline/queue:retry` on the blocked `jobId`
   (reuses earlier verified stages).

## Replay existing replies

Pause or seal the source generation, create a `replay`-mode generation, stage
the same files with `pipeline/archive:stage`, and bind once:

```sh
npx convex run --deployment dev pipeline/modelLedger:bindReplay \
  '{"generation":"council-replay","sourceGeneration":"council-pilot"}'
```

The worker checks URL, title, date, record kind, primary text, context, page
markers, reader/prompt/model versions and digests, then re-runs schema and
deterministic citation checks. Missing or changed replies stay blocked. Replay
cannot authorize paid calls.

## Local model comparisons

Unit tests use fake providers and need no keys:

```sh
npx vitest run convex/pipeline/models.test.ts evals/v2-model*.test.ts
```

Private fixture, preflight, paid dev and offline replay checks use cached PDFs
in `~/.cache/public-parish-v2/read/` and append-only journals in
`~/.cache/public-parish-v2/models/` (`local-model-comparison/2` format; caps:
$0.50/PDF, $2.50/path, $5 total, $0.50 dev headroom):

```sh
# Offline fixture checks
RUN_V2_MODEL_COMPARISON=fixtures npx vitest run evals/v2-model.test.ts --maxWorkers=1

# Offline replay of recorded runs and full journey check (0 network / 0 spend)
RUN_V2_MODEL_COMPARISON=replay V2_MODEL_COMPARISON_ID=extended-01 \
  npx vitest run evals/v2-model.test.ts -t 'prior complete report'
RUN_V2_JOURNEY=1 npx vitest run evals/v2-journey.test.ts
```

For a new batch, choose a fixture group with unprocessed PDFs in
`V2_MODEL_BATCH`. Preflight checks the existing ledger and refuses repeats.
Run the paid command only after approval with a new comparison ID.

```sh
RUN_V2_MODEL_COMPARISON=preflight V2_MODEL_BATCH="${V2_MODEL_BATCH:?}" \
  npx vitest run evals/v2-model.test.ts --maxWorkers=1 -t 'unprocessed comparison batch'

RUN_V2_MODEL_COMPARISON=dev V2_MODEL_BATCH="${V2_MODEL_BATCH:?}" \
  V2_MODEL_COMPARISON_ID="${V2_MODEL_COMPARISON_ID:?}" \
  npx vitest run evals/v2-model.test.ts --maxWorkers=1 -t 'active dev source allowance'
```

For `extended-01`, expect all 10 item outcomes and charges to match. Bossier
ordinance 158 must reach extraction and stay held after review. Plaquemines
26-353 must retain the high-heat route at 3.45. The original experiment
blocked its reservation at the pilot cap. A replay mismatch calls for
checking the first changed request against the stored report before any
paid run.

**Dec. 17 trial summary:** Five runs across 7 PDFs (New Orleans Dec. 1, two
LPSC packets, Bossier City 825, Plaquemines 702, Gonzales scan, Lafayette
budget) logged **$1.228676** total ($0.617494 whole-document, $0.611182
item-level). Item-level reading recovered the New Orleans 5–0 votes on pages 32
and 34 (missed by the 20-page baseline), separated the three LPSC actions, and
verified Bossier 160 (5–1), Plaquemines 26-193 (7–0) and Lafayette SA 1 while
holding 7 unsubstantiated/ambiguous drafts (including Plaquemines 9a1
withdrawal, Gonzales scanned hearing headers, Lafayette budget adoption
inferences and Plaquemines 26-353 span mismatches) out of preview.
