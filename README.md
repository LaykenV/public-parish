# Public Parish

Public Parish shows what Louisiana government is doing with people's money, in
plain English. Every claim links to the official document it came from. It is
free and nonpartisan. Layken Varholdt builds and runs it from Lafayette,
Louisiana. It is not affiliated with any government body, candidate or
campaign.

- Public app: https://www.publicparish.com
- Development host: https://woozy-wren-227.convex.site

Version 2 is live. [AGENTS.md](AGENTS.md) describes what is built and the
rules for working in this repo.

## Run it

Use Node.js 22 and npm 11.

```sh
npm ci
npx convex dev --once   # first run only: links the dev deployment and pushes your backend code to it
npm run dev             # Vite on http://localhost:3000 plus Convex dev sync
```

The shared backend is the Convex dev deployment `woozy-wren-227`, not a local
one. Worktrees linked to it share one database. Both dev commands push your
local backend code to whichever deployment the CLI resolves. A deploy key in
your environment (`CONVEX_DEPLOY_KEY` or `CONVEX_DEPLOYMENT_TOKEN`) overrides
the deployment in `.env.local`. Check both before you run them. Never commit
the generated `.env.local`.

## Automatic receipt illustrations

When a verified receipt publishes, it can queue one watercolor.
The receipt needs a heat score of at least 70, the infrastructure signal
and a concrete subject from the list in [illustration.ts](convex/receipts/illustration.ts).
The filter skips sensitive topics such as audit findings and injuries.
Gemini gets a fixed description of the object. No receipt text goes into
the image prompt.

The job runs after publication and stores the file ID on the receipt.
Only the verified receipt detail page gets a cover URL. The feed and
alerts stay text-only. There is no backfill or automatic retry.
A missing image has no effect on publication or alerts.

The job uses the existing Gemini key and spending guard. It reserves about
$2 in the `sources` allowance and leaves at least $2 free for text processing.
If there is too little left, it skips the image. A 1K Nano Banana 3 image costs
$0.0336 plus prompt and thinking tokens. If usage is missing, the full
reservation stays charged.

## Verify it

`npm run verify` runs the typecheck, unit tests, build and lint. CI runs the
same four checks on every PR, split across two jobs.

## Deploys

Production is `befitting-flamingo-587`, served at `www.publicparish.com`.
A merge to `main` does not deploy. Run the `Deploy production` workflow by
hand. It runs `npm run verify`, deploys the backend and frontend, then
smoke-tests the site. Never deploy from a dirty tree.

## License

The code is MIT licensed. See [LICENSE](LICENSE).
