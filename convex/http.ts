import { registerStaticRoutes } from '@convex-dev/static-hosting'
import { httpRouter } from 'convex/server'

import { components } from './_generated/api'
import { webhook as agentmailWebhook } from './email/agentmail'
import { radar } from './studio'
import { registerV3NewsroomRoutes } from './v3/httpApi'

const http = httpRouter()

// Exact routes must be registered before the static catch-all.
http.route({
  path: '/agentmail/webhook',
  method: 'POST',
  handler: agentmailWebhook,
})

http.route({
  path: '/api/studio/radar',
  method: 'GET',
  handler: radar,
})

registerV3NewsroomRoutes(http)

registerStaticRoutes(http, components.staticHosting)

export default http
