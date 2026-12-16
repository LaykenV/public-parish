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

## Draft a receipt illustration

Pick a published receipt where a specific object would help someone understand
the story. Use the slug from its URL. Only an operator with Convex access can
run this action.

```sh
npx convex run receipts/illustration:draft '{"slug":"REPLACE_WITH_RECEIPT_SLUG"}'
```

Each run requests one private watercolor from Gemini Nano Banana 3. It needs
`GEMINI_API_KEY`, `AI_SPENDING_GUARD_ENABLED=true` and about $2 available in the
`sources` allowance. The guard reserves the full model output limit. A 1K image
costs $0.0336 plus prompt and thinking tokens. If usage is missing, the full
reservation stays charged.

Find the returned file ID under **File Storage** in the Convex dashboard.
Check it beside the receipt and its source. Discard generic art and anything
that invents a scene, implies blame or shows a proposal as finished. Delete
unwanted drafts there. The action never edits the receipt or publishes art.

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
