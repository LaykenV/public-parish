# Public Parish V3 — Operator Cutover, Failover & V2 Retirement Runbook

This runbook governs the zero-downtime cutover from Public Parish V2 to the V3 evidence-first architecture (Convex Truth Gate + Split Sandboxed Agentic Newsroom containers `newsroom-writer` and `newsroom-reviewer` on Dell Agent), instant rollback, and final V2 code retirement after a 24-hour production smoke check.

Deployments:
- **Dev / Staging:** `woozy-wren-227`
- **Prod:** `befitting-flamingo-587` (`www.publicparish.com`)
- **Controlled Dev Test Inbox:** `public-parish-reports@agentmail.to`

---

## 1. Configure Strictly Separated Scoped Tokens

V3 enforces a hard trust boundary on `/api/v3/newsroom/*` and container-level credential isolation in `newsroom/docker-compose.yml`. The newsroom writer token and clean-room reviewer token **must be distinct**, at least 16 characters long, and never committed to git or printed to logs. If `V3_REVIEWER_TOKEN === V3_NEWSROOM_TOKEN`, Convex fails closed (`401`).

Generate two random 32-byte tokens locally (do not paste them into chat or docs):

```bash
# Example generator (run locally on operator machine)
openssl rand -hex 32   # -> V3_NEWSROOM_TOKEN
openssl rand -hex 32   # -> V3_REVIEWER_TOKEN
```

### Set tokens in Convex (dev first, then prod)

```bash
# Dev / staging deployment (woozy-wren-227)
npx convex env set V3_NEWSROOM_TOKEN "<newsroom-token-dev>"
npx convex env set V3_REVIEWER_TOKEN "<reviewer-token-dev>"

# Prod deployment (befitting-flamingo-587) — ONLY after 72-hour dev staging soak passes
npx convex env set --prod V3_NEWSROOM_TOKEN "<newsroom-token-prod>"
npx convex env set --prod V3_REVIEWER_TOKEN "<reviewer-token-prod>"
```

### Configure `newsroom/.env`

```bash
cd newsroom
cp .env.example .env
chmod 600 .env
```

`newsroom/docker-compose.yml` splits execution into two isolated containers—`newsroom-writer` (`public-parish-newsroom-writer`) and `newsroom-reviewer` (`public-parish-newsroom-reviewer`)—and injects only the scoped credential required by each container:

