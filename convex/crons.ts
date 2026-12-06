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
  'remove expired receipt report metadata',
  { hours: 24 },
  internal.sourceReports.reports.removeExpiredMetadata,
  {},
)

// Does nothing unless SOURCE_MONITORING_ENABLED is "true".
crons.interval(
  'run sources that are due',
  { hours: 1 },
  internal.sources.run.runDue,
  {},
)

export default crons
