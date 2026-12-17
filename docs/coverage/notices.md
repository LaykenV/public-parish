# School notices and police jury reports

Checked Dec. 17, 2026 against the [frozen sample](independent-sample.md).
Three school boards publish notices outside their meeting and budget lists.
The Ascension and Bossier sources already returned their target files.
These checks add no public bodies. Only the Ascension document is a set
of minutes.

## Three additional listings

[The private sources](../../convex/pipeline/coverage/notices.ts) check a
listing every six hours when enabled. Each can try one alternate. Requests
have a 12-second timeout and a 1 MiB limit. The check stays partial if it
uses an alternate, finds a missing date on a dated card or hits the limit
with records left to check.
Discovery keeps each URL once. Conflicting dates leave the release undated
and the listing partial. A release can mention an order or vote
without becoming the official order or minutes.

### Calcasieu

The [district news page](https://www.cpsb.org/news-page) offers the
[CPSB News Feed](https://www.cpsb.org/fs/post-manager/boards/7/posts/feed).
`calcasieu-school-news` reads up to ten releases. It uses the publication
time on each entry, converted to the Chicago calendar day. The five stories
on the news page provide an undated fallback.

The [Dec. 10 update](https://www.cpsb.org/news-page/news-details/~board/cpsb-news-feed/post/cpsb-update-on-federal-court-order-in-desegregation-case)
says new majority-to-minority transfer permits will stop in 2027-28.
Other grounds remain open. The feed summary omits this rule. The direct
article request returned 403. Firecrawl Local retrieved the full release.
Read the section for future applicants. Check the [board minutes](https://www.cpsb.org/our-district/board/boardmeetingminutes)
and the order separately for their terms.

### Livingston

[LPPS News](https://www.lpsb.org/l_p_p_s_news) listed 17 stories.
`livingston-school-news` takes up to 20. It pairs titles and dates on the
same card and ignores copies in the menu. The [district home page](https://www.lpsb.org/)
offered ten dated stories as a fallback.

The [Oct. 29 Doyle High announcement](https://www.lpsb.org/l_p_p_s_news/doyle_high_school_football_program)
describes plans for 1,500 seats and a fieldhouse using local district funds.
Look for authorization, a contract and payments separately. The story falls
in the prior cycle on Dec. 17. Keep it as context.

### St. Bernard

The [Operational page](https://www.sbpsb.org/our-district/legislative-compliance/operational)
lists the charter schedule alongside financial documents.
`st-bernard-school-charters` follows up to four district charter notices.
The page returned 403 to the direct listing check. Its public
[charter file card](https://www.sbpsb.org/fs/elements/34522?element_id=34522&page_id=2509)
still gave the same PDF that Firecrawl Local found on the full page.
Check the full page again when the application cycle changes.

[Page 1, section II](https://resources.finalsite.net/images/v1787601009/sbpsborg/nvlzfi1a5ta52op1mtcf/2026-2027CharterSchoolApplicationProcess.pdf#page=1)
sets Nov. 2 as the district reporting deadline and Jan. 28, 2027 as the
last decision day. Neither date establishes that anyone applied or how the
board voted. The listing gives no posting date.

## Two existing listings

- **Ascension.** `ascension-school-board` checks the [board agenda](https://www.ascensionschools.org/about/board/board-agenda).
  Its regular meeting and Policy Committee captions pointed to the same
  [attachment](https://www.ascensionschools.org/fs/resource-manager/view/5d7d3863-6517-451f-ae19-3cb869a87e2f).
  Firecrawl Local followed it to the [Nov. 17 committee minutes, page 2, A.8](https://resources.finalsite.net/images/v1796075401/apsborg/muzakznlgc1zfeffnk47/MinutesPolicy11-17-2026.pdf#page=2).
  Four members voted to put the athlete compensation policy on the next
  board consent agenda. One abstained. Full board adoption remains open.
  The direct agenda check failed. The existing December backfill supplied the
  file and kept the check partial. A separate test using the readable listing
  found that the attachment's HEAD request also returned 403. Direct GET
  requests to that link alternated between a PDF and a 403 response.
- **Bossier.** `bossier-jury-updates` found the [Dec. 4 meeting report](https://www.bossierparishla.gov/police-jury/news-events/news/2026/12/04/bossier-parish-police-jury-adopts-2027-budget--hears-tourism-report-and-approves-golf-cart-community)
  once under [Police Jury News](https://www.bossierparishla.gov/police-jury/news-events/news).
  The jury reports it adopted the 2027 budget on Dec. 2 after reducing the
  MPC allocation. Discovery leaves the date blank. The article supplies
  both dates. Check [the official minutes](https://www.bossierparishla.gov/police-jury/meetings-and-agendas/meeting-minutes)
  and the adopted budget for the roll call and amount.

## Verification

Each of the five URLs appeared once in the Dec. 17 discovery run. Separate
replays of the six captured school listings, primary and alternate, each
found the expected link once. The [packet reader](../../convex/pipeline/reading.ts)
matched all five frozen SHA-256 values. Each passage appeared in an item
marked ready for review. The reader found no problems with the two PDFs
or the Livingston article. The Bossier
passage appears in HTML section 2, with an image flag on the document.
The Calcasieu passage appears in section 6, with a linked attachment flag.
Both remain open for review. This check measured discovery and reading.
It did not publish receipts or establish live monitoring.

Run the [offline tests](../../convex/pipeline/coverage/notices.test.ts)
with the existing committee and jury checks from the repo root.

```sh
npx vitest run convex/pipeline/coverage/{notices,capital,north}.test.ts
```

On a machine with the original captures under
`~/.cache/public-parish-v2/independent`, the [sample check](../../convex/pipeline/coverage/notices.sample.test.ts)
reads public listings, compares their URLs and reads the frozen bytes.
It makes no model calls. It can fail after the districts rotate the lists.
A match from a partial listing still leaves that check open.

```sh
RUN_NOTICES_SAMPLE=1 npx vitest run convex/pipeline/coverage/notices.sample.test.ts
```
