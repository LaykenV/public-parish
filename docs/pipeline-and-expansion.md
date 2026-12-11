# Pipeline Architecture & Statewide Expansion Plan

This document records the December 2026 pipeline redesign (PR #317), its
calibrated golden-set benchmarks, and the roadmap for expanding Public Parish
beyond its initial 8 sources to all 64 Louisiana parishes.

## 1. Processing Pipeline & Model Stack

Public Parish runs a tiered, non-GPT model stack split across two independent
providers so the reviewer never shares a model or provider with the extractor:

| Role                      | Convex Env Var      | Model                      | Provider Route                                    | Effort | Job                                                                             |
| ------------------------- | ------------------- | -------------------------- | ------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| Triage gate               | `MODEL_DECISION_ID` | `google/gemini-decision-1` | Direct Gemini Decisions API (`/v1beta/decisions`) | n/a    | Routes each fetched document into `archive_only`, `standard`, or `high_heat`.   |
| Standard extraction & Ask | `MODEL_STANDARD_ID` | `google/gemini-4-hydrogen` | Direct Gemini API (`GEMINI_API_KEY`)              | `low`  | Extracts normal impactful receipts and answers Ask + inbound email questions.   |
| High-heat extraction      | `MODEL_PRIMARY_ID`  | `google/gemini-4-neon`     | Direct Gemini API (`GEMINI_API_KEY`)              | `low`  | Extracts high-stakes records (rate hikes, major tax breaks, big audits/grants). |
| Fact-check reviewer       | `MODEL_REVIEW_ID`   | `meta/muse-ember-1.1`      | OpenRouter (`OPENROUTER_API_KEY`)                 | `high` | Verifies every figure, date, entity, status, and quote against the source text. |

### Key Implementation Details

- **No Convex AI Gateway or GPT models:** All Gemini traffic hits the direct
  Gemini API using Google Cloud credits (`GEMINI_API_KEY`), and Meta Muse Ember
  runs via OpenRouter (`OPENROUTER_API_KEY`). Every call goes through
  `convex/ai/provider.ts`, logs usage to `aiUsageLogs`, and respects the AI
  spending guard.
- **OpenRouter `:free` promo override:** `MUSE_OPENROUTER_MODEL` can override
  the wire model sent to OpenRouter (for example `meta/muse-ember-1.1:free`)
  while `MODEL_REVIEW_ID` stays `meta/muse-ember-1.1`. When the free window
  ends, remove `MUSE_OPENROUTER_MODEL` on dev and prod (`npx convex env remove
MUSE_OPENROUTER_MODEL` and `--prod`) to fall back cleanly to paid
  `meta/muse-ember-1.1` with no code deploy.
- **Thinking-token billing:** Direct Gemini OpenAI-compatible responses omit
  thinking tokens from `completion_tokens` while including them in
  `total_tokens`. `convex/ai/chatCompletions.ts` folds those unlisted thinking
  tokens into billed `completionTokens` without double-counting OpenRouter.
- **Why review runs at `high` reasoning:** Live A/B tests on `muse-ember-1.1`
  showed that `low` and `medium` reasoning occasionally wrote `"UNSUPPORTED"`
  in the note while flipping the structured JSON `verdict` to `"supported"`. At
  `high` reasoning (`REVIEW_REASONING_EFFORT = 'high'` in
  `convex/receipts/pipeline.ts`), that enum-flip vanished: 0 false positives
  across clean golden drafts and 6/6 contradictions caught on the fake-approved
  trap in 3.1s–5.8s (~$2.80–$3.80 per 1,000 paid reviews).
- **Recall-first triage gate (`convex/receipts/triageGate.ts`):**
  `gemini-decision-1` scores every document before extraction. Routine items
  (ceremonial proclamations, clean routine audits, small routine purchases)
  only skip extraction when `pImpact < 0.25 && pRoutine > 0.85`; anything with
  `pImpact >= 0.30` never skips. Transient triage errors fail open to
  `standard`. Skipped records are stored as `no_receipts` in `sourceDocuments`
  and remain searchable by Ask via the `search_extractedText` search index.

## 2. Calibrated Copy & Ask Grounding Rules

Both extraction (`convex/receipts/extractionPrompt.ts`) and Ask
(`convex/ask.ts`) are calibrated against the golden set in `evals/goldenSet.ts`:

- **Receipts (phone-first and scannable):**
  - Lead with the bottom-line dollar or bill impact in plain English.
  - Round figures for fast mobile reading (`$6.3M`, `$3.98M`) while keeping
    exact figures in the citations and source quotes.
  - Use plain-text labeled bullets (`The money: ...`, `What happens next: ...`)
    with no raw markdown `**` bolding (receipt bullets render as plain text).
  - Explicitly call out what the official record omits (missing vote tally,
    no per-household estimate, etc.) rather than guessing or doing unasked math.
- **Ask (blunt opener + rich concrete details):**
  - Open with a direct, plain answer in sentence one, then give exact figures,
    qualifiers, ordinance/docket numbers, dates/times/addresses, and explicit
    gap callouts.
  - Search verified receipts first; if fewer than two direct matches exist,
    search archived `no_receipts` official `sourceDocuments` via
    `search_extractedText` and render archived citations directly to the
    official PDF without broken `/receipt/` links.
  - Inject verified official meeting/portal links from
    `convex/parishReference.ts` **only** when the question asks about public
    comment, attendance, agendas, or official contacts (zero prompt bloat on
    ordinary factual questions).

## 3. Golden-Set Evals & Measured Economics

Deterministic style and validation checks run in `npm run verify` via
`evals/goldenSet.test.ts`. Live provider benchmarks are opt-in:

```sh
RUN_LIVE_EVAL=1 npx vitest run evals/liveBenchmark.test.ts
```

Measured on 2026-12-10 against the 6 golden documents (3 impactful + 3 routine):

| Stage             | Model                              | Accuracy / Style                    | Avg Latency | Paid Cost / 1k calls |
| ----------------- | ---------------------------------- | ----------------------------------- | ----------- | -------------------- |
| Triage gate       | `google/gemini-decision-1`         | 6/6 lanes, 0 false negatives        | 0.26s       | $0.11                |
| Standard extract  | `google/gemini-4-hydrogen` (`low`) | 3/3 `checkDraft`, 100% style        | 8.3s        | $13.34               |
| High-heat extract | `google/gemini-4-neon` (`low`)     | 3/3 `checkDraft`, 87% style         | 23.0s       | $29.66               |
| Ask v2            | `google/gemini-4-hydrogen` (`low`) | 3/3 verbatim quotes, 100% style     | 4.2s        | $6.16                |
| Fact-check review | `meta/muse-ember-1.1` (`high`)     | 0 false positives, 6/6 trap catches | 3.8s        | $2.79–$3.76          |

With the triage gate filtering routine records and tiered extraction routing
most remaining items to Hydrogen, blended LLM cost is roughly **$9.65 per 1,000
raw documents** (~$8.98 covered by Google Cloud Gemini credits, leaving <$0.70
cash per 1,000 raw documents). A $40/month Gemini credit budget covers roughly
4,400 raw documents/month.

---

## 4. Statewide Expansion Plan

### Current Footprint (19 Sources)

Defined in `convex/sources/registry.ts`:

- **13 local parish & city sources:** Lafayette (`lafayette-parish`), Rapides
  (`rapides-parish`), East Baton Rouge (`east-baton-rouge-parish`), Orleans /
  New Orleans City Council (`orleans-parish`, which also regulates Entergy New
  Orleans), Ascension (`ascension-parish`), Livingston (`livingston-parish`),
  Vermilion (`vermilion-parish`, feeding the SpaceX tracker), Calcasieu / City
  of Lake Charles (`calcasieu-lake-charles`), Tangipahoa (`tangipahoa-parish`),
  Bossier / Bossier City (`bossier-city`), St. Bernard (`st-bernard-parish`),
  Plaquemines (`plaquemines-parish`), and Ouachita / West Monroe
  (`ouachita-west-monroe`).
- **6 statewide agencies:** LPSC (`lpsc`), Louisiana Legislative Auditor
  (`lla`), LED Board of Commerce & Industry (`led-bci`), CPRA (`cpra`),
  JLCB (`jlcb`), and Louisiana State Bond Commission (`state-bond-commission`,
  approving parish/city/school-board bonds and local tax elections statewide).

### Direct PDF Extraction & Firecrawl Credit Guard (Completed)

To stay comfortably inside the 5,000 Firecrawl credits/month plan as source
count scales statewide:

- **Per-document Node worker (`convex/sources/fetchNode.ts`):** `runSource`
  (V8) lists and dedupes candidates, then schedules one `"use node"`
  `fetchAndStore` action per new document so each PDF gets its own 10-minute
  budget and 512 MiB heap without PDF bytes crossing the action boundary.
- **Direct born-digital PDF extraction (`convex/sources/pdfText.ts`):**
  Streams up to 25 MiB (`convex/sources/http.ts`), archives the original PDF
  bytes in Convex File Storage (`sourceDocuments.storageId`), and extracts the
  first 20 pages sequentially via `unpdf` with verified `[[Page N]]` markers
  at **0 Firecrawl credits**.
- **Mixed-packet OCR fallback + monthly cap (`convex/sources/firecrawlLedger.ts`):**
  Falls back to Firecrawl Cloud only when a PDF is scanned/mixed (>30% low-text
  pages or <200 chars), non-PDF HTML, oversized, or blocked. Reserves worst-case
  credits atomically before calling Firecrawl, settles actual credits afterward,
  and enforces `FIRECRAWL_MONTHLY_CREDIT_CAP` (default 3,500/month).
- **Zero-credit local scouting (`firecrawl-local` + `npm run probe:source`):**
  Use `firecrawl-local` for portal reconnaissance and `npm run probe:source -- <slug>`
  to verify listing filters and direct `unpdf` extraction locally with 0 AI
  tokens and 0 Firecrawl Cloud credits before enabling a source in production.

### Reusable Municipal Platform Adapters

Built in `convex/sources/adapters.ts`:

- **CivicPlus AgendaCenter (`html`):** Used by East Baton Rouge and Livingston
  (with automatic `_MMDDYYYY-` date extraction).
- **Legistar JSON API (`legistar_json`):** Used by New Orleans City Council
  (Orleans Parish), filtering by date window and body name with direct PDF links.
- **CivicClerk OData JSON API (`civicclerk_json`):** Used by Ascension Parish
  Council, keying document URLs by `fileId` so amended agendas ingest cleanly.
- **Next reusable adapter:** BoardDocs / Diligent Community for parish school
  boards (property tax renewals, millages, bond issues, major bids).

### Architecture Hardening Completed Before Scaling Wide

- **First-class `'all'` alert follows:** "All Louisiana" stores one follow row
  (`targetKey: 'all'`) instead of expanding to N parishes (avoiding the
  12-target signup cap), paginates `'all'` followers with native Convex cursors
  across continuations, and computes the weekly top 10 once per page.
- **Stale instant-alert guard:** `instantPlan` suppresses instant alert bursts
  for historical agendas/minutes whose `publishedDate` is older than 14 days
  while keeping `publishedAt` truthful.
- **Atomic document store + pipeline enqueue:** `storeDocumentAndProcess`
  inserts `sourceDocuments`, increments `docsFound`, and schedules
  `processForRun` in one transaction.
- **Exact parish availability & Ask geography:** `overview` checks parish
  existence past the 500-receipt cap so `ParishPicker` never hides a covered
  parish; `askQuery.ts` supports unambiguous Louisiana parishes/cities while
  guarding common-word false positives (`grant`, `union`, `allen`, `central`,
  etc.) and `ask.ts` searches statewide records alongside local parish records.

### Next Expansion Waves

- **Statewide parish attribution (`affectedParishes`):** Evidence-backed
  tagging so LLA audits, ITEP tax breaks, and State Bond Commission items also
  surface in the local parish feeds and alerts they affect.
- **Remaining Wave A parishes:** Jefferson (once a clean non-ASP.NET direct
  endpoint is verified), St. Tammany, Caddo Parish Commission / Shreveport,
  Calcasieu Police Jury / Lake Charles, Ouachita, Terrebonne (post-Granicus
  transition), Tangipahoa, and Bossier.
- **Parish school boards & additional statewide feeds:** Major parish school
  boards (millage/bond votes), Louisiana Legislature fiscal notes/HB 2, and
  DOTD contract awards.

### Checklist for Onboarding Each New Source

1. Scout the official listing URL, allowed hosts, and document link pattern
   locally (using `curl` or `firecrawl-local`, 0 cloud credits); prefer
   structured JSON APIs or direct born-digital PDFs over JS-heavy portals.
2. Add the source entry to `convex/sources/registry.ts` with conservative
   `maxDocsPerRun` (2–3) and `cadenceHours` (24–48).
3. Add a compact verified portal/meeting entry to `convex/parishReference.ts`
   so Ask can answer "how do I attend / comment?" for that parish.
4. Verify live with **zero AI tokens and zero Firecrawl credits**:
   ```sh
   npm run probe:source -- <new-slug>
   ```
5. Add unit/fixture tests in `convex/sources/sources.test.ts` and run
   `npm run verify`.
6. Open a PR, merge to `main`, run the manual `Deploy production` workflow,
   seed sources on prod (`npx convex run --prod sources/store:seed`), and
   verify with `npm run smoke:production`.
