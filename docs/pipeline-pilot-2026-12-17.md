# Twenty Louisiana actions checked against public receipts

December 17, 2026. [Audit](pipeline-audit-2026-12-17.md) ·
[Plan](pipeline-plan.md)

**Two matching outcomes, one related agenda without its result, 17 with no
matching public receipt found.** This is a diagnostic sample. Do not turn it
into a statewide success rate. Twelve actions belong to bodies outside the
current listings. Eight belong to three councils we monitor. Of those eight we
found two outcomes, one agenda only and five misses.

A separate Gemini Neon reviewer selected the actions from ten official records
before seeing the app, registry or database. We kept all 20, including dates
before the retained history. Selection favored readable documents. An
inaccessible listing and a scan were skipped during selection. There are
clusters of actions from the same meeting. The examples are now known, so pick a
fresh set for the January phone test.

## What we checked

Compared the selected action, body and stage against the December 17 11:38 a.m.
Central snapshot. Checked document URLs and meeting IDs, searched stored text,
draft text and quoted evidence for identifiers, addresses and names, and
inspected candidate records. Compared public parish feed positions with the
unfiltered ranked query for December 17 (limit 100, offset 0). Names alone can
match unrelated records. A tax vote and a vote to spend funds in the same
department are different actions.

“Outside” means no listing for that body and no matching public receipt found.
“Missing” means we monitor the body but found no matching public receipt for
that action. Missing receipts have unknown factual accuracy. For agenda rows the
test is whether the scheduled action surfaced. The agenda cannot establish what
later happened. Outcome rows require the documented disposition. No phone, inbox
or live Ask session was tested.

| #   | Expected place and official evidence                                                 | Action sought                                            | Result                                                                    |
| --- | ------------------------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------- |
| 1   | Cameron police jury, [Dec 14 agenda][A] p. 1, 6(b)                                   | Comments on Pelican Pipeline permit P20260750            | Outside                                                                   |
| 2   | Cameron police jury, [Dec 14 agenda][A] p. 2, 21                                     | Consider 2027 budget                                     | Outside                                                                   |
| 3   | Cameron police jury, [Dec 14 agenda][A] p. 3, 22                                     | Authority to sign CP2 benefits agreement                 | Outside                                                                   |
| 4   | St. James planning commission, [Nov 30 agenda][B] p. 1, 26-45                        | Capline subdivision request                              | Outside                                                                   |
| 5   | St. James planning commission, [Nov 30 agenda][B] p. 1, 26-46                        | Mosaic subdivision request                               | Outside                                                                   |
| 6   | Port of South Louisiana, [Dec 2 agenda][C] pp. 1–2, 8 and 10A                        | Hearing and up to $400M in bonds for Ascension Riverpark | Outside. A state bond filing is a separate action.                        |
| 7   | Port of South Louisiana, [Dec 2 agenda][C] p. 2, 10C                                 | Sponsor Stolthaven trade zone change                     | Outside                                                                   |
| 8   | Church Point, Acadia, [Dec 7 notice][D] hearing and III.1                            | Cane truck route ordinance                               | Outside                                                                   |
| 9   | Church Point, Acadia, [Dec 7 notice][D] III.2                                        | Liquor license renewals                                  | Outside                                                                   |
| 10  | Richland school board, [Dec 8 agenda][E] p. 1, 10                                    | Board policies including public participation            | Outside                                                                   |
| 11  | Plaquemines council, [Dec 10 minutes][F] pp. 24–26, 26-193                           | Adopted fire and EMS sales tax split                     | [Agenda only][P], position 12 of 13. Published Dec 11, after the meeting. |
| 12  | Plaquemines council, [Dec 10 minutes][F] pp. 28–29, 26-353                           | Adopted partial coastal lawsuit settlement               | Missing                                                                   |
| 13  | Plaquemines council, [Dec 10 minutes][F] p. 1, 9a1                                   | Withdrew EMS fee change                                  | Missing                                                                   |
| 14  | Plaquemines port district, [Dec 10 minutes][G] pp. 7–8, 26-195                       | Adopted port security fees                               | Outside. Council members meeting as the port authority.                   |
| 15  | Plaquemines port district, [Dec 10 minutes][G] pp. 8–10, 26-196                      | Adopted harbor fees                                      | Outside                                                                   |
| 16  | Bossier City, [Dec 1 minutes][H] pp. 2–3, 158                                        | Approved business camera agreements 6–0                  | [Correct action and vote][Q], Bossier position 37 of 49                   |
| 17  | Bossier City, [Dec 1 minutes][H] pp. 3–4, 160                                        | Approved 2909 Old Minden Road rezoning 5–1               | [Correct action and vote][R], Bossier position 40 of 49                   |
| 18  | New Orleans, [Dec 1 summary][I], [minutes][K] item 54, p. 32                         | Adopted Arts Council agreement, calendar 35,665          | Missing. Stored reading stopped at page 20.                               |
| 19  | New Orleans, [Dec 1 summary][I], [minutes][K] item 58, p. 34                         | Adopted emergency audit agreements, M-26-500             | Missing. Stored reading stopped at page 20.                               |
| 20  | East Baton Rouge historic preservation commission, [Dec 9 results][J] p. 2, HPC-9-26 | Approved tree removal at 849 North 7th Street 6–0        | Outside. Metro Council and Planning Commission are different bodies.      |

