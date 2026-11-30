# Current work

Updated November 30, 2026. This is the only active status and work queue.

Public Parish launched on September 18, 2026. It is now in maintenance mode as
a Varholdt Labs project. Varholdt Labs is the public name of Varholdt AI LLC.
The app makes no money. The goal is to keep published evidence accurate and
the resident loop working at low cost, not to add features.

## What supported means now

- Weekly source checks for the supported bodies, under a small monthly model
  budget the owner funds by hand. [Operations](operations.md) has the amounts
  and limits.
- Ask, follows and email updates keep working. Breakage there comes before
  anything new.
- No new body, parish or story without the ten coverage gates in
  [sources](sources.md) and an owner decision.

When checks pause or a budget runs out, the app keeps showing the last
accepted records with their dates and limitations.

## Last recorded state

Recorded November 10, 2026. Read live state with the owner tools before
assuming any of this still holds.

- Production runs `openai/gpt-6.1-terra` and `openai/gpt-6-luna`. Both passed
  a strict-JSON-Schema probe on development before the switch.
- The monthly allowances were funded on November 10 with $10 of room for
  sources and $5 for Ask. Both expire December 10 at about 00:02 UTC and do
  not renew.
- All thirteen monitoring policies check weekly. One had finished its first
  full pass on November 10. The rest were catching up.
- From September 19 to October 3 the Firecrawl account had no credits. Those
  HTTP 402 responses produced the high failure counts on six policies. The
  plan is 1,000 credits a month and renews on the 16th.
- Meta was published as `xd783vzec7vkzpg9w25g72wxdx8hz1qc`, reviewed through
  November 9, with the Public Service Commission's September 16 minutes. Next
  review December 17.
- Beaver Lake was published as `xd77k9rfvf5tp1x06p31fa9nc58hzrd2`, reviewed
  through November 9, with the Central Louisiana Regional Port's September 30
  minutes. Next review January 15, 2027.
- SpaceX and Boyce were reviewed against official documents through October
  22, and that review found no substantive change. A November 10 check found
  newer documents for both. The open items below replace that conclusion.
