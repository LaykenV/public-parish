# How Public Parish processes records and expands across Louisiana

Add local sources across all 64 parishes now. Release useful coverage as each
source checks out. Videos have their own schedule. Build the mobile app in
parallel and keep shared links usable on the web. Other states or federal work
can wait until residents across Louisiana regularly use, trust and recommend
Public Parish.

[Check quality](#independent-20-decision-check) · [Find coverage gaps](#where-to-look-for-records) ·
[Add a source](#add-a-source) · [See measured costs](#benchmarks-and-costs)

**v2 operator guides:** [Backfill & release runbook](v2-backfill.md) ·
[Coverage & benchmarks](v2-coverage.md) · [Models & cost controls](v2-models.md) ·
[Packet reader & OCR](v2-reader.md) · [History & link review](v2-review.md) ·
[Follows & alert delivery](v2-delivery.md)

## What a resident should be able to do

A neighbor texts a link about a rezoning. Within a minute, a resident should
know what changed, whether the vote is still ahead, where to read the proposal
and how to follow it. When a council defers the vote, show the new date. When
it votes, make the outcome reachable from the same link.

- Test shared web links on a phone without an app installed. Open the citation,
  return to the receipt and confirm going back preserves the parish, topics and
  reading position.
- Keep a dated receipt for each verified change, connected in trackers with the
  latest verified change first. Separate proposals, votes, awards, contracts,
  payments and completed work. Stop saying "Vote coming" once the listed day
  passes: show the past date and name any missing record instead of inferring a
  vote.
- Never present mixed tracker totals as facts in Ask or share cards; keep cited
  amounts on original receipts.
- Test [feed ranking](../convex/receipts/ranking.ts) with competing items
  (upcoming hearings vs. repeated announcements, deferrals, stale/duplicate
  alerts).

## Independent 20-decision check

Model tests start with documents we already have. This check also catches
decisions we missed entirely.

1. Ask an independent reviewer to choose 20 consequential decisions from
   official agendas, minutes and filings **before opening Public Parish**.
   Include small communities, several parishes, different kinds of bodies,
   upcoming deadlines and published results.
2. Freeze the list and cutoff date. Record parish, body, official link and
   page, earliest known posting date, action deadline, expected place to find
   it and latest documented status. Leave unknown dates open.
3. On a real phone, start where a resident would look. Score each question
   separately and save the receipt/tracker link or gap evidence.

   | Question                  | What to check                                                                                          |
   | ------------------------- | ------------------------------------------------------------------------------------------------------ |
   | Did we find it in time?   | Compare when the record became public, when the receipt appeared and any deadline.                     |
   | Did we get it right?      | Check the place, body, dates, dollars, status and quote against the original.                          |
   | Could a resident find it? | Check the expected parish, topic, tracker and feed position. Note what buried it.                      |
   | Did we follow through?    | Compare the latest available record with what the resident sees. Check for a changed date or a result. |

4. Keep all 20 decisions in the results. Report passes, misses and unknowns per
   question. Separate an unposted record from a missed one. A missing result
   stays unknown; an unsupported claim about it is a factual error.
5. Trace misses through sources, retrieval, text extraction, triage, review,
   parish assignment, tracker links, ranking and alerts (including archived and
   flagged records). Turn reproducible errors into tests, recheck against the
   original list, and freeze a fresh sample for the next assessment.

## Processing pipeline and models

Documents are routed by impact. Independent review always runs on a different
model and provider from extraction.

| Role                      | Convex Env Var      | Model                      | Provider Route                                    | Effort | Job                                                                             |
| ------------------------- | ------------------- | -------------------------- | ------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| Triage gate               | `MODEL_DECISION_ID` | `google/gemini-decision-1` | Direct Gemini Decisions API (`/v1beta/decisions`) | n/a    | Routes each eligible item/doc into `archive_only`, `standard`, or `high_heat`.  |
| Standard extraction & Ask | `MODEL_STANDARD_ID` | `google/gemini-4-hydrogen` | Direct Gemini API (`GEMINI_API_KEY`)              | `low`  | Extracts normal impactful receipts and answers Ask + inbound email questions.   |
| High-heat extraction      | `MODEL_PRIMARY_ID`  | `google/gemini-4-neon`     | Direct Gemini API (`GEMINI_API_KEY`)              | `low`  | Extracts high-stakes records (rate hikes, major tax breaks, big audits/grants). |
| Fact-check reviewer       | `MODEL_REVIEW_ID`   | `meta/muse-ember-1.1`      | OpenRouter (`OPENROUTER_API_KEY`)                 | `high` | Verifies every figure, date, entity, status, and quote against the source text. |

### Implementation notes

- **Provider routing & billing:** Gemini calls use the direct Gemini API on GCP
  credits (`GEMINI_API_KEY`); Meta Muse Ember runs via OpenRouter
  (`OPENROUTER_API_KEY`). Every call goes through
  [provider.ts](../convex/ai/provider.ts), logs to `aiUsageLogs`, and respects
  the spending guard. `MUSE_OPENROUTER_MODEL` may override the OpenRouter wire
  slug (e.g., `meta/muse-ember-1.1:free`) while `MODEL_REVIEW_ID` stays
  `meta/muse-ember-1.1`; remove it (`npx convex env remove MUSE_OPENROUTER_MODEL`
  and `--prod`) when the promo ends.
- **Thinking-token billing:** [chatCompletions.ts](../convex/ai/chatCompletions.ts)
  folds unlisted direct-Gemini thinking tokens into billed `completionTokens`
  without double-counting OpenRouter.
- **High-effort review:** `REVIEW_REASONING_EFFORT = 'high'` in
  [pipeline.ts](../convex/receipts/pipeline.ts) eliminates verdict enum-flips
  seen at lower efforts (0 false positives on clean golden drafts, 6/6
  contradictions caught on the trap set).
- **Tightened backfill & triage controls** ([policy.ts](../convex/pipeline/policy.ts),
  [triageGate.ts](../convex/receipts/triageGate.ts),
  [models.ts](../convex/pipeline/models.ts)):
  - Backfills default to a **30-day window** (`backfillWindowDays`, 1–90).
    `undated` and older `context` (prior 35-day cycle) archives default to
    **`archive_only` ($0)** unless explicitly opted in.
  - `isProceduralBoilerplate` skips paid triage only for short housekeeping
    items that match its entire allowlist pattern (260 characters or fewer).
  - The [triage gate](../convex/receipts/triageGate.ts) promotes an archive
    recommendation to standard review when `pImpact >= 0.45` or the impact
    score reaches 3 on Gemini's fractional 0–4 scale. See the
    [model rules](v2-models.md#tightened-cost-and-routing-gates) for routine
    items and high-heat routing.
  - The item worker keeps hearing notices, comment deadlines, meeting
    changes, formal outcomes and followed matters in review even when the
    gate recommends archiving them.
  - Ask searches archived `no_receipts` records in `sourceDocuments` via
    `search_extractedText`.

## How receipts and Ask use evidence

Both [extractionPrompt.ts](../convex/receipts/extractionPrompt.ts) and
[ask.ts](../convex/ask.ts) are calibrated against `evals/goldenSet.ts`:

- **Receipts (phone-first):** Lead with dollar or bill impact in plain English
  (8th-grade level), round headline figures (`$6.3M`) while keeping exact
  figures in citations, use plain-text labeled bullets (`The money: ...`,
  `What happens next: ...`) with no raw markdown `**`, and explicitly state what
  the record omits (missing tally, no household estimate).
- **Ask:** Open with a blunt plain-English answer in sentence one, then exact
  figures, docket/ordinance numbers, dates/times/addresses and explicit gaps.
  Search verified receipts first, then archived `no_receipts` `sourceDocuments`
  (linking directly to the PDF, never a broken `/receipt/` link). Inject
  official portals from [parishReference.ts](../convex/parishReference.ts) only
  when the question asks about public comment, attendance, agendas or contacts.

## Benchmarks and costs

Deterministic checks run in `npm run verify` via `evals/goldenSet.test.ts`.
Live golden-set benchmarks are opt-in:

```sh
RUN_LIVE_EVAL=1 npx vitest run evals/liveBenchmark.test.ts
```

Golden set (6 documents, 2026-12-10):

| Stage             | Model                              | Accuracy / Style                    | Avg Latency | Paid Cost / 1k calls |
| ----------------- | ---------------------------------- | ----------------------------------- | ----------- | -------------------- |
| Triage gate       | `google/gemini-decision-1`         | 6/6 lanes, 0 false negatives        | 0.26s       | $0.11                |
| Standard extract  | `google/gemini-4-hydrogen` (`low`) | 3/3 `checkDraft`, 100% style        | 8.3s        | $13.34               |
| High-heat extract | `google/gemini-4-neon` (`low`)     | 3/3 `checkDraft`, 87% style         | 23.0s       | $29.66               |
| Ask v2            | `google/gemini-4-hydrogen` (`low`) | 3/3 verbatim quotes, 100% style     | 4.2s        | $6.16                |
| Fact-check review | `meta/muse-ember-1.1` (`high`)     | 0 false positives, 6/6 trap catches | 3.8s        | $2.79–$3.76          |

The [backfill forecast](v2-models.md#cost-forecast) uses average charges
from the December 17 trials. Price the current inventory and check the
actual mix of models in a capped pilot before raising a budget.

## Where to look for records

Compare `PARISH_SLUGS` in [validators.ts](../convex/validators.ts) with
`SOURCES` in [registry.ts](../convex/sources/registry.ts) (live production) and
[launchScope.ts](../convex/pipeline/launchScope.ts) for the 13 launch parishes
and statewide sources. Run `npm run v2:plan` for the current scope and check
[coverage gaps](v2-coverage.md).

For every parish, inventory its council/police jury, municipalities, school
boards, utilities and special districts—plus records that prove outcomes after
an agenda (minutes, orders, contracts, payments, audits). Show residents which
bodies are checked, the last successful check and known gaps. Never count a
signup, state filing or registry row as local monitoring.

- **Statewide sources:** `lpsc` (+ docket adapters `lpsc-u-37882`,
  `lpsc-u-37425`), `lla` (Legislative Auditor), `led-bci` (ITEP), `cpra`,
  `jlcb`, `state-bond-commission` (+ outcomes). Placing a state decision in a
  parish feed requires verified local proof (see [v2-review.md](v2-review.md#state-decisions-in-parish-feeds)).
- **Direct PDF extraction & Firecrawl cap:**
  [fetchNode.ts](../convex/sources/fetchNode.ts) runs one Node action per new
  document; [pdfText.ts](../convex/sources/pdfText.ts) streams up to 25 MiB,
  verifies `%PDF-` bytes, archives in Convex File Storage, and extracts text
  via `unpdf` at **0 Firecrawl credits**.
  [firecrawlLedger.ts](../convex/sources/firecrawlLedger.ts) falls back to
  Firecrawl OCR only on low-text/garbled/blocked files within
  `FIRECRAWL_MONTHLY_CREDIT_CAP` (default 3,500/month of the 5,000 plan).
- **Reusable adapters** ([adapters.ts](../convex/sources/adapters.ts) and
  `convex/pipeline/coverage/`): `html` (CivicPlus, Granicus, WordPress, Revize),
  `legistar_json` (New Orleans), `civicclerk_json` (Ascension, Tangipahoa, Lake
  Charles, West Monroe), `diligent_json` (EBR, Lafayette, Bossier, Tangipahoa,
  Vermilion, Zachary school boards; scouted for St. Tammany `stpsb` and
  Lafourche `mylpsd`), plus Simbli/BoardDocs coverage notes in
  [v2-coverage.md](v2-coverage.md).
- **Alerts, storage & home totals:** "All Louisiana" uses one paginated
  `targetKey: 'all'` follow. Instant alerts suppress historical records dated
  > 14 days before publication. Home totals read a cached snapshot refreshed
  > after publish/tracker updates and every 30 minutes (manual rebuild:
  > `npx convex run receipts/public:rebuildOverview`).
- **Next parishes to scout:** Jefferson, St. Charles, St. John, St. James;
  St. Tammany, Washington, Felicianas; Caddo/Shreveport, DeSoto, Webster,
  Natchitoches; Terrebonne, Lafourche, St. Mary, Assumption; Iberia, St. Landry,
  Acadia, St. Martin, Evangeline; Richland, Lincoln, Beauregard, Vernon, Allen,
  Jeff Davis, Cameron, Iberville, WBR, Pointe Coupee, Avoyelles.

## Add a source

1. Scout the parish's full body list locally using plain HTTP or
   `firecrawl-local` (0 cloud credits). Prefer structured APIs (`diligent_json`,
   `civicclerk_json`, `legistar_json`) or compact (<25 MiB) born-digital PDFs.
2. Add the source to `convex/sources/registry.ts` (conservative `maxDocsPerRun`
   2–3, `cadenceHours` 24–48), update `convex/parishReference.ts`, and update
   [source-lookup.tsx](../src/features/about/source-lookup.tsx) +
   [about.spec.ts](../e2e/about.spec.ts) when a gap changes. Check hourly
   scheduler load (`MAX_SOURCES_PER_TICK` in [run.ts](../convex/sources/run.ts)).
3. Probe live listings locally with 0 AI tokens and 0 Firecrawl Cloud credits:
   ```sh
   npm run probe:source -- orleans-parish state-bond-commission
   ```
   Confirm `DIRECT PDF OK (0 Firecrawl credits)` and verify redirect hosts are
   in `allowedHosts`.
4. Add fixture tests in `convex/sources/sources.test.ts` and run
   `npm run verify`.
5. Follow [AGENTS.md pull request rules](../AGENTS.md#pull-requests). Once
   authorized, merge to `main`, run the manual `Deploy production` workflow,
   and run `npm run smoke:production`.
6. Check the spending allowance, seed production
   (`npx convex run --prod sources/store:seed`), run new slugs
   (`npx convex run --prod sources/run:runSource '{"slug":"lpsc"}'`), and
   inspect `/studio` Health for partial runs, failures and flagged drafts.
7. Spot-check recent official records against the parish feed, tracker and
   cited pages on a phone. Verify old imports cannot trigger instant alerts and
   record unresolved gaps.
