# Public Parish apex redirect

## Why this exists

Convex asked for a literal CNAME from the public host to `convex.domains`.
Vercel DNS does not permit a CNAME at the bare domain because an apex CNAME
conflicts with the domain's required DNS records. Vercel's apex ALIAS resolved
to the correct Convex addresses, but Convex did not verify that record shape.

The working arrangement is therefore:

```text
publicparish.com
  -> permanent Vercel redirect
  -> www.publicparish.com
  -> Convex custom domain
  -> the same production release as befitting-flamingo-587.convex.site
```

DNS cannot issue an HTTP redirect by itself. The small Vercel project is the
HTTP endpoint that returns the permanent redirect while preserving the path and
query string. This directory is its complete source.

`vercel.json` contains the redirect behavior. `index.html` gives the project a
deployable static file, but the wildcard redirect runs before that file and no
visitor should see it.

## Hosts

Convex serves the frontend at both `https://www.publicparish.com` and
`https://befitting-flamingo-587.convex.site`, against the same production
backend. Vercel does not build or serve the app. It only redirects the bare
domain to `www`.

## Deployment

Deploy this directory only when its redirect configuration changes:

```bash
cd infra/apex-redirect
npx vercel deploy --prod --yes \
  --project public-parish-redirect \
  --scope laykenvs-projects
```
