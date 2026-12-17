# Launch sources for the 13 parishes

The Dec. 17, 2026 [selection](../../convex/pipeline/launchScope.ts) has
204 source configurations. It covers the parish governments, major
cities, all 17 public school systems, selected planning bodies, utilities
and ports, and key state agencies. A configuration can cover multiple
listings from one agency. An agency can publish through multiple channels.

The private check returned records for all 254 listings. **37 reported
incomplete discovery.** The table counts listing warnings. It cannot tell
us whether an attachment was readable, a vote was verified, a website
was current or a resident got an alert. A zero means that the listing
adapters reported no warning in this check.

| Place            | Sources | Listings | Warnings | Examples and limits                                                                                                                                                            |
| ---------------- | ------: | -------: | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ascension        |      12 |       12 |        1 | Council, Gonzales, drainage and utilities. Check the school agenda fallback against the actual meeting.                                                                        |
| Bossier          |      14 |       20 |        1 | Police Jury, Bossier City, water and port. The school finance listing was partial. A budget announcement alone cannot verify a motion.                                         |
| Calcasieu        |      16 |       17 |        0 | Police Jury, Lake Charles, Sulphur, ports and rates. The minutes viewer needs manual checks. Two school articles needed a separate local read.                                 |
| East Baton Rouge |      22 |       32 |        4 | Metro Council, planning, the major city councils, transit and port. Check Metro and planning listings. The parish, Baker, Central and Zachary have independent school systems. |
| Lafayette        |      13 |       20 |        0 | Keep the city and parish councils separate. Full agendas and minutes supplement the ordinance files. Large budget books can exceed the online reader limit.                    |
| Livingston       |      13 |       14 |        4 | Council, Denham Springs, Walker and utilities. Planning, zoning and Ward Two Water need follow-up.                                                                             |
| Orleans          |      21 |       26 |        2 | City Council, schools, Sewerage and Water Board, transit and port. Planning and the school calendar reported warnings.                                                         |
| Ouachita         |      16 |       24 |        5 | Police Jury, Monroe, West Monroe and port. Check the older West Monroe list against CivicClerk. Monroe City schools are separate from the parish board.                        |
| Plaquemines      |      10 |       14 |        2 | Council meeting 702 and port meeting 703 have separate minutes. The port budget and school meeting listings were partial.                                                      |
| Rapides          |      14 |       16 |        7 | Police Jury, Alexandria, Pineville, electric utilities and port. Check committee and school records. The school calendar does not include BoardDocs roll calls.                |
| St. Bernard      |      12 |       14 |        3 | Council, planning, port and water. Check resolutions and school finances. An access page blocked a school minutes attachment.                                                  |
| Tangipahoa       |      17 |       21 |        3 | Council, Hammond, Ponchatoula, water and Port Manchac. Check Ponchatoula agendas and minutes and port notices.                                                                 |
| Vermilion        |      15 |       15 |        2 | Police Jury, Abbeville, ports, freshwater and rates. Check Abbeville port notices and freshwater minutes.                                                                      |
| Louisiana        |       9 |        9 |        3 | LPSC and two dockets, Legislative Auditor, commerce, coastal protection, legislative budget and Bond Commission. Commerce, coastal and budget listings reported gaps.          |

For the exact names, public pages, intervals and listing keys, run
`npm run --silent v2:plan -- --sources`. The plan schedules 224 listings
every six hours and 30 daily when a shadow monitor is enabled. The
production registry stays unchanged until a reviewed release switches the
reader. The [runbook](../v2-backfill.md) explains how to inspect holds.

## Private reading sample

The Dec. 17 replay used the saved listings and local OCR archives. It read
49,973 pages or HTML sections, including 7,822 OCR pages. It checked each
original's digest and reproduced the item boundaries with the current
reader. No stale snapshot earned credit.

The counts below are listing entries. Two postings can point to the same
file. Complete means the reader accounted for the full record. Partial
means at least one page, attachment or item still needs attention.
Blocked means the sample could not get or process a usable file. Pending
means the bounded sample did not attempt that entry. None of these counts
measure published decisions.

| Place            | Selected | Complete | Partial | Blocked | Pending |
| ---------------- | -------: | -------: | ------: | ------: | ------: |
| Ascension        |       57 |       35 |      14 |       4 |       4 |
| Bossier          |      134 |       62 |      20 |       3 |      49 |
| Calcasieu        |      128 |       83 |      27 |       7 |      11 |
| East Baton Rouge |      569 |      385 |      23 |       3 |     158 |
| Lafayette        |      314 |      104 |     134 |       1 |      75 |
| Livingston       |       67 |       51 |      10 |       2 |       4 |
| Orleans          |    1,255 |       67 |      35 |       2 |   1,151 |
| Ouachita         |       91 |       51 |       8 |       0 |      32 |
| Plaquemines      |      165 |       41 |      19 |       1 |     104 |
| Rapides          |       59 |       37 |      11 |       0 |      11 |
| St. Bernard      |      412 |       41 |      17 |       0 |     354 |
| Tangipahoa       |      370 |      188 |      35 |       1 |     146 |
| Vermilion        |      139 |       43 |      14 |       1 |      81 |
| Louisiana        |       81 |       28 |       7 |       3 |      43 |
| Total            |    3,841 |    1,216 |     374 |      28 |   2,223 |

Keep the 11,288 readable items from partial files on hold. Complete files
supplied 21,979 distinct potential model requests. The trial journals
suggest about $2.61 to triage those requests. One standard extraction and
one independent review on every one of them would cost about $560.37 with
triage included. These are separate scenarios. The second assumes no
screening savings and excludes unfinished files, repairs and retries.
Neither figure predicts the final cost. The [spending controls](../v2-models.md#set-a-private-worker-budget)
still apply. Check actual routing and charges on a small authorized batch
before funding more work.

## What the samples show

The [independent comparison](independent-sample.md) fixed 69 targets across
55 matters before checking discovery. The old published index had a
matching URL for 23 targets and a precise matching citation for six. The
private replay found 62 passages in documents with the original digest.
51 of those targets had a complete packet read. Seven more passages matched
only a different version or a local recovery. One URL needed an alias check.
These results include private OCR and [local HTML](local-html.md) overlays.
They give no automatic credit for a decision or its timing.

The [school evidence](school-gaps.md) includes public announcements,
agendas, drafts, financial records and votes. Some portals still need
manual retrieval. Keep the [commission motions](state.md) distinct and
check the [local effect](../v2-local-evidence.md) of a state action before
placing it in a parish feed.

## Later coverage

Keep smaller municipalities, minor committees, special districts, other
state bidding archives and the wider audit-directory survey in the
backlog. The adapter library includes examples beyond this release.
The active selector excludes them from private starts, estimates, health
checks and the public release. Add a source only after checking its
authority, public page, record types, host restrictions, date provenance
and behavior on an incomplete listing. Check shared links separately.
