# Run the private v2 backfill and release

Start with `npm run v2:plan`. It reads the checked-out
[launch scope](../convex/pipeline/launchScope.ts) and prints the scope hash,
totals and check intervals. Pass `-- --sources` for every agency, public page
and listing key. It needs no network or Convex credentials.

Private ingestion, model calls, public reads and mail have separate controls. A
private run can download and read records. Paid model calls require an
allowance and explicit worker permission. A release switch moves the site and
Ask to v2 while keeping mail paused. Enable [ongoing updates](#run-ongoing-updates)
and [alerts](v2-delivery.md) on one continuous shadow worker after activation.
No step below grants permission to deploy, commit or send.

**Related guides:** [Coverage & benchmarks](v2-coverage.md) ·
[Launch coverage status](coverage-status.md) ·
[Models & cost controls](v2-models.md) · [Packet reader & OCR](v2-reader.md) ·
[History & link review](v2-review.md) · [Follows & alert delivery](v2-delivery.md)

## Current v2 status

- **Scope:** **174 active sources / 223 listings** (194 six-hourly, 29 daily)
  across 13 Louisiana parishes + 9 statewide agencies. **14 blocked,
  browser-challenged, expiring-URL or superseded sources** (14 listings) are
  parked in `knownGapSources` (`KNOWN_GAP_SLUGS`) in
  [launchScope.ts](../convex/pipeline/launchScope.ts). All **188 configured
  sources / 237 listings** remain in the scope roster so archive lookups never
  break, while default runs (`allSources: true`) check the 174 active sources
  and [publicCoverage.ts](../convex/pipeline/publicCoverage.ts) reports only
  sources actually checked in the active generation. See
  [coverage-status.md](coverage-status.md) for the 14 parked gaps and the 7
  active sources with item-level review notes.
- **Window & gating:** Default **30-day** backfill window
  (`backfillWindowDays`, 1–90; several portal adapters enforce ~65-day
  discovery lookbacks and public release visibility stays fixed at 30 days).
  `undated` and older `context` (prior 35-day cycle) archives default to
  **`archive_only` ($0)** unless explicitly opted in or promoted as unresolved.
  The [triage rules](v2-models.md#tightened-cost-and-routing-gates) spare
  routine housekeeping costs and keep notices, formal outcomes and followed
  matters in review. A high-heat choice with a score of 3 or more on Gemini's
  0–4 scale stays on Neon.
- See the [December 17 cost scenarios](v2-models.md#cost-forecast) for the
  difference between all eligible items and those with explicit posting
  dates. Run a capped pilot before forecasting spend after triage.
- **Solo-operator rollout:** One sealed backfill generation establishes the
  initial v2 release, paired with **one** continuous shadow worker that handles
  both ongoing updates (`pipeline/updates:enable`) and alert delivery
  monitoring (`pipeline/release:resumeReleased` with a `liveFrom` cutoff).
  Legacy `/receipt/$slug` URLs stay readable as "From the archive" without a
  mandatory 4,781-claim pre-launch review gate, and individual source or item
  holds stay visible in Studio without blocking sealing or release activation.

## Before starting a job

Review the commit and run `npm run verify` (and `npm run test:e2e` against dev).
Neither deploys Convex. Regenerate Convex types locally without a deploy key
using `bash scripts/v2-restore-drill.sh --codegen`.

Optional local manifest commands fetch public pages and save a private sample
outside Git (`--per-listing` bounds entries per listing, `--max-mib` caps
downloads, `--ocr-total` caps local OCR). Use a new directory per Chicago day.
Nonzero exit indicates partial work and leaves checkpoints in place.

```sh
umask 077
day=$(TZ=America/Chicago date +%F)
dir="$HOME/.cache/public-parish-v2/manifest/$day"
npm run --silent v2:plan -- --sources
npm run v2:manifest -- --day "$day" --dir "$dir" --per-listing 2 \
  --max-mib 512 --ocr-pages 12 --ocr-total 100
npm run --silent v2:forecast -- --dir "$dir" --sources
```

Use `--from-listings` for another bounded pass on saved links,
`--offline --reread --all-selected --max-mib 0` to recheck saved bytes offline,
and `--refresh` to intentionally refetch.

## Start with sending and spending off

Run against an already reviewed deployment (examples target `dev`). Check CLI
overrides (`CONVEX_DEPLOY_KEY` / `CONVEX_DEPLOYMENT_TOKEN`) first. Public
reads, legacy ingestion and subscriptions stay untouched. Leave
`PIPELINE_SHADOW_ENABLED` off during manual work.

```sh
npx convex run --deployment dev pipeline/release:current '{}'
npx convex run --deployment dev pipeline/queue:start \
  '{"generation":"review-window-01","mode":"backfill","allSources":true}'
npx convex run --deployment dev pipeline/queue:planDue \
  '{"generation":"review-window-01"}'
npx convex run --deployment dev pipeline/worker:step \
  '{"generation":"review-window-01"}'
```

- Keep `generation` unique. `allSources: true` queues the **174 active
  sources** (excluding `KNOWN_GAP_SLUGS`); pass `"includeKnownGaps":true` only
  when deliberately retesting parked sources. For a small trial replace
  `allSources` with `"sourceSlugs":["orleans-parish","lpsc"]`.
- Optional `start` flags: `backfillWindowDays` (1–90, default `30`),
  `includeUndatedPaid` (default `false`), `includeContextPaid` (default
  `false`). By default, paid triage/extraction runs only on `upcoming`,
  `current` (within the window) and `unresolved` records; `undated` and older
  `context` stay `archive_only` ($0).
- `planDue` queues up to 16 due listings; `step` claims one job (`false` can
  mean a retry is waiting). The worker archives original bytes before reading
  and detects version changes even when URLs stay identical.
- For scheduled private monitoring, set `PIPELINE_SHADOW_ENABLED=true` and run
  a single `shadow` generation with `automatic:true` and `allowPaid:false`
  until you attach a capped private model budget.

## Reconcile the old archive

Run discovery before importing the archive so official URLs match. Begin once,
pass the returned `pass` into `progress:inventory`, and repeat until
`completedAt` is set (up to 20 pages of five old records per call).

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

Preserve old links, source hashes, corrections, subscriptions, delivery keys
and usage ledgers. A fresh download never proves what an earlier version said.
Legacy `/receipt/$slug` URLs stay readable as "From the archive" automatically
without requiring a 4,781-claim pre-launch review pass; use
[v2-review.md](v2-review.md#reconcile-legacy-shared-links) when you want to
crosswalk or correct a specific legacy receipt.

## Clear a hold

Individual source or item holds stay visible in Studio and keep the affected
item unpublished without blocking sealing, release activation or unrelated
publications. Clear holds as needed:

- **Listing warning:** Fix the source and call `pipeline/queue:refresh` with
  `generation` and `sourceSlug`. An unchanged URL alone cannot clear a failed
  read.
- **Partial / scanned file:** Compare pages against stored bytes, run local OCR
  per [v2-reader.md](v2-reader.md#attach-an-archive-to-a-held-reading), and
  call `pipeline/queue:retry` on the held read job with `ocrStorageId`.
- **Blocked model job:** Authorize a private budget per
  [v2-models.md](v2-models.md#set-a-private-worker-budget) and reopen blocked
  jobs in bounded groups via `pipeline/queue:resumeBlocked` using the exact
  recorded reason. Reconcile uncertain provider charges before retrying.
- **Contradictory evidence or state-to-parish placement:** Use
  [v2-review.md](v2-review.md). An announcement or agenda never proves a vote;
  withhold disputed votes and amounts.
- **Pause / stop:** Set `state:"paused"` via `pipeline/queue:setState`. Resume
  with `state:"running"` and explicit flags. Pausing cannot cancel an in-flight
  provider request.

## Catch up, seal, build and activate

1. Drain all `queued` and `running` jobs, reconcile any `in_flight` or
   `uncertain` provider calls, and switch the backfill to `automatic:false` and
   `allowPaid:false`.
2. If the Chicago day rolled over or new originals arrived, call
   `pipeline/backfill:refreshWindow` with `generation`, `expectedPass` and
   `expectedDay` to advance the watermark and re-request every listing, then
   repeat `planDue`, inventory and worker steps. (Use `begin` with
   `catchUp:true` for archive-only catch-up without moving `asOfDay`.)
3. Seal the generation once active jobs and provider calls are settled:
   `pipeline/queue:setState` with `state:"sealed"` (irreversible). Held/dead
   items and incomplete listings stay visible in Studio and do not block
   sealing.
4. Build the immutable release: call `pipeline/releaseBuild:begin` (returns a
   digest), then repeat `pipeline/progress:build` with `generation` and the
   latest digest until `phase` reaches `done` and `state` reaches `ready`. Use
   `pipeline/releaseBuild:status` after a lost response. Evidence changes
   require a new generation.
5. Verify a backup and the [restore/rollback drill](#restore-drill-and-rollback),
   read the current switch position via `pipeline/release:current`, and
   activate the release:

   ```sh
   npx convex run --deployment dev pipeline/release:activate \
     '{"epoch":0,"generation":"review-window-01","expectedDigest":"<digest>","reason":"Activate initial v2 release"}'
   ```

   No past-calendar-month gate, 4,781-claim legacy review gate or
   `PIPELINE_RELEASE_SHA256` environment variable ceremony is required.
   [release.ts](../convex/pipeline/release.ts) still verifies that the build is
   `ready` and `done`, has zero build `problems`, has `visible > 0`, matches
   `expectedDigest` and `epoch`, and always pauses outbound mail
   (`sender:"paused"`) during the switch. (An optional `review` object may
   still be supplied if you want to bind an external approval hash.)

## Run ongoing updates

The first release starts with a sealed backfill. Leave the originals, old
links, corrections, consent and charges in place. Never wipe production to
start a new 30-day window. Use fresh generation names for this reader, which
adds archived search fields, template checks and Word numbering. Reusing a
sealed reading would skip those changes.

Run **one** continuous automatic `shadow` generation on the 174 active sources.
That single shadow worker handles both ongoing publication
(`pipeline/updates:enable`) and alert delivery monitoring
(`pipeline/release:resumeReleased`), avoiding duplicate crawls and model runs.
Set `PIPELINE_SHADOW_ENABLED=true`, start the shadow generation with
`allSources:true` and `automatic:true`, and attach a capped private model
budget before setting `allowPaid:true`. Extraction and independent review
remain separate calls on separate providers.

After activation, choose an integer Unix millisecond value for `since` at or
after `release.activatedAt` (and at or after `publisher.startedAt`, no later
than `now`), and enable ongoing updates:

```sh
npx convex run --deployment dev pipeline/updates:enable \
  '{"generation":"review-window-01","publisher":"shadow-live-01","since":1797552000000}'
```

No `PIPELINE_UPDATES_SHA256` environment variable is required. Keep
`PIPELINE_SHADOW_ENABLED=true` and `automatic:true` on the shadow worker.
Configure [alerts separately](v2-delivery.md) on the same shadow worker. The
legacy source scheduler stands down while the v2 public release is active.

The minute job checks up to six drafts per tick. It checks the original file,
listing, current reading, citations and question history. A held sibling does
not stop an unrelated verified decision. A date change or outcome keeps the
existing link and earlier evidence. Closed questions leave the feed after 30
days. Open questions keep their result checks. Deadline ranking changes with
the Chicago day. No routine item, alert or scheduled check needs a person to
approve it.

A conflict removes the affected answer from the feed and Ask. Its shared link
marks the earlier report as under review. Studio shows the reason and any
scheduled retry. Follow up on ambiguous links, missing evidence and billing
holds there. Expired budgets stop new charges. Replacing or rolling back the
release clears the active update grant.

Ask can quote an exact passage from an eligible archived item in the active
sealed backfill. It verifies the page, source and original again and excludes
sensitive, held and OCR records. It uses no model call for this answer.
`pipeline/askArchive:withdraw` takes `versionId`, `reviewer` and `reason`.
A replacement suppresses superseded archive answers. New archive-only passages
wait for the next sealed release.

## Restore drill and rollback

Run the local isolated backup/restore/rollback drill (refuses remote backends,
disables crons and provider keys, uses fictional readers; `--ui` runs Chromium):

```sh
bash scripts/v2-restore-drill.sh "$HOME/.cache/public-parish-v2/read" --captures --ui
```

The drill exports bytes and tables, checks the backup digest, restores into a
fresh empty instance with a new admin key, and verifies receipts, links,
follows, management links and repeated unsubscribes without sending mail. A
real cutover also requires a tested backup of the target deployment.

For one mistaken publication, call `pipeline/revertUpdate:revert` with
`generation`, the latest `publicationId`, `reviewer` and `reason`. This
restores the prior version or removes the new entry if it had no predecessor.
It records the change and prevents the restored item from mailing again.
An email already handed to the provider cannot be recalled.

To pause ongoing publication without rolling back, call `pipeline/updates:pause`
with `{ generation }`. Re-enable with `pipeline/updates:enable`. Pausing stops
new ongoing publications; use `pipeline/release:pauseSender` to stop all
released mail.

For a full rollback follow these steps.

1. Pause the sender if active (`pipeline/release:pauseSender`), then read
   `pipeline/release:current`.
2. Call `pipeline/release:rollback` with `generation`, `epoch` and incident
   `reason`.
3. Verify the prior feed, search, Ask, shared links and paused sender. Keep
   existing delivery outbox rows, holds, claim keys and newer subscriber
   choices intact. Never delete a generation, overwrite live subscriber state
   from a backup, or rerun old alerts to roll back.
