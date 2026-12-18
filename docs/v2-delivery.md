# Question follows, alert delivery and handoff

Question alerts start **off**. Switching the website and Ask pauses mail.
Enable the sender separately after activation. One continuous shadow worker
handles both ongoing updates and alert delivery monitoring, and the pipeline
then runs both cadences automatically. Offline rehearsals never send real mail
or enable live delivery.

## Question follows and preferences

Residents can follow an individual public question (durable `matterKey`) with
explicit change types (`date`, `outcome`, `correction`) and cadence (`instant`,
`weekly`, `both`). Save stays device-local.

```ts
const target: FollowTarget = {
  targetType: 'matter',
  targetKey: matterKey,
  changes: ['date', 'outcome'],
}
```

- **Signup** ([subscriptions.ts](../convex/email/subscriptions.ts)): Call
  `api.email.subscriptions.requestEmailFollow` (`{ email, ...target, cadence }`),
  then `verifyEmailFollow` (`{ challengeId, code }`). Codes expire after 10
  minutes (3 attempts, single-use, 5 requests/address/hour). Both steps verify
  the question is actively public via [matterPublic.ts](../convex/email/matterPublic.ts);
  only `status === 'verified'` creates the follow and returns a management
  token (`/email/manage/$token`, 30-day expiry).
- **Management** ([management.ts](../convex/email/management.ts)): `view`,
  `addFollows` (up to 12 per batch; 50 total follows across places, trackers
  and questions), `setMatterPreferences`, `setCadence`, `removeFollow` and
  `unsubscribe` (clears all follows and pending codes; re-subscribing requires
  a fresh code and never restores prior choices).
- **Shared tables across rollback:** `emailSubscribers`, `follows` and
  `emailDeliveries` persist across switches in either direction. Parish and
  tracker follows never grant consent for question corrections.

## Enable the released sender

