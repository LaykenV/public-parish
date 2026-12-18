# v2 launch coverage, school boards and benchmarks

The active v2 [launch scope](../convex/pipeline/launchScope.ts) covers **188
sources / 237 listings** (207 six-hourly, 30 daily) across 13 Louisiana
parishes and 9 statewide agencies, after pruning **16 dead-weight advisory,
procurement and static-tariff feeds** (down from 204 sources / 254 listings).
[Targeted checks](coverage-status.md) cleared 13 of the 34 gaps in the saved
run. Another 21 still need evidence. Recheck the whole roster before launch.

Run `npm run --silent v2:plan -- --sources` for exact agencies, URLs, intervals
and listing keys. Production uses `convex/sources/registry.ts` until a reviewed
release switches the reader.

## Active 13-parish and statewide scope

| Jurisdiction     | Sources | Listings |      6h |  Daily | Key bodies & notes                                                                                   |
| ---------------- | ------: | -------: | ------: | -----: | ---------------------------------------------------------------------------------------------------- |
| Ascension        |      12 |       12 |       9 |      3 | Parish council, Gonzales, planning/zoning, budgets, school board (BoardDocs gap), drainage/utilities |
| Bossier          |      12 |       18 |      15 |      3 | Police Jury (+ announcements), Bossier City (separate admin council), schools (Diligent), utilities & port |
| Calcasieu        |      14 |       15 |      13 |      2 | Police Jury (Granicus), Lake Charles, Sulphur, schools (+ news), ports & water                       |
| East Baton Rouge |      21 |       31 |      25 |      6 | Metro Council, planning, Baker/Central/Zachary/St. George, 4 school systems, sewer, port & CATS      |
| Lafayette        |      13 |       20 |      19 |      1 | City & Parish councils (separate; OnBase + upcoming), Broussard/Youngsville, schools, LUS/LEPA/water |
| Livingston       |      12 |       13 |      13 |      0 | Parish council, planning/zoning, Denham Springs, Walker, schools (Simbli + news), sewer & Ward 2 Water |
| Orleans          |      20 |       25 |      23 |      2 | City Council (Legistar), contracts/budget/planning, NOLA-PS (Simbli + actions), SWBNO, port & RTA    |
| Ouachita         |      15 |       22 |      17 |      5 | Police Jury, Monroe, West Monroe (CivicClerk), parish & Monroe City school systems, water & port     |
| Plaquemines      |       9 |       13 |      10 |      3 | Parish council (keep port meeting 703 separate), hearings/budget/ITEP, schools, port & water         |
| Rapides          |      10 |       12 |      12 |      0 | Police Jury, Alexandria, Pineville, schools (BoardDocs gap + calendar), Alexandria utilities & port  |
| St. Bernard      |      12 |       14 |      11 |      3 | Parish council, ordinances/resolutions, planning/zoning, schools (Simbli + charters), port & water   |
| Tangipahoa       |      16 |       20 |      19 |      1 | Parish council, Hammond, Ponchatoula, schools (Diligent), water, sewer & Port Manchac                |
| Vermilion        |      13 |       13 |      13 |      0 | Police Jury, Abbeville, permits, schools (Diligent), Abbeville/Twin Parish ports & freshwater        |
| Louisiana        |       9 |        9 |       8 |      1 | LPSC + `lpsc-u-37882`/`lpsc-u-37425`, LLA, LED-BCI, CPRA, JLCB, State Bond Commission + outcomes     |
| **Total**        | **188** |  **237** | **207** | **30** | **21 open after targeted checks** (smaller towns & minor districts stay in future backlog)        |

## School systems (all 17 districts)

The launch list covers all 17 public school systems across the 13 parishes
([evals/school-systems.json](../evals/school-systems.json)):

- **Diligent Community (`diligent.ts` / `diligentDiscovery.ts`):** Bossier,
  East Baton Rouge, Lafayette, Tangipahoa and Vermilion each run a
  `-school-documents` listing (66 days back / 60 ahead; ≤20 meetings, ≤36 HTML
  pages, ≤160 linked exhibits) alongside PDF packets. Watch for low-opacity
  `"Draft"` PNG watermarks on HTML minutes (see [v2-reader.md](v2-reader.md))
  and never assume a higher document ID means board adoption.
- **Simbli & BoardDocs gaps:** Simbli districts (Orleans, Central, Livingston,
  St. Bernard) and BoardDocs districts (Rapides `rpsb`, Ascension `apsb`,
  St. Bernard archive `sbpsb`) have partial/JS-rendered portals; `rapides-school-calendar`
  and `monroe-city-school-schedule` return calendars only. Keep BoardDocs item
  and roll-call verification in local owner review until an adapter exists.
