# Run the private Public Parish rebuild

Start with `npm run v2:plan`. It reads the checked-out source list and prints
a fingerprint, totals and check intervals. Pass `-- --sources` for each agency,
public page and listing key. It needs no network or Convex credentials.

Private ingestion, model calls, public access and mail have separate controls. A private run can
download and read records. Model calls require an allowance and explicit worker permission. A
reviewed release can switch the website and Ask. That switch pauses the
sender. Sending any alerts needs a separate [mail review](v2-live-delivery.md).
No step below grants permission to deploy or send.

## What this branch covers

1. The City Council and LPSC trials recovered the New Orleans votes on pages
   32 and 34 and separated three actions on one utility docket. Two December
   motions still have no verified result. See the [model comparison](v2-models.md)
   and [commission evidence](coverage/state.md).
2. The old publication index, private reader and verified output have separate
   counts. Use the [independent sample](coverage/independent-sample.md) and
   [service check](v2-service.md) to compare them. A recovered quote measures
   reading only. It gives no credit for a decision, an alert or elapsed time.
3. The [launch list](../convex/pipeline/launchScope.ts) covers the 13 parish
   governments, major cities, all 17 public school systems, selected planning
   bodies, utilities, ports and nine statewide sources. See the
   [parish notes](coverage/launch.md). Smaller towns and districts can be
   added later. They do not block this scope.
4. The isolated drill exercises a release, backup, restore and rollback.
   Production still needs a complete shadow month, evidence and link reviews,
   comparison on real phones and owner approval. Do not count a synthetic
   delivery or a prior publication as proof of a successful new alert.

## Dec. 17 rehearsal

The private run checked all 204 source configurations and restored five
reviewed questions into a second local database. A browser opened the
evidence and saved weekly alerts for a fictional reader. After rollback,
the same link opened the archive with Ask and new follows unavailable.
The drill checked a management link and repeated unsubscribe requests.
It sent no mail.

