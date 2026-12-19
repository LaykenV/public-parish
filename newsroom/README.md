# Public Parish V3 — Sandboxed Agentic Newsroom

Standalone, Dockerized worker package for the Public Parish V3 evidence-first newsroom. Runs on Dell Agent or any portable Linux VM with strict isolation:

- **Non-root container (`newsroom`)** with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, and `/tmp` tmpfs only.
- **No host repo mounts & no prod deploy keys.** In dev, only the writer can use the Dell’s Codex socket.
- **Scoped HTTP trust boundary.** Talks exclusively to `/api/v3/newsroom/*` endpoints on Convex using two strictly separated bearer tokens:
  - `V3_NEWSROOM_TOKEN` for claiming jobs, heartbeats, archiving documents, completing scanned-PDF OCR (`complete-ocr`), querying matters/docs, and submitting candidates.
  - `V3_REVIEWER_TOKEN` exclusively for clean-room `/api/v3/newsroom/attest` calls.
- **Tiered by task, not by trust.**
  - The dev override sends all writing to subscription Codex Astra at medium reasoning. Standalone Compose defaults to Gemini Helium through OpenRouter at high reasoning. Muse Ember 1.1 checks drafts separately at high reasoning. The `newsroom.model.usage` log records OpenRouter costs and token counts when supplied.
  - Frontier tier (local isolated `claude -p --output-format json` or `codex exec`) handles escalated high-impact, uncertain, or stuck items and deep outcome hunting.
  - Clean-room reviewer runs in an isolated context with **zero writer reasoning/scratchpad** and guarantees `reviewerProviderFamily !== writerProviderFamily`.

## Quick Start (Docker on Dell Agent or Linux VM)

1. Copy `.env.example` to `.env` and fill in your scoped tokens and endpoints:

   ```bash
   cp .env.example .env
   ```

2. Build and start the sandboxed daemon:

   ```bash
   docker compose up -d --build
   ```

3. Tail structured JSON logs (tokens and secrets are never logged):

   ```bash
   docker compose logs -f newsroom-writer newsroom-reviewer
   ```

## Astra as the dev writer

The Dell runs GPT-6.3-Astra at medium reasoning through the Codex CLI with its ChatGPT login. In `compose.codex.yml`, Astra reads the first document, searches for outcomes, handles escalations and repairs rejected drafts. The writer has no paid OpenRouter key. If the subscription is unavailable, the writer reports an error. The separate Muse reviewer still uses OpenRouter credits.

From `newsroom/`, install the persistent user systemd units (Firecrawl Local + `public-parish-codex.service`) once so the Dell survives reboots cleanly:

```bash
# Inspect resolved paths, rendered unit, and linger status without making changes
./install-systemd.sh --check

# Install into ~/.config/systemd/user/, daemon-reload, and enable units
./install-systemd.sh

# Ensure user services start at boot before login
sudo loginctl enable-linger "$USER"
```

After changing `codexHost.ts` or rebuilding `dist/`, run `./start-dev-codex.sh` as the signed-in Dell user; it automatically restarts the installed persistent `public-parish-codex.service` unit (falling back to the transient `public-parish-dev-codex` unit if not yet installed). Set `COMPOSE_FILE=docker-compose.yml:compose.codex.yml` and set `CODEX_HOST_GID` to the number from `id -g` in the private local `.env`. Run `docker compose up -d --build`. The override selects Codex and requires the dev deployment. The writer checks the socket at startup and fails if subscription access is unavailable.

After startup, check the `newsroom.cli.writer_runtime_ready` event. Both `bulkModel` and `frontierModel` should show `gpt-6.3-astra`, and `bulkEffort` should show `medium`. Check completed tasks with `journalctl --user -u public-parish-codex.service` (or `public-parish-dev-codex` if using the transient fallback).

The host checks for a ChatGPT login before each request. It accepts only the newsroom’s extraction, repair, outcome and adapter tasks. It runs Codex in an empty working directory, with a read-only sandbox and shell, web search, plugins and subagents disabled. Neither container mounts the host login. The reviewer has no socket. Check `systemctl --user status public-parish-codex.service` for service health. Stop it after stopping the dev writer with `systemctl --user stop public-parish-codex.service`.

## Firecrawl Local on the Dell

