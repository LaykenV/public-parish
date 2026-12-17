# School board evidence for owner review

On December 1, the Rapides Parish School Board [adopted calendar option 1 by 8 votes to 1][rap-vote]. The [district calendar][rap-cal] lists August 13 as the first day of school in 2027 and 163 student days. The [meeting notice][rap-notice] names the school board. The police jury's traffic decision remains separate.

The December 17, 2026 freeze has [35 examples from 32 official records](../../evals/school-gaps.json). All 17 [roster](../../evals/school-systems.json) systems have a dated example between November 18 and December 17. Of the 35 examples, 29 fall in that window and six supply earlier context. Monroe City has only a scheduled date in the window. The November minutes supply its recorded vote. No rate of coverage, timeliness or delivery follows from this sample.

## Where to check each board

The school system code identifies the deciding board. A committee recommendation, listed award or proposed closure can change before the board votes. The links below open the official meeting or document. The evidence file gives the exact item URL, short passage, locator and SHA-256.

| System                      | What the record shows                                                                                                                                                                                                                                   | What remains open                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 040 Rapides Parish          | December 1 [item 10][rap-vote] records the 8–1 vote. [Item 9][rap-pilot] has four separate substitutes. The fourth carried 6–3 and reserves half the projected revenue for capital and maintenance work.                                                | Check later calendar changes. The allocation vote alone cannot show that the district received the money.                      |
| 069 City of Central         | The Central Community School System's [November 9 minutes][cen-min] record six votes for the superintendent to act on project 50-S67-26-01, none against and one absence. [December 14][cen-ag] lists an athlete compensation policy for first reading. | Check the adopted policy and any later disbursement separately.                                                                |
| 003 Ascension Parish        | The [December 1 board agenda][asc] places policy IDFAC on consent as C.9. The [district posting][asc-index] agrees on the time.                                                                                                                         | The item carries a recommendation. An attachment called Final and the November committee vote do not establish board approval. |
| 044 St. Bernard Parish      | The [November 17 agenda][bern-nov] lists a school calendar. [December 8][bern-dec] cites December 4 publication of the earlier minutes and lists a general fund report.                                                                                 | Simbli marks both sets of minutes unpublished. The attached copy returned an access check. Neither approval is verified.       |
| 032 Livingston Parish       | The [November 19 special meeting][liv-min] lists Albany Elementary change order 2. The published minutes record passage of the $37,357 increase. [December 17][liv-ag] lists milk bid 25-08 for ratification.                                           | Review the milk vote separately. The facilities district directors have their own meetings.                                    |
| R36 Orleans Parish          | The [December 15 special board agenda][or-ag] lists two recommendations. The [district release][or-out] says the board voted to keep both King and Crocker open.                                                                                        | The release gives no roll call. Confirm each vote against approved minutes.                                                    |
| 008 Bossier Parish          | [November 19 minutes, page 3][bos-min] show a 12–0 counteroffer vote. The [December 10 agenda][bos-ag] and [draft minutes][bos-dec] cover the $17,970,000 JMAC proposal.                                                                                | November signature lines are blank. The December draft records 11–0. Verify final action and execution.                        |
| 010 Calcasieu Parish        | [December 8 minutes, pages 6 and 7][cal] report unanimous approval for 15 electrical wiring training units at $100,644.                                                                                                                                 | Page 9 has blank signature lines.                                                                                              |
| 068 City of Baker           | The [December 1 agenda][baker] lists bullying and hazing policy H-3.3g for action.                                                                                                                                                                      | No vote verified.                                                                                                              |
| 067 City of Zachary         | The [December 15 packet][zac] lists IDFAC on page 3. Page 5 records a November 17 substitute motion on $1,750 in staff compensation.                                                                                                                    | Page 5 expressly marks the minutes unapproved. The reader held other parts of the packet.                                      |
| 017 East Baton Rouge Parish | [November 19 draft minutes][ebr-min] show a 5–3 substitute vote on Great Hearts Harveston. The [December 17 packet][ebr-ag] lists a superintendent evaluation.                                                                                          | Page 3 of that packet gives a different committee tally on renewal. Check the board's approved record.                         |
| 028 Lafayette Parish        | The [revised December 10 agenda][laf] removes a proposed engineering firm above item 1.                                                                                                                                                                 | The new item 4.6 concerns budget revisions. A shared item number cannot identify a vote.                                       |
| 065 City of Monroe          | The [annual schedule][mc-ag] lists December 8, subject to change. [November 10 minutes][mc-min] record a unanimous vote on the social media policy.                                                                                                     | The copy includes typed signoffs. Confirm the December meeting and its agenda separately.                                      |
| 037 Ouachita Parish         | [November 10 minutes][ou-min] report acceptance of a $579,400 restroom bid. The [revised December 8 agenda][ou-ag] lists a $200,000 Riverbend budget.                                                                                                   | Signatures remain unverified. The figures concern different projects.                                                          |
| 038 Plaquemines Parish      | The [December 14 special notice][pl] lists two alternatives for acquiring the Laporte tract in Buras.                                                                                                                                                   | Check the adopted resolution and property transfer.                                                                            |
| 053 Tangipahoa Parish       | [November 17 minutes][tan-min] show a 9–0 canopy vote. The [December 8 agenda][tan-ag] lists a $15,397,000 Loranger classroom bid.                                                                                                                      | November signature lines are blank. No December award verified.                                                                |
| 057 Vermilion Parish        | [November 18 minutes][ver-min] record a Category 1 internet contract award. The [December 16 agenda][ver-ag] lists a bus retrofit.                                                                                                                      | The November copy bears typed signatures. Check the bus award separately.                                                      |