Keep publication blocked. The [reading sample](coverage/launch.md#private-reading-sample)
found 37 incomplete listings. Of 3,841 selected entries, 1,216 had a
complete read, 374 had a partial read, 28 were blocked and 2,223 still
needed a fetch. The [old links](v2-legacy-claims.md) contain 4,781 claims
to review across 493 receipts. The [service check](v2-service.md) still
lacks paired resident results and a full monitoring month.

The development trials recorded $1.23 in estimated model charges. The
current $100 allowance ceiling covers a bounded run. For the 21,979
eligible items already read, triage alone would cost about $2.61 at the
trial rates. Sending all of them through standard extraction and one
independent review would bring that to about $560.37. Check the actual
routing mix before approving spend. Neither estimate covers the backlog.

## Before starting a job

Review the commit and `npm run verify`. Check `npm run test:e2e` against
development. Neither command deploys Convex. Regenerate types locally with
`bash scripts/v2-restore-drill.sh --codegen` if a backend interface changes.
That command uses a disposable loopback backend and the installed Convex
binary. It does not read a deployment key.

The following optional commands fetch public government pages and save a
private sample outside Git. `--per-listing` bounds the number of selected
documents per listing. `--max-mib` caps downloads and `--ocr-total` caps
local OCR work. Use a new directory for each Chicago day. The listing
command exits nonzero on partial work and leaves checkpoints in place.
Read its summary before proceeding.

```sh
umask 077
day=$(TZ=America/Chicago date +%F)
dir="$HOME/.cache/public-parish-v2/manifest/$day"
npm run --silent v2:plan -- --sources
npm run v2:manifest -- --day "$day" --dir "$dir" --per-listing 2 \
  --max-mib 512 --ocr-pages 12 --ocr-total 100
npm run --silent v2:forecast -- --dir "$dir" --sources
```

Use `--from-listings` for another bounded pass on the saved links.
`--offline --reread --all-selected --max-mib 0` rechecks saved bytes without
contacting the hosts. `--refresh` deliberately refetches. Missing records,
listing warnings and incomplete packets remain open. The forecast selects
the launch list, verifies originals and page spans, and counts only ready
items in complete files for pricing. Missing prices stay null without
settled private journals. A trial on part of the inventory cannot set a
production budget.

## Start with sending and spending off

Use an already reviewed deployment that contains this revision. The
examples explicitly select development. Check CLI overrides and the
deployment name before running them. The public release pointer, legacy
ingestion and existing subscriptions stay in place. Leave
`PIPELINE_SHADOW_ENABLED` off during manual work. Do not change provider
keys, alert flags or subscriber rows to run a backfill.

```sh
npx convex run --deployment dev pipeline/release:current '{}'
npx convex run --deployment dev pipeline/queue:start \
  '{"generation":"review-window-01","mode":"backfill","allSources":true}'
npx convex run --deployment dev pipeline/queue:planDue \
  '{"generation":"review-window-01"}'
npx convex run --deployment dev pipeline/worker:step \
  '{"generation":"review-window-01"}'
```

Keep the generation name unique. For a smaller trial replace `allSources`
with `"sourceSlugs":["orleans-parish","lpsc"]`. A subset can never become a
production release. The initial window uses today in Chicago plus the prior
29 days, future records, recent context and older unresolved matters.
Undated originals get an inspection. The worker stores the original before
reading it and checks versions even when the URL stays the same.

`planDue` queues up to 16 due listings. `step` claims one job. A false
return can mean a retry is waiting for its due time. Inspect Studio's
pipeline health and the named generation before continuing. For scheduled
private work, enable `PIPELINE_SHADOW_ENABLED` and put only that generation
in `running` with `automatic:true` and `allowPaid:false`. The five-minute
dispatcher and bounded work pool use the same jobs. A backfill scans once.
Use a separate `shadow` generation for ongoing measurement. Neither
generation publishes results.

## Reconcile the old archive

Run discovery before importing the archive so the worker can match official
URLs. Begin an inventory once. Use the returned `pass` in the second
command and repeat that command until `completedAt` is present. Each call
advances up to 20 pages of five old records. A disconnect preserves the
last committed page. Calling `begin` again reports the current pass.

```sh
npx convex run --deployment dev pipeline/backfill:begin \
  '{"generation":"review-window-01"}'
npx convex run --deployment dev pipeline/progress:inventory \
  '{"generation":"review-window-01","pass":1}'
npx convex run --deployment dev pipeline/backfill:inventory \
  '{"generation":"review-window-01","status":"held","paginationOpts":{"cursor":null,"numItems":25}}'
npx convex run --deployment dev pipeline/monitor:report \
  "{\"generation\":\"review-window-01\",\"now\":$(node -p 'Date.now()')}"
```

Inspect all pages of held imports. Match a missing original to a verified
copy or keep the gap visible. A new download cannot prove what a previous
version said. Follow the [old link review](v2-legacy-claims.md) for every
public claim. Retain old links, source hashes, corrections, subscription
choices, delivery keys and usage ledgers.

## Clear a hold

- A listing warning needs a complete check. Use `pipeline/queue:refresh`
  with the generation and `sourceSlug` after fixing the source. An
  unchanged URL alone cannot clear a failed read.
- For a partial file, compare pages with the stored bytes. Follow the
  [OCR procedure](v2-reader.md#attach-an-archive-to-a-held-reading) and use
  `pipeline/queue:retry` on the current read job. Confirm that every page
  and item is accounted for. A local overlay is never a public approval.
- Before paying for extraction, use the [budget controls](v2-models.md#set-a-private-worker-budget).
  Grant the global sources allowance and generation limits separately.
  Reopen blocked model jobs in bounded groups with
  `pipeline/queue:resumeBlocked` using the exact recorded reason. Reconcile
  an uncertain provider charge before any retry. The worker checks the
  current file again before accepting the review.
- For contradictory evidence, use the [history review](pipeline-history.md).
  A state decision needs [local proof](v2-local-evidence.md) to appear in
  a parish feed. An announcement or agenda cannot establish a result.
  Withhold disputed votes and amounts.

To stop work, set the generation to `paused`. Resume using `running` and
explicit flags. Pausing cannot cancel a provider call already in flight.
Neither stopping nor restarting licenses another payment.

## Catch up and build

Finish the inventory and drain outstanding jobs. Switch the running
backfill to `automatic:false` and `allowPaid:false`. If the Chicago day
rolled over or new originals arrived, call `pipeline/backfill:refreshWindow`
with `generation`, the last `expectedPass` and the previous `expectedDay`.
This advances the watermark and requests every listing again. Repeat
`planDue`, inventory batches and worker checks. For a pass on the archive
alone, `begin` accepts `catchUp:true`. It does not change the as-of day.

Once the named sources are current and all review work is complete, use
`pipeline/queue:setState` with `state:"sealed"`. Sealing is final for that
generation. `pipeline/releaseBuild:begin` returns a digest. Pass it to
`pipeline/progress:build` with `generation` until the state leaves `building`.
Each call checks the prior digest and returns the next one. After a lost
response use `pipeline/releaseBuild:status`. A claim change requires
`pipeline/releaseBuild:restartClaims` with the current digest. Changes to
sealed evidence require a fresh generation.

A ready build is still private. [Activation](../convex/pipeline/release.ts)
checks the prior switch epoch, current day, complete inventory, review
revision and exact approval hash. The approval identifies the commit, build,
scope, service evidence, coverage report, tested restore and completed
month. It requires all 13 parishes and no remaining release blockers.
Keep the evidence behind the hashes available to the reviewer. The server
cannot establish the truth of an external report from its hash.

## Restore and roll back

Use the [reader fixtures](../scripts/v2-read-fixtures.ts) and settled model
captures on the local machine for the full private rehearsal. The UI option
uses Chromium through the project test runner. The harness refuses a remote
backend, disables crons and provider keys, and uses a fictional reader.

```sh
bash scripts/v2-restore-drill.sh "$HOME/.cache/public-parish-v2/read" --captures --ui
```

The drill exports source bytes and tables, checks the backup digest,
restores into a new empty instance with a different admin key and checks
the restored receipts, links, follow settings and unsubscribe flow. A real
cutover also requires a tested backup of the intended deployment.

For an approved rollback, read `pipeline/release:current` and pass its
`generation` and `epoch` plus the incident `reason` to
`pipeline/release:rollback`. Confirm the prior feed, search, Ask and shared
links. Confirm the sender is paused. Review existing deliveries and
uncertain handoffs before considering a separate sender change. Never
delete a generation or rerun old alerts to roll back.