- Story and ballot pages send source-open and official-link-open events
  since [PR #281](https://github.com/LaykenV/public-parish/pull/281) deployed
  on November 10. Production counts have not been checked yet. Opens before
  that release were never counted, so the earlier zero is a gap, not a
  measurement.
- The latest application release recorded here is `0b2d0e6` through
  [PR #282](https://github.com/LaykenV/public-parish/pull/282). It merged
  last and includes #281 and #283.

## Health check, November 30, 2026

A read-only check on the night of November 29 to 30. It used the public
site, the public queries the site calls, official source sites, GitHub
Actions history and this repository. Nobody used the owner tools, so causes
below come from code and public data, not from the monitoring ledger.

- The site was up. Twenty-five pages loaded at phone and desktop width with
  no console errors, failed requests or broken images.
- Only the Louisiana Public Service Commission was current. The other twelve
  bodies were 4 to 14 weeks behind their official sites.
- The public coverage query returned Degraded for ten of thirteen bodies.
  Eight were already Degraded at the September 21 audit. Pineville and the
  Public Service Commission joined after it. The commission was current and
  still read Degraded, because nothing in monitoring restores a body.
  Recovery is an owner gate rerun followed by
  `coverage/promotion:setCoverageStatus`.
- Eight bodies showed a last successful check of September 6. In
  `monitoring/ledger:finish`, `lastCompletedAt` moves only when a pass has
  nothing left to do, so one document that fails every week freezes it. The
  Coverage page shows that date when it exists and the last saved snapshot
  otherwise, so the label covers two different facts.
- Discovery follows a listing link only when its URL has a year and a
  meeting word (`convex/monitoring/actions.ts`). Alexandria lists its files
  under `council-agenda/` and `council-minutes/`, so new Alexandria agendas
  are not found. Youngsville and the Rapides Police Jury look like the same
  kind of miss. That is not confirmed.
- Nothing outside the owner dashboard reports a failed or stopped check. No
  GitHub Actions workflow had run since the November 10 deploy.
- SpaceX and Boyce showed "Next review planned Sep 18, 2026" and the ten
  ballot measures showed September 17. Past meetings still read "Scheduled".
- A sample of 30 published citations all held, seven with a caveat. A
  separate check of the ten ballot Acts found six measure pages whose Act
  excerpt shows struck-through text as plain text: Amendments 1, 2, 4, 5, 7
  and 9. The Acts print deletions in struck-through type, and the saved text
  drops the marks. On Amendment 2, two page statements say "prior year's
  maximum authorized millage rate". Act 273 strikes "prior year's".
- Checks passed: typecheck, lint, build, the vitest suite apart from the
  flaky test below, and the owner and reading browser suites on Chromium.
  `convex/issues.test.ts` fails about
  one run in fifteen, alone or in the full suite. A storage write lands
  outside the test transaction under fake timers, the step retries, and the
  gateway stub answers by call count.
- `npm audit` flagged thirteen production packages. None looked reachable
  from production input. The critical TanStack Start advisory needs server
  functions, and the app ships as a static SPA with none. The rest are
  dev-server, build-time or not fed attacker input.
- axe-core found one WCAG A failure, the "Accepted details" list on decision
  pages. Home and Explore load about 5.5 MB because the Meta story image is
  a 3.8 MB PNG. Explore's footer shifted the layout by 0.20 to 0.25 while
  results loaded.

## Open items

None of these are done.

- [ ] Review the pull requests opened by the November 30 health check:
  [#285](https://github.com/LaykenV/public-parish/pull/285) past review
  dates on stories and ballot pages,
  [#286](https://github.com/LaykenV/public-parish/pull/286) the past
  "expected by" date on Coverage,
  [#287](https://github.com/LaykenV/public-parish/pull/287) a weekly public
  health check,
  [#288](https://github.com/LaykenV/public-parish/pull/288) "Scheduled"
  after a meeting date has passed,
  [#289](https://github.com/LaykenV/public-parish/pull/289) the invalid
  "Accepted details" list on decision pages,
  [#290](https://github.com/LaykenV/public-parish/pull/290) the flaky issues
  test, and
  [#291](https://github.com/LaykenV/public-parish/pull/291) the footer jump
  on Explore. Merging any of them deploys production.
- [ ] Read `operations/dashboard:monitoring` for every body. It shows which
  document is stuck for each body frozen at September 6 and whether the
  Metropolitan Council's pass closed.
- [ ] Decide whether to restore the Public Service Commission to Supported.
  It is current and reads Degraded.
- [ ] Decide whether Alexandria's `council-agenda/` and `council-minutes/`
  pages may be listing pages. That changes an approved root's reach.
- [ ] Decide whether a document that fails the same way week after week
  gets a terminal state, so one blocked file stops freezing a body's
  completed-check date.
- [ ] Correct the ballot pages that show struck-through Act text as plain
  text. Amendment 2 first: two statements repeat words Act 273 deletes.
  Then the excerpts on Amendments 1, 4 and 5, where the struck words change
  how the proposal reads. Amendments 7 and 9 are minor. This is story data,
  so it goes through the reviewed story pipeline.
- [ ] Decide on a smaller Meta story image. `convex/stories/ownerMedia.ts`
  accepts only the approved PNG.
- [ ] Fix Explore's "Scheduled" filter in its own pull request. It runs on
  the server and still returns records whose meeting date has passed.
- [ ] Decision and issue pages offer no public saved copy of their sources.
  Story pages do.
- [ ] Fund the next month's allowances before December 10, or paid work
  stops. Only the owner does this.
- [ ] Watch Firecrawl credits. The catch-up burst used 336 credits in its
  first hour. If steady use stays above 1,000 a month, choose between a larger
  plan and fetching less.
- [ ] Ballot pages state no result. On November 10 the Secretary of State
  still marked the November 3 results unofficial. Add outcomes only from
  official results, with citations, and keep the no-recommendation rule. The
  ten amendment summaries still read in future tense until then. On
  November 29 the Secretary of State's
  [results feed](https://voterportal.sos.la.gov/ElectionResults/ElectionResults/Data?blob=ElectionDates.htm)
  marked the November 3 election official. Per-measure tallies were not
  read.
- [ ] `events.lafayettela.gov` answers direct downloads with HTTP 403. Four
  Lafayette bodies get only documents hosted on `www.lafayettela.gov`. The
  owner decided not to work around the block. Full coverage needs the city to
  allow the fetches.
- [ ] Three Pineville listing pages redirect to `library.municode.com`, which
  answers automated requests with a bot check. They are set aside after three
  failures in a pass and tried again the next week.
- [ ] Twelve targets are failed in production: nine East Baton Rouge
  Planning and Zoning and three Metropolitan Council. All twelve failed
  deterministic validation, not retrieval. Five Planning and Zoning targets
  failed only `citation_not_found`.
  [PR #283](https://github.com/LaykenV/public-parish/pull/283) fixes the cause
  read in three of them: a quote that starts inside a bold agenda heading and
  crosses a line break. The quotes for the other two were not read. Failed
  targets stay failed until the owner retries them with
  `monitoring/ledger:retryTarget`, which spends the sources allowance.
- [ ] Two Planning and Zoning agenda items, CUP-4-26 and CUP-2-26, fail
  `agenda_outcome_unsupported` on each agenda snapshot, four targets so far.
  The agenda itself prints a withdrawal or a deferral, and the rule lets no
  agenda produce an outcome. Each new snapshot spends up to three extraction
  attempts on them. The owner decides whether the rule changes.
- [ ] The three failed Metropolitan Council targets ran on processor v1.19 in
  September with `citation_not_found`. Their cause on the current version is
  not confirmed.
- [ ] After the first Metropolitan Council run on
  [PR #282](https://github.com/LaykenV/public-parish/pull/282), check that the
  saved discovery pass closed. On November 10 it held 23 version-history pages
  for meetings before the window.
- [ ] Meta's limitations list the permit set, incentive agreement and tax
  rebates twice. Remove the repeat at the December 17 review.
- [ ] Weekly monitoring fetches the same September 16 commission minutes the
  Meta story cites. If a fetch returns different text, the story moves to
  "needs review" and leaves Home. Check after each commission run.
- [ ] Boyce needs a story update. The England Authority posted a form of
  PILOT lease with APLD AEX-01 LLC for introduction on its
  [October 22 agenda](https://englandairpark.org/wp-content/uploads/2026/10/Notice-and-Agenda-FINAL-10.22.2026-public-page.pdf)
  and its
  [November 9 special meeting packet](https://englandairpark.org/wp-content/uploads/2026/11/1.1a-Notice-and-Agenda-11.9.2026.pdf). The form has a payment schedule
  and payments for the Town of Boyce marked subject to final negotiations. No
  adoption is recorded, and no October 22 or November 9 minutes were posted on
  November 10. Publish these as proposed terms only, and wait for the minutes
  before saying anything was approved. On November 29 the
  [November 19 board packet](https://englandairpark.org/wp-content/uploads/2026/11/1-Board-Packet-FINAL-11.19.2026.pdf)
  held draft minutes for both meetings. The November 9 draft records the
  resolution's introduction and a roll-call vote, 6 to 0 with 4 absent, to
  introduce it at the next scheduled meeting. The November 19 agenda lists a
  motion to adopt it. No November 19 minutes were posted, so no adoption is
  recorded yet.
- [ ] SpaceX had no substantive change on November 10. The
  [September 16 Vermilion Police Jury minutes](https://www.vppj.org/PDFforms/minutes/2026/PJ%20Minutes%2009-16-26.pdf)
  only approve planning a visit to SpaceX in Brownsville. The jury's own
  [notice](https://www.vppj.org/PDFforms/Notices/SpaceX_Community_Town_Hall_September_24.pdf)
  gives a September 24 town hall, so the published limitation about a missing
  town-hall date is stale. A
  [November 4 committee agenda](https://www.vppj.org/PDFforms/Agendas/Agendas%202026/11.Nov2026/CR%20CH%20PR%20PW%20FC%20Agendas%20Website%2011-04-26.pdf)
  lists an executive session on a lawsuit that names the
  Industrial Development Board and the Police Jury. The agenda does not say
  what the suit is about, and news reports are leads only. Look for the
  board's records and the court filing. Read on November 29, a
  [November 18 special budget agenda](https://www.vppj.org/PDFforms/Agendas/Agendas%202026/11.Nov2026/01.Special%20Budget.PJ%20Agenda%2011-18-26%20-%20Corrected.02.pdf)
  recommends authorizing legal counsel to respond to the suit and names its
  parties: a citizens' coalition and three residents against the Industrial
  Development Board and the Police Jury. It still does not say what the suit
  is about.
- [ ] These links are leads for the next review. No snapshot of these
  documents was saved, so a story update fetches them again through the
  normal intake.
- [ ] Production shows SpaceX and Boyce as reviewed through September 14 with
  a next review of September 18. The October 22 review did not move those
  dates.
- [ ] Follow the
  [Meta research leads](meta-morning-report-2026-09-17.md#important-findings-outside-the-published-evidence)
  before adding story claims. Do not turn public authorizations into a claim
  of completed spending.
- [ ] The follow and email path has not been tested end to end since the
  model switch. It needs a recipient the owner authorizes.
- [ ] Audit the fixed bills the model ledger does not cap: Convex, Firecrawl,
  AgentMail and the domain.
- [ ] Read the evidence-open counter after a week of real traffic. No test
  event was sent to production.
- [ ] `convex/issues.test.ts` is flaky by itself, about one run in fifteen.
  The health check section above has the cause.
  [#290](https://github.com/LaykenV/public-parish/pull/290) makes the test's
  gateway stub answer by schema name. `convex/emailReplies.test.ts` failed
  once under full-suite load on November 10. It passed 10 of 10 solo runs
  and every full-suite run on November 29 and 30. Not diagnosed.
- [ ] Keep the [readability audit](readability-audit-2026-09-15.md) follow-ups,
  including the broader Meta Ask that dropped "material" from a
  transmission-cost condition.
- [ ] Confirm the latest email citation layout the next time the owner replies
  to the tracked test email.
- [ ] Keep image provenance disclosures until reuse permission or a
  replacement is documented.

## History

The [launch queue through November 9](archive/work-through-2026-11-09.md) keeps
the launch receipts, release table, September 21 audit and hackathon checklist.
The hackathon submission result is not recorded in this repository. The old
queue left the vibeapps.dev entry open, and no entry URL or confirmation was
retained. It is history now, not open work. [hackathon.md](../hackathon.md)
keeps the build log. [Work history through September 15](archive/work-through-2026-09-15.md)
and the dated reports keep older receipts.

Do not mark a post, official outcome, provider test or submission complete
without evidence in this repository.
