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

The six short test records gave an estimate of $9.65 per 1,000 excerpts.
Use the December 11 production sample for planning. It included 47 full
documents, with up to 20 pages or 80,000 characters read per PDF. Including
retries, the ledger recorded **$3.16 for 47 PDFs**, about **$67 per 1,000**
at that mix. Gemini accounted for about $62 per 1,000 and OpenRouter for
about $5. A $40 Gemini allowance would cover about 645 similar PDFs. Actual
charges depend on credits and promotions. The ledger is a usage estimate.

---

## 4. Statewide Expansion Strategy & Progress

### Product Strategy: Deep Parishes Over Thin Coverage

Instead of launching 40 parishes with one thin feed each, Public Parish expands
in **weekly or biweekly regional episodes ("Public Parish Expansion")** that
bring 3 to 5 parishes online with deep, multi-body coverage.

A **full-coverage parish** covers the bodies that actually set local taxes,
utility bills, and major contracts:

1. **Parish government:** Parish Council or Police Jury (parish budgets,
   roads, drainage, millages, zoning, contracts).
2. **Major cities/towns:** Anchor municipal councils where the parish is not
   consolidated (for example Lake Charles + Sulphur in Calcasieu, Bossier City
   in Bossier, Gonzales in Ascension, West Monroe + Monroe in Ouachita).
3. **Parish school board:** Often 40% to 60% of a homeowner's local property
   tax bill (millage renewals, bond issues, construction bids, superintendent
   and vendor contracts).
4. **Major local utilities & special districts:** Independent boards that
   control household bills or major capital spending (such as the Sewerage &
   Water Board of New Orleans).
5. **Sheriffs, Assessors, DAs, and small rural bodies:** Single elected
   officials rarely hold agenda-driven board meetings. Their public money trail
   comes primarily through **Louisiana Legislative Auditor (`lla`)** audits and
   **State Bond Commission (`state-bond-commission`)** borrowing/millage
   filings, which we already ingest statewide and will soon attribute back to
   individual parish feeds.

### December 11, 2026 production results

PR #318 added 11 sources, direct PDF extraction, the Firecrawl credit ledger,
statewide alert pagination, a 14-day limit for instant alerts on old documents,
and the local source probe. PR #319 added 10 more sources, including four
school boards using Diligent Community, three police juries, two city councils
and the Sewerage & Water Board of New Orleans.

- All 29 sources were active. An active source can have a broken listing or a
  stored document that failed extraction. Check Studio Health for both.
- Before retries, 27 sources had published 220 verified receipts. Four documents
  stopped after triage when the AI allowance ran out. The other 43 documents
  finished processing. The first 186 model calls cost $2.80 on the ledger.
- After the allowance renewal, we retried the four stored documents from the
  Lafayette and Tangipahoa school boards, Ouachita Parish Police Jury and
  Sulphur City Council. The 19 calls cost $0.36 and used no Firecrawl credits.
  Seven receipts passed review and three drafts stayed flagged. We checked all
  24 citations on the new public receipts. No failed documents remained.
- **28 sources had published 227 verified receipts across 13 parishes and
  statewide.** Bossier City had no published receipts. The parish police jury
  and school board account for Bossier coverage in this snapshot.
- Direct extraction handled 44 of the 47 PDFs. The other three used 6 Firecrawl
  credits, 0.12% of the 5,000-credit monthly plan. The app defaults to a
  3,500-credit monthly cap. At the same mix, 350 to 450 PDFs a month would
  cost about $24 to $30 in model usage and 45 to 58 Firecrawl credits. More
  scanned pages would raise OCR costs. This is a scenario, not a statewide
  volume forecast.

### Source and reporting changes pending deployment