## What to fix first

**New Orleans gives us a controlled test.** The app fetched the December 1
minutes on December 11. The full PDF has 43 pages. The stored reading contains
20 pages and neither target. The official file records both adoptions 5–0. The
three existing drafts cover other subjects. Read the whole file in replay,
recover both actions and preserve the two existing verified receipts. Check
calendar 35,665 against adopted ordinance 30,852. The council summary is a
second source for the same events. The December 17 download of the [minutes][K]
had SHA-256 `0fb703000d23089076cd55c31923f283873f8e9d4d512981dddb7ddc61ccb4e5`.
We confirmed the printed items with page-by-page PDF text extraction. We cannot
establish byte identity with the December 11 download from the stored text hash.

**Plaquemines tests the move from agenda to minutes.** The archive had the
[agenda][L] for meeting 702 and lacked the minutes at cutoff. The listing rule
permits minutes. The audit cannot establish whether those minutes appeared
before the last check, whether the link matched or whether a work limit deferred
it. Save the next listing observation and each candidate's disposition. The same
meeting ID under different record kinds must yield two documents. The fee
withdrawal is on page 1 and the other two results are beyond page 20.

**Bossier is the positive control.** Both results appeared December 11, ten days
after the meeting. We don't know when the minutes went online. Preserve the
exact actions, votes, citations and URLs. Check whether a resident can find them
on a phone without knowing the ordinance numbers.

### Timing and limits

The Church Point notice gives December 3 at 4 p.m. The New Orleans summary is
dated December 1. The selection recorded November 24 for the St. James agenda
and December 2 for the original Baton Rouge agenda. An original agenda date
gives no timestamp for a later vote annotation. Server modification dates for
the port and school board are also insufficient to prove first availability.
Leave other posting times unknown. Recheck official records and save dated
copies before turning examples into fixtures. The registry and meeting pages can
change after this comparison.

[A]: https://cameronpj.org/wp-content/uploads/2026/12/12.14.2026-Voting-Meeting-Final.pdf
[B]: https://www.stjamesla.com/AgendaCenter/ViewFile/Agenda/_11302026-674
[C]: https://portsl.com/wp-content/uploads/2026/12/2026_12_02_PortSL_Special_Meeting_Agenda.pdf
[D]: https://www.churchpoint.org/2026/12/03/agenda-for-december-2026-meeting/
[E]: https://richland.k12.la.us/wp-content/uploads/2026/12/20261208-1800-regular-agenda.pdf
[F]: https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Minutes/_12102026-702
[G]: https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Minutes/_12102026-703
[H]: https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-825
[I]: https://council.nola.gov/news/december-2026/city-council-regular-meeting-summary/
[J]: https://www.brla.gov/AgendaCenter/ViewFile/Agenda/_12092026-2502
[K]: https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M_City_Council_26-12-01_MINUTES.pdf
[L]: https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Agenda/_12102026-702
[P]: https://www.publicparish.com/receipt/council-could-vote-dec-10-to-split-an-estimated-15-000-000-sales-tax-for-fire-and-ems
[Q]: https://www.publicparish.com/receipt/bossier-city-approves-police-access-to-private-business-cameras
[R]: https://www.publicparish.com/receipt/bossier-city-rezones-1-96-acres-on-old-minden-road-for-business
