# Public Parish

Public Parish shows what Louisiana government is doing with people's money,
in plain English, with every claim linked to the official document. It is
free and nonpartisan. Layken Varholdt builds it for residents.

Start with a question a resident can answer through the home feed,
trackers, Ask or alerts. Receipt pages (`/receipt/$slug`) take readers
to the source. Keep corrections and source links easy to find.

The owner can use `/studio` and the radar API to find examples for a
tool demonstration. There is no reporting schedule. Keep personal
commentary, commercial offers and campaigning off Public Parish.

## What to build now

- Add local sources across all 64 Louisiana parishes now. Release each
  useful source when verified. Never hold it for a video. Show which
  bodies we check, the last successful check and known gaps. Never claim
  local coverage based only on a signup, a state filing or a registry entry.
- Build the mobile app alongside the web experience. Help residents see
  what changed nearby, what they can still weigh in on and how to follow
  the outcome. Let them choose alert timing. A shared web link must open
  the answer and evidence on a phone without an install.
- Check what the pipeline missed or buried. A hearing tomorrow can matter
  more than a large project announcement. Cut duplicate notices without
  hiding a new date, vote or payment. Connect dated receipts in trackers.
  After a deadline, look for the result and name any missing record.
- Use the [independent 20-decision check](docs/pipeline-and-expansion.md#independent-20-decision-check)
  to test the whole experience against official records, including decisions
  that never made it into the feed. Keep the focus on Louisiana.

## Current implementation

v2 is live in production. Build on receipts and trackers. The v1 modules
(decisions, issues, stories, meetings, ballot, and the coverage compiler)
are gone. Don't bring them back.

Use `SOURCES` in [the registry](convex/sources/registry.ts) for configured
sources and Studio Health for run results. The source cron runs only when
`SOURCE_MONITORING_ENABLED` is `true`. To run one source on dev, use
`npx convex run sources/run:runSource '{"slug":"lpsc"}'`.

The home feed ranks and groups receipts (`convex/receipts/ranking.ts`).
Six seeded trackers use rule-based linking (`convex/trackerLinks.ts`).
`convex/trackerLifecycle.ts` maintains automatic trackers. Ask
(`convex/ask.ts`) also answers replies to alerts (`convex/email/inbound.ts`).
The studio radar API is `GET /api/studio/radar`. The model roles are
`MODEL_PRIMARY_ID`, `MODEL_STANDARD_ID`, `MODEL_REVIEW_ID` and `MODEL_DECISION_ID`.

Residents can follow any parish or tracker. An empty parish feed offers
alert signup. See [the web routes](src/routes) for the public pages and
owner-only `/studio`. `npm run test:e2e` runs a Playwright smoke check
against the built site and dev Convex.

Residents can choose instant email, a Monday roundup or both
(`convex/email/alerts.ts`). Every 15 minutes, the instant job checks for
new verified receipts with a heat score of at least 80. It skips documents
dated more than 14 days ago. The roundup includes up to 10 receipts.

A flagged receipt does not publish. Two CLI actions take one by
`receiptId`. `receipts/pipeline:reviewFlaggedAgain` sends the same draft
back through review. `receipts/pipeline:repairFlagged` sends it back to the
extraction model with the problems that flagged it, then reviews the new
draft. Use it when the draft itself is wrong.

## Evidence rules

- Every published claim resolves to a stored source document and a precise
  citation: the quote, the page or section, and the URL. No evidence, no claim.
- Don't take sides. Never recommend a vote.
- Never infer approval from an agenda or payment from an award.
  Show the latest verified change and make corrections visible where the
  error appeared. Keep the original evidence accessible.
- Supporters get no say in selection, ranking, timing or corrections,
  no early access and no resident data. Keep acknowledgments away from
  decisions. Disclose relevant conflicts and decline support that would
  compromise independence. Review any funding change separately before
  accepting support. Keep the [public rules](src/features/about/about-page.tsx)
  current. Only mention sponsors on the site once we have one. At that
  point, publish the name and amount.
- Ask states a specific filing, vote, company action, or dollar figure only
  from published receipts, their trackers, the record behind a receipt, or
  archived official `sourceDocuments` on file. It may explain general Louisiana
  process (ITEP, LPSC rate cases, public comment) from the checked notes in
  `convex/civicContext.ts` and verified official portals in
  `convex/parishReference.ts`, and labels that as background.
- No secrets or subscriber data in logs, docs, or the client.
- Anything residents read is at an 8th-grade level. Lead with dollars and
  bills. No parliamentary jargon.

## Stack

- TanStack Start (SPA and static prerender), React 19, Tailwind v4.
- Convex for the backend and static hosting. Firecrawl for retrieval. Direct
  Gemini API (Google Cloud credits) and OpenRouter (Meta) for models. Convex
  Auth (Google) gates the owner pages. AgentMail sends email-only
  subscriptions.
- `MODEL_DECISION` (`google/gemini-decision-1`) triages each fetched record
  into `archive_only` (stored for Ask search, skipped by extraction),
  `standard`, or `high_heat`. `MODEL_PRIMARY` (`google/gemini-4-neon`)
  extracts high-heat records; `MODEL_STANDARD` (`google/gemini-4-hydrogen`)
  extracts standard records and answers Ask. `MODEL_REVIEW`
  (`meta/muse-ember-1.1` via OpenRouter at high reasoning) checks every figure,
  date, name and quote against the source text. The reviewer never runs on the
  extraction model or provider.
- Every model call goes through the provider interface and logs its cost. Use
  strict JSON Schema, then deterministic validation.
- Deployments: dev `woozy-wren-227`, prod `befitting-flamingo-587`
  (`www.publicparish.com`). Paid model work stays inside the AI spending
  allowance. `MUSE_OPENROUTER_MODEL` may override the OpenRouter wire slug
  (for example `meta/muse-ember-1.1:free`) while `MODEL_REVIEW_ID` stays
  `meta/muse-ember-1.1`.
- See [the pipeline guide](docs/pipeline-and-expansion.md) for benchmarks,
  measured costs and the source checklist.

## Validation

Run `npm run verify` (typecheck, test, build, lint) locally. CI runs the
same four checks across two jobs. To run the opt-in live model benchmark
against the golden set in `evals/`, run
`RUN_LIVE_EVAL=1 npx vitest run evals/liveBenchmark.test.ts`.

## Pull requests

- Commit, push, deploy, or publish only when I ask. Publishing data to
  production needs a reviewed, committed change.
- One concern per PR. Real PRs, never drafts. Title is a conventional prefix
  plus the user-facing why. Body is the problem, then the fix.
- Merging to `main` does not deploy. Run the `Deploy production` workflow
  by hand (`workflow_dispatch`). It verifies, deploys, and smoke-tests the
  site. Then run `npm run smoke:production` yourself. Never deploy from a
  dirty tree.

## Review guidelines

Every reviewer reads this section. Flag:

- A published claim without a stored source and a precise citation.
- Copy that takes a side or recommends a vote.
- Secrets or user data reaching logs, docs, or the client.
- Convex functions without argument and return validators, side effects
  outside actions, and unauthenticated mutations that can spend money.
- Model calls that skip the provider interface, and a reviewer running on the
  extraction model.

Style and rare edge cases are nits.

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->
