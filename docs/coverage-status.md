# Launch listing checks, December 17, 2026

The release review found 34 incomplete checks in the [237 launch listings](v2-coverage.md)
across **188 configured sources** (13 parishes + 9 statewide agencies). I
rechecked the failures against the December 17 replay, saved public pages and
selected read-only requests. **12 checks passed after adapter changes. One more
passed on a fresh request. 21 remained open.**

Of those 21 open sources:

- **14 are parked as documented known gaps** in `knownGapSources`
  (`KNOWN_GAP_SLUGS`) in [launchScope.ts](../convex/pipeline/launchScope.ts)
  because their upstream portals return HTTP 403, browser challenges, redirect
  loops, expiring signed storage URLs, or have been superseded by a newer
  portal. They stay in the 188-source scope roster so archive lookups never
  break, while default runs (`allSources: true`) check the **174 active sources
  / 223 listings** (194 six-hourly, 29 daily).
  [publicCoverage.ts](../convex/pipeline/publicCoverage.ts) reports only sources
  included in the active generation (`run.sourceSlugs`), so parked known-gap
  sources are never falsely listed as checked.
- **7 stay ACTIVE** in default runs (`ouachita-port`, `orleans-planning`,
  `st-bernard-resolutions`, `led-bci`, `port-manchac-notices`,
  `vermilion-abbeville-port-notices`, `vermilion-freshwater-minutes`). They
  produce real public records; individual item holds stay visible in Studio
  without blocking sealing, release activation or unrelated publications.

All 13 launch parishes keep active local government and utility coverage after
excluding the 14 parked gaps, and 12 of 13 keep at least one active school
source (only Rapides Parish currently has both of its school portals parked
until reliable automated access exists). All 9 statewide sources remain active.

These are targeted discovery results. The original replay still records the
failures. I did not rerun all 237 listings. A link can still lead to an
unreadable packet. A meeting date does not establish when a file appeared.

## What changed

I compared each of the 12 results below with its original URL set in
`scoped/replay-01`. The adapters retained every original URL and found 28 more.

| Launch listing | Records after recheck | Evidence |
| --- | ---: | --- |
| `ebr-metro:0` and `:1` | 47 notices, 31 minutes | The 2027 CivicPlus category 3 response has an empty agenda table. Both checks still read the 2026 table. |
| `ebr-planning:0` and `:1` | 24 results, 11 minutes | Category 12 lists the January 25, 2027 preliminary agenda. Its minutes cell is empty and the agenda has no results. |
| `livingston-ward-two-water:0` | 27 | The district published a 2027 page with the correct heading and empty content area. An unrecognized attachment still triggers a gap. |
| `rapides-parish:1` and `rapides-jury-committees:0` | 39 jury records, 12 committee agendas | The 2027 page returned 404. The Police Jury year menu still lists 2026 and 2025, with no link to 2027. |
| `jlcb:0` | 11 | The committee homepage still directs readers to 2026 for current meeting files. The 2027 archive returned 404. |
| `cpra:0` | 31 | The 2027 URL repeated the 2026 archive. The separate upcoming calendar listed the January 13 board meeting without a PDF. The adapter checks that calendar for new files. |
| `plaquemines-port-budget:0` | 6, up from 2 | Searching both captions and file paths recovered three January 5 records and the November 17 budget hearing. The 2027 proposal and summary remain undated. The port sitemap lists the 2026 archive and no 2027 archive. The 2027 URL returned 404. |
| `ponchatoula-agendas:0` | 51, up from 50 | The public Drive folder's embedded list added the December 14 agenda. |
| `ponchatoula-minutes:0` | 73, up from 50 | The embedded list added 23 files, including September 14, October 19 and November 9 minutes. |

The [annual checks](../convex/pipeline/coverage/annual.ts) still request each
overlapping year. Only an upcoming year can qualify for the empty or unpublished
archive checks. A current-year 404, a server error or a missing corroborating
index still fails. [Drive](../convex/pipeline/coverage/capitalDiscover.ts) must
return every first-page ID and title in the expanded list. A mismatch, a
non-PDF row or 100 or more embedded entries leaves the check incomplete.

## Recovered on retry

`orleans-school-calendar:0` returned the calendar and seven public PDFs on a
fresh run of the existing Simbli adapter. All seven failed PDF verification in
the replay. They are minutes submitted for consideration. Verify adoption
separately. One working request does not establish reliable access.

## Parked known-gap sources (14 sources / 14 listings)

These 14 sources are listed in `knownGapSources` (`KNOWN_GAP_SLUGS`) in
[launchScope.ts](../convex/pipeline/launchScope.ts) and excluded from default
`allSources: true` runs (pass `includeKnownGaps: true` to retest them):