## Replay the frozen records

Run from the repository root on the machine with the private cache.

```sh
export TMPDIR="$HOME/.cache/public-parish-v2/tmp"
node_modules/.bin/jiti scripts/v2-school-gaps.ts
node_modules/.bin/vitest run convex/pipeline/coverage/schoolGaps.test.ts scripts/v2-school-gaps.test.ts --maxWorkers=1
```

The [offline command](../../scripts/v2-school-gaps.ts) reads the cache and writes a JSON report to standard output. Use `--cache /path/to/public-parish-v2` for another copy. The default root is `~/.cache/public-parish-v2`. Use `--metadata-only` without private files to check identities, dates and channels. Only the full replay checks passages. Neither mode contacts a source or alters the [independent benchmark](independent-sample.md).

- For `manifest`, the replay checks the original file and reading under `manifest/2026-12-17/{listings,objects}`. It matches the quoted page or section. The report counts primary items containing the passage and any quoted result together. The reader held Zachary's compensation item. Its December agenda item was readable in the same partial packet. Reader status says nothing about approval.
- For `pdf`, `simbli` and `boarddocs`, the 14 additional files live under `school-gaps/objects/<sha256>`. PDF and JSON digests cover the original bytes. The BoardDocs digest covers the UTF-8 text of Firecrawl Local's rendered `data.html` field. A fresh browser render can differ. A loading screen cannot reproduce a vote.
- The [portal checks](../../scripts/v2-school-gaps-portals.ts) use the archived Simbli calendar digest, public district row, meeting number and board title to reconstruct the public URL. The JSON representation uses `Accept: application/json`. Row numbers start at 1. Minutes require published and printable flags. For BoardDocs the replay checks the selected public item, the specified final resolution and the names on that motion's roll call.
- Only Ascension prints an unambiguous agenda posting clock in these examples, November 30 at 4:23 p.m. Central. `postedAt` is null elsewhere. Simbli's `gridPublished` preserves the meeting listing clock without a zone. It cannot date a particular revision or subsequent minutes. The Rapides notice gives November 30 without a clock.
- `draft_minutes` means the copy explicitly says draft or unapproved. `unsigned_minutes` means no confirmed signature. `marked_minutes` means the copy carries typed signoffs. `published_minutes` reflects a public Simbli status. None certifies later approval or proves payment.

The reader marked both the Bossier JMAC item and the East Baton Rouge charter item ready for extraction. Both PDFs say “Draft.” Keep this hold when comparing the results with web minutes or a later packet.

The two [private discovery sources](../../convex/pipeline/coverage/schoolGaps.ts) are `rapides-school-calendar` and `monroe-city-school-schedule`. Both return calendar PDFs only. The other slugs reuse regional sources. For Simbli the slug identifies the calendar. BoardDocs has a null slug because the standard worker cannot render its public item pane. Keep those portal checks in owner review.

