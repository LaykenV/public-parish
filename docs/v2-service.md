# Service scorecard

[Launch targets](v2-launch.md#service-targets-to-test-in-parallel) · [Frozen sample](coverage/independent-sample.md) · [Ledger types](../scripts/v2-service-ledger.ts) · [Tests](../scripts/v2-service.test.ts)

**The initial score is blocked.** The Dec. 17 sample has 69 targets from
32 bodies in 13 parishes. Five targets have explicit posting times. Three
of those are notices. The other 64 posting times remain unknown. We have
no measured service month or paired resident tests in this demonstration.

The optional Dec. 17 assessment found 68 targets, matched 62 frozen passages
and fully read packets for 51. Six old receipts had a matching precise
citation. These are retrieval checks. None establishes when Public Parish
first saw a record, confirmed it or showed it to a resident.

| Subject                                | Frozen targets | Parishes sampled | Parishes with a proved journey |
| -------------------------------------- | -------------: | ---------------: | -----------------------------: |
| School system                          |             18 |               12 |                        0 of 13 |
| Land use                               |             25 |               13 |                        0 of 13 |
| Spending or utilities                  |             39 |               13 |                        0 of 13 |
| State action with a cited local effect |              0 |                0 |                        0 of 13 |

Subjects can overlap. The Rapides road project near a school tests the
police jury. The [separate school checks](coverage/school-gaps.md) include
Rapides board decisions. The [state checks](coverage/state-effects.md) tie
specific actions to all 13 parishes. Both sets extend the evidence available
for review. They leave the original 69 and the service measurements unchanged.

## Run offline

From the repository root, use the installed tools. No command here contacts
an agency, a database, a model or a subscriber.

```sh
export TMPDIR="$HOME/.cache/public-parish-v2/tmp"
mkdir -p "$TMPDIR"
node_modules/.bin/jiti scripts/v2-service.ts > "$TMPDIR/initial-service.json"
node_modules/.bin/vitest run scripts/v2-service.test.ts --no-cache
node_modules/.bin/eslint scripts/v2-service*.ts
```

Without a ledger, the CLI reads the pinned sample. It includes
`~/.cache/public-parish-v2/run/assessment-03.json` under `retrievalOnly`
when present. Use `--assessment FILE` to select a different matching export.
The scorer checks all 69 identities and ignores the assessment's totals.

For a measured run, keep records outside the checkout. The CLI uses the
current instant unless you pass an earlier `--as-of` with an offset.

```sh
node_modules/.bin/jiti scripts/v2-service.ts \
  --ledger "$run/ledger.json" --artifacts "$run/artifacts" \
  --out "$run/score.json" --require-pass
```

Set `run` to the private evidence directory. The CLI writes JSON to stdout
or creates a new owner-only file. Exit 0 means the report was generated.
With `--require-pass`, a blocked report exits 2. Invalid input or an existing
output file exits 1. For the gate require schema version 1, the pinned
`sampleDigest`, `pass === true`, no `blockers` and at least one `fullMonths`
entry. The [pure scorer](../scripts/v2-service-score.ts) takes
`scoreService(ledger, asOf, artifacts)`. The third argument is an iterable
of file bytes.

## Capture the evidence

Start with `emptyLedger()` from the ledger types. The
[test fixture](../scripts/v2-service.test.ts) shows a full input in memory.
Its clocks and records are invented to test the arithmetic. Never use it
as launch evidence.

- Set `startMonth` to the first Chicago calendar month under test. List each
  channel's ID, parish, body and kind in `channels`. Include every applicable
  channel from the [launch list](coverage/launch.md). The scorecard checks the
  declared plan and requires each sampled body and kind. It cannot discover
  other bodies or certify the inventory.
- Keep one `trials` entry per target ID. Put new official examples in
  `extra` with a local action date, body, durable matter, stage, topics,
  URL, file hash, quote and locator. Keep the 69 fixed. Extra successes
  cannot replace a missing comparison or increase the frozen baseline.
- Give each measurement a `proof` with a mode, the artifact's lowercase
  SHA-256 and a precise locator in the log or recording. Store the original
  bytes under that hash in `artifacts/` beside the ledger, including each
  extra source. Only `observed` work earns live credit. Use `historical`
  for documented earlier journeys. A `simulated` observation earns none.
  Hashes establish file identity. A reviewer still checks the capture,
  locator, dates and meaning. Keep secrets and reader data out of all files.
- Record actual agency posting and deadline instants separately from
  observation, confirmation and visibility. Use ISO timestamps with Chicago
  offsets or explicit UTC for the agency. A local time with no offset, an
  impossible date or a daylight saving mismatch fails. Give an
  `unknownReason` when the record supplies only a day. Never use midnight,
  a meeting date or the time of a later fetch as an inferred posting time.
- Capture the old and new paths independently. A dated search with
  `confirmation: "miss"` documents an old miss. A missing trace stays unknown.
  Give each old and new trace its own locator. A feed hit alone leaves
  the rest of the comparison open. Match the feed, phone source and Ask citation to the expected parish,
  matter, stage, version and passage. For a state action also match the local
  effect locator. Time the phone search through opening the source and
  choosing Follow within 60 seconds. Record whether the deadline is open,
  closed or unknown, and confirm the follow on the same matter.
- Log the first post-deadline check, a published result's first accessible
  time and its separate target ID. Record a future check for upcoming events.
  For unavailable records give a next check or visible reason. For a
  standalone result use `agency.accessibleAt`. A visible hold can satisfy
  the response clock. It never supplies a verified result.
- In `controls` record an Ask question with a missing record and a pair of
  distinct matters. In `previews` record actual planner output for synthetic
  reader slots. Keep every unit's event and material revision. The expected
  event and revision use the target ID. Corrections retain the original
  event, use the correction ID as revision and show both claims on the old
  link. Record zero sends explicitly with `sends: []`.
- Log each `attempts` row once, including failures, OCR, retries and owner
  review. Use integer USD millionths and minutes, including explicit zeros.
  Reconcile the monthly counts, spend and time against independent
  `accounts` records. Supply measured parish limits, the funded total and
  the owner's time limit. Missing costs stay unpriced.

## Read the report

`totals`, `byParish`, and each `byMonth` group's totals and parish rows
carry raw numerators and denominators. A zero denominator means untested.
The action month owns the sample comparison. The posting month owns notice
speed. The meeting month owns the next-day check. The access month owns
updates. Work and previews use their actual local months. For the three
delay fields ending in `Ms`, divide total elapsed milliseconds by the count
of measured pairs. Unknown clocks contribute to neither number.

- Require all 69 paired tests, more complete candidate journeys, no lost
  correct old journeys and no unsupported or falsely joined result. Each
  parish needs the four subject paths, a change, an unknown-answer test,
  distinct matters and both preview timings. The gate holds incomplete
  candidate journeys for investigation.
- Every elapsed six-hour notice window and daily window needs a successful
  check. Rolling gaps, including month edges and the unfinished tail, can
  also mark a channel stale. Failed checks cost money even when they add no
  coverage. A partial month cannot qualify. The 13 limits together must
  fit the funding and the measured hours must fit the owner limit.
- In each full month and parish, measure visibility within 12 hours of a
  known posting. For at least 36 hours of lead time require 24 hours left.
  Show shorter agency lead times separately. Require 95% on the combined
  test and the advance test, without rounding, and investigate misses.
  Empty groups cannot pass. Check results by the end of the following
  Chicago day. Verify an accessible result or explain a hold within 24 hours.
- [Instant and weekly previews](v2-delivery.md) use two hours and seven days
  from confirmation. Weekly runs use Chicago Monday. Test both windows with
  fresh replay, suppressed and repeated evidence, stale items, a correction
  and declined correction consent. Require zero forbidden or duplicate
  sends. No preview sends real mail.

The score covers the evidence supplied for these service checks. Roster
reconciliation, packet completeness, outage recovery, rollback and the
decision to switch remain separate launch checks.
