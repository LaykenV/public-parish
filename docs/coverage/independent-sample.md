# Independent parish sample, Dec. 17, 2026

The [frozen sample](../../evals/parish-sample.json) has **69 factual targets across 55 matters** in 13 Louisiana parishes. It draws on 56 documents from 32 public bodies. Thirteen matters have more than one documented stage. For example, a proposal, a failed vote and a later listing all concern one New Orleans contract.

I froze the records at 18:47 UTC on Dec. 17, 2026. The JSON file’s SHA-256 is `e88f30fda0bbf7d46e2774a9103efaf6510867bcf79312a3336be338fdf6a73d`. Keep this version intact for comparison. Record any later findings separately.

## Selection

I started with the parish names, subject areas and exclusions. I used web search to find public bodies, followed their links and opened the original documents with Firecrawl Local first. I used the bodies’ own meeting portals, posted files, minutes, version histories and reports. I checked the cited text in the documents themselves. I did not inspect the app, its source list, pipeline documents, database or results.

I looked for decisions affecting schools, land use, spending or utilities. I favored changes residents could act on or verify, such as a hearing, a narrower zoning change, a withdrawn request or a vote on a bid. I kept separate stages when each adds a fact. The sample includes 37 November targets, 31 December targets and one Oct. 29 school announcement. Two December targets concern meetings scheduled for Dec. 22, after the freeze. All dates are in 2026 unless specified.

I excluded the Dec. 1 New Orleans City Council and Bossier City meetings, the Dec. 10 Plaquemines council and port meetings, and the Dec. 9 East Baton Rouge historic preservation meeting. The Dec. 9 Baton Rouge item comes from the Metropolitan Council. The Dec. 14 Plaquemines school notice has Dec. 10 in its file path.

This is a deliberately selected sample. It favors public documents that can be read and checked, including difficult cases where the status changed. It cannot estimate statewide coverage or show which items the product found.

## Checks by parish

Each target has a direct link in the JSON. The links below point to selected documents for comparing stages. Counts include repeat appearances of the same matter.

| Parish           | Targets | Matters | What the records show                                                                                                                                                                                            |
| ---------------- | ------: | ------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ascension        |       5 |       3 | Maple Glen went from a [hearing notice][asA] to a [4 to 1 vote][asM] on 45 lots. The [finance committee][asF] sent a $1,574,939.42 water main change to the [council agenda][asC].                               |
| Bossier          |       5 |       4 | The [budget hearing][bo02] and [parish report][boout] document a cut to the MPC fund. The [school construction bid][bosJ] for $17,970,000 carries a recommendation.                                              |
| Calcasieu        |       5 |       4 | The [Nov. 19 agenda][ca19] proposed rezoning Anthony Ferry Road. The [Dec. 17 agenda][ca17] records the Nov. 19 deferral. The [Bagdad Road request][ca15] was withdrawn.                                         |
| East Baton Rouge |       5 |       4 | The Broadmoor contract moved from [F.6][ebs19d] to [F.5 in the minutes][ebs19m]. It passed 7 to 0. The board took up Great Hearts separately and voted 5 to 3.                                                   |
| Lafayette        |       5 |       5 | The [revised school agenda][las10d] removed an engineering firm proposal. The [Dec. 22 packet][laup] schedules final consideration of restaurant zoning and introduction of a bond proposal by different bodies. |
| Livingston       |       5 |       4 | The [notice][li19a] identifies the parcel. The [minutes][li19m] limit the change to four lots totaling 2.51 acres. The truck restriction appears in an [addendum][li03x].                                        |
| Orleans          |       5 |       3 | R-095-2026 appears in the [Nov. 18 packet][or18m]. The [Nov. 18 minutes printed in the Dec. 16 packet][or16p] say the motion failed. The [Dec. 16 agenda][or16w] lists it again.                                 |
| Ouachita         |       5 |       5 | The [school minutes][ous10] distinguish a $579,400 restroom bid from permission to seek cafeteria bids. The [police jury][ou16] added sewer and subdivision items during the meeting.                            |
| Plaquemines      |       7 |       6 | The [Nov. 17 PDF][pl17x] still lists a budget item. The [Nov. 17][plx17] and [Nov. 18][plx18] version histories mark both meetings canceled. The [vote adopting the operating budget][pl16m] took place Nov. 16. |
| Rapides          |       6 |       4 | The [Nov. 30 notice][ra30a] lists a road change and a condemnation hearing. The [minutes][ra30m] repeat the notice before the votes. The 90 days to clear the Pineville site run from notification.              |
| St. Bernard      |       5 |       4 | The [Dec. 1 vote][sb01m] introduced Paris Road rezoning despite a recommendation to deny it. The [Dec. 15 agenda][sb15a] schedules a hearing.                                                                    |
| Tangipahoa       |       6 |       5 | Hammond [tabled a parcel combination][ta10m] on Nov. 10 and [listed it again][ta08base] on Dec. 8. A [Dec. 10 hearing][taz] at the same address concerns zoning.                                                 |
| Vermilion        |       5 |       4 | The [agenda][ve18sd] and [school minutes][ves18m] show a decision to seek bids again at Meaux Elementary. The [unsigned jury minutes][ve18m] record approval of a partial payment at Kaplan Community Center.    |