- **Offline & live school checks** (`evals/school-gaps.json` holds 35 frozen
  examples across all 17 systems):
  ```sh
  npx vitest run convex/pipeline/coverage/diligent.test.ts convex/pipeline/coverage/schoolGaps.test.ts
  RUN_DILIGENT_SAMPLE=1 npx vitest run convex/pipeline/coverage/diligent.sample.test.ts
  ```

## Statewide sources and local effects

- **LPSC dockets (`convex/pipeline/coverage/state.ts`):** `lpsc` covers session
  agendas, supplements and minutes; `lpsc-u-37882` (Entergy/Meta Richland &
  Pointe Coupee plants) and `lpsc-u-37425` (earlier Laidley docket) query the
  read-only `/portal/PSC/` `DocketSearch`, `Docket_Documents` and `OrderSearch`
  POST endpoints (≤500 rows, ≤500 links/docket, 25 MiB fetch limit). Keep
  distinct motions (counsel, subpoena, intervention, settlement) separate;
  treat recordings/news as leads until minutes or a signed order verify the
  vote.
- **State Bond Commission & DOTD fixture (`evals/state-effects.json`):** 16
  checks across 15 events covering all 13 parishes (11 Bond Commission in the
  30-day window + 2 DOTD low bids + 2 October credit certificates; helpers in
  [v2-state-effects-lib.ts](../scripts/v2-state-effects-lib.ts)):
  ```sh
  npx vitest run convex/pipeline/coverage/state.test.ts convex/pipeline/coverage/stateOutcomes.test.ts
  npx eslint --no-ignore convex/pipeline/coverage/state*.ts   # ESLint ignores dirs named coverage by default
  ```
  A single explicit site or parish grant vote can qualify automatically. The
  Bond Commission and DOTD examples still need [review of the linked records](v2-review.md#state-decisions-in-parish-feeds).

## Independent benchmarks and service scorecard

- **Dec. 17 20-action diagnostic pilot:** Checked 20 independently picked
  actions against production (12 outside monitored bodies; of 8 monitored, 2
  Bossier outcomes matched, 1 Plaquemines agenda-only, 5 missed—including 2
  New Orleans 5–0 votes past the old 20-page cutoff). Fixed as regression
  examples; pick a fresh 20-action set for the next phone check per
  [pipeline-and-expansion.md](pipeline-and-expansion.md#independent-20-decision-check).
- **Frozen 13-parish sample (`evals/parish-sample.json`):** **69 targets across
  55 matters** from 56 documents / 32 bodies (SHA-256
  `e88f30fda0bbf7d46e2774a9103efaf6510867bcf79312a3336be338fdf6a73d`). Keep
  fixed—append new official examples to `extra` in the service ledger.
  With targeted rereads, 62 of 69 passages matched the frozen bytes and 53
  were in complete packets. Six published legacy citations passed the precise
  match test. Finding a passage does not prove that a resident can find the
  answer, follow the question or get an alert.

### Service scorecard

[scripts/v2-service.ts](../scripts/v2-service.ts) scores a private shadow month
against the frozen 69-target sample and launch targets (no network/DB/model):

```sh
export TMPDIR="$HOME/.cache/public-parish-v2/tmp"
mkdir -p "$TMPDIR"
npx jiti scripts/v2-service.ts > "$TMPDIR/initial-service.json"
npx jiti scripts/v2-service.ts --ledger "$run/ledger.json" --artifacts "$run/artifacts" \
  --out "$run/score.json" --require-pass
npx vitest run scripts/v2-service.test.ts --no-cache
```

Exit `0` = generated; `--require-pass` exits `2` while blocked (current status:
**blocked**—no full shadow month or paired resident journeys yet). Passing
requires:

- All 69 paired old-vs-new trials, more complete candidate journeys, 0 lost
  baseline journeys, 0 unsupported/false joins, and all 4 subject paths
  (school, land use, spending/utilities, state action with local effect) +
  unknown-answer control + distinct-matter control in every parish.
- Full Chicago calendar month with every 6-hour notice and daily channel check
  completed (no rolling gaps), spend within funded parish limits, and owner
  hours within cap.
- ≥95% (unrounded) of known-post notices visible within 12 hours and ≥24 hours
  before deadline (when posted ≥36 hours ahead), next-day outcome checks,
  updates or visible holds within 24 hours of accessible results, and 0
  forbidden/duplicate sends across instant (2h) and weekly (7d Monday)
  synthetic previews.
- Only `observed` artifacts with original SHA-256 bytes under `artifacts/` earn
  live credit (`simulated` earns none; never infer posting times from
  date-only stamps, meeting times or later fetches).