| Source (`listingKey`) | Known-gap reason | December 17 evidence |
| --- | --- | --- |
| `livingston-planning-zoning` (`:0`), `livingston-planning` (`:0`), `livingston-zoning` (`:0`) | Expiring signed storage URLs on recent agendas and minutes | The December 2 joint agenda and November 4 planning and zoning minutes need durable public URLs. The three lists retain 19, 15 and 14 older files. |
| `ascension-school-board` (`:0`) | District agenda portal returns HTTP 403 | Both agenda sites returned 403. The two November 17 committee minutes and October financial highlights are saved copies. (`ascension-school-budget` stays active.) |
| `bossier-school-finances` (`:0`) | District finance page returns a browser challenge | The district returned a browser challenge with HTTP 200. The three saved financial reports cannot show revisions. (`bossier-school-board` and `bossier-school-documents` stay active.) |
| `ouachita-school-board` (`:0`) | District agenda index returns HTTP 403 | The agenda index returned 403. The December 8 and November 10 agenda links came from saved records. (Monroe City Schools stays active in Ouachita Parish.) |
| `ouachita-school-minutes` (`:0`) | District minutes page exceeds redirect limit | The alternate full-page layout lists more than 12 redirects. The November 10 link resolved to the district PDF. The adapter flags the limit and any failed redirects. |
| `ouachita-school-finance` (`:0`) | District finance resource redirect returns HTTP 403 | The alternate district layout names the August 13 committee agenda. Its resource redirect returned 403. |
| `rapides-school-board` (`:0`) | District finance/board index blocks automated checks | The finance index blocked the saved check. The current adapter has ten recovery links. A fresh listing is still needed to detect changes. |
| `rapides-school-calendar` (`:0`) | District calendar redirect returns HTTP 403 | The full layout lists two years. The 2026–27 calendar redirect returned 403. The saved 2027–28 PDF cannot verify both. |
| `plaquemines-school-meetings` (`:0`) | District meeting detail pages return HTTP 403 | The calendar listed five events. All five detail pages returned 403. Seven saved PDFs cover four events; January 7 has no verified attachment. (`plaquemines-school-board` stays active.) |
| `st-bernard-school-charters` (`:0`) | District charter operations page returns HTTP 403 | The Operational page returned 403. Its individual card still links the 2026–27 application process and cannot show whether the district added another notice. (`st-bernard-school-board` stays active.) |
| `st-bernard-school-finance` (`:0`) | District annual budget page blocks automated checks | The bid page supplied nine files, while the annual budget page failed. The 2026–27 budget by function is a saved link. |
| `ouachita-west-monroe` (`:0`) | Legacy Agenda Center ended Sept. 2026; covered by `ouachita-west-monroe-civicclerk` | The old Agenda Center ends September 15 for the Board of Aldermen. The active CivicClerk listing (`ouachita-west-monroe-civicclerk`) has six files through December 14. |

## Active sources with item-level review notes (7 sources)

These 7 sources remain **active** in default runs. Unresolved dates or
unreadable attachments hold only the affected item in Studio without blocking
sealing, release activation or unrelated records:

| Launch listing | Item-level review note |
| --- | --- |
| `ouachita-port:0` | The state portal filed the May 13 agenda under minutes. It stays classified as an agenda; the minutes still need verification. |
| `orleans-planning:0` | Street name change SNC-005-26 prints 2026 inside the January 12, 2027 folder. Keep the notice undated pending a correction. |
| `st-bernard-resolutions:0` | The annual index places 2663–2665 on October 8, but their archive labels say September. For 2605 and 2606, the index points to 2486 and 2487 while the archive lists 2484 and 2483. Five dates remain unverified. |
| `led-bci:0` | The June 2024 minutes refer to both June 24 and June 26. The April 21, 2020 agenda has April 20 in its filename. Both stay in date review. |
| `port-manchac-notices:0` | Both December 16 notices remain separate. The December 15 revision now reads as 37 sections and 20 items. The December 11 version was pending in the replay. |
| `vermilion-abbeville-port-notices:0` | Both Word notices still require attachment review. They contain images, external links, header and footer text, and nested numbering. |
| `vermilion-freshwater-minutes:0` | The December 14 and November 17 minutes now read as 30 and 19 sections respectively, one item each. A fresh listing check is still pending. |

The [school adapter](../convex/pipeline/coverage/northDiscovery.ts) now checks
the district's full Finalsite layout when the primary page fails for Ouachita
minutes, Ouachita finance and the Rapides calendar. A missing or mismatched
layout cannot clear a failure.

The updated [Word reader](../convex/pipeline/readingWord.ts) recovered three
of five saved files in an offline replay. Manchac uses separate decimal and
lettered lists. Both freshwater documents include a text-free Office label.
Discovery now sends DOCX files to the reader. An unreadable file still marks
the scan incomplete. These file checks do not clear a whole listing. Use a
fresh generation to read the originals again.

## Repeat the local tests

```sh
export TMPDIR="$HOME/.cache/public-parish-v2/tmp"
npx vitest run convex/pipeline/launchScope.test.ts convex/pipeline/readingWord.test.ts convex/pipeline/coverage convex/pipeline/discovery.test.ts convex/pipeline/listingDates*.test.ts --no-cache
npx eslint --no-ignore convex/pipeline/launchScope.ts convex/pipeline/launchScope.test.ts convex/pipeline/publicCoverage.ts convex/pipeline/discovery.ts convex/pipeline/coverage/{annual,annual.test,capital.test,capitalDiscover,northDiscovery,north.test,river}.ts
npx tsc --project convex/tsconfig.json --noEmit
```

The tests use fixtures. They cannot confirm that a public site still responds.
