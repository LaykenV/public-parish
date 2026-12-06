import { registerStaticRoutes } from '@convex-dev/static-hosting'
import { httpRouter } from 'convex/server'

import { components } from './_generated/api'
import { webhook as agentmailWebhook } from './email/agentmail'

const http = httpRouter()

// Exact routes must be registered before the static catch-all.
http.route({
  path: '/agentmail/webhook',
  method: 'POST',
  handler: agentmailWebhook,
})

registerStaticRoutes(http, components.staticHosting)

export default http
