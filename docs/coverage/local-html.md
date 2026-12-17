# Recover a blocked announcement with Firecrawl Local

Use this optional command after a private [manifest run](../../scripts/v2-manifest.ts)
found an announcement but could not fetch its HTML. It reads one local listing
and writes a new directory for [evidence assessment](../../scripts/v2-assess.ts).
The manifest and its HTTP archive stay untouched.

## Run one source

Run from the Public Parish checkout with the local binary installed at
`~/.cargo/bin/firecrawl-local`. This example uses the Dec. 17 private manifest
and an existing read-only baseline export.

```sh
umask 077
cache="$HOME/.cache/public-parish-v2"
export TMPDIR="$cache/tmp"
dir="$cache/manifest/2026-12-17"
run="$(mktemp -d "$cache/local-html-XXXXXXXX")" || exit 1
code=0
node_modules/.bin/jiti scripts/v2-local-html.ts \
  --dir "$dir" --source calcasieu-school-news --out "$run/overlay" \
  --limit 2 || code=$?
if [ "$code" = 0 ] || [ "$code" = 2 ]; then
  node_modules/.bin/jiti scripts/v2-assess.ts \
    --dir "$dir" --baseline "$cache/run/legacy2.json" \
    --reread "$run/overlay" --out "$run/assessment.json"
fi
```

The output parent must exist outside the checkout and manifest. Choose a
fresh directory for each run. The command creates directories with mode
`0700` and files with mode `0600`. Exit 2 means at least one fetch failed,
a packet remains partial or the source reported a rate limit. Exit 1 means
the command could not complete. Check the summary before using the overlay.

## Which records qualify

The command considers entries in listing order. It tries two by default
and accepts limits from 1 to 10. A failed attempt counts. These listing
keys have explicit article paths in the [helper](../../scripts/v2-local-html-lib.ts).
Pass only the slug before the colon to `--source`.

- `calcasieu-school-news:0` and `livingston-school-news:0`
- `calcasieu-jury-releases:0` and `bossier-jury-updates:1`
- `bossier-water-advisories:0` and `orleans-school-actions:0`

Only selected announcements blocked at fetch qualify. The helper checks
the catalog, parish, listing key, title, official document key, HTTPS origin
and full article path. It skips pending entries, files with any prior reading
or observation, budget and size holds, and partial responses. A recorded 429
stops the source before any request. A new 429 stops further attempts.
Wait for the agency's next permitted check.

The CLI takes no URL, sample or seed input. It never searches, maps, follows
attachment links, sends text to a model or changes a source adapter. It runs
`firecrawl-local scrape --format rawHtml --public-only --browser never` once
per attempt. An isolated home, an empty credential and proxy environment,
and [`FIRECRAWL_CLOUD=off`](https://github.com/firecrawl/firecrawl/blob/main/apps/local/README.md)
keep the fetch local. Each page has a 15-second timeout, a 20-second process
limit, a 6 MiB output cap and a 4 MiB HTML cap.

[The parser](../../scripts/v2-local-html-parser.ts) requires local fetch metadata,
zero credits, HTTP 200 and `text/html`. It rejects bot checks, empty bodies
and mismatched URLs. Firecrawl can follow public redirects internally. It
reports the requested and final URL, which must both match the listed URL
exactly, including the article ID. The helper also checks the visible headline.
No child output, URL or article text goes to the console.

## What the overlay proves

`objects/` holds the UTF-8 encoding of the exact `rawHtml` string and the
packet reader's snapshot. Firecrawl has already decoded the response.
The SHA-256 identifies those stored bytes. It cannot establish the original
HTTP byte sequence.

`listings/` keeps the original check times and only the recovered entries.
Each file records `mechanism: firecrawl-local:rawHtml`, `httpArchive: false`,
the requested and final URLs, fetch time, HTTP status, reported content
type, original issue and hashes of the HTML and input listing. The command
writes no `observations/` cache. `local-html.json` records counts and rejected
entry keys. A changed listing or a new direct observation stops the helper
before it writes the overlay listing.

The assessor reports `readBy: local_html`. A matching passage can count as
current evidence. Local HTML never earns frozen archive credit, even if
the two hashes match. A linked attachment still needs a separate check.

## Dec. 17, 2026 check

The [CPSB news listing](https://www.cpsb.org/news-page) had two HTTP 403
holds, six pending entries and two excluded entries. Both held articles
returned local HTTP 200 responses. Both packets had eight ready sections
and stayed partial with `linked_attachment`. The listing kept its original
check time of `2026-12-17T19:34:33.561Z`.

The [transfer announcement](https://www.cpsb.org/news-page/news-details/~board/cpsb-news-feed/post/cpsb-update-on-federal-court-order-in-desegregation-case)
and its frozen sample each had 94,306 bytes. The reader produced identical
sections, items and issues. Section 6 held the target passage in primary
evidence. The assessment counted it as current only.

| Capture                    | SHA-256                                                            |
| -------------------------- | ------------------------------------------------------------------ |
| Local HTML at 19:51:22 UTC | `6b74d6a9e0c332038ddd03a0e448b93f177419c277af8ddbab233a756fc0104d` |
| Frozen sample              | `1780a2fcb793ee1e207433ec3e2db416386d47312b50f9ba14aa26716d599a58` |

The base listing and frozen file hashes stayed unchanged. Run the offline
tests with `node_modules/.bin/vitest run scripts/v2-local-html.test.ts`.
