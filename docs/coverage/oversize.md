# Check a PDF over 25 MiB

The Convex reader stops at 25 MiB. Keep that hold. This local audit keeps
the original bytes outside Convex and shows which pages need inspection.
It never calls a model, uploads a file, changes a manifest or publishes a
receipt. A successful replay proves the reading can be reproduced. It
gives no approval to use it for claims.

## Hammond City Council, December 8, 2026

Paragraph 22 of the [official agenda](https://hammond.org/hammond-city-council-agenda-december-8-2026/)
links to [the attachment for resolutions 5 through 9](https://hammond.org/wp-content/uploads/2026/12/12-8-2026resolution5-9.pdf).
The link audit held the attachment at its size limit. On December 17
one download returned 69,305,503 bytes. An offline replay reproduced
both hashes below.

| Check                | Result                                                             |
| -------------------- | ------------------------------------------------------------------ |
| Original PDF SHA-256 | `e5623d958e53a64a7e9ae138e40cbc203c59806a94fd36259852d1c0fbfab20c` |
| Local audit SHA-256  | `abb9a93032cc63d2905ebb633d0731ea4e8211fa4844dccbc68720adb75f5359` |
| Poppler 26.01.0      | 13 pages checked in batches of 10 and 3                            |
| Pages 1 through 3    | 3,182 bytes of extracted text, awaiting review                     |
| Pages 4 through 13   | Images with no extractable text. All ten remain on hold.           |

Check those ten pages visually in the original before relying on them.
The agenda and this attachment alone cannot establish the outcome of a vote.

## Replay a retained copy

Use Linux with Node 22, `prlimit`, `pdfinfo`, `pdftotext` and `pdfimages`
installed under `/usr/bin`. Run these commands from the repo root in Bash.
Keep the local records, HTML, PDF and page text outside the checkout.

```bash
base="$HOME/.cache/public-parish-v2"
export TMPDIR="$base/tmp"
hammond=(
  --record "$base/read/link-audit-1/audit.json"
  --sha256 7302c1671aacd3f8bee3bccf631803c05b1ac9871eb704da629576e89fff2023
  --ref 8
  --original "$base/independent/ta08base.orig"
)
node_modules/.bin/jiti scripts/v2-oversize.ts "${hammond[@]}" \
  --verify hammond-dec08-01 \
  --report abb9a93032cc63d2905ebb633d0731ea4e8211fa4844dccbc68720adb75f5359
```

The original link index starts at zero. The script hashes the saved agenda
and reconstructs its visible links. The selected PDF must have the same
href, paragraph hash and source offsets as the held link. Replay verifies
the original file before and after the Poppler run, then compares the entire
report, including text, page numbers and holds. Keep the report hash with
the case notes separately from the local files. A changed report, source
edition, reading or tool version needs inspection.

## Check another held entry

Use a reviewed SHA-256 for `--record`. For the manifest route, supply
the exact `key` on a single `blocked` entry with issue `size_limit` in
place of the link reference and HTML. With no mode, the command checks
the record and exits without making a request.

```bash
candidate=(
  --record "$manifest"
  --sha256 "$manifest_sha256"
  --entry "$entry_key"
)
node_modules/.bin/jiti scripts/v2-oversize.ts "${candidate[@]}"
```

The source, jurisdiction, listing and official key must agree with the
current catalog. The check leaves missing or retired listings unresolved.
It cannot turn an unverified page into an attachment by guessing a URL.

To capture one reviewed target, add `--download` and a new run name.
This is the only network mode.

```bash
node_modules/.bin/jiti scripts/v2-oversize.ts "${candidate[@]}" --download "$new_run"
```

The script uses a single HEAD and at most one GET on the exact allowed
HTTPS host. It refuses redirects, partial responses, compression, missing
or changed lengths, invalid PDF headers and incomplete files. Budget the
whole attempted transfer. There is no automatic retry. A run accepts one
PDF over 25 MiB through 150 MiB. Before each request the filesystem must
have 4 GiB free plus room for the maximum transfer and report.

The run directory is `$base/oversize/$new_run` with mode `0700`.
`original.pdf` and `audit.json` use mode `0600`. Symlinks, shared output
files and reuse of an existing run directory fail the check. A failed
transfer can leave a private `incoming.part`. Keep it separate from evidence.
Use `--verify "$new_run" --report "$report_sha256"` with the same record
arguments to replay a completed run offline.

## Read the holds

Each page keeps its one-based PDF locator, raw extracted text and text
SHA-256. A missing boundary holds the affected batch without shifting
later page numbers. A large image without text is a separate hold from
a page with no text and no detected large image. Both need inspection.
Thin text, damaged text, reader warnings and failed batches also stay on
hold. An extracted text layer can omit figures, scans or signatures.

A run counts pages before reading. Above 2,048 pages the entire packet
stays on hold. Poppler reads at most ten pages per batch with a 20-second
timeout per command and three minutes for the run. It has a 512 MiB
address-space limit. Text limits are 1 MiB per batch, 256 KiB per page
and 16 MiB total. The final audit cannot exceed 32 MiB. Exceeding a limit
never turns partial evidence into a complete reading.
