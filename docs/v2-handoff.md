# Rehearse an alert handoff without sending mail

The [delivery planner](v2-delivery.md) decides eligibility. The
[handoff mutations](../convex/pipeline/handoff.ts) repeat that decision
inside Convex transactions. They reserve each alert once, remember old
receipt deliveries and retain those keys across a switch or rollback.
Question alerts stay paused. Nothing in this rehearsal sends mail,
starts a job, rotates a token or opens a production sender.

## Run the checks

Use the local test database. The tests supply fictional accounts,
document bytes and review verdicts. They exercise the actual packet
reader, history, consent rows, delivery history, locks and rollback.
A network request fails the test.

```sh
node_modules/.bin/vitest run convex/pipeline/handoff.test.ts \
  convex/pipeline/delivery.test.ts convex/pipeline/deliveryRollback.test.ts \
  convex/email/matterFollows.test.ts convex/email/matterDelivery.test.ts \
  --maxWorkers=2 --no-cache
```

The rehearsal accepts a numbered fixture only. The fixture lookup uses
a fixed marker outside the format of a subscriber hash. It reads the
account status and timestamps, leaves the encrypted field alone and
never accepts an email address. Use the fixtures in
[handoff.test.ts](../convex/pipeline/handoff.test.ts). Never transfer a
subscriber list or delivery export into this test.

## What a reservation proves

Every endpoint is internal and checks
[`isolated()`](../convex/pipeline/releaseBuild.ts) before it runs.
The real read switch must have a paused sender. If it names a release,
that release must be an active rehearsal. The real switch and the
simulation have separate epochs. A change to either ends the authority
of an earlier plan, even if the reader later switches back.

1. Start two manual shadow histories in the fixture database. Both
   must be running with paid work disabled. Use `handoff.setSender`
   with the previous and candidate generation names, the selected
   sender name, the current read switch epoch and rehearsal epoch zero.
   The first call records the server time. Pausing or switching preserves
   this cutoff and the pair of histories.
2. Add the fixture's current [follow choices](v2-follows.md). A
   verified account needs a verification timestamp and no unsubscribe
   marker. `handoff.setSuppression` records a separate simulated check
   of `clear`, `suppressed` or `unknown`. Missing or ambiguous accounts,
   duplicate choices and a missing check all block planning. A new
   account cannot inherit another fixture's clear status. Clearing a
   suppression or editing a follow starts a new consent window.
3. Call `handoff.plan` with the current rehearsal epoch, fixture slot,
   timing and one to ten sender draft IDs. The server finds matching
   drafts in the other history by revision and rechecks both records.
   Missing proof, a disputed amount, an inventory import or a stale
   hearing cannot qualify. A question follow specifies dates, outcomes
   or corrections. The planner applies the original heat, edition and age
   rules. A general follow never grants correction consent.
4. The mutation reads legacy instant and weekly deliveries, including
   queued and failed attempts. It compares the original IDs, Chicago
   Monday keys and reviewed event mappings in both histories. Every
   prior receipt needs a complete match. A changed, revoked or missing
   link stops the batch. A previous delivery that disappears also stops
   it. The mutation checks the prior records again at handoff.
5. An eligible plan reserves a key for each slot, timing, event and
   revision. A weekly plan also reserves its Monday edition. The
   generation, receipt ID, filename and amount never restart eligibility.
   Each indexed read and corresponding insert happen in one mutation.
   A reader who chose both timings can get one copy in each.
6. `handoff.simulate` rechecks the sender, clock, account, suppression,
   choices, delivery history, claims, evidence and both copies of the
   vote. A change that removes any selected item cancels the batch.
   Plan again from the remaining eligible items. A simulation marked
   `accepted` retains its keys. A second acknowledgement counts zero
   new units. No email row is created.

## Pause, recover and roll back

Use `handoff.inspect` with the test slot to see both epochs and the last
20 intent states. If an uncertain transport blocks the whole rehearsal,
the result includes that intent ID even when another slot triggered it.
The count returned by a mutation is the number of
newly reserved or simulated units. Repeating a completed step returns
zero. The inspection itself does no work.

| Situation                                | Recovery                                                                                                                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A plan was never handed off              | Use `handoff.cancel`. A new plan can reclaim an unsent reservation after five minutes. Expired plans cannot cross a new Monday.                                                                                  |
| The acknowledgement is unknown           | Simulate `unknown`. Convex keeps the claims, records `uncertain` and pauses the simulation in one transaction. Neither a timeout nor an ordinary cancellation can free those claims.                             |
| The simulated transport outcome is known | While both senders are paused, use `handoff.resolve` with `confirmed` to retain the claims, or `not_dispatched` to release them. The first resolution wins. Check the current epoch before resuming.             |
| Switch or roll back                      | Pass `sender: null` to `handoff.setSender`. Then use the next epoch and select the other member of the same pair. Recheck current follow choices and the original watermark. No subscriber state is copied back. |

The [five tables](../convex/pipeline/handoffSchema.ts) store only
rehearsal controls, per-fixture suppression checks, intents, claim keys
and legacy mappings. The separate simulation never writes the real
read switch. A paused, missing or inconsistent shadow also stops plans.

## Limits

The rehearsal reads at most 100 prior email rows per fixture, resolves
up to 20 distinct legacy receipts and checks up to four peer drafts
per revision. Larger sets block the request so unchecked history cannot
cause a duplicate. These are transaction bounds for the rehearsal.
A live sender would need a complete reconciliation for larger accounts,
a current provider suppression check and verified transport outcomes.
This test exercises concurrent requests in `convex-test`. It does not
test a hosted deployment, a real inbox or delivery under provider load.