1. Keep your single continuous `shadow` worker running on the 174 active
   sources—the same automatic shadow generation used for
   [ongoing updates](v2-backfill.md#run-ongoing-updates). Resolve any
   outstanding delivery failures before enabling mail.
2. Activate the sealed base release (which pauses mail) and enable ongoing
   updates with `pipeline/updates:enable`.
3. Verify production mail config—[liveDelivery.ts](../convex/pipeline/liveDelivery.ts)
   hard-requires production URLs (`befitting-flamingo-587` and
   `https://www.publicparish.com`), a live `AGENTMAIL_API_KEY` (not
   `'no-sends'`), `AGENTMAIL_WEBHOOK_SECRET`, `AGENTMAIL_UPDATES_INBOX_ID`,
   `EMAIL_ADDRESS_HMAC_KEY`, and `EMAIL_ENCRYPTION_KEY`.
4. Pick an integer Unix-ms `liveFrom` at or after the paused switch
   (`live.changedAt`) and `<= now`, and at or after the shadow worker's
   `startedAt`. (A direct successor release may reuse the exact prior `liveFrom`
   only if the same shadow worker stayed continuous; any pause, rollback or
   worker change requires a fresh cutoff.)
5. Read the current switch `epoch` via `pipeline/release:current`, then call
   internal `pipeline/release:resumeReleased` with
   `{ epoch, generation, shadow, liveFrom, reason }`:

   ```sh
   npx convex run --prod pipeline/release:resumeReleased \
     '{"epoch":1,"generation":"review-window-01","shadow":"shadow-live-01","liveFrom":1797552000000,"reason":"Enable v2 alerts after cutover"}'
   ```

   No `PIPELINE_DELIVERY_SHA256` or `PIPELINE_RELEASE_SHA256` environment
   variables or 4,781-claim legacy review gate are required. Any pause,
   rollback or switch epoch change immediately stops the sender before reading
   subscribers.

## How a change qualifies

[The sender](../convex/pipeline/liveDeliveryProof.ts) verifies the public copy
against the continuous shadow worker's recorded scans, stored bytes, evidence,
decision, dates and follow targets. Each alert needs a real check before the
`liveFrom` cutoff and another after it. The reader must have followed the
question or target by the earliest observation. A backfill alone never sends.

Without a posting or revision day, the first complete scan after launch
establishes a baseline. The next complete scan must show a new target, URL and
file that were absent before. The gap must be less than two intervals and
verification must finish within one. The latest check must still contain the
record. A filing date or meeting date can disqualify an old action. Neither
proves the posting date. Unrelated attachment holds are allowed only when the
system can account for each held job on another target. A partial listing,
unknown hold or disputed source still blocks the alert.

Instant sweeps run every 15 minutes. An ongoing update qualifies for two
hours after publication, with a hard stop 24 hours from first observation.
The original release and weekly windows use verification time. General
instant alerts require heat 80 or higher and skip records older than 14
Chicago days. Direct question follows bypass the heat floor. Monday's
roundup runs at 14:00 UTC and takes up to ten changes over seven days.
Overlapping follows share one claim per reader, cadence, event and revision.
No new release or per-message approval is needed for ordinary updates.

## Operations, recovery and rollback

- **Planning & enqueue** ([liveDeliveryPlan.ts](../convex/pipeline/liveDeliveryPlan.ts),
  [released.ts](../convex/email/released.ts)): Plans expire after 5 minutes;
  internal `email/released:dispatch` resumes a cursor (`timing: 'instant' | 'weekly'`).
  Enqueue atomically rechecks switch, proof, consent, legacy history and claim
  keys, commits the AgentMail job (outbound ID = idempotency key) and rotates
  the management token (per-email unsubscribe links survive rotation; no
  plaintext email/body/token is stored in outbox rows).
- **Holds & reconciliation:** Inspect `pipelineDeliverySweeps` and
  `pipelineDeliveryOutbox`. Call `email/released:reconcile` (`outboxId`) to
  poll component status even while paused, or `email/released:hold`
  (`subscriberId`) to hold a reader. Bounces, complaints, rejections or failed
  transports create an address HMAC hold; pending/uncertain jobs block further
  mail to that reader.
- **Transaction bounds & AgentMail retention:** Each transaction checks up to
  200 prior emails, 20 distinct legacy receipt mappings and 40 recent/queued
  outbound statuses per reader (larger/ambiguous histories hold the reader).
  AgentMail keeps bodies ~1 hour and IDs 30 days; audit already-purged
  unconfirmed legacy IDs before enabling mail.
- **Rollback:** Pause the sender first (`pipeline/release:pauseSender`;
  rollback also pauses delivery). Retain outbox, legacy mappings, holds and
  claim keys. Legacy resumption blocks on any uncertain/queued job and recent
  released instant mail for 7 days; weekly keys are shared. Never restore old
  follows from backup over newer choices.

## Offline delivery & handoff drills

Synthetic in-memory drills ([delivery.ts](../convex/pipeline/delivery.ts),
[deliveryHistory.ts](../convex/pipeline/deliveryHistory.ts),
[handoff.ts](../convex/pipeline/handoff.ts)) verify `deliveryEventForDraft`,
`deliveryReceiptMapping`, `planDelivery`, `rehearseDelivery` and transactional
`handoff.{setSender,setSuppression,plan,simulate,cancel,resolve,inspect}`
across isolated shadow histories, cutover, uncertain transport recovery and
rollback with zero network calls or real subscriber data:

```sh
npx vitest run \
  convex/pipeline/{liveDelivery,handoff,delivery,deliveryRollback}.test.ts \
  convex/email/{alerts,matterFollows,matterDelivery,subscriptions}.test.ts \
  --no-cache --maxWorkers=2
```

## Production alert snapshot

Read-only tally of active verified subscribers, direct parish follows and
7-day queued alerts/Ask replies (writes nothing, sends no mail; compare on the
same weekday and keep output private without addresses or names):

```sh
npx convex run --prod studio:alertSnapshot "{\"beforeUtc\":\"$(date -u +%F)\"}"
```

`alerts` and `askReplies` cover the 7 full UTC days before `beforeUtc`,
excluding failed rows and rows without a message ID. Queue counts do not prove
inbox delivery or opens; mark failed runs "unknown" and rerun rather than
summing partial runs.
