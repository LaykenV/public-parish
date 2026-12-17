# Alert snapshot

To check the size of the alert list and how much mail Public Parish queued,
run this from the repo with owner access to Convex. It reads existing records
and returns totals. It sends no email and writes nothing.

```sh
npx convex run --prod studio:alertSnapshot "{\"beforeUtc\":\"$(date -u +%F)\"}"
```

Save the run date and totals privately. Compare runs on the same weekday.

- `current` counts verified addresses that still follow at least one thing
  and their total follows. `parishesFollowed` counts different parishes
  selected directly. Statewide, All Louisiana and tracker choices add
  nothing to the parish count. A follow says nothing about where someone lives.
- `queued` covers seven full UTC days from `fromUtc` up to midnight at the
  start of `beforeUtc`. Changing that date only changes the mail window.
  `alerts` counts instant and weekly messages once each, even when an email
  includes several receipts. `askReplies` counts email replies from Ask,
  including fallback messages. Both counts exclude failed rows and rows
  without a message ID.

The queue cannot tell us what arrived, what anyone read or who came back.
Record voluntary feedback about an alert separately. Count a share only
when someone independently shares a link you can verify. Write “unknown”
for anything you couldn’t check. Keep names, addresses and message text out
of the tally.

The report reads subscriptions and mail in batches. A signup or change
made during a run may appear in the next count. If the run fails, mark
the result “unknown” and rerun it. Never add up partial runs.