## How to read the records

- Each `id` ends with its `stage`. Removing that final suffix groups stages of one matter. Count each row once when checking factual targets. Several rows can come from one document.
- `date` is the local meeting date, including the intended date of a canceled meeting. For a later report or packet, it follows the action described. For standalone announcements, a dated bid letter or a reporting deadline, it follows that announcement, letter or deadline. Hammond’s Nov. 10 minutes report the Nov. 24 cancellation. The board’s school closure vote in Orleans and its [report][ors] share a date.
- `stage` describes the particular evidence. A scheduled hearing does not prove that anyone held it. A recommendation, an introduction, an agenda change or a renewed listing does not establish passage. An authorization can be limited to signing, seeking bids or transferring funds. A payment vote does not establish disbursement. A missing follow-up means this sample supplies no further outcome.
- PDF locators count pages from 1, including covers and attachments. HTML locators use the named section, motion or item. Each `quote` is a short contiguous excerpt with whitespace collapsed. Read the surrounding text and any cross-referenced pages for context and vote counts.
- `postedAt` is the source’s publication time where clear. Five rows use four time records. The [Bossier report][boout] and [Vermilion notice][ve16] print local times, recorded here in Central time. The [Calcasieu district update][caed2] has a dated HTML time element. Two Hammond items share the [agenda page’s publication timestamp][ta08base]. These times do not establish when a particular edit first appeared.
- Date-only stamps, file creation times and meeting start times do not supply posting times. The [Ascension event list][asp] displays local clock readings with a UTC suffix in its data, including the 6 p.m. meeting shown as 18:00Z. I omitted those timestamps. The [school committee minutes][ass17] show a posting date before the meeting and a later generation date.

## Retrieval limits

- The [Ascension school index][ass] linked the same policy committee file under two Nov. 17 labels. I used the body named inside the PDF. The policy vote sent the item to the next board agenda.
- The [Livingston][lisim] and [St. Bernard][sbsb] school meeting portals did not return readable meeting records. I used Livingston’s [Oct. 29 facility announcement][lisdo] and St. Bernard’s [charter schedule][sbchar], linked from the [district’s compliance page][sbop]. The Nov. 2 deadline does not establish that anyone applied.
- [Rapides school board agendas][raqa] returned a loading screen. The [school traffic project][ra09m] is a police jury decision. The school district’s [bond calendar][ra52] places some 2026 planning dates after the stated start of work, so I left those dates out.
- The [Tangipahoa parish meeting list][tap] I could read ended at Oct. 26. I used Hammond and the [parish school board][ta08d]. The Hammond minutes have a Dec. 8 filename and Nov. 10 headings. The council listed the minutes for approval on Dec. 8.
- The [Calcasieu police jury index][caindex] returned an access error. I used its [meeting archive][caarc] and [planning archive][capz]. A direct HTTP request for the district update returned 403. Firecrawl Local retrieved the original article twice.

