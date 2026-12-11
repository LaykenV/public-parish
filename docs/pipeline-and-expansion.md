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

### Current Footprint (8 Sources)

Defined in `convex/sources/registry.ts`:

- **3 parish sources:** Lafayette (`lafayette-parish`), Rapides
  (`rapides-parish`), East Baton Rouge (`east-baton-rouge-parish`).
- **5 statewide agencies:** LPSC (`lpsc`), Louisiana Legislative Auditor
  (`lla`), LED Board of Commerce & Industry (`led-bci`), CPRA (`cpra`), and
  JLCB (`jlcb`).

### Next Bottleneck: Firecrawl PDF Credits

LLM cost is no longer the limiting factor for statewide expansion. The next
bottleneck is **Firecrawl PDF scraping** (`convex/sources/adapters.ts`, which
spends 1 Firecrawl credit per PDF page up to 20 pages per document) plus the
maintenance cost of bespoke one-off scrapers.

### Phase 1: Cut PDF Retrieval Cost Before Scaling Wide

- Add direct text-layer PDF extraction (for example `unpdf` or `pdf-parse` in a
  Convex Node action) for born-digital PDFs (most parish agendas, ordinances,
  and LLA audits).
- Fall back to Firecrawl only when extracted text is empty/garbled (scanned OCR
  PDFs) or when a listing page requires JS rendering/anti-bot handling.
- Target outcome: ~80–90% reduction in Firecrawl credit usage per new source.

### Phase 2: Reusable Municipal Platform Adapters

Most Louisiana parishes share a small set of agenda/document vendors. Build
reusable adapters in `convex/sources/adapters.ts` so each adapter unlocks 10–20
parishes via config-only entries in `convex/sources/registry.ts`:

- **CivicPlus AgendaCenter:** Already works with the existing `html` listing
  adapter (used for East Baton Rouge).
- **Legistar / Granicus JSON API:** Covers major parish/city councils with
  clean structured JSON and direct PDF attachment links.
- **BoardDocs / Diligent Community:** Covers many Louisiana parish school
  boards (property tax renewals, bond issues, millages, construction bids).

### Phase 3: Population-Wave Parish Rollout

Expand in population waves so resident coverage rises fastest, prioritizing
**parish council / police jury** and **school board** meetings first (the two
bodies that drive local taxes, utility franchises, and major contracts):

- **Wave A (next 10 parishes — pushes coverage past 70% of Louisiana residents):**
  1. Orleans Parish
  2. Jefferson Parish
  3. St. Tammany Parish
  4. Caddo Parish
  5. Calcasieu Parish
  6. Ascension Parish
  7. Livingston Parish
  8. Ouachita Parish
  9. Terrebonne Parish
  10. Tangipahoa Parish
- **Wave B (mid-sized parishes & regional hubs):** Bossier, St. Landry,
  Iberia, Acadia, Lafourche, Vermilion, St. Charles, St. Bernard, St. Martin,
  Bossier/Shreveport school & utility boards.
- **Wave C (remaining parishes):** Long-tail CivicPlus/WordPress/Police Jury
  portals, aided by statewide sources below so every parish still has active
  receipts even where local portals are PDF scans or paper-only.

### Phase 4: High-Leverage Statewide Feeds

Adding 2–3 statewide agencies produces receipts across all 64 parishes at once:

- **Louisiana Legislature (`legis.la.gov`):** High-impact fiscal notes, tax
  bills, insurance bills, and capital outlay appropriations.
- **Louisiana DEQ / Industrial Permits (EDMS / public notices):** Major air,
  water, and industrial expansion notices tied to specific parishes.
- **State Bond Commission / DOTD:** Parish-level debt authorizations, local tax
  elections, and highway/bridge project awards.

### Checklist for Onboarding Each New Source

1. Scout the official listing URL, allowed hosts, and document link pattern;
   prefer structured JSON/RSS feeds or direct PDF links over JS-heavy portals.
2. Add the source entry to `convex/sources/registry.ts` with conservative
   `maxDocsPerRun` (2–3) and `cadenceHours` (24–48).
3. Add a compact verified portal/meeting entry to `convex/parishReference.ts`
   so Ask can answer "how do I attend / comment?" for that parish.
4. Seed and run once on dev (`woozy-wren-227`):
   ```sh
   npx convex run sources/store:seed
   npx convex run sources/run:runSource '{"slug":"<new-slug>"}'
   ```
5. Inspect triage routing (`archive_only` vs `standard` vs `high_heat`),
   reviewer flag rate, and citation quality on dev.
6. Run `npm run verify`, open a PR, merge to `main`, run the manual
   `Deploy production` workflow, and verify with `npm run smoke:production`.