- The Bossier City feed now points to [City Council minutes](https://www.bossiercity.org/AgendaCenter/City-Council-7).
  The probe found 26 links and parsed the December 1 minutes directly. The old
  listing covered the Administrative Council. Ask and receipts use the heading
  on those archived records to identify that body.
- Lafayette's [council page](https://www.lafayettela.gov/your-government/city-and-parish-councils/)
  still links to OnBase. The document portal timed out on December 11. We found
  no current official substitute. The adapter limits each request to 15 seconds,
  retries a quick server or connection failure once, and keeps working meeting
  dates when another date fails. The five budget links remain separate.
  Scheduled runs will check the portal again.
- Studio Health shows partial runs and failed extractions separately from
  flagged drafts. It warns when the failure list reaches its row or byte
  limit. The local probe reports empty listings and partial date failures,
  even when another listing works.
- After deployment, seed the registry and check the Bossier City minutes
  before announcing city coverage. Run `receipts/public:rebuildOverview`
  once or let the 30-minute maintenance job initialize the home totals.

### Current Footprint: 29 Sources (6 Statewide + 23 Local Across 13 Parishes)

Defined in `convex/sources/registry.ts`:

#### Statewide Agencies (6)

- `lpsc`: Louisiana Public Service Commission (utility rates, Entergy/Cleco/SWEPCO, data centers)
- `lla`: Louisiana Legislative Auditor (audits of parishes, cities, school boards, sheriffs, and districts across all 64 parishes)
- `led-bci`: Louisiana Board of Commerce and Industry (ITEP industrial tax breaks)
- `cpra`: Coastal Protection and Restoration Authority
- `jlcb`: Joint Legislative Committee on the Budget
- `state-bond-commission`: Louisiana State Bond Commission (parish, city, school-board, and district bonds and tax elections statewide)

#### Launched Parish Depth Matrix (13 Parishes, 23 Local Sources)

| Parish | Bodies Watched Today | Adapter / Notes | Remaining Local Depth Gaps |
| --- | --- | --- | --- |
| **Orleans** | New Orleans City Council (incl. Utility/Entergy NOLA & Budget), Sewerage & Water Board of New Orleans (`orleans-swbno`) | `legistar_json` + `html` (Azure Blob PDFs) | NOLA Public Schools (Simbli `S=36031512`) |
| **East Baton Rouge** | Metro Council & Planning Commission, EBR Parish School Board (`ebr-school-board`, compact vote minutes) | `html` (CivicPlus) + `diligent_json` | Baker, Central, Zachary city councils |
| **Lafayette** | City-Parish Council (OnBase + budget), Lafayette Parish School Board (`lafayette-school-board`) | `lafayette_onbase` (on-prem, intermittent timeouts) + `html` (GovStack) + `diligent_json` | Check OnBase availability before claiming current meeting coverage |
| **Calcasieu** | Calcasieu Parish Police Jury (`calcasieu-police-jury`), Lake Charles City Council, Sulphur City Council (`calcasieu-sulphur`) | `html` (Granicus S3 + CivicPlus) + `civicclerk_json` | Calcasieu Parish School Board (`cpsb.org`) |
| **Bossier** | Bossier Parish Police Jury (`bossier-police-jury`), Bossier City Council minutes (`City-Council-7`, fixed locally), Bossier Parish School Board (`bossier-school-board`) | `html` (direct PDFs + CivicPlus) + `diligent_json` | Confirm City Council minutes after deployment |
| **Tangipahoa** | Tangipahoa Parish Council, Tangipahoa Parish School Board (`tangipahoa-school-board`) | `civicclerk_json` + `diligent_json` | Hammond City Council (WordPress posts) |
| **Ascension** | Ascension Parish Council, City of Gonzales Council (`ascension-gonzales`, 2-page scanned OCR) | `civicclerk_json` + `html` | Ascension Parish School Board (BoardDocs `apsb`) |
| **Ouachita** | Ouachita Parish Police Jury (`ouachita-police-jury`), West Monroe Board of Aldermen | `html` (`<base href>` + Revize CDN + CivicPlus) | Monroe City Council (`monroela.us` returns 403), Ouachita School Board |
| **Rapides** | Rapides Parish Police Jury, Alexandria City Council | `html` (WordPress PDFs) | Rapides Parish School Board (BoardDocs `rpsb`), Pineville (Municode 403) |
| **Livingston** | Livingston Parish Council | `html` (CivicPlus) | Livingston Parish School Board (`lpsb.org`), Denham Springs |
| **St. Bernard** | St. Bernard Parish Council | `html` (CivicPlus) | St. Bernard Parish School Board (Simbli) |
| **Plaquemines** | Plaquemines Parish Council | `html` (CivicPlus) | Plaquemines Parish School Board (Simbli `S=36031623`) |
| **Vermilion** | Vermilion Parish Police Jury (incl. SpaceX/local notices) | `html` (direct PDFs) | Vermilion Parish School Board (BoardDocs `vpsb`) |

### Direct PDF Extraction & Firecrawl Credit Guard (Live)

To stay comfortably inside the 5,000 Firecrawl credits/month plan as source
count scales statewide:

- **Per-document Node worker (`convex/sources/fetchNode.ts`):** `runSource`
  (V8) lists and dedupes candidates, claims URLs in `sourceFetchAttempts`, and
  schedules one `"use node"` `fetchAndStore` action per new document so each
  PDF gets its own 10-minute budget and 512 MiB heap without PDF bytes crossing
  the action boundary. Runs stay open (`running`) until the final worker
  finishes so source health and `lastSuccessAt` stay truthful.
- **Direct born-digital PDF extraction (`convex/sources/pdfText.ts`):**
  Streams up to 25 MiB (`convex/sources/http.ts`), verifies `%PDF-` bytes
  before archiving raw PDFs in Convex File Storage (`sourceDocuments.storageId`),
  and extracts the first 20 pages sequentially via `unpdf` with verified
  `[[Page N]]` markers at **0 Firecrawl credits**.
- **Mixed-packet OCR fallback + monthly cap (`convex/sources/firecrawlLedger.ts`):**
  Falls back to Firecrawl Cloud (forcing `mode: 'ocr'` on scanned or garbled
  PDF text layers) only when a PDF has >30% low-text pages (on 4+ page docs),
  garbled ToUnicode font encoding, <200 chars, non-PDF HTML, oversize bytes, or
  a bot block. Reserves worst-case credits atomically before calling Firecrawl,
  settles actual credits afterward, and enforces `FIRECRAWL_MONTHLY_CREDIT_CAP`
  (default 3,500/month), visible in `/studio` Health.
- **Zero-credit local scouting (`firecrawl-local` + `npm run probe:source`):**
  Use `firecrawl-local` or plain HTTP for portal reconnaissance and
  `npm run probe:source -- <slug>` to verify listing filters, redirect hosts,
  and direct `unpdf` extraction locally with 0 AI tokens and 0 Firecrawl Cloud
  credits before shipping.

### Reusable Municipal & School-Board Adapters

Built in `convex/sources/adapters.ts`:

- **Direct HTML / CivicPlus / Granicus (`html`):** Supports `<base href>`
  resolution, CivicPlus `_MMDDYYYY-` dates, compact `YYYYMMDD` dates, dotted
  `M.D.YYYY` dates, and Granicus `AgendaViewer.php` redirects to compact S3
  agenda PDFs.
- **Legistar JSON API (`legistar_json`):** Used by New Orleans City Council
  (filtering by body name and date window with direct PDF links).
- **CivicClerk OData JSON API (`civicclerk_json`):** Used by Ascension,
  Tangipahoa, and Lake Charles, keying URLs by `fileId` and capping upper date
  bounds so future-year placeholder schedules never crowd out live agendas.
- **Diligent Community JSON API (`diligent_json`):** Used by East Baton Rouge,
  Lafayette, Bossier, and Tangipahoa school boards (and already scouted live
  for St. Tammany `stpsb` and Lafourche `mylpsd`). Queries
  `Services/MeetingsService.svc/meetings` + `/documents` and downloads direct
  born-digital PDFs at `/document/{Id}` with 0 Firecrawl credits.
- **Next reusable adapters to build when needed:**
  1. **Simbli (`simbli.eboardsolutions.com`)** and **BoardDocs (`go.boarddocs.com/la/...`)**
     for the Louisiana school boards not on Diligent Community (NOLA-PS,
     Plaquemines, St. Bernard, Ascension, Rapides, Vermilion, etc.).
  2. **ASP.NET / custom municipal portals** where justified by population
     (starting with Jefferson Parish Council).

### Architecture Hardening Completed

- **First-class `'all'` alert follows:** "All Louisiana" stores one follow row
  (`targetKey: 'all'`) and paginates `'all'` followers with native Convex
  `.paginate()` cursors across continuations, computing the weekly top 10 once
  per batch.
- **Stale instant-alert guard:** `instantPlan` suppresses instant alert bursts
  for historical agendas/minutes whose `publishedDate` is older than 14 days
  while keeping `publishedAt` truthful.
- **Atomic document store + failure backoff:** `storeDocumentAndProcess`
  inserts `sourceDocuments`, increments `docsFound`, and schedules
  `processForRun` in one transaction; `sourceFetchAttempts` prevents dead or
  duplicate URLs from starving a source or burning Firecrawl credits repeatedly.
- **Exact parish availability & Ask geography:** `overview` checks parish
  existence past the 500-receipt cap; `askQuery.ts` prefers explicit parish
  names over ambiguous common words (`grant`, `union`, `sulphur`, `monroe`,
  `central`, etc.) and `ask.ts` searches statewide records alongside local
  parish records.

### Backend work before the next expansion

1. **Home totals (pending deployment).** The home page reads one stored
   snapshot. Publishing and tracker updates queue a refresh after five seconds.
   A 30-minute job initializes the snapshot and retries interrupted work.
   Rebuilds read up to 250 pages of 200 verified receipts, hottest first.
   A repeated dollar figure counts once per place and once per tracker.
   The 500-row fallback applies only before the first snapshot. If either
   limit is reached, the overview marks totals as capped and checks for
   parishes missing from the scan.
2. **Evidence-backed `affectedParishes` attribution:** Teach extraction +
   deterministic verification to tag single-parish `lla` audits,
   `state-bond-commission` millages/bonds, and `led-bci` ITEP items with the
   parish(es) named in the official record, and include them in local parish
   feeds and alerts. This unlocks sheriffs, assessors, fire/drainage districts,
   and rural parishes across all 64 parishes from existing statewide feeds.

### Weekly / Biweekly "Public Parish Expansion" Episode Roadmap

Each episode targets 3 to 5 neighboring parishes with full multi-body depth
(parish government + major cities + school board where clean) so every video
delivers real local receipts immediately:

- **Episode 0 (December 11).** Announce 13 parishes plus statewide coverage.
  Use the 227-receipt snapshot and name the bodies covered. Hold the Bossier
  City Council claim until its corrected feed runs in production. Check
  Lafayette’s document portal before promising current council records.
- **Episode 1: Greater New Orleans & River Parishes (4 parishes):**
  **Jefferson Parish** (Council + Kenner + Gretna + Jefferson Parish Schools),
  **St. Charles Parish** (Council + School Board), **St. John the Baptist
  Parish**, and **St. James Parish** (industrial corridor / ITEP + parish
  budgets).
- **Episode 2: Northshore & Florida Parishes (5 parishes):**
  **St. Tammany Parish** (Council + Slidell + Covington + Mandeville + School
  Board `stpsb` already verified live on Diligent), **Washington Parish**,
  **St. Helena Parish**, **East Feliciana**, and **West Feliciana**.
- **Episode 3: Northwest Louisiana / I-49 Corridor (4 parishes):**
  **Caddo Parish** (Caddo Commission + Shreveport City Council + Caddo Parish
  School Board), **DeSoto Parish**, **Webster Parish**, and **Natchitoches
  Parish**.
- **Episode 4: Bayou & Coastal Parishes (4 parishes):**
  **Terrebonne Parish** (post-Granicus portal + School Board), **Lafourche
  Parish** (Council + Thibodaux + School Board `mylpsd` already verified live
  on Diligent), **St. Mary Parish**, and **Assumption Parish**.
- **Episode 5: Heart of Acadiana (5 parishes):**
  **Iberia Parish** (Council + New Iberia + School Board), **St. Landry
  Parish** (Council + Opelousas + School Board), **St. Martin Parish**,
  **Acadia Parish** (Police Jury + Crowley + School Board), and **Evangeline
  Parish**.
- **Episode 6: Southwest, Central & I-20 Corridors (remaining parishes +
  statewide attribution):** **Beauregard**, **Vernon**, **Allen**, **Jefferson
  Davis**, **Cameron**, **Lincoln** (Ruston), **Richland** (Meta data center
  local bodies), **Iberville**, **West Baton Rouge**, **Pointe Coupee**,
  **Avoyelles**, plus smaller rural parishes illuminated via LLA & State Bond
  Commission parish attribution.
- **Statewide Spending Add-Ons (interleaved as needed):** Enacted Capital
  Outlay (HB 2), DOTD final contract awards, and selected legislative fiscal
  notes.

### Checklist for Onboarding Each New Source / Expansion Episode

1. Scout the parish's full body list locally (parish council/police jury,
   anchor cities, school board, major utilities) using plain HTTP or
   `firecrawl-local` (0 cloud credits). Prefer structured JSON APIs
   (`diligent_json`, `civicclerk_json`, `legistar_json`) or compact (<25 MiB)
   born-digital PDFs over giant packets or JS-heavy portals.
2. Add each source to `convex/sources/registry.ts` with conservative
   `maxDocsPerRun` (2 to 3) and `cadenceHours` (24 to 48), and update
   `convex/parishReference.ts` with the verified official portal URLs.
3. Verify every new source live with **zero AI tokens and zero Firecrawl
   credits**:
   ```sh
   npm run probe:source -- <slug-1> <slug-2> ...
   ```
   Confirm `DIRECT PDF OK (0 Firecrawl credits)` (or deliberately budget a
   small scanned PDF) and verify redirect hosts are in `allowedHosts`.
4. Add unit/fixture tests in `convex/sources/sources.test.ts` and run
   `npm run verify`.
5. Open a PR, merge to `main`, run the manual `Deploy production` workflow,
   seed sources on prod (`npx convex run --prod sources/store:seed`), trigger
   initial runs for the episode's new slugs, and verify with
   `npm run smoke:production`.