## Verification

I retrieved all 56 sources twice. The 42 PDFs kept the same SHA-256 on both reads. Both Poppler and pypdf matched all 52 PDF excerpts on the cited pages. All 17 excerpts from 14 HTML pages matched on both reads, including meeting pages with `.docx` in their URLs.

Each `sha256` identifies the first captured document bytes after HTTP decoding. For the Calcasieu district article it identifies the UTF-8 bytes of Firecrawl Local’s raw HTML. Eight HTML captures kept the same digest. Six changed, covering the Livingston, Orleans and Calcasieu articles, both Plaquemines version histories and the Hammond agenda. The Orleans page’s view counter changed. For changing pages, compare the passage and its context before treating a different hash as a revised action.

[asA]: https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10219,plainText=false)
[asM]: https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10280,plainText=false)
[asF]: https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10282,plainText=false)
[asC]: https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10276,plainText=false)
[bo02]: https://www.bossierparishla.gov/docs/default-source/police-jury/meeting-documents/meeting-agendas/12-02-2026-bppj-regular-agenda87594cebd08a4ae9a7dfccac7efbf3dd.pdf?sfvrsn=9bd306df_1
[boout]: https://www.bossierparishla.gov/police-jury/news-events/news/2026/12/04/bossier-parish-police-jury-adopts-2027-budget--hears-tourism-report-and-approves-golf-cart-community
[bosJ]: https://bossierschools.community.diligentoneplatform.com/document/4af78816-9269-4a09-97b5-f5ee270d71ad
[ca19]: https://calcasieuparishla.granicus.com/AgendaViewer.php?view_id=3&clip_id=713
[ca17]: https://calcasieuparishla.granicus.com/AgendaViewer.php?view_id=3&event_id=937
[ca15]: https://calcasieuparishla.granicus.com/AgendaViewer.php?view_id=4&clip_id=717
[ebs19d]: https://ebr-schools.community.diligentoneplatform.com/document/33379/Regular%20Meeting%20-%20Nov%2019%202026.docx?handle=79FFC8490BB64924A710B6D249F0D59D
[ebs19m]: https://ebr-schools.community.diligentoneplatform.com/document/c959a441-0c44-490f-b7f1-e005ba6bb511
[las10d]: https://lpss-online.community.diligentoneplatform.com/document/39091/LPSB%20-%20Regular%20Board%20Meeting%20-%20December%2010,%20202.docx?handle=1B2B1BF7421A4FF2BE56BE8778237C3D
[laup]: https://apps.lafayettela.gov/OBCouncil/api/Document/2231983/
[li19a]: https://www.livingstonparishcouncil.com/AgendaCenter/ViewFile/Agenda/_11192026-130
[li19m]: https://www.livingstonparishcouncil.com/AgendaCenter/ViewFile/Minutes/_11192026-130
[li03x]: https://www.livingstonparishcouncil.com/AgendaCenter/ViewFile/Agenda/_12032026-132
[or18m]: https://webwstprodstussc1.blob.core.windows.net/swbno-documents/SWBNO%20Board%20of%20Directors%20Meeting_Packet_20261118_0900.pdf
[or16p]: https://webwstprodstussc1.blob.core.windows.net/swbno-documents/SWBNO%20Board%20of%20Directors%20Meeting_Packet_20261216_0900.pdf
[or16w]: https://webwstprodstussc1.blob.core.windows.net/swbno-documents/SWBNO%20Board%20of%20Directors%20Meeting_Agenda_20261216_0900.pdf
[ous10]: https://resources.finalsite.net/images/v1796848631/opsbnet/v6rtooexxgjlwksdyr5k/Minutes11102026.pdf
[ou16]: https://www.oppj.org/11.16.2026%20minutes.pdf?t=202612090952030
[pl17x]: https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Agenda/_11172026-698
[plx17]: https://www.plaqueminesparish.gov/AgendaCenter/PreviousVersions/_11172026-698
[plx18]: https://www.plaqueminesparish.gov/AgendaCenter/PreviousVersions/_11182026-699
[pl16m]: https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Minutes/_11162026-697
[ra30a]: https://rppj.com/wp-content/uploads/2026/11/November-30-Special-Jury-Agenda.pdf
[ra30m]: https://rppj.com/wp-content/uploads/2026/12/November-30-Special-Jury-Minutes-transcribed.pdf
[sb01m]: https://www.sbpg.net/AgendaCenter/ViewFile/Minutes/_12012026-544
[sb15a]: https://www.sbpg.net/AgendaCenter/ViewFile/Agenda/_12152026-548
[ta10m]: https://hammond.org/wp-content/uploads/2026/12/12-8-2026minutes.pdf
[ta08base]: https://hammond.org/hammond-city-council-agenda-december-8-2026/
[taz]: https://hammond.org/wp-content/uploads/2026/11/December-2026-Final-Agenda.pdf
[ve18sd]: https://vpsb-net.community.diligentoneplatform.com/document/11490/Vermilion%20Parish%20School%20Board%20Regular%20Meeting%20_.docx?handle=77BDE19342BC4DBEBC6C6273884A45C8
[ves18m]: https://vpsb-net.community.diligentoneplatform.com/document/af798967-4dd4-493d-b7ad-9c3a0a0caaad
[ve18m]: https://vppj.org/PDFforms/minutes/2026/PJ%20Minutes%2011-18-26%20-%20NOT%20SIGNED.pdf
[ors]: https://nolapublicschools.com/news/press-releases/opsb-approves-charter-renewals-votes-to-keep-two-schools-open
[ve16]: https://vppj.org/PDFforms/Agendas/Agendas%202026/12.Dec2026/01.PJ%20Agenda%20-%20December%20Agenda%2012-16-26%20-%20UPDATED.pdf
[caed2]: https://www.cpsb.org/news-page/news-details/~board/cpsb-news-feed/post/cpsb-update-on-federal-court-order-in-desegregation-case
[asp]: https://ascensionparishla.api.civicclerk.com/v1/Events?$filter=eventDate%20ge%202026-11-01T00:00:00Z%20and%20eventDate%20lt%202026-12-18T00:00:00Z
[ass17]: https://resources.finalsite.net/images/v1796075401/apsborg/muzakznlgc1zfeffnk47/MinutesPolicy11-17-2026.pdf
[ass]: https://www.ascensionschools.org/about/board/board-agenda
[lisim]: https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=36031128
[sbsb]: https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=36031969
[lisdo]: https://www.lpsb.org/l_p_p_s_news/doyle_high_school_football_program
[sbchar]: https://resources.finalsite.net/images/v1787601009/sbpsborg/nvlzfi1a5ta52op1mtcf/2026-2027CharterSchoolApplicationProcess.pdf
[sbop]: https://www.sbpsb.org/our-district/legislative-compliance/operational
[raqa]: https://go.boarddocs.com/la/rpsb/Board.nsf/vpublic?open
[ra09m]: https://rppj.com/wp-content/uploads/2026/12/November-9-Jury-Minutes-Transcribed.pdf
[ra52]: https://www.rpsb.us/our-district/bonds/district-52-bond
[tap]: https://meetings.municode.com/PublishPage/index?cid=TANGI&p=-1&ppid=eeff991f-8226-4930-beb9-39e863bb7d54
[ta08d]: https://tangischools.community.diligentoneplatform.com/document/30360/Tangipahoa%20Parish%20School%20Board%20Meeting%20-%20Dec%2008.docx?handle=6727A9A2A99343748C4C9F06E4FEAB98
[caindex]: https://www.calcasieu.gov/services/pj-minutes-and-agendas
[caarc]: https://calcasieuparishla.granicus.com/ViewPublisher.php?view_id=3
[capz]: https://calcasieuparishla.granicus.com/ViewPublisher.php?view_id=4
