import { AgentMail } from '@agentmail/convex'
import { v } from 'convex/values'

import { components, internal } from '../_generated/api'
import { env, httpAction, internalAction } from '../_generated/server'

export const agentmail: AgentMail = new AgentMail(components.agentmail, {
  webhookSecret: env.AGENTMAIL_WEBHOOK_SECRET ?? '',
  retryAttempts: 6,
  initialBackoffMs: 30_000,
  // Replies to alert emails become Ask questions. See inbound.ts.
  onMessageReceived: internal.email.inbound.onMessageReceived,
})

export function updatesInboxId(): string {
  const inboxId = env.AGENTMAIL_UPDATES_INBOX_ID?.trim()
  if (!inboxId) throw new Error('AGENTMAIL_UPDATES_INBOX_ID is not configured')
  return inboxId
}

type InboxSummary = { inbox_id?: unknown; email?: unknown }
type WebhookSummary = {
  webhook_id?: unknown
  url?: unknown
  event_types?: unknown
  inbox_ids?: unknown
  enabled?: unknown
}

const AGENTMAIL_API_BASE = 'https://api.agentmail.to/v0'

async function agentmailApi(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`${AGENTMAIL_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.AGENTMAIL_API_KEY}`,
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300)
    throw new Error(`AgentMail ${path} failed (${response.status}): ${detail}`)
  }
  return await response.json()
}

// Makes an inbox on a verified custom domain, or finds the one already there.
// Calls the AgentMail REST API directly because the patched component keeps
// inbox-management functions internal.
// Run once per deployment, for example:
//   npx convex run --prod email/agentmail:ensureCustomInbox \
//     '{"username":"alerts","domain":"publicparish.com","displayName":"Public Parish"}'
// then set AGENTMAIL_UPDATES_INBOX_ID to the inboxId it returns.
export const ensureCustomInbox = internalAction({
  args: { username: v.string(), domain: v.string(), displayName: v.string() },
  returns: v.object({
    inboxId: v.string(),
    created: v.boolean(),
    webhooks: v.array(
      v.object({
        url: v.string(),
        enabled: v.boolean(),
        eventTypes: v.array(v.string()),
        inboxIds: v.array(v.string()),
      }),
    ),
  }),
  handler: async (_ctx, args) => {
    const address = `${args.username}@${args.domain}`.trim().toLowerCase()
    const listed = (await agentmailApi('/inboxes?limit=50')) as {
      inboxes?: Array<InboxSummary>
    } | null
    const existing = (listed?.inboxes ?? []).find((inbox) =>
      [inbox.inbox_id, inbox.email].some(
        (value) => typeof value === 'string' && value.toLowerCase() === address,
      ),
    )
    let inboxId: string
    let created: boolean
    if (existing && typeof existing.inbox_id === 'string') {
      inboxId = existing.inbox_id
      created = false
    } else {
      const inbox = (await agentmailApi('/inboxes', {
        method: 'POST',
        body: JSON.stringify({
          username: args.username,
          domain: args.domain,
          display_name: args.displayName,
        }),
      })) as InboxSummary | null
      if (typeof inbox?.inbox_id !== 'string') {
        throw new Error('AgentMail did not return an inbox id')
      }
      inboxId = inbox.inbox_id
      created = true
    }

    const hookList = (await agentmailApi('/webhooks?limit=50')) as {
      webhooks?: Array<WebhookSummary>
    } | null
    const webhooks = (hookList?.webhooks ?? []).map((hook) => ({
      url: typeof hook.url === 'string' ? hook.url : '',
      enabled: hook.enabled !== false,
      eventTypes: Array.isArray(hook.event_types)
        ? hook.event_types.filter((t): t is string => typeof t === 'string')
        : [],
      inboxIds: Array.isArray(hook.inbox_ids)
        ? hook.inbox_ids.filter((id): id is string => typeof id === 'string')
        : [],
    }))
    return { inboxId, created, webhooks }
  },
})

// AgentMail posts delivery status and inbound mail here. The component
// checks the signature.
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
