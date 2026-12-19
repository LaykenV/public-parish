import { cronJobs } from 'convex/server'

import { internal } from './_generated/api'

const crons = cronJobs()

crons.interval(
  'remove unverified email addresses',
  { hours: 24 },
  internal.email.retention.removeUnverifiedSubscribers,
  {},
)

crons.interval(
  'remove finalized AgentMail payloads',
  { hours: 1 },
  internal.email.retention.removeFinalizedAgentMailPayloads,
  {},
)

crons.interval(
  'remove old inbound email records',
  { hours: 24 },
  internal.email.retention.removeOldInboundEvents,
  {},
)

crons.interval(
  'remove expired receipt report metadata',
  { hours: 24 },
  internal.sourceReports.reports.removeExpiredMetadata,
  {},
)

crons.interval(
  'send instant alerts for high-heat receipts',
  { minutes: 15 },
  internal.email.alertRuns.sendInstantAlerts,
  {},
)

// Mondays at 14:00 UTC: 8 a.m. Central in winter, 9 a.m. in summer.
crons.cron(
  'send weekly roundups',
  '0 14 * * 1',
  internal.email.alertRuns.sendWeeklyRoundups,
  {},
)

// Sundays at 15:00 UTC: refresh tracker labels, archive stale automatic
// trackers, and, when SOURCE_MONITORING_ENABLED is "true", make a new one
// for a story recent receipts share.
crons.cron(
  'maintain trackers',
  '0 15 * * 0',
  internal.trackerLifecycle.maintainTrackers,
  {},
)

// Does nothing unless SOURCE_MONITORING_ENABLED is "true".
crons.interval(
  'run sources that are due',
  { hours: 1 },
  internal.sources.run.runDue,
  {},
)

// Initialize the home totals and recover interrupted updates.
crons.interval(
  'check home overview rollup',
  { minutes: 30 },
  internal.receipts.store.ensureOverview,
  {},
)

// Candidate work is private. Neither job can publish a receipt or send mail.
crons.interval(
  'sweep private processing jobs',
  { minutes: 5 },
  internal.pipeline.queue.tick,
  {},
)
crons.interval(
  'hold overdue private model charges',
  { minutes: 10 },
  internal.pipeline.modelLedger.holdExpired,
  {},
)

// A separate, reviewed delivery permit is required in addition to the
// public release. These checks return before subscriber lookup otherwise.
crons.interval(
  'check released instant alerts',
  { minutes: 15 },
  internal.email.released.dispatch,
  { timing: 'instant' },
)
crons.cron(
  'check released weekly roundups',
  '0 14 * * 1',
  internal.email.released.dispatch,
  { timing: 'weekly' },
)

crons.interval(
  'publish approved question updates',
  { minutes: 1 },
  internal.pipeline.updates.tick,
  {},
)

// Public Parish V3 bounded queue & overdue-matter sweeps.
crons.interval(
  'v3 promote delayed jobs',
  { minutes: 2 },
  internal.v3.queue.promoteDelayedJobs,
  {},
)
crons.interval(
  'v3 reclaim expired leases',
  { minutes: 5 },
  internal.v3.queue.reclaimExpiredLeases,
  {},
)
crons.interval(
  'v3 sweep overdue matters',
  { minutes: 15 },
  internal.v3.watchers.sweepOverdueMattersCron,
  {},
)
crons.interval(
  'v3 instant alerts',
  { minutes: 15 },
  internal.v3.alerts.dispatchV3Alerts,
  { cadence: 'instant' },
)
// Mondays at 14:00 UTC: 8 a.m. Central in winter, 9 a.m. in summer.
crons.cron(
  'v3 weekly roundups',
  '0 14 * * 1',
  internal.v3.alerts.dispatchV3Alerts,
  { cadence: 'weekly' },
)
crons.interval(
  'v3 reconcile alert deliveries',
  { minutes: 30 },
  internal.v3.alerts.reconcileV3Deliveries,
  {},
)
// Does nothing unless SOURCE_MONITORING_ENABLED is "true" and v3CutoverConfig.readerMode is "v3".
crons.interval(
  'v3 poll due bodies',
  { hours: 1 },
  internal.v3.poll.pollDueV3Bodies,
  {},
)

export default crons
