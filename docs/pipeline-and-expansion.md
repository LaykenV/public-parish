# How Public Parish processes records and expands across Louisiana

Add local sources across all 64 parishes now. Release useful coverage as
each source checks out. Videos have their own schedule. Build the mobile
app in parallel and keep shared links usable on the web. Work on other
states or a federal product can wait until residents across Louisiana
regularly use, trust and recommend Public Parish.

[Check quality](#independent-20-decision-check) · [Find coverage gaps](#where-to-look-for-records) ·
[Add a source](#add-a-source) · [See measured costs](#benchmarks-and-costs)

December 17 review. Read the [production audit](pipeline-audit-2026-12-17.md),
[20-action sample](pipeline-pilot-2026-12-17.md), [pipeline design](pipeline-plan.md)
and [V2 launch plan](v2-launch.md). The new pipeline is still in planning.

## What a resident should be able to do

A neighbor texts a link about a rezoning. Within a minute, a resident
should know what changed, whether the vote is still ahead, where to read
the proposal and how to follow it. When a council defers the vote, show
the new date. When it votes, make the outcome reachable from the same link.

- On a phone, test the shared web link without an app installed. Open the
  citation, return to the receipt and find the next step. Check that going
  back to the feed preserves the parish, topics and reading position.
- Build the app around nearby changes, upcoming chances to speak and
  outcomes for the things people follow. Give residents control of alert
  timing. Compare a real alert with the source. Would the recipient know
  what changed and whether there is still time to act?
- Keep a dated receipt for each verified change. Connect them in trackers
  and put the latest change first. Separate proposals, votes, awards,
  contracts, payments and completed work. When a date passes, check the
  minutes or next filing. If the result is unknown, name the missing record
  and invite a source or correction. Verify it and show what changed.
- Test [feed ranking](../convex/receipts/ranking.ts) with competing items.
  Can a hearing tomorrow surface above a repeated project announcement?
  Does a deferral replace the old date? Can a resident still find the vote?
  Check for duplicate or stale alerts separately from the home feed.

## Independent 20-decision check

Model tests start with documents we already have. This check also catches
decisions we missed entirely.

1. Ask an independent reviewer to choose 20 consequential decisions from
   official agendas, minutes and filings **before opening Public Parish**.
   Include small communities, several parishes and different kinds of bodies.
   Include decisions with upcoming deadlines and ones with published results.
2. Freeze the list and cutoff date. For each decision, record the parish,
   body, official link and page, earliest known posting date, date a resident
   needed to act, expected place to find it and latest documented status.
   Leave unknown dates open.
3. On a real phone, start where a resident would look. Score each question
   separately. Save the receipt or tracker link and evidence for any gap.

   | Question                  | What to check                                                                                          |
   | ------------------------- | ------------------------------------------------------------------------------------------------------ |
   | Did we find it in time?   | Compare when the record became public, when the receipt appeared and any deadline.                     |
   | Did we get it right?      | Check the place, body, dates, dollars, status and quote against the original.                          |
   | Could a resident find it? | Check the expected parish, topic, tracker and feed position. Note what buried it.                      |
   | Did we follow through?    | Compare the latest available record with what the resident sees. Check for a changed date or a result. |

4. Keep all 20 decisions in the results. Report passes, misses and unknowns
   for each question. Separate a record the public body hasn't posted from
   a record we failed to find. A missing result stays unknown. An unsupported
   claim about that result is a factual error.
5. Trace misses through the source list, retrieval, text extraction,
   triage, review, parish assignment, tracker links, ranking and alerts.
   Check archived and flagged records too. Save examples, correct the
   affected pages and turn reproducible errors into tests. Recheck fixes
   against the original list and use a fresh sample for the next assessment.

## Processing pipeline and models

The December 2026 redesign (PR #317) routes documents by impact. Review
uses a different model and provider from extraction.

| Role                      | Convex Env Var      | Model                      | Provider Route                                    | Effort | Job                                                                             |
| ------------------------- | ------------------- | -------------------------- | ------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| Triage gate               | `MODEL_DECISION_ID` | `google/gemini-decision-1` | Direct Gemini Decisions API (`/v1beta/decisions`) | n/a    | Routes each fetched document into `archive_only`, `standard`, or `high_heat`.   |
| Standard extraction & Ask | `MODEL_STANDARD_ID` | `google/gemini-4-hydrogen` | Direct Gemini API (`GEMINI_API_KEY`)              | `low`  | Extracts normal impactful receipts and answers Ask + inbound email questions.   |
| High-heat extraction      | `MODEL_PRIMARY_ID`  | `google/gemini-4-neon`     | Direct Gemini API (`GEMINI_API_KEY`)              | `low`  | Extracts high-stakes records (rate hikes, major tax breaks, big audits/grants). |
| Fact-check reviewer       | `MODEL_REVIEW_ID`   | `meta/muse-ember-1.1`      | OpenRouter (`OPENROUTER_API_KEY`)                 | `high` | Verifies every figure, date, entity, status, and quote against the source text. |

### Implementation notes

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
- The [triage gate](../convex/receipts/triageGate.ts) starts with the
  model's choice. At `pImpact >= 0.30`, it upgrades `archive_only` to
  `standard`. At `pImpact < 0.25 && pRoutine > 0.85`, it forces
  `archive_only`. A failed call falls back to `standard`. When the gate
  is disabled, extraction uses `high_heat`. Ask can still find skipped
  records marked `no_receipts` in `sourceDocuments` via `search_extractedText`.

## How receipts and Ask use evidence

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

## Benchmarks and costs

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

## Where to look for records

Compare `PARISH_SLUGS` in [the validators](../convex/validators.ts) with
`SOURCES` in [the registry](../convex/sources/registry.ts). Count distinct
local `jurisdictionSlug` values. The `louisiana` bucket holds state sources.
One source can have several listings, such as the Rapides Parish Police
Jury and Alexandria City Council. Check each one.

For every parish, list its council or police jury, municipalities, school
boards, utilities and special districts. Look for the bodies that decide
taxes, zoning, roads, drainage, household bills and public contracts. Find
the records that show what happened after an agenda item, including
minutes, signed contracts, payment reports and audits.

Show residents which bodies and records we check, when the last check
succeeded and what we know is missing. Verify the listings, run history
and public receipts before describing coverage. A working budget page can
mask a broken meeting portal. A signup or a state filing alone tells us
nothing about local monitoring.

### State records that affect a parish

Look for sheriffs, assessors, district attorneys and small districts in
Legislative Auditor reports (`lla`) and State Bond Commission filings
(`state-bond-commission`). Check industrial exemptions in `led-bci`.
For future `affectedParishes` support, require a citation and deterministic
validation for each parish named in the record. Keep the original state
source visible in local feeds and alerts. Test ambiguous names and filings
that involve more than one parish.

Other sources to investigate include enacted capital outlay (HB 2),
DOTD final contract awards and legislative fiscal notes.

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

### Follow-up on the December 11 checks

- The Bossier City feed now points to [City Council minutes](https://www.bossiercity.org/AgendaCenter/City-Council-7).
  The probe found 26 links and parsed the December 1 minutes directly. The old
  listing covered the Administrative Council. Ask and receipts use the heading
  on those archived records to identify that body.
- Lafayette's [council page](https://www.lafayettela.gov/your-government/city-and-parish-councils/)
  linked to OnBase. The document portal timed out on December 11. We found
  no official substitute that day. The adapter limits each request to 15 seconds,
  retries a quick server or connection failure once, and keeps working meeting
  dates when another date fails. The probe found five separate budget links.
  Recheck OnBase before claiming current meeting coverage.
- Studio Health shows partial runs and failed extractions separately from
  flagged drafts. It warns when the failure list reaches its row or byte
  limit. The local probe reports empty listings and partial date failures,
  even when another listing works.
- Verify the corrected Bossier City listing and minutes in production before
  claiming council coverage. Check the body name on older receipts.

### December 17, 2026 registry snapshot

The [registry](../convex/sources/registry.ts) defined 29 sources. Six were
statewide and 23 were local across 13 parishes. This snapshot records
configuration. Check Studio Health for current runs and verify what
residents can actually find.

#### Statewide sources

- `lpsc`: Louisiana Public Service Commission (utility rates, Entergy/Cleco/SWEPCO, data centers)
- `lla`: Louisiana Legislative Auditor (audits of parishes, cities, school boards, sheriffs, and districts across all 64 parishes)
- `led-bci`: Louisiana Board of Commerce and Industry (ITEP industrial tax breaks)
- `cpra`: Coastal Protection and Restoration Authority
- `jlcb`: Joint Legislative Committee on the Budget
- `state-bond-commission`: Louisiana State Bond Commission (parish, city, school-board, and district bonds and tax elections statewide)

#### Local sources and gaps to check

| Parish               | Bodies in the registry                                                                                                                                    | Adapter notes                                                                             | Gaps to check                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Orleans**          | New Orleans City Council (incl. Utility/Entergy NOLA & Budget), Sewerage & Water Board of New Orleans (`orleans-swbno`)                                   | `legistar_json` + `html` (Azure Blob PDFs)                                                | NOLA Public Schools (Simbli `S=36031512`)                                |
| **East Baton Rouge** | Metro Council & Planning Commission, EBR Parish School Board (`ebr-school-board`, compact vote minutes)                                                   | `html` (CivicPlus) + `diligent_json`                                                      | Baker, Central, Zachary city councils                                    |
| **Lafayette**        | City-Parish Council (OnBase + budget), Lafayette Parish School Board (`lafayette-school-board`)                                                           | `lafayette_onbase` (on-prem, intermittent timeouts) + `html` (GovStack) + `diligent_json` | Check OnBase availability before claiming current meeting coverage       |
| **Calcasieu**        | Calcasieu Parish Police Jury (`calcasieu-police-jury`), Lake Charles City Council, Sulphur City Council (`calcasieu-sulphur`)                             | `html` (Granicus S3 + CivicPlus) + `civicclerk_json`                                      | Calcasieu Parish School Board (`cpsb.org`)                               |
| **Bossier**          | Bossier Parish Police Jury (`bossier-police-jury`), Bossier City Council minutes (`City-Council-7`), Bossier Parish School Board (`bossier-school-board`) | `html` (direct PDFs + CivicPlus) + `diligent_json`                                        | Verify published City Council minutes                                    |
| **Tangipahoa**       | Tangipahoa Parish Council, Tangipahoa Parish School Board (`tangipahoa-school-board`)                                                                     | `civicclerk_json` + `diligent_json`                                                       | Hammond City Council (WordPress posts)                                   |
| **Ascension**        | Ascension Parish Council, City of Gonzales Council (`ascension-gonzales`, 2-page scanned OCR)                                                             | `civicclerk_json` + `html`                                                                | Ascension Parish School Board (BoardDocs `apsb`)                         |
| **Ouachita**         | Ouachita Parish Police Jury (`ouachita-police-jury`), West Monroe Board of Aldermen                                                                       | `html` (`<base href>` + Revize CDN + CivicPlus)                                           | Monroe City Council (`monroela.us` returns 403), Ouachita School Board   |
| **Rapides**          | Rapides Parish Police Jury, Alexandria City Council                                                                                                       | `html` (WordPress PDFs)                                                                   | Rapides Parish School Board (BoardDocs `rpsb`), Pineville (Municode 403) |
| **Livingston**       | Livingston Parish Council                                                                                                                                 | `html` (CivicPlus)                                                                        | Livingston Parish School Board (`lpsb.org`), Denham Springs              |
| **St. Bernard**      | St. Bernard Parish Council                                                                                                                                | `html` (CivicPlus)                                                                        | St. Bernard Parish School Board (Simbli)                                 |
| **Plaquemines**      | Plaquemines Parish Council                                                                                                                                | `html` (CivicPlus)                                                                        | Plaquemines Parish School Board (Simbli `S=36031623`)                    |
| **Vermilion**        | Vermilion Parish Police Jury (incl. SpaceX/local notices)                                                                                                 | `html` (direct PDFs)                                                                      | Vermilion Parish School Board (BoardDocs `vpsb`)                         |

### Direct PDF extraction and Firecrawl usage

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

### Municipal and school board adapters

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

### Alerts, storage and home totals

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
- The home page reads one stored snapshot. Publishing and tracker updates
  queue a refresh after five seconds. A 30-minute job initializes the snapshot
  and retries interrupted work. Rebuilds read up to 250 pages of 200 verified
  receipts, hottest first. A repeated dollar figure counts once per place and
  once per tracker. The 500-row fallback applies only before the first
  snapshot. If either limit is reached, the overview marks totals as capped
  and checks for parishes missing from the scan. To initialize totals
  manually, run `receipts/public:rebuildOverview` once.

### Local sources to investigate

These scouting notes can help with parallel work. Check the full parish
list for gaps, including rural bodies missing from these notes. Recheck
each portal before relying on it.

- **Greater New Orleans and the River Parishes.** Jefferson Parish Council,
  Kenner, Gretna and Jefferson Parish Schools. St. Charles Parish Council
  and School Board. St. John the Baptist and St. James budgets and industrial
  tax exemptions.
- **Northshore and Florida Parishes.** St. Tammany Parish Council, Slidell,
  Covington, Mandeville and the school board (Diligent `stpsb`). Washington,
  St. Helena, East Feliciana and West Feliciana.
- **Northwest Louisiana and I-49.** Caddo Parish Commission, Shreveport
  City Council and Caddo Parish School Board. DeSoto, Webster and Natchitoches.
- **Bayou and coastal parishes.** Terrebonne's post-Granicus portal and
  school board. Lafourche Parish Council, Thibodaux and the school board
  (Diligent `mylpsd`). St. Mary and Assumption.
- **Acadiana.** Check parish government, city councils and school boards
  in Iberia and New Iberia, St. Landry and Opelousas, and Acadia and Crowley.
  Include St. Martin and Evangeline.
- **Other leads.** Beauregard, Vernon, Allen, Jefferson Davis, Cameron,
  Lincoln (Ruston), Richland (data center decisions), Iberville, West Baton
  Rouge, Pointe Coupee and Avoyelles.

## Add a source

1. Scout the parish's full body list locally (parish council/police jury,
   anchor cities, school board, major utilities) using plain HTTP or
   `firecrawl-local` (0 cloud credits). Prefer structured JSON APIs
   (`diligent_json`, `civicclerk_json`, `legistar_json`) or compact (<25 MiB)
   born-digital PDFs over giant packets or JS-heavy portals.
2. Add each source to `convex/sources/registry.ts` with conservative
   `maxDocsPerRun` (2 to 3) and `cadenceHours` (24 to 48), and update
   `convex/parishReference.ts` with the verified official portal URLs.
   Update the [public coverage notes](../src/features/about/source-lookup.tsx)
   and their [tests](../e2e/about.spec.ts) when a gap changes.
   Check how many sources will come due each hour. The [scheduler](../convex/sources/run.ts)
   starts at most `MAX_SOURCES_PER_TICK` per hour. Watch for overdue checks
   as the registry grows.
3. Probe the live listings locally without AI tokens or Firecrawl Cloud
   credits. Substitute the new slugs in this example.
   ```sh
   npm run probe:source -- orleans-parish state-bond-commission
   ```
   Confirm `DIRECT PDF OK (0 Firecrawl credits)` (or deliberately budget a
   small scanned PDF) and verify redirect hosts are in `allowedHosts`.
4. Add unit/fixture tests in `convex/sources/sources.test.ts` and run
   `npm run verify`.
5. Follow the [release rules](../AGENTS.md#pull-requests). Once authorized,
   open a PR, merge to `main` and run the manual `Deploy production` workflow.
   Run `npm run smoke:production` yourself after the workflow.
6. For an authorized source release, check the spending allowance first.
   Seed the production registry
   (`npx convex run --prod sources/store:seed`) and run each new slug
   (`npx convex run --prod sources/run:runSource '{"slug":"lpsc"}'` shows
   the syntax). Wait for the workers to finish. Inspect Studio Health for
   partial runs, failures and flagged drafts.
7. Compare recent official records with the parish feed, tracker and cited
   pages on a phone. Verify the body, dates, dollars and status. Check
   that old imports won't trigger instant alerts. Record unresolved gaps
   and recheck the next scheduled run.
