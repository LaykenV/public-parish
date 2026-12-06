import { AgentMail } from '@agentmail/convex'

import { components } from '../_generated/api'
import { env, httpAction } from '../_generated/server'

export const agentmail: AgentMail = new AgentMail(components.agentmail, {
  webhookSecret: env.AGENTMAIL_WEBHOOK_SECRET ?? '',
  retryAttempts: 6,
  initialBackoffMs: 30_000,
})

export function updatesInboxId(): string {
  const inboxId = env.AGENTMAIL_UPDATES_INBOX_ID?.trim()
  if (!inboxId) throw new Error('AGENTMAIL_UPDATES_INBOX_ID is not configured')
  return inboxId
}

// AgentMail posts delivery status here. The component checks the signature.
export const webhook = httpAction(async (ctx, request) => {
  return await agentmail.handleWebhook(
    ctx as unknown as Parameters<typeof agentmail.handleWebhook>[0],
    request,
  )
})

export const DEVELOPMENT_RECIPIENT = 'public-parish-reports@agentmail.to'
const DEVELOPMENT_SENDER = 'public-parish-development@agentmail.to'

function isDevelopmentDeployment(): boolean {
  return (
    env.CONVEX_SITE_URL.replace(/\/$/, '') ===
    'https://woozy-wren-227.convex.site'
  )
}

// The dev deployment may hold old test subscriptions. It only ever sends from
// the development sender to the controlled inbox.
export function checkedRecipient(recipient: string): string {
  if (
    isDevelopmentDeployment() &&
    (recipient.trim().toLowerCase() !== DEVELOPMENT_RECIPIENT ||
      env.AGENTMAIL_UPDATES_INBOX_ID?.trim() !== DEVELOPMENT_SENDER)
  ) {
    throw new Error(
      'Development mail requires the dedicated sender and controlled recipient',
    )
  }
  return recipient
}