Install [Firecrawl Local](https://github.com/firecrawl/firecrawl/tree/main/apps/local) with `cargo install --locked firecrawl-local --version 0.1.1`. Chrome handles pages that need JavaScript. Run `./install-systemd.sh` (or `./start-dev-firecrawl.sh`) from `newsroom/` before starting the dev Compose stack. It installs persistent user services for the loopback API, private Unix socket, and Codex Astra bridge so they start automatically after reboot once `loginctl enable-linger "$USER"` is enabled. Run `./start-dev-codex.sh` after any change to the Codex host code, then start Compose with the dev override.

Only the writer mounts the socket directory. Firecrawl Cloud is off. The API listens on 127.0.0.1:3002 and refuses private destinations. Keep those defaults. A health check from the host is `curl --unix-socket "$XDG_RUNTIME_DIR/public-parish-firecrawl/scrape.sock" http://localhost/health`. Check all persistent services with `systemctl --user status public-parish-firecrawl.service public-parish-firecrawl-proxy.socket public-parish-codex.service`.

The writer uses POST /v2/scrape for portal discovery and scanned-PDF OCR. Convex fetches and archives official documents separately. When a portal lists many files, the writer selects up to two relevant links per matter and source. Incomplete selections cannot establish that a record is missing. A failed portal check without a verified outcome triggers a job retry.

The hourly V3 source poll (`v3 poll due bodies`) and 15-minute outcome sweep only schedule work that is due. Use Convex env vars `V3_POLL_MAX_BODIES` and `V3_POLL_MAX_DOCS_PER_BODY` to tune how many due bodies and documents per body are fetched per hourly poll pass across configured live bodies (currently 29 configured bodies across 13 Louisiana parishes + statewide, expanding as verified local sources are added; offline proof drills separately simulate 64-parish scale). The hourly V3 poll cron requires `SOURCE_MONITORING_ENABLED=true` and `readerMode: 'v3'` (or manual invocation via `v3/poll:pollDueV3Bodies '{"force":true}'`). The monitor runs independently. Check `v3/watchers:listDueBodiesForPoll` and the next check times on awaiting matters before diagnosing an idle queue.

## Scanned PDF OCR (`ocr_pdf`)

When Convex fetches an official PDF that contains little or no selectable text, it stores the verified PDF bytes with `needsOcr: true`, `pdfSha256`, and a signed `pdfUrl`, and enqueues an `ocr_pdf` job in `v3WorkQueue`:

1. `newsroom-writer` claims the `ocr_pdf` job and fetches the document metadata via `POST /api/v3/newsroom/doc`.
2. If `needsOcr !== true`, the job completes cleanly as a no-op. Otherwise `runOcrPdfJob` (`src/workflows/ocrPdf.ts`) requires `doc.pdfSha256` and the signed Convex `doc.pdfUrl`, downloads the archived PDF bytes from `doc.pdfUrl`, and verifies their SHA-256 matches `doc.pdfSha256` **before** running Firecrawl Local (`FIRECRAWL_LOCAL_URL`) against `doc.pdfUrl` (never scraping live `doc.url` unverified).
3. Optional local fallback: setting `NEWSROOM_OCR_PDFTOTEXT_FALLBACK=true` enables falling back to local `pdftotext` using those same SHA-256-verified PDF bytes when Firecrawl Local is unavailable or returns empty text. **Note:** `pdftotext` is not installed in the default slim container image and requires a host binary or custom container image.
4. Extracted text neutralizes all double brackets (`[[` / `]]`) first so spoofed markers in raw OCR output are never trusted. Physical `[[Page N]]` markers are emitted only when physical page boundaries exist (form-feed `\f` breaks or structured `pages[]`, preserving physical page numbers across blank pages); undifferentiated Firecrawl markdown emits `[[Section 1]]`. Formatted outputs exceeding 450,000 characters fail closed instead of silently truncating.
5. The writer posts the OCR text via `POST /api/v3/newsroom/complete-ocr` (`V3_NEWSROOM_TOKEN`) with `jobId`, `leaseToken`, `expectedPdfSha256`, `ocrEngine`, and optional `pageCount`. Convex verifies the lease and hash match and enqueues `ingest_doc` for extraction and clean-room review.

## Video Transcript Acquisition

`fetchAndArchiveVideoTranscript` (`src/workflows/videoWatcher.ts`) closes the meeting-video transcript gap with fail-closed safety and is wired into `newsroom/src/cli.ts`'s outcome source fetcher:

- **Fail-closed host allowlist:** Both `videoUrl` and `captionUrl` must use `https://` without credentials, resolve to non-private hosts (blocking loopback, RFC1918, link-local, IPv6 ULA, and `100.64.0.0/10` CGNAT), and match the caller's non-empty `allowedVideoHosts` list (exact host or `*.domain.tld`).
- **Direct captions:** Fetches `.vtt`, `.srt`, or Whisper `.json` caption URLs directly with `redirect: 'error'` and size/timeout caps.
- **Opt-in local CLI extraction:** `yt-dlp` (with `--ignore-config`) subtitle fetch and local `whisper` CLI are disabled by default and run only when explicitly enabled (`enableCliExtractor: true` or `NEWSROOM_VIDEO_CLI_ENABLED=true`). Subprocesses use Node `execFile` with `--` argument termination (never shell interpolation) and bounded timeouts. **Note:** `yt-dlp` and `whisper` are not installed in the default slim container image and require host or custom-image binaries.
- **Normalized archiving:** Every transcript feeds into `archiveVideoTranscript`, which sanitizes both cue text and Whisper `speaker` fields, emits standalone `[[Section HH:MM:SS]]` locator lines, and archives `docKind: 'video_transcript'` via `/api/v3/newsroom/archive-doc`.

## Checking packet coverage

For records of at least 400 characters the writer lists decisions across all archived text, then drafts four topics per call. It still reads the whole archived record on each pass. The list guides the writer. Only archived quotations count as evidence. When the same Astra runner handles both tiers, uncertainty and low confidence trigger another look. The separate reviewer checks every draft.

Compare indexed topics, processed candidates and unresolved items in the `newsroom.job.extraction` log with the counts in `newsroom.job.completed`. A completed packet can include rejected items. Large packets need more subscription time and paid review calls. An indexed topic can cover multiple related items or yield no decision.

For older OCR records without physical page markers, a citation such as `Section archive lines 1-32` refers to lines in the stored text. The server derives those ranges for the writer, reviewer and publication checks. A substantial record with no usable locators needs a reparse.

The poller rotates known links back into the per-body fetch budget. It checks the oldest attempt first, including failed links, and alternates discovery and rechecks when one download is allowed. An unchanged file creates no job. A new hash at the same URL creates a separate archive version and an ingestion job.

## Local Development (Node 22)

```bash
# Typecheck
npm run typecheck

# Run full Vitest suite (zero live network calls)
npm test

# Build dist/
npm run build

# Run a single polling pass
node dist/cli.js run-once

# Start the resilient worker daemon
node dist/cli.js start

# Scout a parish body portal and output a declarative v3Bodies contract patch
node dist/cli.js scout lafayette-parish-council --url https://example.gov/meetings

# Run the 4-step active outcome hunter for a specific matter key
node dist/cli.js hunt lafayette-parish-council:ord-2026-042
```

## Architecture

- `src/types.ts` — Shared V3 domain types matching `convex/v3/validators.ts` (matter states, event kinds, doc kinds, anchors, job types, 7 Typed Visual Blocks, and HTTP contracts).
- `src/hash.ts` — Canonical JSON serializer (recursively sorted keys, `undefined` omitted) and SHA-256 hex hashing (`computePayloadHash`, `computeEvidenceHash`).
- `src/convexClient.ts` — Scoped Convex V3 HTTP client with separate writer/reviewer bearer tokens, retry/timeout handling, and injectable `fetch`.
- `src/models/` — `provider.ts`, `bulkTier.ts`, `frontierTier.ts`, and `cleanRoomReviewer.ts`.
- `src/workflows/` — `ingestDoc.ts`, `ocrPdf.ts` (Firecrawl Local + optional SHA-256-verified `pdftotext` fallback -> `[[Page N]]` -> `complete-ocr`), `hunterLadder.ts` (4-step active outcome hunter + La. R.S. 44:1 PRR draft), `adapterFactory.ts` (declarative `v3Bodies` contract patches + fixtures), and `videoWatcher.ts` (allowlisted caption fetch / opt-in CLI extractor + timestamped `[[Section HH:MM:SS]]` normalizer).
- `src/worker.ts` & `src/cli.ts` — Resilient polling daemon with background lease heartbeats, graceful `SIGTERM`/`SIGINT` shutdown, exponential failure backoff, and CLI entrypoints.
