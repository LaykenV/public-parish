# Follow a public question

A reader can save email choices for a single vote, hearing or other
question. **Question alerts are paused.** The signup uses the existing
verification email. Only the [released sender](v2-live-delivery.md) can
deliver changes, after separate approval. Save keeps a receipt on the
reader's device.

[Launch checks](v2-launch.md#two-rollback-drills) · [Delivery rehearsal](v2-delivery.md) · [Public reader](../convex/pipeline/released.ts)

## Signup and proof

Show “Follow this question” only when the public page has an exact, active
match. Give the form the approved question for display and its permanent
`matterKey`. Use the `FollowTarget` type from
[subscriptions](../convex/email/subscriptions.ts) with the existing
`AlertSignup` form. A reader who wants date changes and outcomes in the
roundup can choose these settings.

```ts
const target: FollowTarget = {
  targetType: 'matter',
  targetKey: matterKey,
  changes: ['date', 'outcome'],
}
const cadence = 'weekly'
```

1. Pass `{ email, ...target, cadence }` to
   `api.email.subscriptions.requestEmailFollow`. Use `verificationStatus` as
   for a parish signup. An accepted request alone grants no access.
2. Pass `{ challengeId, code }` to `verifyEmailFollow`. A code lasts ten
   minutes, allows three attempts and works once. A new code replaces the
   outstanding one. Questions share the same five requests per address per
   hour as places and trackers. Only `status === 'verified'` returns a follow
   and a management token. Open the usual `/email/manage/$token` link.
3. With a current management token, `api.email.management.addFollows`
   accepts `{ token, targets: [target], cadence }`. A batch allows 12 picks.
   Questions, places and trackers share the limit of 50 per reader.

Include at least one of `date`, `outcome` and `correction`, once each.
Choose `instant`, `weekly` or `both`. Omit `changes` on places and trackers.
A new choice for the same question replaces its prior settings. A duplicate
question in one batch rejects the batch. No parish or tracker gives consent
for question updates.

[Signup](../convex/email/subscriptions.ts) checks
[the public question](../convex/email/matterPublic.ts) before it queues a
code and again when the reader enters it. Adding through settings makes the
same check. The server supplies the label. A private draft, an archived
question or a redirect to a different key cannot grant a follow. If the
question disappears before confirmation, the code becomes invalid.

## Settings and rollback

Keep the shared `emailSubscribers`, `follows` and `emailDeliveries` tables
through a switch in either direction. A question row uses the subscriber,
`targetType: 'matter'` and the permanent key. It stores the approved question
text so the owner can recognize the choice even when the old site has no
page for it. The label in settings says what they followed. It does not
establish a current outcome or authorize a public link.

Use [management](../convex/email/management.ts) with the link token. Call
`view({ token })` on load and after edits. Show `targetType === 'matter'`
rows separately from places and trackers. Each question has `followId`,
`targetKey`, `question`, `changes` and `cadence`.

- Save both choices with `setMatterPreferences({ token, followId, cadence, changes })`.
  `setCadence` alone preserves the selected changes.
- `removeFollow({ token, followId })` stops just that question. An earlier
  pending code cannot undo the edit or removal. Neither operation needs
  the question to remain public.
- `unsubscribe`, an older `unsubscribeFromDelivery` link and an unsubscribe
  reply remove every follow and cancel the outstanding code. Signing up
  again requires a fresh code and restores only the new choice. Switching
  generations never restores old consent.

Management links still expire after 30 days on the server clock. Successful
verification and ordinary alert delivery retain their existing link rotation.
Requesting a code, editing settings and switching generations never extend
a link. An ambiguous account or duplicate stored choice cannot silently
combine preferences. A new code cannot reactivate dormant choices left on
an unverified or unsubscribed account.

## Offline checks

Run the focused tests from the repo root.

```sh
node_modules/.bin/vitest run convex/email/matterFollows.test.ts convex/email/matterDelivery.test.ts convex/email/subscriptions.test.ts --no-cache
```

The tests use synthetic readers, intercept verification mail and exercise
the shared public read against a staged, active and rolled-back release.
The receipt planners ignore question follows even when their keys match a
parish or all Louisiana. A private rehearsal checks one simulated vote
across two generations and drops a planned correction after unsubscribe.

These tests never contact a provider. They do not exercise a deployed
switch or authorize delivery. A live sender still needs to check current
consent, suppressions, evidence and delivery history at enqueue time.
