# Reviewing a state decision for a parish

A local placement explains why a state decision belongs in one parish
feed. It keeps the state body, date, event and amount. It does not turn
an agenda into a vote, divide a project total among parishes or count
as coverage of a local board.

## Owner review

Use the three owner functions in [historyReview.ts](../convex/pipeline/historyReview.ts)
on a private, unsealed generation. The caller signs in as the owner.
The server records the account ID. Never put contact details in the reason.

1. Call `inspectLocal` with the generation, parish slug, role and match
   below. Supply `decision` and `effect` as pairs of `evidenceId` and
   zero-based `citationIndex` from the reviewed history. Read the returned
   passages and the original files. A null result means the evidence stays
   out of the parish feed.
2. Check the whole motion, exceptions, place and any terms limiting the
   result. Call `confirmLocal` with the same selection, the inspection's
   digest as `expectedDigest` and a short private `reason`. Save the returned
   link ID. Repeating the same confirmation returns the same ID.
3. Call `withdrawLocal` with `generation`, `linkId` and a reason to remove
   a placement, including one whose original has since gone missing.
   A new review creates a new link. Sealed generations are immutable.
   Use the normal correction and release process for a published error.

| Match kind    | Required evidence                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `direct`      | One primary minutes passage states the approval and the project site or service list. Select the same citation twice.                                                                                                                                                                                                                                                        |
| `case`        | Commission minutes explicitly approve the exact application `caseId`. The same meeting's final agenda names the district or service area in that application.                                                                                                                                                                                                                |
| `agenda`      | Give `caseId`, the printed agenda `item` and the inclusive `first` and `last` item numbers from the minutes. For one item all three numbers agree. The minutes incorporate the agenda. A group vote also needs its own matching election scope and date. A conditional site decision needs the condition in the headline and cited motion, plus the site work in the agenda. |
| `certificate` | Select a signed credit decision and the parish column in its incorporated Exhibit A from the same reviewed item. The cited project row starts with the six-digit `caseId` and ends with the two amount columns.                                                                                                                                                              |
| `letting`     | DOTD's dated low bid and the proposal detail agree on `caseId`, parish, description, first-ranked bidder and amount. A low bid proves no award or payment.                                                                                                                                                                                                                   |

Use `site` for a project location and `service_area` for a named service
list or district. Check the full parish field. A street, office address,
agency name, neighboring parish, shared company, dollar amount, docket,
year or score cannot establish a local effect. A field such as
`Parish: Lafayette` needs the matching proposal. A list beginning
`Parishes of` must name the area served. An unknown or incomplete name,
unclear column, second possible case, ambiguous approval, partial approval
or missing qualifier stays held. Verify any later withdrawal separately.

## What survives a review

The link keeps the raw parish wording, both citations, supporting
passages, file SHA-256 values, version and item keys, page digests and
exact source offsets. The confirmation and any withdrawal remain in
`historyReviews`. [The read helper](../convex/pipeline/historyLocal.ts)
checks the signed-off evidence again for preview and release. It returns
only the display reason, the local citation and supporting citations
starting with the decision when distinct. The private reason stays private.

Both items must have independent review, a current, undisputed event,
a complete sealed reading and a retained original. A missing page,
context-only quote, changed reading, stale version, hold or supersession
invalidates the link. An older name confirmation alone cannot place a
state decision. The owner must inspect new evidence before using it.

## Offline checks

Run the [fictional owner tests](../convex/pipeline/historyLocal.test.ts)
with the [cached passage check](../evals/v2-state-link.test.ts) when the
nine pinned originals and their OCR files are available in
`~/.cache/public-parish-v2/state-effects/objects`.

```sh
TMPDIR="$HOME/.cache/public-parish-v2/tmp" RUN_V2_STATE_LINK=1 \
  node_modules/.bin/vitest run --maxWorkers=1 \
  convex/pipeline/historyLocal.test.ts evals/v2-state-link.test.ts
```

The cached check tests the passages only. It writes no reviews and
measures no publication, feed coverage or alert delivery. The Orleans
partial approval stays held. A request ceiling cannot stand in for the
smaller amount authorized or the balance later withdrawn.