[rap-notice]: https://go.boarddocs.com/la/rpsb/Board.nsf/goto?open&id=DZZN6X5E772E
[rap-vote]: https://go.boarddocs.com/la/rpsb/Board.nsf/goto?open&id=DZZP9S638576
[rap-pilot]: https://go.boarddocs.com/la/rpsb/Board.nsf/goto?open&id=DZZP9B63818C
[rap-cal]: https://resources.finalsite.net/images/v1796954684/rpsbus/ktwclebop2j06pjadujd/RPSBCalendar2027-2028.pdf
[cen-min]: https://simbli.eboardsolutions.com/SB_Meetings/ViewMeeting.aspx?S=180001&MID=6508&T=1
[cen-ag]: https://simbli.eboardsolutions.com/SB_Meetings/ViewMeeting.aspx?S=180001&MID=6586&T=1
[asc]: https://go.boarddocs.com/la/apsb/Board.nsf/goto?open&id=DZVSPS73B00F
[asc-index]: https://www.ascensionschools.org/about/board/board-agenda
[bern-nov]: https://simbli.eboardsolutions.com/SB_Meetings/ViewMeeting.aspx?S=36031969&MID=6532&T=1
[bern-dec]: https://simbli.eboardsolutions.com/SB_Meetings/ViewMeeting.aspx?S=36031969&MID=6580&T=1
[liv-min]: https://simbli.eboardsolutions.com/SB_Meetings/ViewMeeting.aspx?S=36031128&MID=6505&T=1
[liv-ag]: https://simbli.eboardsolutions.com/SB_Meetings/ViewMeeting.aspx?S=36031128&MID=6579&T=1
[or-ag]: https://simbli.eboardsolutions.com/SB_Meetings/ViewMeeting.aspx?S=36031512&MID=6342&T=1
[or-out]: https://www.nolapublicschools.com/news/press-releases/opsb-approves-charter-renewals-votes-to-keep-two-schools-open
[bos-min]: https://bossierschools.community.diligentoneplatform.com/document/16630#page=3
[bos-ag]: https://bossierschools.community.diligentoneplatform.com/document/16612#page=2
[bos-dec]: https://bossierschools.community.diligentoneplatform.com/document/16638#page=3
[cal]: https://resources.finalsite.net/images/v1797265280/cpsborg/rwi2rojlagjfc3zqm424/December82026Minutes.pdf#page=7
[baker]: https://www.bakerschools.org/uploads/application/files/board-meeting-december1-2026.pdf
[zac]: https://zachary-schools.community.diligentoneplatform.com/document/10335#page=3
[ebr-min]: https://ebr-schools.community.diligentoneplatform.com/document/33396#page=4
[ebr-ag]: https://ebr-schools.community.diligentoneplatform.com/document/33575#page=2
[laf]: https://lpss-online.community.diligentoneplatform.com/document/39093#page=1
[mc-min]: https://www.mcschools.net/_files/ugd/c49263_a170b3b167e047dab91661aa88badb57.pdf#page=2
[mc-ag]: https://www.mcschools.net/_files/ugd/c49263_ad8ad395ac6348bc97c0f12d0a75f711.pdf
[ou-min]: https://resources.finalsite.net/images/v1796848631/opsbnet/v6rtooexxgjlwksdyr5k/Minutes11102026.pdf#page=2
[ou-ag]: https://resources.finalsite.net/images/v1796400376/opsbnet/dlfrpiuaexalxilzik8l/Agenda12082026.pdf
[pl]: https://www.ppsb.org/ourpages/auto/2026/12/10/54443070/Public%20Notice%20December%2014%202026%20Special%20Board%20Meeting.pdf
[tan-min]: https://tangischools.community.diligentoneplatform.com/document/30379#page=2
[tan-ag]: https://tangischools.community.diligentoneplatform.com/document/30361#page=2
[ver-min]: https://vpsb-net.community.diligentoneplatform.com/document/11644#page=2
[ver-ag]: https://vpsb-net.community.diligentoneplatform.com/document/11641#page=1

## Check a public BoardDocs meeting separately

The [BoardDocs helper](../../scripts/v2-boarddocs.ts) uses local rendering
for Rapides (`rpsb`), Ascension (`apsb`) and the St. Bernard archive
(`sbpsb`). It does not run in Convex. A live sample needs the local
Firecrawl binary. Use an unused name. The repeat check opens only the saved
public snapshots under `~/.cache/public-parish-v2/boarddocs/`.

```sh
umask 077
mkdir -p "$HOME/.cache/public-parish-v2/tmp"
node_modules/.bin/jiti scripts/v2-boarddocs.ts --board rpsb --run rpsb-sample --meetings 2 --items 5
node_modules/.bin/jiti scripts/v2-boarddocs.ts --replay rpsb-sample
```

Check dates, agendas, item text and the roll call side by side. Exit 2
indicates gaps in the retrieved items, agendas, readings or recorded votes.
The saved HTML is the public viewer's rendering. Leave older records and
unpublished minutes distinct from current official outcomes.
