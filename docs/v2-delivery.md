# Private alert rehearsal

[Launch drills](v2-launch.md#two-rollback-drills) · [Planner](../convex/pipeline/delivery.ts) · [Candidate reads](../convex/pipeline/deliveryHistory.ts)

This runs on synthetic readers in memory. There is no address, subscriber
lookup, scheduler, sender, public endpoint or new table. The two generations
in the drills are isolated histories in `convex-test`. They share the same
current choices and delivery history for each numbered test reader.

## Use from a private preview

1. Read `deliveryEventForDraft(ctx, draftId, asOf)`. It checks the current
   matter, version, complete reading, item, independent review and cited
   evidence. A missing or superseded candidate returns `null`. Use the
   first observation, even when its fetch finished after the switch. A
   second account cannot restart the observation or verification clock.
2. Run `deliveryReceiptMapping(ctx, receiptId, generations)` for each
   synthetic receipt key before switching. Supply the previous and candidate
   generation names. Both histories must agree on every reviewed claim and
   event. Pass the results to `mapReceiptDeliveries(reader, mappings)`.
   A null result blocks the switch. Keep the converted history through
   rollback. Include queued and uncertain intents. A weekly entry needs the
   original Chicago Monday key.
3. Use `deliveryEligibility(event, context)` for one decision and its reason.
   For a switch, pass both histories to `planDelivery(events, context)`.
   It checks the earliest observation and review, holds conflicting versions
   and returns a `conflicts` count. Resolve conflicts before switching. Pick
   one generation as `sender` or use `null` to stop. Keep `liveFrom` at the
   start watermark and pass `asOf` in milliseconds. Only shadow events
   first observed after the watermark can qualify. For a URL in the archive
   inventory, the loader treats its first version as catch-up. A new event
   first seen on a later version can qualify. Mark any other known imports
   as `catchup`. A posting day cannot establish an exact time.
4. Reload the candidates, consent, prior deliveries and mapping state. Call
   `rehearseDelivery(plan, freshEvents, freshContext)`. Use its returned
   reader on the next step. A held plan can lose items. A new vote or
   correction needs its own plan.

A follow uses the durable matter key and explicit choices for dates, outcomes
and corrections. Direct choices come first in each batch of ten and bypass
the instant heat cutoff of 80. Parish, statewide and tracker follows do
not opt anyone into corrections. Instant checks cover two hours and skip
known document dates over 14 Chicago days old. Weekly checks cover seven
days, with one roundup per Monday key. A reader who chose both can receive
each edition. Overlapping follows collapse to one unit per reader, timing,
event and revision.

A reviewed correction retains the original event key and uses the correction
event key as its revision. A later action gets its own event key. Document
digests, receipt IDs and generation names do not identify deliveries.

## Offline results

On December 17, 2026, all 31 tests passed. To repeat both drills, run
`npx vitest run convex/pipeline/delivery.test.ts convex/pipeline/deliveryRollback.test.ts --no-cache`.

- The new follow produced one simulated unit per timing. After switching
  back, the unsubscribed reader, a second account and a changed file footer
  produced zero. Replay, backfill, a same-day shadow import, a delayed fetch
  and a mirror of the import produced zero inside both windows. Another
  inventory pass after a footer change still produced zero. A new item in
  the same file and a later vote qualified. A moved hearing retired the old
  date. An owner hold stopped the replacement before handoff.
- Both histories retained four old receipts and their original citations.
  Two links to a $5 million amount exposed a reviewed $4.98 million
  correction. They stayed flagged for review. One proposal linked to a
  later vote. One older receipt had no replacement and stayed unlinked.
  The correction produced one unit per timing for the opted-in reader and
  zero for the reader who declined. Two histories reporting different
  amounts for the same vote yielded one conflict and zero units for either
  sender. Unresolved claims still block cutover.
- Both email templates retained the synthetic receipt, source, correction,
  management and unsubscribe links. The private preview returned `not_live`
  for replay and backfill and `not_sender` for both shadow histories. Its
  action links stayed on `preview.invalid`. The drills made no network requests.

These checks use fixture bytes and simulated model verdicts. They do not
exercise live verification, token redemption, replies, production subscriber
migration, concurrent sends or a deployed rollback. A live sender would
need to repeat the checks and reserve delivery keys atomically. This
rehearsal runs serially and cannot authorize a switch.
