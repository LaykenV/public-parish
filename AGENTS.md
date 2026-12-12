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

## State

v2 is live in production. It has two concepts: receipts and trackers. The
v1 modules (decisions, issues, stories, meetings, ballot, and the coverage
compiler) are gone. Don't bring them back.

What is built: 8 sources in `convex/sources/registry.ts` (run one with
`npx convex run sources/run:runSource '{"slug":"lpsc"}'`), six seeded
trackers with rule-based linking (`convex/trackerLinks.ts`), instant,
weekly, or both email alerts (`convex/email/alerts.ts`), Ask
(`convex/ask.ts`), replies to alert emails answered by Ask
(`convex/email/inbound.ts`), and the studio radar API
(`GET /api/studio/radar`). The model roles are `MODEL_PRIMARY_ID`,
`MODEL_STANDARD_ID`, `MODEL_REVIEW_ID`, and `MODEL_DECISION_ID`. The source
cron runs only when `SOURCE_MONITORING_ENABLED` is `true`.

The pages are home, `/receipt`, `/tracker`, `/ask`, `/following`, the email
pages, and the owner-only `/studio`. Residents can follow any of the 64
parishes. A parish with no source yet shows the alert signup in place of
receipts. `npm run test:e2e` runs a Playwright smoke check against the
built site and dev Convex.

An instant alert goes out only for a verified receipt with a heat score of
80 or more, on a 15-minute cron. Everything else waits for the Monday
roundup.

A flagged receipt does not publish. Two CLI actions take one by
`receiptId`. `receipts/pipeline:reviewFlaggedAgain` sends the same draft
back through review. `receipts/pipeline:repairFlagged` sends it back to the
extraction model with the problems that flagged it, then reviews the new
draft. Use it when the draft itself is wrong.

## Evidence rules

- Every published claim resolves to a stored source document and a precise
  citation: the quote, the page or section, and the URL. No evidence, no claim.
- Don't take sides. Never recommend a vote.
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
- See `docs/pipeline-and-expansion.md` for measured golden-set benchmarks,
  cost economics, and the statewide source/parish expansion plan.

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