- `CONVEX_SITE_URL`: `https://<deployment>.convex.site` (no trailing slash; start with `woozy-wren-227` for dev staging)
- `V3_NEWSROOM_TOKEN`: injected **only** into `newsroom-writer` (`claim`, `heartbeat`, `complete`, `fail`, `archive-doc`, `fetch-official-url`, `complete-ocr`, `stage-review`, `review-status`, `matters`, `doc`, `submit`)
- `V3_REVIEWER_TOKEN`: injected **only** into `newsroom-reviewer` (`claim-review`, `attest`, `matters`, `doc` — **never** injected into `newsroom-writer`)
- The independent reviewer uses `OPENROUTER_API_KEY`. The standalone writer uses this key for Gemini Helium at high reasoning.
- The [Dell dev override](../newsroom/README.md#astra-as-the-dev-writer) sets `BULK_MODEL_ID` to `gpt-6.3-astra` and clears the writer’s OpenRouter key. Subscription Codex handles both initial writing and escalations at medium reasoning.
- `REVIEWER_PRIMARY_MODEL_ID` & `REVIEWER_SECONDARY_MODEL_ID`: reviewers (default `meta/muse-ember-1.1` at high reasoning, with `deepseek/deepseek-v4.1-flash` as an alternate)
- Keep the subscription socket on dev.
- `FIRECRAWL_LOCAL_URL`: Firecrawl Local v2. On the Dell, install persistent user units (`./install-systemd.sh --check` then `./install-systemd.sh` + `sudo loginctl enable-linger "$USER"`) so Firecrawl Local and `public-parish-codex.service` survive reboots. The dev writer uses `unix:///run/newsroom-firecrawl/scrape.sock` for portal discovery and byte-verified `ocr_pdf` jobs against Convex's signed `doc.pdfUrl`.
- `NEWSROOM_OCR_PDFTOTEXT_FALLBACK`: optional (`false` by default). Set `true` to enable SHA-256-verified local `pdftotext` fallback for `ocr_pdf` jobs when Firecrawl Local cannot extract text. **Requires a host or custom-image `pdftotext` binary** — not installed in the default slim container image.
- `NEWSROOM_VIDEO_CLI_ENABLED`: optional (`false` by default). Set `true` only if opting in to local `yt-dlp` / `whisper` CLI subtitle extraction for allowlisted meeting video hosts. **Requires host or custom-image `yt-dlp` / `whisper` binaries** — not installed in the default slim container image.
- `HARNESS_VERSION`: semantic harness tag (e.g. `v3.0.0`)
- `NEWSROOM_WORKER_ID`: unique writer container identity (e.g. `dell-agent-newsroom-writer-1`)
- `NEWSROOM_REVIEWER_ID`: unique reviewer container identity (e.g. `dell-agent-newsroom-reviewer-1`)

---

## 2. Local Simulated Proof Drills vs. Live Dev Staging Verification

Keep a strict, honest separation between **offline local proof drills** and **live staging verification**:

- **Local simulated proof drills (`convex-test`, `scripts/v3-proof-runner.ts`, `evals/v3/liveSplitHttp.test.ts`, `scripts/v3-nightly-eval.ts`)** run completely offline with deterministic test model runners, **zero paid API calls**, **zero live portal fetches**, and **zero real emails**. Proof 4 simulates 64-parish scale in `convex-test` to prove Convex Truth Gate logic, queue leasing, fault recovery, and single-process split-client HTTP wire parity (two isolated client instances over real loopback TCP sockets, not separate OS processes), plus regression scorecards—but simulated drills do **not** verify live parish portals, real OpenRouter/CLI model behavior, Docker networking, or real AgentMail delivery.
- **Verified live dev & 72-hour staging soak** (Section 3) exercises the real `woozy-wren-227` Convex deployment, real `newsroom-writer` and `newsroom-reviewer` Docker containers, live official portals across **verified configured bodies (currently 29 configured bodies across 13 parishes + statewide in `convex/sources/registry.ts`, expanding as new verified parish sources are added)**, and controlled test emails to `public-parish-reports@agentmail.to`. Never confuse the simulated 64-parish proof drill with live coverage, and do **not** block the staging soak on unconfigured parishes. **Do not touch production (`befitting-flamingo-587`) until BOTH the local simulated proofs AND the live 72-hour dev staging soak pass across configured bodies.**

### Step 2A — Run All Local Simulated Proofs & Wire Tests (Offline, Zero Paid Calls)

```bash
# Run all 4 offline V3 proof drills (convex-test)
npx jiti scripts/v3-proof-runner.ts --proof all

# Run the single-process split-client loopback HTTP integration test (two isolated client instances over real TCP HTTP)
npx vitest run evals/v3/liveSplitHttp.test.ts

# Run the nightly 20-decision eval scorecard keyed by harnessVersion
npx jiti scripts/v3-nightly-eval.ts --harness v3.0.0

# Run full repo verification (typecheck, vitest, vite build, eslint)
npm run verify
```

### Mandatory Local Proof Pass Bars

| Proof / Check | Command | Pass Bar |
|---|---|---|
| **Proof 1 — State Machine & "Recover the 117"** | `--proof 1` | All 23 undated committee referrals remain `in_committee` (never overdue / never stamped unverified); all 94 expired agendas transition to `awaiting_record` and leave `listFeed`; >90% outcome recovery (`>= 86/94`); truly missing records enter `record_missing` with La. R.S. 44:1 PRR drafts; **0 invented outcomes**. |
| **Proof 2 — Rapides Rescue & Video Reconciliation** | `--proof 2` | Rapides Parish lights up in `listFeed` from dense multi-item packets with verified citations across **all 7 Typed Visual Blocks** (`money_breakdown`, `before_after`, `vote_breakdown`, `decision_timeline`, `action_window`, `impact_map`, `missing_record`); official minutes superseding `meeting_video` (`7-2` -> `6-3`) automatically create a `video_to_minutes` row in `v3Corrections` while preserving original event history. |
| **Proof 3 — Adversarial Truth Gate & Token Isolation** | `--proof 3` | Clean baseline publishes; **100% rejection** across all 60+ poisoned payloads (altered quotes, page-break crossing, manipulated dollar figures, agenda/notice outcome violations, same-provider review, hash tampering, anti-false-merge violations, XSS/markdown/partisan/prompt injection); HTTP API enforces `401` on missing/wrong/swapped tokens and fails closed if tokens match. |
| **Proof 4 — Simulated 64-Parish Fault, Lease Recovery & Cutover** | `--proof 4` | Simulated 64 Louisiana parish bodies seeded in offline `convex-test`; duplicate doc hashes deduped to 1 job; amended PDF at same URL enqueues new job; hard worker crash + `reclaimExpiredLeases` + lease fencing rejects stale `leaseToken` and completes all jobs with **0 lost work**; exponential backoff dead-letters at `maxAttempts`; O(1) `/receipt/$slug` redirect and clean `v2` -> `v3` -> `v2` cutover flip verified. |
| **Single-Process Split-Client Loopback HTTP Integration Test** | `evals/v3/liveSplitHttp.test.ts` | Two isolated client instances in one process—`WriterClient`/`NewsroomWorker` (ONLY `V3_NEWSROOM_TOKEN`) and `ReviewerClient`/`ReviewerDaemon` (ONLY `V3_REVIEWER_TOKEN`)—complete full `claim -> doc -> stage-review -> claim-review -> doc -> attest -> review-status -> submit -> complete` over live `127.0.0.1` TCP HTTP sockets (not separate OS processes); cross-token calls return `401`; poisoned candidates fail to `'delayed'` with 0 published rows. |
| **Nightly 20-Decision Eval** | `v3-nightly-eval.ts` | Recall `>= 95%`, Citation Verification `= 100%`, Deadline Timeliness `= 100%`, Unsupported Claims `= 0%`. |

Do **not** proceed to live dev staging or production cutover if any local proof or threshold fails.

---

## 3. Live Dev Staging, 72-Hour Configured-Body Soak & Split Docker Deployment

**Required BEFORE any production cutover:** complete this entire section against dev Convex (`woozy-wren-227`) before repeating container/seed steps against production (`befitting-flamingo-587`). Live coverage is defined strictly by verified bodies in `convex/sources/registry.ts` (currently **29 configured bodies across 13 parishes + statewide**); unconfigured parishes remain outside the soak gate until verified and added.

### Step 3A — Deploy V3 to Dev Convex (`woozy-wren-227`), Seed Configured Bodies & Start V3 Polling

1. Push the V3 schema, HTTP routes, crons, and functions to dev (`woozy-wren-227`):
   ```bash
   npx convex dev --once
   ```
2. Verify distinct `V3_NEWSROOM_TOKEN` and `V3_REVIEWER_TOKEN` are set on `woozy-wren-227` (Section 1).
3. Seed `v3Bodies` from the configured registry (**29 configured bodies across 13 parishes + statewide**) and backfill `v3DocumentMeta` for pre-existing V2 `sourceDocuments` (repeat paginated backfill passing `nextCursor` until `isDone: true`). **Do NOT run `backfillLegacyRedirects` yet** — run it in Step 3C *after* V3 ingestion has populated `v3Matters` so legacy `/receipt/$slug` mappings have target V3 matters to link against:
   ```bash
   # Dev (woozy-wren-227)
   npx convex run v3/watchers:seedBodiesFromRegistry '{}'
   npx convex run v3/watchers:backfillV2DocumentMeta '{"batchSize":100}'
   # If isDone is false, continue with the returned cursor:
   # npx convex run v3/watchers:backfillV2DocumentMeta '{"cursor":"<nextCursor>","batchSize":100}'
   ```
4. **Configure V3 poll budgets and trigger initial V3 ingestion & discovery** so staging workers do not sit idle during the 72-hour soak. Note that the hourly V3 poll cron (`v3 poll due bodies` -> `internal.v3.poll.pollDueV3Bodies`) only runs automatically when **both** `SOURCE_MONITORING_ENABLED=true` **and** `v3CutoverConfig.readerMode === 'v3'`. While `readerMode` is still `'v2'` (before switching dev to `'v3'`), pass `{"force":true}` to trigger an immediate V3 poll:
   ```bash
   # Enable scheduled source monitoring on dev (hourly V3 cron activates once readerMode is also 'v3')
   npx convex env set SOURCE_MONITORING_ENABLED true

   # Optional: tune hourly V3 poll batch size and per-body document fetch cap
   npx convex env set V3_POLL_MAX_BODIES 12
   npx convex env set V3_POLL_MAX_DOCS_PER_BODY 4

   # Trigger initial V3 discovery / overdue-matter sweep so queued V3 jobs exist immediately
   npx convex run v3/poll:pollDueV3Bodies '{"force":true}'
   npx convex run v3/watchers:sweepOverdueMattersCron '{}'

   # Optionally poll a single configured V3 body directly (e.g. Rapides, Lafayette, LPSC)
   npx convex run v3/poll:pollV3Body '{"slug":"rapides-parish"}'
   ```
   Verify active work in `/studio` (or `studioNewsroomStatus`): confirm the configured bodies (currently 29 across 13 parishes + statewide) exist in `v3Bodies` and `v3WorkQueue` shows active `queued` / `leased` / `completed` jobs (including `ocr_pdf` jobs for scanned PDFs completing via `/api/v3/newsroom/complete-ocr` -> `ingest_doc`) before starting the 72-hour soak timer.

### Step 3B — Install Reboot-Safe Host Units & Start Split Docker Containers on Dell Agent

First install the persistent user systemd units on Dell Agent so Firecrawl Local and the Codex Astra bridge survive reboots automatically:

```bash
cd newsroom
./install-systemd.sh --check
./install-systemd.sh
sudo loginctl enable-linger "$USER"
systemctl --user start public-parish-firecrawl.service public-parish-firecrawl-proxy.socket public-parish-codex.service
systemctl --user status public-parish-firecrawl.service public-parish-firecrawl-proxy.socket public-parish-codex.service
```

Point `newsroom/.env` at `woozy-wren-227` first, then build and launch both `newsroom-writer` and `newsroom-reviewer`:

```bash
cd newsroom
docker compose up -d --build
```

Verify sandbox hardening, **token isolation**, and healthy structured JSON logs on both containers:

```bash
# 1. Confirm both containers run non-root with read-only rootfs, cap_drop=ALL, and no-new-privileges
docker inspect public-parish-newsroom-writer public-parish-newsroom-reviewer --format \
  '{{.Name}} User={{.Config.User}} ReadOnly={{.HostConfig.ReadonlyRootfs}} CapDrop={{.HostConfig.CapDrop}} NoNewPriv={{.HostConfig.SecurityOpt}}'

# 2. Verify strict container-level token isolation (both commands must exit 0)
docker exec public-parish-newsroom-writer sh -c 'test -z "${V3_REVIEWER_TOKEN:-}"'
docker exec public-parish-newsroom-reviewer sh -c 'test -z "${V3_NEWSROOM_TOKEN:-}"'

# 3. Tail combined structured JSON logs (verify zero tokens/secrets appear)
docker compose logs -f --tail=100 newsroom-writer newsroom-reviewer

# Or inspect each service individually:
docker compose logs -f --tail=100 newsroom-writer
docker compose logs -f --tail=100 newsroom-reviewer
```

### Step 3C — Mandatory 72-Hour Configured-Body Staging Soak (`woozy-wren-227`)

Run `newsroom-writer` and `newsroom-reviewer` continuously against `woozy-wren-227` for **at least 72 hours** across the verified configured bodies (currently 29 bodies across 13 parishes + statewide) before touching production (`befitting-flamingo-587`):

1. Confirm live `v3WorkQueue` leasing, heartbeats, `reclaimExpiredLeases`, and `promoteDelayedJobs` operate cleanly with zero runaway retries or unexpected `dead` jobs.
2. Confirm cross-provider clean-room attestations (`newsroom-writer` staging via `/api/v3/newsroom/stage-review` and `newsroom-reviewer` independently verifying via `/api/v3/newsroom/claim-review` + `/doc` + `/attest`) pass the Convex Truth Gate with zero unexplained rejection spikes.
3. **After V3 ingestion has populated `v3Matters`**, run `backfillLegacyRedirects` on dev so existing `/receipt/$slug` links resolve in O(1) against the newly populated V3 matters (repeat passing `nextCursor` until `isDone: true`):
   ```bash
   # Dev (woozy-wren-227) — run AFTER V3 ingestion has populated v3Matters
   npx convex run v3/watchers:backfillLegacyRedirects '{"batchSize":100}'
   # If isDone is false, continue with the returned cursor:
   # npx convex run v3/watchers:backfillLegacyRedirects '{"cursor":"<nextCursor>","batchSize":100}'
   ```
4. Flip dev (`woozy-wren-227`) to `{"readerMode":"v3","alertsMode":"v3_live"}` (which also activates the automatic hourly `v3 poll due bodies` cron when `SOURCE_MONITORING_ENABLED=true`) using **only** controlled test subscribers pointing to `public-parish-reports@agentmail.to` (never real public subscriber addresses in dev) and confirm both V3 instant alerts and the Monday weekly roundup render and settle cleanly via AgentMail and the delivery reconciler.
5. Only after the 72-hour staging soak on `woozy-wren-227` is green, repeat token setup (Section 1), poll budget env vars (`V3_POLL_MAX_BODIES`, `V3_POLL_MAX_DOCS_PER_BODY`), `seedBodiesFromRegistry`, `backfillV2DocumentMeta`, and initial V3 polling on production (`befitting-flamingo-587`), let V3 ingestion populate `v3Matters`, and **then** run `backfillLegacyRedirects`:
   ```bash
   # Prod (only after 72-hour dev staging soak passes)
   npx convex env set --prod V3_POLL_MAX_BODIES 12
   npx convex env set --prod V3_POLL_MAX_DOCS_PER_BODY 4
   npx convex run --prod v3/watchers:seedBodiesFromRegistry '{}'
   npx convex run --prod v3/watchers:backfillV2DocumentMeta '{"batchSize":100}'
   # Paginate with {"cursor":"<nextCursor>","batchSize":100} until isDone is true

   # Trigger initial V3 poll so v3WorkQueue & v3Matters populate before legacy redirect backfill
   npx convex run --prod v3/poll:pollDueV3Bodies '{"force":true}'
   ```
   Then update `newsroom/.env` to point at production (`befitting-flamingo-587`) and restart both services with `docker compose up -d --build`, re-running the `docker inspect` and `docker exec` token-isolation checks above. Once the production workers have ingested initial documents and populated `v3Matters`, run the legacy redirect backfill before flipping `readerMode` to `'v3'`:
   ```bash
   # Prod — run AFTER V3 ingestion has populated v3Matters
   npx convex run --prod v3/watchers:backfillLegacyRedirects '{"batchSize":100}'
   # Paginate with {"cursor":"<nextCursor>","batchSize":100} until isDone is true
   ```

### Failing Over Both Services to a Portable Linux VM

Both `newsroom-writer` and `newsroom-reviewer` are stateless apart from their separate ephemeral cache volumes (`newsroom_writer_cache` and `newsroom_reviewer_cache`). To fail over if Dell Agent is offline or under maintenance:

1. Provision any Linux VM with Docker Compose and copy `newsroom/` plus a scoped `newsroom/.env` (`chmod 600 .env`) pointing `CONVEX_SITE_URL` at the same Convex deployment with both strictly separated tokens (`V3_NEWSROOM_TOKEN` and `V3_REVIEWER_TOKEN`) and distinct failover identities:
   - `NEWSROOM_WORKER_ID=vm-failover-newsroom-writer-1`
   - `NEWSROOM_REVIEWER_ID=vm-failover-newsroom-reviewer-1`
2. Start both services and verify hardening + token isolation:
   ```bash
   cd newsroom
   docker compose up -d --build
   docker inspect public-parish-newsroom-writer public-parish-newsroom-reviewer --format \
     '{{.Name}} User={{.Config.User}} ReadOnly={{.HostConfig.ReadonlyRootfs}} CapDrop={{.HostConfig.CapDrop}} NoNewPriv={{.HostConfig.SecurityOpt}}'
   docker exec public-parish-newsroom-writer sh -c 'test -z "${V3_REVIEWER_TOKEN:-}"'
   docker exec public-parish-newsroom-reviewer sh -c 'test -z "${V3_NEWSROOM_TOKEN:-}"'
   ```
3. Convex automatically expires orphaned writer leases from `dell-agent-newsroom-writer-1` via `reclaimExpiredLeases` (and expired pending-review leases from `dell-agent-newsroom-reviewer-1` inside `claimPendingReviews`), fences out any stale `leaseToken` if the old containers recover mid-flight, and hands every unfinished job and staged review cleanly to `vm-failover-newsroom-writer-1` and `vm-failover-newsroom-reviewer-1` with **0 lost work**.
4. After an extended outage (longer than `maxAttempts` backoff windows), inspect `/studio` (`studioNewsroomStatus`) and `v3WorkQueue` for any `dead`-letter jobs and re-enqueue any that failed due to host downtime.

---

## 4. Flip `v3CutoverConfig` & Verify Live Experience

Always cut over in two stages: **reader traffic first (`alertsMode: 'paused'`)**, then enable V3 alerts (`alertsMode: 'v3_live'`) once the web & mobile checks pass. Note that Convex rejects `{"readerMode":"v2","alertsMode":"v3_live"}`—`readerMode: 'v3'` must be active before enabling `alertsMode: 'v3_live'`.

### Pre-Cutover Production Deployment (Required Before Production Stage A)

Merging to `main` does **not** deploy production. Before running any `--prod` cutover command:

1. Ensure the reviewed V3 changes are merged to `main` with a clean working tree.
2. Trigger the **`Deploy production`** GitHub Actions workflow manually (`workflow_dispatch`). It runs verification, deploys the Convex backend + static web bundle to `befitting-flamingo-587` (`www.publicparish.com`), and runs automated smoke checks.
3. Confirm production tokens (Section 1), `V3_POLL_MAX_BODIES` / `V3_POLL_MAX_DOCS_PER_BODY`, `seedBodiesFromRegistry`, `backfillV2DocumentMeta`, initial `v3/poll:pollDueV3Bodies '{"force":true}'` ingestion into `v3Matters`, post-ingestion `backfillLegacyRedirects`, persistent host systemd units (`install-systemd.sh` + `loginctl enable-linger`), and active `newsroom-writer` / `newsroom-reviewer` containers pointed at `befitting-flamingo-587` are healthy before flipping `v3CutoverConfig`.

### Stage A — Flip reader mode to V3 (alerts paused)

Use the owner-authenticated `/studio` V3 control or run the internal mutation on the target deployment:

```bash
# Dev verification first (woozy-wren-227)
npx convex run v3/public:setCutoverConfigInternal '{"readerMode":"v3","alertsMode":"paused"}'

# Production cutover (befitting-flamingo-587 — ONLY after 72-hour dev soak passes)
npx convex run --prod v3/public:setCutoverConfigInternal '{"readerMode":"v3","alertsMode":"paused"}'
```

### Stage B — Operator Smoke Checklist

Verify every surface on both desktop and a real phone viewport (`<= 390px` wide) without installing an app:

1. **Home Feed (`/`)**:
   - Upcoming hearings within 0-7 days float to the top with clear deadlines.
   - Zero stale past agendas and zero `awaiting_record` / `record_missing` items appear in the main feed.
   - Rapides Parish and other active parishes render crisp plain-English cards with Typed Visual Blocks.
2. **Matter Detail (`/matter/$slug`)**:
   - Every dollar figure, vote tally, and deadline resolves to a stored source document quote, page/section locator, and official URL.
   - Corrections (`v3Corrections`, including `video_to_minutes`) display visibly alongside preserved original evidence.
3. **Awaiting & Missing Records (`/awaiting` & Top-Level Nav)**:
   - Confirm `/awaiting` is reachable directly from the primary navigation on both desktop and mobile viewports.
   - Post-meeting items awaiting official minutes appear honestly in Awaiting Results with checked sources and next check date.
   - Past-lag missing records show checked portals and PRR readiness.
4. **Trackers (`/trackers` & `/tracker/$slug`)**:
   - Confirm V3 trackers list active matters, linked timelines, and verified outcomes without broken V2 receipt links.
   - Confirm tracker-level follow controls work cleanly.
5. **Following (`/following`)**:
   - Follow a Louisiana parish and a tracker, reload, and verify personalized updates render V3 matters and upcoming deadlines cleanly (with alert signup available for empty parish feeds).
6. **Legacy Redirects (`/receipt/$slug`)**:
   - Open at least 3 previously shared V2 `/receipt/$slug` links and verify O(1) resolution via `v3LegacyRedirects` (`backfillLegacyRedirects` / `resolveLegacyReceiptSlug`) to the corresponding `/matter/$slug` page with no 404s.
7. **V3 Ask (`/ask`)**:
   - Ask a specific parish dollar/date question and confirm V3 Ask answers cite stored V3 matters and archived official records (including OCR'd PDFs and video transcripts when applicable) with exact page/section locators, and label general Louisiana process context separately as background.
8. **Studio Health (`/studio`)**:
   - Verify `studioNewsroomStatus` shows active `newsroom-writer` and `newsroom-reviewer` activity, healthy `v3GateLogs`, `ocr_pdf` and `ingest_doc` progress with zero unexpected `dead` jobs, and `cutoverConfig.readerMode === 'v3'`.

### Stage C — Enable AgentMail-Backed V3 Alerts

Once Stage B passes cleanly:

```bash
npx convex run --prod v3/public:setCutoverConfigInternal '{"readerMode":"v3","alertsMode":"v3_live"}'
```

When `alertsMode === 'v3_live'`, Convex runs the AgentMail-backed V3 alert crons with per-subscriber/matter/cadence idempotency keys:
- **`v3 instant alerts`** (every 15 minutes, `internal.v3.alerts.dispatchV3Alerts` with `{ cadence: 'instant' }`) for urgent upcoming hearings and `alertEligible` verified public matters.
- **`v3 weekly roundups`** (Mondays `0 14 * * 1` UTC — 8 a.m. Central in winter, 9 a.m. in summer — `internal.v3.alerts.dispatchV3Alerts` with `{ cadence: 'weekly' }`) for weekly/both subscribers.
- **`v3 reconcile alert deliveries`** (every 30 minutes, `internal.v3.alerts.reconcileV3Deliveries`) reconciling queued/in-flight AgentMail deliveries to settled status without duplicate sends.

Run `npm run smoke:production` and record the baseline nightly scorecard:

```bash
npm run smoke:production
npx jiti scripts/v3-nightly-eval.ts --harness v3.0.0
```

---

## 5. Instant Rollback & Post-24h V2 Code Retirement

### Instant Rollback (Sub-second, Zero Redeploy)

If any reader issue, redirect mismatch, alert regression, or feed anomaly appears, flip immediately back to V2 with alerts paused:

```bash
npx convex run --prod v3/public:setCutoverConfigInternal '{"readerMode":"v2","alertsMode":"paused"}'
```

Setting `alertsMode: 'paused'` causes the V3 instant alert cron (`v3 instant alerts`) and the Monday weekly roundup cron (`v3 weekly roundups`) to fail closed immediately before any subscriber lookup or outbound email send. The delivery reconciler (`v3 reconcile alert deliveries` / `reconcileV3Deliveries`) intentionally **keeps running** during `paused` and rollback so any already-queued AgentMail messages continue settling to `sent` or `failed` (and late bounces still record suppressions) without sending any new emails.

> **Warning — V2 Sender Re-Activation on Rollback:** Rolling `readerMode` back from `'v3'` to `'v2'` immediately lifts the V3 mutual-exclusion guard on V2 senders (`email/alerts:deliver` and `email/released`). Verify that any V2 alert switches or released-delivery permits remain paused if you want **all** outbound emails halted during incident diagnosis.

Verify rollback took effect:

```bash
npx convex run --prod v3/public:getCutoverConfig '{}'
# Expect: { "readerMode": "v2", "alertsMode": "paused", ... }
```

Both split newsroom containers can be paused safely without data loss while diagnosing, then resumed once fixed:

```bash
cd newsroom
docker compose stop newsroom-writer newsroom-reviewer

# Resume after diagnosing:
docker compose start newsroom-writer newsroom-reviewer
```

### Final V2 Code Retirement (After 24-Hour Production Smoke Check)

Only after V3 has served production traffic cleanly for at least 24 hours with zero critical gate, redirect, or AgentMail alert/reconciler regressions:

1. **Tag the final V2 snapshot** so rollback history is permanently preserved (`scripts/v3-retire-v2.sh --apply` refuses to run without this tag):
   ```bash
   git tag -a v2-final -m "Final V2 production snapshot before V3 code retirement"
   ```
2. **Inspect the dry-run retirement plan** (default mode makes no edits):
   ```bash
   ./scripts/v3-retire-v2.sh
   ```
   Confirm the script's exact allowlist behavior:
   - **No directory-wide wildcards:** targets only the explicit 6-file `STANDALONE_V2_ALLOWLIST`:
     - `convex/pipeline/coverage/boarddocs.ts`
     - `convex/pipeline/coverage/boarddocsHtml.ts`
     - `convex/pipeline/handoff.ts`
     - `convex/pipeline/handoffRecords.ts`
     - `convex/pipeline/handoff.test.ts`
     - `convex/pipeline/packets.ts`
   - **Shared modules kept intact:** `convex/schema.ts`, `convex/pipeline/*Schema.ts` & `tables.ts`, `convex/pipeline/reading*.ts`, `convex/receipts/locators.ts`, `convex/receipts/money.ts`, `convex/receipts/quotes.ts`, `convex/sources/registry.ts`, `convex/email/*` (shared AgentMail delivery & subscriber infrastructure), and `convex/v3/*`.
   - **Automated reference safety scan:** scans `convex/`, `src/`, `evals/`, and `scripts/` and refuses to proceed if any active import or `api.*`/`internal.*` reference remains to any allowlisted file.
3. **Apply retirement on a clean working tree** (checks clean git tree + `v2-final` tag + 0 references, runs `git rm` on the 6 allowlisted files, and runs `npm run typecheck` automatically; does **not** commit or push):
   ```bash
   ./scripts/v3-retire-v2.sh --apply
   ```
4. **Verify crons, proofs, and build before opening the retirement PR**:
   ```bash
   npm run verify
   npx jiti scripts/v3-proof-runner.ts --proof all
   npx vitest run evals/v3/liveSplitHttp.test.ts
   ```
   Confirm `convex/crons.ts` retains the V3 queue/watcher/poll crons (`v3 promote delayed jobs`, `v3 reclaim expired leases`, `v3 sweep overdue matters`, `v3 poll due bodies`) and the AgentMail-backed V3 alert crons (`v3 instant alerts`, `v3 weekly roundups`, `v3 reconcile alert deliveries`), cleaning up any obsolete V2-only alert/pipeline crons only if flagged and reviewed, then commit the V2 retirement as its own focused PR once approved.
