# Released question alerts

Mail starts **off**. This change adds a second sender behind the same
reader switch. It adds tables only. It does not import subscribers, grant
consent, rotate keys or enable either sender. The [private drill](v2-handoff.md)
has a separate ledger and cannot grant a live permit.

## Review before enabling

1. Keep one shadow monitor running. Complete its original archive inventory
   and a full listing check before choosing the cutoff. Resolve outstanding
   delivery failures and inspect the legacy claim mappings in **both** the
   monitor and the candidate release. A partial match blocks that reader.
2. Approve and activate the immutable public generation through the release
   process. The reader switch pauses mail. Check the latest epoch, release
   approval, commit, publication counts and review version. An offline
   rehearsal never qualifies.
3. Review the production site and sender configuration. The guard pins the
   Convex production cloud and site in the smoke script and the public
   origin at `https://www.publicparish.com`. The existing updates inbox,
   API key, webhook secret and both email encryption and HMAC keys must be
   configured. Confirm that signed delivery, rejection, complaint and bounce
   events reach the existing AgentMail webhook. The sender uses the existing
   recipient guard and checks the decrypted address against its HMAC.
4. Choose an integer Unix timestamp in milliseconds for `liveFrom`. The
   first permit starts at or after the paused switch and no later than now.
   The first release cannot announce the archive. A direct successor may
   carry the exact previous cutoff if the same monitor and inventory pass
   have stayed in place. Name it explicitly in the new approval. A separate
   pause, rollback, monitor change or new inventory requires a fresh cutoff.
5. The owner reviews `{epoch, generation, shadow, liveFrom}` and separately
   approves that exact combination with the existing public release hash.
   Use `senderHash(args, releaseApprovalHash)` from
   [liveDelivery.ts](../convex/pipeline/liveDelivery.ts). This is the lowercase
   SHA-256 of the UTF-8 JSON array below, with no added whitespace. The epoch
   is the current paused epoch. The owner controls the deployment setting
   `PIPELINE_DELIVERY_SHA256`. The independent `PIPELINE_RELEASE_SHA256`
   must still match the active release.

   ```ts
   JSON.stringify([
     'public-parish-delivery-v2',
     epoch,
     generation,
     shadow,
     liveFrom,
     releaseApprovalHash,
   ])
   ```

6. Only an approved operator can call the internal `pipeline/release:resumeReleased`
   with those four fields and a short operational `reason`. This writes the
   permit and audit entry for the next epoch in the same transaction.
   A changed epoch, approval or review version stops the sender. The cron
   handlers return before selecting any subscriber unless the permit is
   valid. Never put deployment secrets into the arguments or report.

## How a change qualifies

A released publication supplies the words and the destination link. The
monitor supplies independent evidence of a newly observed change. The
[proof check](../convex/pipeline/liveDeliveryProof.ts) requires a completed
listing before the cutoff and a successful new one after it, a current or
upcoming record and the same original URL, byte digest, item fingerprint,
event, revision, material facts and question key. Both histories must still
support the display and all applicable holds. It excludes manual stages,
backfills without a matching monitor event, replay, historical context,
incomplete listings, inventory catch-up, undated posts, stale notices,
unpublished records, payment details and conflicting evidence.

Observation and verification use the earlier matching clocks. New follows
and changed preferences start prospectively. An edit while a plan is held
cancels the old plan. A person explicitly following a question can opt into
a date, outcome or correction regardless of heat. A place or tracker follow
does not authorize corrections. General instant alerts still need a score
of 80. An instant edition covers two hours, checked every 15 minutes.
The Monday digest runs at 14:00 UTC, covers seven days and selects at most
ten changes. One event can appear once per timing when the reader chose
both. A Monday continuation cannot send on Tuesday.

A newly posted document still needs a **subsequent approved public generation**
before it can trigger mail. A monitor alone never publishes it. A release
that comes too late misses the instant window. No catch-up email follows.

## Delivery and recovery

- [Planning](../convex/pipeline/liveDeliveryPlan.ts) pages through the public
  index and verified subscribers. It records progress per release epoch and
  edition. One step reads three placements or one reader and up to ten instant
  or forty weekly candidates. An action takes up to 80 steps. It can schedule
  up to 40 continuations bound to the same epoch. The internal
  `email/released:dispatch` resumes that cursor with `timing` set to
  `instant` or `weekly`. A completed sweep does not reopen its audience.
- [Enqueue](../convex/email/released.ts) rechecks the switch, publication,
  shadow proof, exact consent, legacy history and delivery keys. A plan
  expires after five minutes. One Convex transaction enqueues the AgentMail
  component job, records its outbound ID, claims each logical event and
  revision, and rotates the management token. The per-email unsubscribe
  link survives that rotation. The existing unsubscribe action still
  requires a click and removes all follows. No outbox row stores a plaintext
  address, body or management token.
- A rolled-back mutation leaves no committed component job or claim. A
  lost action response after commit finds the existing job and never
  enqueues a replacement. The component controls its own retries with the
  outbound ID as its idempotency key. Queue acceptance does not prove
  delivery. A pause cannot retract a job already committed to AgentMail.
- Check `pipelineDeliverySweeps` for held readers and excluded candidates
  and `pipelineDeliveryOutbox` for queued or uncertain jobs. The internal
  `email/released:reconcile` accepts an `outboxId` and only reads the existing
  component status, even after a pause. An active dispatch also checks up
  to 12 due statuses. An ambiguous or pending job blocks further mail to
  that reader. A bounce, complaint, rejection or failed transport creates
  an address HMAC hold. An operator can also put a reader on hold with
  `email/released:hold` and a subscriber ID. No automatic release clears a
  hold or restores old preferences.
- Pause the sender before a rollback. The rollback itself also pauses
  delivery. Keep the outbox, legacy mappings, holds, acknowledgements and
  claim keys. Legacy resumption blocks on any uncertain or queued job
  and recent released instant mail for seven days. Weekly keys are shared
  with the legacy sender. Both legacy planners and the enqueue mutation
  check holds and late failures during rollback. Never restore old follows
  from a backup over newer choices.

## Limits to check against a production restore

The status component keeps bodies for about an hour and IDs for 30 more
days. A monitored acknowledgement may retire after that interval only if
the sender saw success close to the expiry date. Already-purged, unconfirmed
legacy IDs stay unresolved. This includes old verification email. Review
them independently before enabling delivery. A missing status is never a
reason to retry or assume consent. The app has no automatic override for
an unknown or failed transport.

A transaction checks at most 200 prior emails, 20 distinct legacy receipt
mappings and 40 recent or still queued outbound statuses per reader. A
larger or ambiguous history blocks the reader. A weekly digest or a later
instant page may be skipped when an earlier enqueue is still pending.
Resolve capacity and status gaps against the restored counts before
authorizing the sender. These bounds and the release cadence can reduce
coverage. They never change subscriptions.

## Offline verification

Run the seven scoped suites locally.

```sh
./node_modules/.bin/vitest run \
  convex/pipeline/{liveDelivery,handoff,delivery,deliveryRollback}.test.ts \
  convex/email/{alerts,matterFollows,matterDelivery}.test.ts \
  --no-cache --maxWorkers=2
```

The tests seed synthetic review approvals, documents and subscribers, then
exercise the real release builder, monitor checks, sender permits and
rollback. They intercept transport. One test registers the AgentMail test
component and confirms a single pending job without starting its worker.
No test uses a real address, production subscription or network request.
They cannot certify deployment settings, webhook arrival, inbox delivery
or production audience size.
