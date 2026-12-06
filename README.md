# Public Parish

Public Parish shows what Louisiana government is doing with people's money, in
plain English. Every claim links to the official document it came from. It is
free and nonpartisan. Layken Varholdt builds and runs it from Lafayette,
Louisiana. It is not affiliated with any government body, candidate or
campaign.

- Public app: https://www.publicparish.com
- Development host: https://woozy-wren-227.convex.site

Version 2 is a rebuild in progress. [AGENTS.md](AGENTS.md) describes the
target and the rules for working in this repo.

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

## Verify it

`npm run verify` runs the typecheck, unit tests, build and lint. CI runs the
same command on every PR.

## Deploys

Every push to `main` deploys production (`befitting-flamingo-587`, served at
`www.publicparish.com`). The `Deploy production` workflow runs
`npm run verify`, deploys the backend and frontend, seeds source
configuration, fills the Home ranking, then smoke-tests the site. After a merge, watch that run and
then run `npm run smoke:production` yourself. Never deploy from a dirty tree.

## License

The code is MIT licensed. See [LICENSE](LICENSE). Third-party story images keep
their own provenance and rights notes. The code license does not cover them.
